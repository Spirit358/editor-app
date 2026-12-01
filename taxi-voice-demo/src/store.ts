// Everything that is saved: bookings, call records, transcripts, handoffs, lost property, settings.

import { EventEmitter } from "node:events";
import { config } from "./config.js";
import { db } from "./db.js";
import { normalisePhone } from "./phone.js";
import type { Booking, CallerProfile } from "./dispatch/types.js";

/** Live updates for the dashboard. */
export const board = new EventEmitter();
board.setMaxListeners(200);

// ---- Settings -----------------------------------------------------------------
export function getSetting(key: string): string | null {
  const row = db.prepare("SELECT value FROM settings WHERE key = ?").get(key) as { value: string } | undefined;
  return row?.value ?? null;
}
export function setSetting(key: string, value: string): void {
  db.prepare("INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(key, value);
}
/** The on/off switch on the dashboard: when off, phone calls go straight to the human line. */
export const aiEnabled = () => getSetting("ai_enabled") !== "false";

// ---- Customers ----------------------------------------------------------------
export function getCustomer(phone: string): CallerProfile | null {
  const p = normalisePhone(phone);
  if (!p) return null;
  const row = db.prepare("SELECT * FROM customers WHERE phone = ?").get(p) as any;
  return row ? { phone: row.phone, name: row.name, notes: row.notes ?? undefined, saved: JSON.parse(row.saved) } : null;
}
export function upsertCustomer(c: CallerProfile): void {
  db.prepare("INSERT OR REPLACE INTO customers (phone, name, notes, saved) VALUES (?, ?, ?, ?)").run(
    normalisePhone(c.phone),
    c.name,
    c.notes ?? null,
    JSON.stringify(c.saved),
  );
}

// ---- Bookings -----------------------------------------------------------------
function rowToBooking(r: any): Booking {
  return {
    ref: r.ref,
    phone: r.phone ?? "",
    passenger_name: r.passenger_name ?? "",
    pickup: JSON.parse(r.pickup),
    dropoff: JSON.parse(r.dropoff),
    pickup_time: r.pickup_time,
    pickup_at: r.pickup_at ?? null,
    vehicle_type: r.vehicle_type,
    passengers: r.passengers,
    payment: r.payment,
    fare: r.fare,
    notes: r.notes ?? undefined,
    status: r.status,
    driver: r.driver ? JSON.parse(r.driver) : undefined,
    eta_at: r.eta_at ?? undefined,
    created_at: r.created_at,
    source: r.source,
    call_id: r.call_id ?? undefined,
  };
}

/** Save (or update) our copy of a booking and tell the dashboard. */
export function saveBooking(b: Booking): Booking {
  db.prepare(
    `INSERT OR REPLACE INTO bookings (ref, phone, passenger_name, pickup, dropoff, pickup_time, pickup_at, vehicle_type, passengers, payment, fare, notes, status, driver, eta_at, created_at, source, call_id)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    b.ref,
    normalisePhone(b.phone),
    b.passenger_name,
    JSON.stringify(b.pickup),
    JSON.stringify(b.dropoff),
    b.pickup_time,
    b.pickup_at,
    b.vehicle_type,
    b.passengers,
    b.payment,
    b.fare,
    b.notes ?? null,
    b.status,
    b.driver ? JSON.stringify(b.driver) : null,
    b.eta_at ?? null,
    b.created_at,
    b.source,
    b.call_id ?? null,
  );
  board.emit("event", { type: "booking", booking: b });
  return b;
}
export function getBooking(ref: string): Booking | null {
  const r = db.prepare("SELECT * FROM bookings WHERE lower(ref) = lower(?)").get(ref.trim());
  return r ? rowToBooking(r) : null;
}
export function activeBookingsFor(phone: string): Booking[] {
  const p = normalisePhone(phone);
  if (!p) return [];
  // ASAP jobs older than 3 hours and pre-booked jobs more than 3 hours past are treated as finished.
  const cutoff = Date.now() - 3 * 3600_000;
  return db
    .prepare("SELECT * FROM bookings WHERE phone = ? AND status IN ('booked','driver_assigned') AND coalesce(pickup_at, created_at) > ? ORDER BY created_at DESC")
    .all(p, cutoff)
    .map(rowToBooking);
}
export function recentBookings(limit = 30): Booking[] {
  return db.prepare("SELECT * FROM bookings ORDER BY created_at DESC LIMIT ?").all(limit).map(rowToBooking);
}
export function bookingsSince(sinceMs: number): Booking[] {
  return db.prepare("SELECT * FROM bookings WHERE created_at >= ? ORDER BY created_at").all(sinceMs).map(rowToBooking);
}
export function nextBookingRef(): string {
  const n = Number(getSetting("next_ref") ?? "4821");
  setSetting("next_ref", String(n + 1));
  return `LDS-${n}`;
}

// ---- Handoffs and lost property -----------------------------------------------
export interface HandoffTicket { id: string; call_id: string | null; phone: string; reason: string; summary: string; at: number }
export interface LostPropertyTicket { id: string; call_id: string | null; phone: string; description: string; journey: string; at: number }

export function addHandoff(callId: string | null, phone: string, reason: string, summary: string): HandoffTicket {
  const at = Date.now();
  const r = db.prepare("INSERT INTO handoffs (call_id, phone, reason, summary, at) VALUES (?, ?, ?, ?, ?)").run(callId, normalisePhone(phone), reason, summary, at);
  const t = { id: `H-${r.lastInsertRowid}`, call_id: callId, phone: normalisePhone(phone), reason, summary, at };
  board.emit("event", { type: "handoff", handoff: t });
  return t;
}
export function addLostProperty(callId: string | null, phone: string, description: string, journey: string): LostPropertyTicket {
  const at = Date.now();
  const r = db.prepare("INSERT INTO lost_property (call_id, phone, description, journey, at) VALUES (?, ?, ?, ?, ?)").run(callId, normalisePhone(phone), description, journey, at);
  const t = { id: `LP-${r.lastInsertRowid}`, call_id: callId, phone: normalisePhone(phone), description, journey, at };
  board.emit("event", { type: "lost_property", ticket: t });
  return t;
}
export const recentHandoffs = (limit = 20): HandoffTicket[] =>
  (db.prepare("SELECT * FROM handoffs ORDER BY at DESC LIMIT ?").all(limit) as any[]).map((r) => ({ ...r, id: `H-${r.id}` }));
export const recentLostProperty = (limit = 20): LostPropertyTicket[] =>
  (db.prepare("SELECT * FROM lost_property ORDER BY at DESC LIMIT ?").all(limit) as any[]).map((r) => ({ ...r, id: `LP-${r.id}` }));

export function snapshot() {
  return { bookings: recentBookings(), handoffs: recentHandoffs(), lostProperty: recentLostProperty() };
}

// ---- Calls and transcripts ----------------------------------------------------
export type CallOutcome = "booked" | "completed" | "transferred" | "abandoned" | "error";
export interface CallRecord {
  id: string;
  channel: "phone" | "web";
  twilio_sid: string | null;
  phone: string;
  started_at: number;
  ended_at: number | null;
  outcome: CallOutcome | null;
  booking_ref: string | null;
  input_tokens: number;
  output_tokens: number;
  llm_usd: number;
}
export interface CallEvent { id: number; call_id: string; at: number; kind: "caller" | "assistant" | "tool" | "system"; text: string | null; data: unknown }

export function startCallRecord(c: { id: string; channel: "phone" | "web"; twilioSid?: string; phone: string }): void {
  db.prepare("INSERT INTO calls (id, channel, twilio_sid, phone, started_at) VALUES (?, ?, ?, ?, ?)").run(c.id, c.channel, c.twilioSid ?? null, normalisePhone(c.phone), Date.now());
  board.emit("event", { type: "call", id: c.id, state: "started" });
}
export function finishCallRecord(id: string, f: { outcome: CallOutcome; bookingRef?: string | null; inputTokens: number; outputTokens: number; llmUsd: number }): void {
  db.prepare("UPDATE calls SET ended_at = ?, outcome = ?, booking_ref = ?, input_tokens = ?, output_tokens = ?, llm_usd = ? WHERE id = ? AND ended_at IS NULL").run(
    Date.now(),
    f.outcome,
    f.bookingRef ?? null,
    f.inputTokens,
    f.outputTokens,
    f.llmUsd,
    id,
  );
  board.emit("event", { type: "call", id, state: f.outcome });
}
export function addCallEvent(callId: string, kind: CallEvent["kind"], text: string | null, data?: unknown): void {
  db.prepare("INSERT INTO call_events (call_id, at, kind, text, data) VALUES (?, ?, ?, ?, ?)").run(callId, Date.now(), kind, text, data === undefined ? null : JSON.stringify(data));
}
export function getCallRecord(id: string): CallRecord | null {
  return (db.prepare("SELECT * FROM calls WHERE id = ?").get(id) as unknown as CallRecord | undefined) ?? null;
}
export function listCalls(limit = 50): CallRecord[] {
  return db.prepare("SELECT * FROM calls ORDER BY started_at DESC LIMIT ?").all(limit) as unknown as CallRecord[];
}
export function callEvents(id: string): CallEvent[] {
  return (db.prepare("SELECT * FROM call_events WHERE call_id = ? ORDER BY id").all(id) as any[]).map((r) => ({ ...r, data: r.data ? JSON.parse(r.data) : null }));
}
/** Calls left open by a crash or restart are closed as errors. */
export function closeOrphanedCalls(): void {
  db.prepare("UPDATE calls SET ended_at = started_at, outcome = 'error' WHERE ended_at IS NULL").run();
}

// ---- Reports ------------------------------------------------------------------
const londonDay = new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/London", year: "numeric", month: "2-digit", day: "2-digit" });

export function stats(days: number, channel?: "phone" | "web") {
  const since = Date.now() - days * 86_400_000;
  const rows = (
    channel
      ? db.prepare("SELECT * FROM calls WHERE started_at >= ? AND ended_at IS NOT NULL AND channel = ? LIMIT 100000").all(since, channel)
      : db.prepare("SELECT * FROM calls WHERE started_at >= ? AND ended_at IS NOT NULL LIMIT 100000").all(since)
  ) as unknown as CallRecord[];
  const by: Record<CallOutcome, number> = { booked: 0, completed: 0, transferred: 0, abandoned: 0, error: 0 };
  const perDay = new Map<string, { day: string; calls: number; ai: number; bookings: number }>();
  for (let i = days - 1; i >= 0; i--) {
    const day = londonDay.format(new Date(Date.now() - i * 86_400_000));
    perDay.set(day, { day, calls: 0, ai: 0, bookings: 0 });
  }
  let seconds = 0;
  let llmUsd = 0;
  for (const c of rows) {
    const o = (c.outcome ?? "error") as CallOutcome;
    by[o] = (by[o] ?? 0) + 1;
    seconds += Math.max(0, ((c.ended_at ?? c.started_at) - c.started_at) / 1000);
    llmUsd += c.llm_usd ?? 0;
    const d = perDay.get(londonDay.format(new Date(c.started_at)));
    if (d) {
      d.calls++;
      if (o === "booked" || o === "completed") d.ai++;
      if (o === "booked") d.bookings++;
    }
  }
  const calls = rows.length;
  const handledByAi = by.booked + by.completed;
  const minutes = seconds / 60;
  const costUsd = llmUsd + minutes * config.voice.usdPerMinute;
  return {
    days,
    calls,
    handledByAi,
    handledByAiPct: calls ? Math.round((handledByAi / calls) * 100) : 0,
    outcomes: by,
    avgSeconds: calls ? Math.round(seconds / calls) : 0,
    minutes: Math.round(minutes),
    estCostGbp: Math.round(costUsd * config.usdToGbp * 100) / 100,
    costPerCallPence: calls ? Math.round(((costUsd * config.usdToGbp) / calls) * 1000) / 10 : 0,
    perDay: [...perDay.values()],
  };
}

// ---- Data retention -----------------------------------------------------------
/** Delete transcripts and old records after the configured number of days. */
export function purgeOldData(): { transcripts: number; bookings: number } {
  const tCut = Date.now() - config.transcriptRetentionDays * 86_400_000;
  const bCut = Date.now() - config.bookingRetentionDays * 86_400_000;
  const t = db.prepare("DELETE FROM call_events WHERE at < ?").run(tCut);
  db.prepare("UPDATE calls SET phone = '' WHERE started_at < ? AND phone != ''").run(bCut);
  db.prepare("DELETE FROM handoffs WHERE at < ?").run(bCut);
  db.prepare("DELETE FROM lost_property WHERE at < ?").run(bCut);
  const b = db.prepare("DELETE FROM bookings WHERE created_at < ?").run(bCut);
  return { transcripts: Number(t.changes), bookings: Number(b.changes) };
}

/** Wipe demo data (mock dispatch only). */
export function wipeOperationalData(): void {
  db.exec("DELETE FROM bookings; DELETE FROM handoffs; DELETE FROM lost_property; DELETE FROM call_events; DELETE FROM calls; DELETE FROM settings WHERE key = 'next_ref';");
}

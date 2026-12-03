// Everything that is saved: orders, customers, call records, transcripts, messages, settings.

import { EventEmitter } from "node:events";
import { config } from "./config.js";
import { db } from "./db.js";
import { addDays, daysBetween, today } from "./dates.js";
import { normalisePhone } from "./phone.js";
import { profile } from "./profile.js";

/** Live updates for the dashboard, and the trigger for order alerts (see notify.ts). */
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
export interface Customer { phone: string; name: string; address: string; postcode: string }

export function getCustomer(phone: string): Customer | null {
  const p = normalisePhone(phone);
  if (!p) return null;
  const row = db.prepare("SELECT * FROM customers WHERE phone = ?").get(p) as any;
  return row ? { phone: row.phone, name: row.name, address: row.address ?? "", postcode: row.postcode ?? "" } : null;
}
export function upsertCustomer(c: Customer): void {
  const p = normalisePhone(c.phone);
  if (!p) return;
  db.prepare("INSERT OR REPLACE INTO customers (phone, name, address, postcode, updated_at) VALUES (?, ?, ?, ?, ?)").run(p, c.name, c.address, c.postcode, Date.now());
}

// ---- Orders -------------------------------------------------------------------
export type OrderStatus = "booked" | "on_hire" | "collection_booked" | "collected" | "completed" | "cancelled";
export type Slot = "am" | "pm" | "any";
export interface PriceLine { label: string; amount: number }
export interface Order {
  ref: string;
  /** hire = a container delivered and later collected. clearance = our crew load and take it away. */
  kind: "hire" | "clearance";
  status: OrderStatus;
  phone: string;
  customer_name: string;
  address: string;
  postcode: string;
  item_id: string;
  item_name: string;
  on_road: boolean;
  heavy_waste: boolean;
  waste: string;
  notes: string;
  /** Delivery date (hire) or visit date (clearance). */
  date: string;
  slot: Slot;
  hire_days: number;
  collection_date: string | null;
  lines: PriceLine[];
  total: number;
  /** Extra hire days charged when the collection was booked. */
  extra_charge: number;
  payment: string;
  source: "ai" | "staff" | "demo";
  call_id: string | null;
  /** For an exchange: the order whose container this one replaces. */
  exchange_of: string | null;
  created_at: number;
  updated_at: number;
}

const rowToOrder = (r: any): Order => JSON.parse(r.data);

/** Save (or update) an order, and tell the dashboard and the alert system what happened. */
export function saveOrder(o: Order, event: "created" | "collection_booked" | "exchange_booked" | "cancelled" | "updated" | "silent" = "updated"): Order {
  o.updated_at = Date.now();
  o.phone = normalisePhone(o.phone);
  db.prepare("INSERT OR REPLACE INTO orders (ref, phone, status, date, collection_date, source, created_at, data) VALUES (?, ?, ?, ?, ?, ?, ?, ?)").run(
    o.ref,
    o.phone,
    o.status,
    o.date,
    o.collection_date,
    o.source,
    o.created_at,
    JSON.stringify(o),
  );
  board.emit("event", { type: "order", event, order: o });
  return o;
}
export function getOrder(ref: string): Order | null {
  // Callers and speech recognition say "T Y 1043", "ty1043", "TY-1043".
  const key = String(ref).toUpperCase().replace(/[^A-Z0-9]/g, "");
  const r = db.prepare("SELECT data FROM orders WHERE replace(upper(ref), '-', '') = ?").get(key);
  return r ? rowToOrder(r) : null;
}
const ACTIVE = "('booked','on_hire','collection_booked')";
export function activeOrdersFor(phone: string): Order[] {
  const p = normalisePhone(phone);
  if (!p) return [];
  return db.prepare(`SELECT data FROM orders WHERE phone = ? AND status IN ${ACTIVE} ORDER BY created_at DESC`).all(p).map(rowToOrder).filter(stillActive);
}
/** A clearance that was never marked done drops off a week after its date. */
const stillActive = (o: Order) => o.kind === "hire" || o.date >= addDays(today(), -7);
export function activeOrders(): Order[] {
  return db.prepare(`SELECT data FROM orders WHERE status IN ${ACTIVE} ORDER BY date, created_at`).all().map(rowToOrder);
}
export function recentOrders(limit = 40): Order[] {
  return db.prepare("SELECT data FROM orders ORDER BY created_at DESC LIMIT ?").all(limit).map(rowToOrder);
}
export function ordersSince(sinceMs: number): Order[] {
  return db.prepare("SELECT data FROM orders WHERE created_at >= ? ORDER BY created_at").all(sinceMs).map(rowToOrder);
}
export function nextOrderRef(): string {
  const n = Number(getSetting("next_ref") ?? "1001");
  setSetting("next_ref", String(n + 1));
  return `${profile.ref_prefix}-${n}`;
}
/** Lorry or van visits already in the diary for a day: deliveries, clearances and collections. */
export function jobsOn(ymd: string): number {
  const r = db
    .prepare("SELECT (SELECT count(*) FROM orders WHERE status = 'booked' AND date = ?) + (SELECT count(*) FROM orders WHERE status = 'collection_booked' AND collection_date = ?) AS n")
    .get(ymd, ymd) as { n: number };
  return r.n;
}
/** A hire that is on site: marked delivered, or booked for a date that has passed without anyone marking it. */
export const onSite = (o: Order) => o.kind === "hire" && (o.status === "on_hire" || (o.status === "booked" && o.date < today()));
/** The last day covered by the hire price. */
export const hireEnds = (o: Order) => addDays(o.date, o.hire_days);
export const extraDays = (o: Order, collectOn: string) => Math.max(0, daysBetween(hireEnds(o), collectOn));
/** A matching order taken in the last two minutes (the same request arriving twice). */
export function recentDuplicate(phone: string, itemId: string, date: string, postcode: string): Order | null {
  return recentOrders(20).find((o) => o.phone === normalisePhone(phone) && o.item_id === itemId && o.date === date && o.postcode === postcode && o.status === "booked" && Date.now() - o.created_at < 120_000) ?? null;
}

// ---- Messages for the office --------------------------------------------------
export interface OfficeMessage { id: string; call_id: string | null; phone: string; kind: "callback" | "transfer"; topic: string; summary: string; urgent: boolean; done: boolean; at: number }

const rowToMessage = (r: any): OfficeMessage => ({ ...r, id: `M-${r.id}`, urgent: !!r.urgent, done: !!r.done });
export function addMessage(m: { callId: string | null; phone: string; kind: "callback" | "transfer"; topic: string; summary: string; urgent?: boolean }): OfficeMessage {
  const at = Date.now();
  // A caller who was put through has been dealt with; a call-back request stays open until someone ticks it off.
  const done = m.kind === "transfer" ? 1 : 0;
  const r = db.prepare("INSERT INTO messages (call_id, phone, kind, topic, summary, urgent, done, at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)").run(m.callId, normalisePhone(m.phone), m.kind, m.topic, m.summary, m.urgent ? 1 : 0, done, at);
  const msg: OfficeMessage = { id: `M-${r.lastInsertRowid}`, call_id: m.callId, phone: normalisePhone(m.phone), kind: m.kind, topic: m.topic, summary: m.summary, urgent: !!m.urgent, done: !!done, at };
  board.emit("event", { type: "message", event: "created", message: msg });
  return msg;
}
export function recentMessages(limit = 40): OfficeMessage[] {
  return (db.prepare("SELECT * FROM messages ORDER BY at DESC LIMIT ?").all(limit) as any[]).map(rowToMessage);
}
export function setMessageDone(id: string, done: boolean): OfficeMessage | null {
  const n = Number(String(id).replace(/^M-/, ""));
  db.prepare("UPDATE messages SET done = ? WHERE id = ?").run(done ? 1 : 0, n);
  const r = db.prepare("SELECT * FROM messages WHERE id = ?").get(n);
  if (!r) return null;
  const msg = rowToMessage(r);
  board.emit("event", { type: "message", event: "updated", message: msg });
  return msg;
}

export function snapshot() {
  return { orders: recentOrders(), messages: recentMessages() };
}

// ---- Calls and transcripts ----------------------------------------------------
/**
 * booked: an order was taken. completed: dealt with (collection arranged, question answered).
 * quoted: a price was given but no order followed. message: a call-back request was taken.
 */
export type CallOutcome = "booked" | "completed" | "quoted" | "message" | "transferred" | "abandoned" | "error";
export interface CallRecord {
  id: string;
  channel: "phone" | "web";
  twilio_sid: string | null;
  phone: string;
  started_at: number;
  ended_at: number | null;
  outcome: CallOutcome | null;
  order_ref: string | null;
  quoted: number | null;
  summary: string | null;
  input_tokens: number;
  output_tokens: number;
  llm_usd: number;
}
export interface CallEvent { id: number; call_id: string; at: number; kind: "caller" | "assistant" | "tool" | "system"; text: string | null; data: unknown }

export function startCallRecord(c: { id: string; channel: "phone" | "web"; twilioSid?: string; phone: string }): void {
  db.prepare("INSERT INTO calls (id, channel, twilio_sid, phone, started_at) VALUES (?, ?, ?, ?, ?)").run(c.id, c.channel, c.twilioSid ?? null, normalisePhone(c.phone), Date.now());
  board.emit("event", { type: "call", id: c.id, state: "started" });
}
export function finishCallRecord(id: string, f: { outcome: CallOutcome; orderRef?: string | null; quoted?: number | null; summary?: string | null; inputTokens: number; outputTokens: number; llmUsd: number }): void {
  db.prepare("UPDATE calls SET ended_at = ?, outcome = ?, order_ref = ?, quoted = ?, summary = ?, input_tokens = ?, output_tokens = ?, llm_usd = ? WHERE id = ? AND ended_at IS NULL").run(
    Date.now(),
    f.outcome,
    f.orderRef ?? null,
    f.quoted ?? null,
    f.summary ?? null,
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
const localDay = new Intl.DateTimeFormat("en-CA", { timeZone: profile.timezone, year: "numeric", month: "2-digit", day: "2-digit" });

export function stats(days: number, channel?: "phone" | "web") {
  const since = Date.now() - days * 86_400_000;
  const rows = (
    channel
      ? db.prepare("SELECT * FROM calls WHERE started_at >= ? AND ended_at IS NOT NULL AND channel = ? LIMIT 100000").all(since, channel)
      : db.prepare("SELECT * FROM calls WHERE started_at >= ? AND ended_at IS NOT NULL LIMIT 100000").all(since)
  ) as unknown as CallRecord[];
  const by: Record<CallOutcome, number> = { booked: 0, completed: 0, quoted: 0, message: 0, transferred: 0, abandoned: 0, error: 0 };
  const perDay = new Map<string, { day: string; calls: number; ai: number; orders: number }>();
  for (let i = days - 1; i >= 0; i--) {
    const day = localDay.format(new Date(Date.now() - i * 86_400_000));
    perDay.set(day, { day, calls: 0, ai: 0, orders: 0 });
  }
  const dealtWith = (o: CallOutcome) => o === "booked" || o === "completed" || o === "quoted" || o === "message";
  let seconds = 0;
  let llmUsd = 0;
  for (const c of rows) {
    const o = (c.outcome ?? "error") as CallOutcome;
    by[o] = (by[o] ?? 0) + 1;
    seconds += Math.max(0, ((c.ended_at ?? c.started_at) - c.started_at) / 1000);
    llmUsd += c.llm_usd ?? 0;
    const d = perDay.get(localDay.format(new Date(c.started_at)));
    if (d) {
      d.calls++;
      if (dealtWith(o)) d.ai++;
      if (o === "booked") d.orders++;
    }
  }
  // Money taken: orders the assistant booked in the period (on the chosen line).
  const callIds = new Set(rows.map((c) => c.id));
  const aiOrders = ordersSince(since).filter((o) => o.source === "ai" && o.status !== "cancelled" && (!channel || (o.call_id && callIds.has(o.call_id))));
  const calls = rows.length;
  const handledByAi = by.booked + by.completed + by.quoted + by.message;
  const minutes = seconds / 60;
  const cost = (llmUsd + minutes * config.voice.usdPerMinute) * config.usdToLocal;
  return {
    days,
    calls,
    handledByAi,
    handledByAiPct: calls ? Math.round((handledByAi / calls) * 100) : 0,
    outcomes: by,
    orders: aiOrders.length,
    orderValue: Math.round(aiOrders.reduce((sum, o) => sum + o.total, 0)),
    avgSeconds: calls ? Math.round(seconds / calls) : 0,
    minutes: Math.round(minutes),
    estCost: Math.round(cost * 100) / 100,
    costPerCall: calls ? Math.round((cost / calls) * 100) / 100 : 0,
    perDay: [...perDay.values()],
  };
}

// ---- Data retention -----------------------------------------------------------
/** Delete transcripts and old records after the configured number of days. */
export function purgeOldData(): { transcripts: number; orders: number } {
  const tCut = Date.now() - config.transcriptRetentionDays * 86_400_000;
  const oCut = Date.now() - config.orderRetentionDays * 86_400_000;
  const t = db.prepare("DELETE FROM call_events WHERE at < ?").run(tCut);
  db.prepare("UPDATE calls SET phone = '', summary = NULL WHERE started_at < ? AND phone != ''").run(oCut);
  db.prepare("DELETE FROM messages WHERE at < ?").run(oCut);
  const o = db.prepare("DELETE FROM orders WHERE created_at < ? AND status IN ('collected','completed','cancelled')").run(oCut);
  db.prepare("DELETE FROM customers WHERE updated_at < ? AND phone NOT IN (SELECT phone FROM orders)").run(oCut);
  return { transcripts: Number(t.changes), orders: Number(o.changes) };
}

/** Wipe everything except settings (demo reset). */
export function wipeOperationalData(): void {
  db.exec("DELETE FROM orders; DELETE FROM customers; DELETE FROM messages; DELETE FROM call_events; DELETE FROM calls; DELETE FROM settings WHERE key = 'next_ref';");
}

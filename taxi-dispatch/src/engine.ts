// The working rules of the firm: taking a booking, pricing it, offering it to drivers,
// and following the job until the passenger is dropped off. Every screen and every outside
// connection goes through the functions here, so the rules are the same for all of them.

import { now } from "./clock.js";
import { config } from "./config.js";
import { driveMinutes, londonHour, milesBetween, type Point, type VehicleType, VEHICLE_TYPES } from "./geo.js";
import { normalisePhone } from "./phone.js";
import { quote, waitingCharge } from "./pricing.js";
import * as store from "./store.js";
import type { Address, Booking, Driver, Payment } from "./store.js";
import { assign, etaMinutes, isReleased, type Ctx, type DCar, type DJob } from "./strategies.js";

/** Something the caller asked for that the rules do not allow. The message is written to be shown to a person. */
export class Refused extends Error {}

const BOUNDS = { latMin: 53.55, latMax: 54.05, lngMin: -1.95, lngMax: -1.15 };
const inArea = (p: Point) => p.lat >= BOUNDS.latMin && p.lat <= BOUNDS.latMax && p.lng >= BOUNDS.lngMin && p.lng <= BOUNDS.lngMax;
const POSITION_FRESH_MS = 3 * 60_000;
const ctxNow = (): Ctx => {
  const hour = londonHour(now());
  return { now: now() / 1000, drive: (a, b) => driveMinutes(a, b, hour) };
};

// ---- Drivers -------------------------------------------------------------------------------
export type DriverState = "off" | "break" | "available" | "offered" | "to_pickup" | "waiting" | "on_trip";

export function driverState(d: Driver, jobs = store.bookingsForDriver(d.id)): DriverState {
  if (jobs.some((b) => b.status === "on_board")) return "on_trip";
  if (jobs.some((b) => b.status === "arrived")) return "waiting";
  if (jobs.some((b) => b.status === "assigned")) return "to_pickup";
  if (jobs.some((b) => b.status === "offered")) return "offered";
  return d.status;
}

export function setShift(d: Driver, status: Driver["status"]): Driver {
  if (status !== "off") {
    const problems = store.driverProblems(d);
    if (problems.length) throw new Refused(`You cannot go on shift: ${problems.join("; ")}. Speak to the office.`);
  }
  if (status === "off" && store.bookingsForDriver(d.id).some((b) => b.status !== "offered")) throw new Refused("Finish your current job before going off shift.");
  if (status !== "available") for (const b of store.bookingsForDriver(d.id)) if (b.status === "offered") declineOffer(b, d, "went off shift");
  if (status === "available" && d.status !== "available") d.idle_since = now();
  d.status = status;
  return store.saveDriver(d);
}

export function updatePosition(d: Driver, lat: number, lng: number): Driver {
  if (!Number.isFinite(lat) || !Number.isFinite(lng) || !inArea({ lat, lng })) throw new Refused("That position is outside the area this firm covers.");
  d.lat = lat;
  d.lng = lng;
  d.pos_at = now();
  return store.saveDriver(d);
}

/** Cars that can be offered work now: on shift, allowed to work, with a recent position, and (if chaining is on) about to drop off. */
function carsForDispatch(): { cars: DCar[]; byId: Map<string, Driver> } {
  const t = now();
  const hour = londonHour(t);
  const cars: DCar[] = [];
  const byId = new Map<string, Driver>();
  for (const d of store.listDrivers()) {
    if (d.status !== "available" || d.lat == null || d.lng == null || !d.pos_at || t - d.pos_at > POSITION_FRESH_MS) continue;
    const v = store.getVehicle(d.vehicle_id);
    if (!v || store.driverProblems(d, v).length) continue;
    const jobs = store.bookingsForDriver(d.id);
    let car: DCar | null = null;
    if (!jobs.length) car = { id: String(d.id), pos: { lat: d.lat, lng: d.lng }, freeAt: t / 1000, idleSince: d.idle_since / 1000, vehicle: v.type };
    else if (config.rule.chainMinutes > 0 && jobs.length === 1 && jobs[0].status === "on_board") {
      const j = jobs[0];
      const dropAt = (j.onboard_at ?? t) + driveMinutes(j.pickup, j.dropoff, hour) * 60_000;
      const left = Math.max(0, dropAt - t);
      if (left <= config.rule.chainMinutes * 60_000) car = { id: String(d.id), pos: j.dropoff, freeAt: (t + left) / 1000, idleSince: (t + left) / 1000, vehicle: v.type };
    }
    if (car) cars.push(car), byId.set(car.id, d);
  }
  return { cars, byId };
}

// ---- Quotes and bookings ---------------------------------------------------------------------
export interface JourneyInput {
  pickup: Address;
  dropoff: Address;
  /** Milliseconds, or null for as soon as possible. */
  pickup_at: number | null;
  vehicle_type: VehicleType;
  account_id?: number | null;
}

function checkJourney(i: JourneyInput): { at: number; prebooked: boolean } {
  for (const [name, a] of [["pickup", i.pickup], ["drop-off", i.dropoff]] as const) {
    if (!a || typeof a.label !== "string" || !a.label.trim() || !Number.isFinite(a.lat) || !Number.isFinite(a.lng)) throw new Refused(`The ${name} address is missing or incomplete.`);
    if (!inArea(a)) throw new Refused(`The ${name} address is outside the area we cover.`);
  }
  if (milesBetween(i.pickup, i.dropoff) < 0.05) throw new Refused("The pickup and drop-off are the same place.");
  if (!VEHICLE_TYPES.includes(i.vehicle_type)) throw new Refused("That is not a vehicle type we have.");
  const t = now();
  if (i.pickup_at == null || i.pickup_at < t + 5 * 60_000) {
    if (i.pickup_at != null && i.pickup_at < t - 60_000) throw new Refused("That pickup time has already passed.");
    return { at: t, prebooked: false };
  }
  if (i.pickup_at > t + 90 * 86_400_000) throw new Refused("We take bookings up to 90 days ahead.");
  return { at: i.pickup_at, prebooked: true };
}

export function quoteJourney(i: JourneyInput) {
  const { at, prebooked } = checkJourney(i);
  const account = store.getAccount(i.account_id ?? null);
  const q = quote(store.getTariff(), { pickup: i.pickup, dropoff: i.dropoff, vehicle: i.vehicle_type, hour: londonHour(at), date: store.today(at), discountPercent: account?.active ? account.discount_percent : 0 });
  let eta: number | null = null;
  if (!prebooked) {
    const ctx = ctxNow();
    const job: DJob = { id: "quote", pickup: i.pickup, due: ctx.now, prebooked: false, vehicle: i.vehicle_type };
    const got = assign([job], carsForDispatch().cars, ctx, { ...config.rule, kind: "nearest" })[0];
    eta = got ? Math.max(2, Math.ceil(got.etaMinutes)) : null;
  }
  return { fare: q.fare, lines: q.lines, miles: q.miles, eta_minutes: eta, prebooked, at };
}

export interface NewBooking extends JourneyInput {
  phone: string;
  passenger_name: string;
  passengers: number;
  payment: Payment;
  notes?: string;
  source: string;
}

export function createBooking(i: NewBooking): Booking {
  const phone = normalisePhone(i.phone);
  if (!phone) throw new Refused("A UK phone number is needed for the booking.");
  const passengers = Math.round(Number(i.passengers) || 1);
  if (passengers < 1 || passengers > 6) throw new Refused("We can carry 1 to 6 passengers in one vehicle. For a bigger party, book two.");
  // More than four people need the larger vehicle, whatever was asked for.
  const vehicle_type: VehicleType = passengers > 4 && (i.vehicle_type === "saloon" || i.vehicle_type === "estate") ? "mpv" : i.vehicle_type;
  if (!["cash", "card_in_car", "account"].includes(i.payment)) throw new Refused("Payment must be cash, card in the car, or account.");
  // "Put it on the account": if no account was named, use the one this customer is linked to.
  const account = store.getAccount(i.account_id ?? (i.payment === "account" ? store.getCustomer(phone)?.account_id : null) ?? null);
  if (i.payment === "account" && !account?.active) throw new Refused("Account payment needs an active account.");
  const q = quoteJourney({ ...i, vehicle_type, account_id: i.payment === "account" ? account!.id : null });
  const clip = (s: unknown, n: number) => String(s ?? "").replace(/\s+/g, " ").trim().slice(0, n);
  const b: Booking = {
    ref: store.nextRef(),
    status: "booked",
    phone,
    passenger_name: clip(i.passenger_name, 80) || "Passenger",
    pickup: { label: clip(i.pickup.label, 160), lat: i.pickup.lat, lng: i.pickup.lng, postcode: i.pickup.postcode ?? null, house: i.pickup.house ?? null },
    dropoff: { label: clip(i.dropoff.label, 160), lat: i.dropoff.lat, lng: i.dropoff.lng, postcode: i.dropoff.postcode ?? null, house: i.dropoff.house ?? null },
    due_at: q.at,
    prebooked: q.prebooked,
    vehicle_type,
    passengers,
    payment: i.payment,
    account_id: i.payment === "account" ? account!.id : null,
    fare: q.fare,
    fare_lines: q.lines,
    miles: q.miles,
    waiting_charge: 0,
    notes: clip(i.notes, 300),
    source: clip(i.source, 20) || "controller",
    driver_id: null,
    offer_expires: null,
    eta_at: null,
    assigned_at: null,
    arrived_at: null,
    onboard_at: null,
    completed_at: null,
    cancelled_at: null,
    cancel_reason: "",
    excluded: [],
    manual: false,
    attention: false,
    track_token: store.newToken(),
    created_at: now(),
  };
  const known = store.getCustomer(phone);
  if (!known) store.saveCustomer({ phone, name: b.passenger_name, notes: "", account_id: null, saved: [] });
  return store.saveBooking(b, "created", `${b.source}; fare £${b.fare.toFixed(2)}`);
}

export function cancelBooking(ref: string, reason: string, by: string): Booking {
  const b = store.getBooking(ref);
  if (!b) throw new Refused(`There is no booking ${ref}.`);
  if (b.status === "cancelled") return b;
  if (b.status === "on_board" || b.status === "completed" || b.status === "no_show") throw new Refused("That journey has already started or finished, so it cannot be cancelled.");
  b.status = "cancelled";
  b.cancelled_at = now();
  b.cancel_reason = String(reason || "").slice(0, 200);
  b.offer_expires = null;
  return store.saveBooking(b, "cancelled", `by ${by}${b.cancel_reason ? ": " + b.cancel_reason : ""}`);
}

// ---- Offers ----------------------------------------------------------------------------------
function declineOffer(b: Booking, d: Driver, why: string) {
  if (!b.excluded.includes(d.id)) b.excluded.push(d.id);
  b.status = "booked";
  b.driver_id = null;
  b.offer_expires = null;
  b.manual = false;
  store.saveBooking(b, "offer_declined", `${d.callsign} ${why}`);
}

export function respondToOffer(d: Driver, ref: string, accept: boolean): Booking {
  const b = store.getBooking(ref);
  if (!b || b.driver_id !== d.id || b.status !== "offered") throw new Refused("That offer is no longer open.");
  if (!accept) {
    declineOffer(b, d, "said no");
    return b;
  }
  return takeJob(b, d, "accepted");
}

function takeJob(b: Booking, d: Driver, how: string): Booking {
  const t = now();
  const hour = londonHour(t);
  const current = store.bookingsForDriver(d.id).find((x) => x.ref !== b.ref && x.status === "on_board");
  let minutes: number | null = null;
  if (current) minutes = Math.max(0, ((current.onboard_at ?? t) + driveMinutes(current.pickup, current.dropoff, hour) * 60_000 - t) / 60_000) + driveMinutes(current.dropoff, b.pickup, hour);
  else if (d.lat != null && d.lng != null) minutes = driveMinutes({ lat: d.lat, lng: d.lng }, b.pickup, hour);
  b.status = "assigned";
  b.driver_id = d.id;
  b.offer_expires = null;
  b.assigned_at = t;
  b.attention = false;
  b.eta_at = minutes == null ? null : Math.max(b.prebooked ? b.due_at : 0, t + minutes * 60_000);
  return store.saveBooking(b, "assigned", `${d.callsign} ${how}`);
}

/** The controller picks the driver. Automatic dispatch then leaves the job alone. */
export function manualAssign(ref: string, driverId: number): Booking {
  const b = store.getBooking(ref);
  const d = store.getDriver(driverId);
  if (!b || !d) throw new Refused("That booking or driver does not exist.");
  if (!["booked", "offered", "assigned"].includes(b.status)) throw new Refused("That job can no longer be moved to another driver.");
  const problems = store.driverProblems(d);
  if (problems.length) throw new Refused(`${d.callsign} cannot be given work: ${problems.join("; ")}.`);
  if (d.status === "off") throw new Refused(`${d.callsign} is off shift.`);
  b.manual = true;
  return takeJob(b, d, "assigned by the controller");
}

export function unassign(ref: string): Booking {
  const b = store.getBooking(ref);
  if (!b || !["offered", "assigned"].includes(b.status)) throw new Refused("That job is not with a driver, or the driver has already arrived.");
  b.status = "booked";
  b.driver_id = null;
  b.offer_expires = null;
  b.eta_at = null;
  b.manual = false;
  return store.saveBooking(b, "unassigned", "by the controller");
}

// ---- The job, step by step ---------------------------------------------------------------------
export type JobAction = "arrived" | "on_board" | "complete" | "no_show";

export function jobAction(d: Driver, ref: string, action: JobAction): Booking {
  const b = store.getBooking(ref);
  if (!b || b.driver_id !== d.id) throw new Refused("That is not your job.");
  const t = now();
  if (action === "arrived") {
    if (b.status !== "assigned") throw new Refused("You can only arrive at a job you have accepted.");
    if (store.bookingsForDriver(d.id).some((x) => x.ref !== ref && (x.status === "arrived" || x.status === "on_board"))) throw new Refused("Finish your current job first.");
    b.status = "arrived";
    b.arrived_at = t;
    return store.saveBooking(b, "arrived", d.callsign);
  }
  if (action === "on_board") {
    if (b.status !== "arrived") throw new Refused("Mark that you have arrived first.");
    b.status = "on_board";
    b.onboard_at = t;
    b.waiting_charge = waitingCharge(store.getTariff(), (t - Math.max(b.arrived_at ?? t, b.due_at)) / 60_000);
    return store.saveBooking(b, "on_board", b.waiting_charge ? `waiting charge £${b.waiting_charge.toFixed(2)}` : "");
  }
  if (action === "no_show") {
    if (b.status !== "arrived") throw new Refused("Mark that you have arrived first.");
    if (t - Math.max(b.arrived_at ?? t, b.due_at) < 5 * 60_000) throw new Refused("Wait at least 5 minutes after the booked time before marking a no-show.");
    b.status = "no_show";
    b.cancelled_at = t;
    store.saveBooking(b, "no_show", d.callsign);
  } else {
    if (b.status !== "on_board") throw new Refused("The passenger is not on board yet.");
    b.status = "completed";
    b.completed_at = t;
    store.saveBooking(b, "completed", `£${(b.fare + b.waiting_charge).toFixed(2)}`);
  }
  d.idle_since = t;
  store.saveDriver(d);
  return b;
}

// ---- The dispatcher ----------------------------------------------------------------------------
let lastDispatch = 0;

/** Offers waiting jobs to drivers using the firm's dispatch rule. Returns how many offers went out. */
export function dispatch(): number {
  const { cars, byId } = carsForDispatch();
  if (!cars.length) return 0;
  const ctx = ctxNow();
  const waiting = store.activeBookings().filter((b) => b.status === "booked" && !b.manual);
  const jobs: DJob[] = waiting.map((b) => ({ id: b.ref, pickup: b.pickup, due: b.due_at / 1000, prebooked: b.prebooked, vehicle: b.vehicle_type, excluded: new Set(b.excluded.map(String)) }));
  const released = jobs.filter((j) => isReleased(j, cars, ctx, config.rule));
  let offers = 0;
  for (const a of assign(released, cars, ctx, config.rule)) {
    const b = waiting.find((x) => x.ref === a.jobId)!;
    const d = byId.get(a.carId)!;
    b.status = "offered";
    b.driver_id = d.id;
    b.offer_expires = now() + config.offerSeconds * 1000;
    store.saveBooking(b, "offered", `${d.callsign}, about ${Math.ceil(a.etaMinutes)} min away`);
    offers++;
    if (d.auto_accept) takeJob(b, d, "accepted automatically");
  }
  return offers;
}

/** Housekeeping, run every few seconds: lapsed offers, drivers who may no longer work, jobs nobody has taken, then dispatch. */
export function tick(): void {
  const t = now();
  const active = store.activeBookings();
  for (const b of active) {
    if (b.status === "offered" && b.offer_expires && b.offer_expires <= t) {
      const d = store.getDriver(b.driver_id!);
      if (d) {
        declineOffer(b, d, "did not answer");
        d.idle_since = t; // back of the queue
        store.saveDriver(d);
      }
    }
    if (b.status === "booked") {
      const late = b.prebooked ? b.due_at - t < 5 * 60_000 : t - b.created_at > 8 * 60_000;
      if (late !== b.attention) (b.attention = late), store.saveBooking(b, late ? "needs_attention" : undefined);
    }
  }
  for (const d of store.listDrivers()) {
    if (d.status !== "off" && store.driverProblems(d).length && !store.bookingsForDriver(d.id).length) (d.status = "off"), store.saveDriver(d);
  }
  if (t - lastDispatch >= config.rule.batchSeconds * 1000) {
    lastDispatch = t;
    dispatch();
  }
}
export const resetDispatchTimer = () => void (lastDispatch = 0);

// ---- What the screens show -----------------------------------------------------------------------
export function etaFor(b: Booking): number | null {
  return b.eta_at && (b.status === "assigned" || b.status === "offered") ? Math.max(1, Math.ceil((b.eta_at - now()) / 60_000)) : null;
}

/** The dispatch rule, said the way a controller would say it. */
export function ruleInWords(): string {
  const r = config.rule;
  const base = { nearest: "nearest car", zone_queue: "longest-waiting driver in the zone", plot_queue: "longest-waiting driver nearby", eta_loaded: "nearest car, with a head start for drivers who have waited", batch: `best match across all cars, every ${r.batchSeconds} seconds` }[r.kind];
  return base + (r.chainMinutes > 0 ? ", including cars about to drop off" : "");
}

export function board() {
  const t = now();
  const drivers = store.listDrivers().map((d) => {
    const jobs = store.bookingsForDriver(d.id);
    const v = store.getVehicle(d.vehicle_id);
    return {
      id: d.id,
      callsign: d.callsign,
      name: d.name,
      state: driverState(d, jobs),
      vehicle: v ? `${v.colour} ${v.make_model}`.trim() : "",
      reg: v?.reg ?? "",
      type: v?.type ?? null,
      lat: d.lat,
      lng: d.lng,
      position_age_s: d.pos_at ? Math.round((t - d.pos_at) / 1000) : null,
      waiting_min: d.status === "available" && !jobs.length ? Math.floor((t - d.idle_since) / 60_000) : null,
      jobs: jobs.map((b) => b.ref),
      problems: store.driverProblems(d, v),
    };
  });
  const dayStart = Date.parse(`${store.today(t)}T00:00:00Z`) - 3_600_000; // generous: covers summer time
  const todays = store.bookingsBetween(dayStart, dayStart + 26 * 3_600_000).filter((b) => store.today(b.due_at) === store.today(t));
  const done = todays.filter((b) => b.status === "completed");
  const waits = done.filter((b) => !b.prebooked && b.arrived_at).map((b) => (b.arrived_at! - b.created_at) / 60_000);
  return {
    now: t,
    operator: config.operatorName,
    rule: ruleInWords(),
    busy_multiplier: store.getTariff().busy_multiplier,
    bookings: store.activeBookings().map((b) => ({ ...b, eta_minutes: etaFor(b), track_token: undefined })),
    recent: store.recentFinished(25).map((b) => ({ ...b, track_token: undefined })),
    drivers,
    today: {
      booked: todays.length,
      completed: done.length,
      cancelled: todays.filter((b) => b.status === "cancelled" || b.status === "no_show").length,
      revenue: Math.round(done.reduce((s, b) => s + b.fare + b.waiting_charge, 0) * 100) / 100,
      average_wait_min: waits.length ? Math.round((waits.reduce((s, w) => s + w, 0) / waits.length) * 10) / 10 : null,
      waiting_now: store.activeBookings().filter((b) => b.status === "booked" && !b.prebooked).length,
    },
  };
}

// ---- Money ---------------------------------------------------------------------------------------
const realDate = (d: string) => /^\d{4}-\d{2}-\d{2}$/.test(d) && new Date(`${d}T00:00:00Z`).toISOString().slice(0, 10) === d;
/** Refuses dates that are not real days, or are the wrong way round. */
export function checkDates(from: string, to: string): void {
  let ok = false;
  try {
    ok = realDate(from) && realDate(to) && from <= to;
  } catch {
    ok = false; // not a date at all
  }
  if (!ok) throw new Refused("Give the dates as YYYY-MM-DD, with the start on or before the end.");
}
const dayRange = (from: string, to: string) => {
  checkDates(from, to);
  const all = store.bookingsBetween(Date.parse(`${from}T00:00:00Z`) - 3_600_000, Date.parse(`${to}T00:00:00Z`) + 25 * 3_600_000);
  return all.filter((b) => store.today(b.due_at) >= from && store.today(b.due_at) <= to);
};
const pounds = (n: number) => Math.round(n * 100) / 100;

/** What each driver earned and owes for the period. Cash and card jobs are paid to the driver; account jobs are paid to the firm. */
export function statements(from: string, to: string) {
  const done = dayRange(from, to).filter((b) => b.status === "completed" && b.driver_id);
  return store
    .listDrivers()
    .map((d) => {
      const mine = done.filter((b) => b.driver_id === d.id);
      const total = mine.reduce((s, b) => s + b.fare + b.waiting_charge, 0);
      const account = mine.filter((b) => b.payment === "account").reduce((s, b) => s + b.fare + b.waiting_charge, 0);
      const commission = (total * d.commission_percent) / 100;
      return { driver_id: d.id, callsign: d.callsign, name: d.name, jobs: mine.length, fares: pounds(total), paid_to_driver: pounds(total - account), account_work: pounds(account), commission_percent: d.commission_percent, commission: pounds(commission), firm_owes_driver: pounds(account - commission) };
    })
    .filter((s) => s.jobs > 0);
}

/** Bills an account for its completed journeys in the period that have not been billed before. */
export function createInvoice(accountId: number, from: string, to: string) {
  const account = store.getAccount(accountId);
  if (!account) throw new Refused("There is no such account.");
  const jobs = dayRange(from, to).filter((b) => b.status === "completed" && b.payment === "account" && b.account_id === accountId && !b.invoice_id);
  if (!jobs.length) throw new Refused("There are no unbilled account journeys in that period.");
  const lines = jobs.map((b) => ({ ref: b.ref, date: store.today(b.due_at), passenger: b.passenger_name, journey: `${b.pickup.label} to ${b.dropoff.label}`, amount: pounds(b.fare + b.waiting_charge) }));
  const inv = store.saveInvoice({ account_id: accountId, account_name: account.name, from, to, lines, total: pounds(lines.reduce((s, l) => s + l.amount, 0)), created_at: now() });
  for (const b of jobs) (b.invoice_id = inv.id), store.saveBooking(b, "invoiced", `invoice ${inv.id}`);
  return inv;
}

export function report(from: string, to: string) {
  const all = dayRange(from, to);
  const done = all.filter((b) => b.status === "completed");
  const bySource: Record<string, number> = {};
  for (const b of all) bySource[b.source] = (bySource[b.source] ?? 0) + 1;
  const waits = done.filter((b) => !b.prebooked && b.arrived_at).map((b) => (b.arrived_at! - b.created_at) / 60_000).sort((a, b) => a - b);
  const pre = all.filter((b) => b.prebooked && b.arrived_at);
  return {
    from,
    to,
    bookings: all.length,
    completed: done.length,
    cancelled: all.filter((b) => b.status === "cancelled").length,
    no_shows: all.filter((b) => b.status === "no_show").length,
    revenue: pounds(done.reduce((s, b) => s + b.fare + b.waiting_charge, 0)),
    average_fare: done.length ? pounds(done.reduce((s, b) => s + b.fare + b.waiting_charge, 0) / done.length) : 0,
    average_wait_min: waits.length ? Math.round((waits.reduce((s, w) => s + w, 0) / waits.length) * 10) / 10 : null,
    slow_wait_min: waits.length ? Math.round(waits[Math.min(waits.length - 1, Math.floor(waits.length * 0.9))] * 10) / 10 : null,
    prebooked_on_time_pct: pre.length ? Math.round((100 * pre.filter((b) => b.arrived_at! - b.due_at <= 180_000).length) / pre.length) : null,
    by_source: bySource,
    by_hour: Array.from({ length: 24 }, (_, h) => all.filter((b) => londonHour(b.due_at) === h).length),
  };
}

export { etaMinutes };

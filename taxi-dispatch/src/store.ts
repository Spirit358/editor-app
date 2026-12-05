// Everything the system remembers: bookings, drivers, vehicles, customers, accounts, invoices, settings.
// Kept in one SQLite file in DATA_DIR. Each record is stored whole, with a few columns copied out for searching.

import { mkdirSync } from "node:fs";
import { createHash, randomBytes, scryptSync, timingSafeEqual } from "node:crypto";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { now } from "./clock.js";
import { config } from "./config.js";
import type { VehicleType } from "./geo.js";
import { DEFAULT_TARIFF, type FareQuote, type Tariff } from "./pricing.js";

mkdirSync(resolve(config.dataDir), { recursive: true });
export const db = new DatabaseSync(join(resolve(config.dataDir), "dispatch.db"));
db.exec(`
  PRAGMA journal_mode = WAL;
  CREATE TABLE IF NOT EXISTS bookings (ref TEXT PRIMARY KEY, status TEXT, phone TEXT, driver_id INTEGER, due_at INTEGER, created_at INTEGER, account_id INTEGER, data TEXT);
  CREATE INDEX IF NOT EXISTS bookings_status ON bookings(status);
  CREATE INDEX IF NOT EXISTS bookings_phone ON bookings(phone);
  CREATE INDEX IF NOT EXISTS bookings_due ON bookings(due_at);
  CREATE TABLE IF NOT EXISTS drivers (id INTEGER PRIMARY KEY AUTOINCREMENT, callsign TEXT UNIQUE, data TEXT);
  CREATE TABLE IF NOT EXISTS vehicles (id INTEGER PRIMARY KEY AUTOINCREMENT, reg TEXT UNIQUE, data TEXT);
  CREATE TABLE IF NOT EXISTS accounts (id INTEGER PRIMARY KEY AUTOINCREMENT, data TEXT);
  CREATE TABLE IF NOT EXISTS customers (phone TEXT PRIMARY KEY, data TEXT);
  CREATE TABLE IF NOT EXISTS invoices (id INTEGER PRIMARY KEY AUTOINCREMENT, account_id INTEGER, data TEXT);
  CREATE TABLE IF NOT EXISTS events (id INTEGER PRIMARY KEY AUTOINCREMENT, ref TEXT, at INTEGER, kind TEXT, detail TEXT);
  CREATE INDEX IF NOT EXISTS events_ref ON events(ref);
  CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT);
`);

// ---- Shapes ------------------------------------------------------------------------------
export interface Address {
  label: string;
  lat: number;
  lng: number;
  postcode?: string | null;
  house?: string | null;
}
export type Status = "booked" | "offered" | "assigned" | "arrived" | "on_board" | "completed" | "cancelled" | "no_show";
export const ACTIVE: Status[] = ["booked", "offered", "assigned", "arrived", "on_board"];
export type Payment = "cash" | "card_in_car" | "account";

export interface Booking {
  ref: string;
  status: Status;
  phone: string;
  passenger_name: string;
  pickup: Address;
  dropoff: Address;
  /** When the car is wanted. For "as soon as possible", when the booking was made. */
  due_at: number;
  prebooked: boolean;
  vehicle_type: VehicleType;
  passengers: number;
  payment: Payment;
  account_id: number | null;
  fare: number;
  fare_lines: FareQuote["lines"];
  miles: number;
  waiting_charge: number;
  notes: string;
  /** Where it came from: controller, web, ai-phone, demo. */
  source: string;
  driver_id: number | null;
  /** While status is "offered": when the offer runs out. */
  offer_expires: number | null;
  /** When the car is expected at the pickup. */
  eta_at: number | null;
  assigned_at: number | null;
  arrived_at: number | null;
  onboard_at: number | null;
  completed_at: number | null;
  cancelled_at: number | null;
  cancel_reason: string;
  /** Drivers who turned it down or let the offer run out. */
  excluded: number[];
  /** The controller chose the driver by hand, so automatic dispatch leaves it alone. */
  manual: boolean;
  /** Needs a person to look at it: nobody has taken it and time is running out. */
  attention: boolean;
  /** The invoice this journey was billed on, once it has been. */
  invoice_id?: number;
  /** Lets the passenger follow this booking without logging in. */
  track_token: string;
  created_at: number;
}

export interface Doc {
  kind: string;
  expires: string; // YYYY-MM-DD
}
export interface Driver {
  id: number;
  callsign: string;
  name: string;
  phone: string;
  pin_hash: string;
  token_hash: string;
  vehicle_id: number | null;
  /** Allowed to work at all. The office switches this off to suspend a driver. */
  active: boolean;
  commission_percent: number;
  status: "off" | "available" | "break";
  lat: number | null;
  lng: number | null;
  pos_at: number | null;
  /** When the driver last became free: their place in the queue. */
  idle_since: number;
  auto_accept: boolean;
  /** A pretend driver for demonstrations. */
  demo: boolean;
  documents: Doc[];
}
export interface Vehicle {
  id: number;
  reg: string;
  make_model: string;
  colour: string;
  type: VehicleType;
  seats: number;
  documents: Doc[];
}
export interface Account {
  id: number;
  name: string;
  contact_email: string;
  discount_percent: number;
  active: boolean;
}
export interface Customer {
  phone: string;
  name: string;
  notes: string;
  account_id: number | null;
  saved: { label: string; address: Address }[];
}
export interface Invoice {
  id: number;
  account_id: number;
  account_name: string;
  from: string;
  to: string;
  lines: { ref: string; date: string; passenger: string; journey: string; amount: number }[];
  total: number;
  created_at: number;
}

const parse = <T,>(row: any): T | null => (row ? (JSON.parse(row.data) as T) : null);
const all = <T,>(rows: any[]): T[] => rows.map((r) => JSON.parse(r.data) as T);

// ---- Bookings ----------------------------------------------------------------------------
export function nextRef(): string {
  const n = Number(getSetting("next_ref") ?? "1001");
  setSetting("next_ref", String(n + 1));
  return `${config.refPrefix}-${n}`;
}

export function saveBooking(b: Booking, event?: string, detail = ""): Booking {
  db.prepare("INSERT INTO bookings (ref, status, phone, driver_id, due_at, created_at, account_id, data) VALUES (?,?,?,?,?,?,?,?) ON CONFLICT(ref) DO UPDATE SET status=excluded.status, phone=excluded.phone, driver_id=excluded.driver_id, due_at=excluded.due_at, account_id=excluded.account_id, data=excluded.data").run(
    b.ref,
    b.status,
    b.phone,
    b.driver_id,
    b.due_at,
    b.created_at,
    b.account_id,
    JSON.stringify(b),
  );
  if (event) db.prepare("INSERT INTO events (ref, at, kind, detail) VALUES (?,?,?,?)").run(b.ref, now(), event, detail);
  return b;
}
export const getBooking = (ref: string) => parse<Booking>(db.prepare("SELECT data FROM bookings WHERE ref = ?").get(String(ref).toUpperCase()));
export const activeBookings = () => all<Booking>(db.prepare(`SELECT data FROM bookings WHERE status IN (${ACTIVE.map(() => "?").join(",")}) ORDER BY due_at`).all(...ACTIVE));
export const bookingsForPhone = (phone: string, activeOnly: boolean) =>
  all<Booking>(db.prepare("SELECT data FROM bookings WHERE phone = ? ORDER BY due_at DESC LIMIT 50").all(phone)).filter((b) => !activeOnly || ACTIVE.includes(b.status));
export const bookingsForDriver = (driverId: number) => all<Booking>(db.prepare(`SELECT data FROM bookings WHERE driver_id = ? AND status IN ('offered','assigned','arrived','on_board') ORDER BY json_extract(data, '$.assigned_at')`).all(driverId));
export const recentFinished = (limit = 40) => all<Booking>(db.prepare("SELECT data FROM bookings WHERE status IN ('completed','cancelled','no_show') ORDER BY COALESCE(json_extract(data, '$.completed_at'), json_extract(data, '$.cancelled_at'), created_at) DESC LIMIT ?").all(limit));
export const bookingsBetween = (from: number, to: number) => all<Booking>(db.prepare("SELECT data FROM bookings WHERE due_at >= ? AND due_at < ? ORDER BY due_at").all(from, to));
export const eventsFor = (ref: string) => db.prepare("SELECT at, kind, detail FROM events WHERE ref = ? ORDER BY id").all(ref) as { at: number; kind: string; detail: string }[];

// ---- Drivers and vehicles ------------------------------------------------------------------
export function saveDriver(d: Omit<Driver, "id"> & { id?: number }): Driver {
  if (!d.id) {
    const r = db.prepare("INSERT INTO drivers (callsign, data) VALUES (?, '{}')").run(d.callsign);
    d.id = Number(r.lastInsertRowid);
  }
  db.prepare("UPDATE drivers SET callsign = ?, data = ? WHERE id = ?").run(d.callsign, JSON.stringify(d), d.id);
  return d as Driver;
}
export const getDriver = (id: number) => parse<Driver>(db.prepare("SELECT data FROM drivers WHERE id = ?").get(id));
export const driverByCallsign = (callsign: string) => parse<Driver>(db.prepare("SELECT data FROM drivers WHERE callsign = ?").get(String(callsign).trim().toUpperCase()));
export const listDrivers = () => all<Driver>(db.prepare("SELECT data FROM drivers ORDER BY callsign").all());
export const driverByToken = (token: string) => (token ? parse<Driver>(db.prepare("SELECT data FROM drivers WHERE json_extract(data, '$.token_hash') = ?").get(sha(token))) : null);

export function saveVehicle(v: Omit<Vehicle, "id"> & { id?: number }): Vehicle {
  if (!v.id) {
    const r = db.prepare("INSERT INTO vehicles (reg, data) VALUES (?, '{}')").run(v.reg);
    v.id = Number(r.lastInsertRowid);
  }
  db.prepare("UPDATE vehicles SET reg = ?, data = ? WHERE id = ?").run(v.reg, JSON.stringify(v), v.id);
  return v as Vehicle;
}
export const getVehicle = (id: number | null) => (id ? parse<Vehicle>(db.prepare("SELECT data FROM vehicles WHERE id = ?").get(id)) : null);
export const listVehicles = () => all<Vehicle>(db.prepare("SELECT data FROM vehicles ORDER BY reg").all());

/** Today's date in Leeds, YYYY-MM-DD. */
export const today = (ms = now()) => new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/London" }).format(new Date(ms));

/** Why this driver may not work today. An empty list means they may. */
export function driverProblems(d: Driver, v: Vehicle | null = getVehicle(d.vehicle_id), date = today()): string[] {
  const out: string[] = [];
  if (!d.active) out.push("Suspended by the office");
  if (!v) out.push("No vehicle assigned");
  for (const doc of d.documents) if (doc.expires < date) out.push(`Driver's ${doc.kind} expired on ${doc.expires}`);
  for (const doc of v?.documents ?? []) if (doc.expires < date) out.push(`Vehicle's ${doc.kind} expired on ${doc.expires}`);
  return out;
}

// ---- Customers, accounts, invoices -----------------------------------------------------------
export const getCustomer = (phone: string) => parse<Customer>(db.prepare("SELECT data FROM customers WHERE phone = ?").get(phone));
export function saveCustomer(c: Customer): Customer {
  db.prepare("INSERT INTO customers (phone, data) VALUES (?, ?) ON CONFLICT(phone) DO UPDATE SET data = excluded.data").run(c.phone, JSON.stringify(c));
  return c;
}
export function saveAccount(a: Omit<Account, "id"> & { id?: number }): Account {
  if (!a.id) a.id = Number(db.prepare("INSERT INTO accounts (data) VALUES ('{}')").run().lastInsertRowid);
  db.prepare("UPDATE accounts SET data = ? WHERE id = ?").run(JSON.stringify(a), a.id);
  return a as Account;
}
export const getAccount = (id: number | null) => (id ? parse<Account>(db.prepare("SELECT data FROM accounts WHERE id = ?").get(id)) : null);
export const listAccounts = () => all<Account>(db.prepare("SELECT data FROM accounts ORDER BY id").all());
export function saveInvoice(i: Omit<Invoice, "id">): Invoice {
  const id = Number(db.prepare("INSERT INTO invoices (account_id, data) VALUES (?, '{}')").run(i.account_id).lastInsertRowid);
  const inv = { ...i, id };
  db.prepare("UPDATE invoices SET data = ? WHERE id = ?").run(JSON.stringify(inv), id);
  return inv;
}
export const listInvoices = () => all<Invoice>(db.prepare("SELECT data FROM invoices ORDER BY id DESC LIMIT 100").all());

// ---- Settings --------------------------------------------------------------------------------
export const getSetting = (key: string) => (db.prepare("SELECT value FROM settings WHERE key = ?").get(key) as { value: string } | undefined)?.value;
export const setSetting = (key: string, value: string) => void db.prepare("INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(key, value);
export const getTariff = (): Tariff => ({ ...DEFAULT_TARIFF, ...JSON.parse(getSetting("tariff") ?? "{}") });
export const setTariff = (t: Tariff) => setSetting("tariff", JSON.stringify(t));

// ---- Secrets ---------------------------------------------------------------------------------
export const sha = (s: string) => createHash("sha256").update(s).digest("hex");
export const newToken = () => randomBytes(24).toString("base64url");
export function hashPin(pin: string): string {
  const salt = randomBytes(12).toString("hex");
  return `${salt}:${scryptSync(pin, salt, 32).toString("hex")}`;
}
export function checkPin(pin: string, stored: string): boolean {
  const [salt, hash] = String(stored).split(":");
  if (!salt || !hash) return false;
  const got = scryptSync(String(pin), salt, 32);
  const want = Buffer.from(hash, "hex");
  return got.length === want.length && timingSafeEqual(got, want);
}
export const sameSecret = (a: string, b: string) => {
  const x = Buffer.from(sha(a));
  const y = Buffer.from(sha(b));
  return timingSafeEqual(x, y);
};

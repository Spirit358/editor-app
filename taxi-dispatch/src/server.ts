// The web server. Four sets of doors, each with its own key:
//   /api/...         controller and office screens (the admin password)
//   /driver-api/...  the driver app (each driver's call sign and PIN)
//   /public/...      the passenger booking page (no login; a booking is followed with its own secret link)
//   /partner/...     other systems, such as the AI phone line (PARTNER_API_KEY). See docs/PARTNER-API.md.

import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { readFile } from "node:fs/promises";
import { extname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { now } from "./clock.js";
import { config, startupWarnings } from "./config.js";
import * as engine from "./engine.js";
import { Refused } from "./engine.js";
import { ZONES, type VehicleType } from "./geo.js";
import { normalisePhone } from "./phone.js";
import { findAddress } from "./places.js";
import { tariffProblems } from "./pricing.js";
import { seedDemoData } from "./seed.js";
import * as store from "./store.js";
import type { Booking, Driver } from "./store.js";

class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}
interface Req {
  req: IncomingMessage;
  res: ServerResponse;
  url: URL;
  params: string[];
  body: any;
  ip: string;
  driver?: Driver;
}
type Door = "staff" | "driver" | "public" | "partner" | "open";
const routes: { method: string; raw: string; path: RegExp; door: Door; run: (r: Req) => unknown }[] = [];
const on = (method: string, path: string, door: Door, run: (r: Req) => unknown) => routes.push({ method, raw: path, path: new RegExp("^" + path.replace(/:\w+/g, "([^/]+)") + "$"), door, run });

// ---- Keys ------------------------------------------------------------------------------------
const sessions = new Map<string, number>(); // staff session (hashed) -> expiry
const SESSION_MS = 12 * 3_600_000;
const attempts = new Map<string, number[]>();
const recentTries = (key: string, minutes: number) => (attempts.get(key) ?? []).filter((x) => now() - x < minutes * 60_000);
/** Counts this request, and says whether the key has now had more than `max` in `minutes`. For the passenger page. */
function limited(key: string, max: number, minutes: number): boolean {
  const recent = recentTries(key, minutes);
  recent.push(now());
  attempts.set(key, recent);
  return recent.length > max;
}
/** For logins: only wrong guesses count, so people logging in correctly are never locked out by each other. */
const lockedOut = (key: string, max: number, minutes: number) => recentTries(key, minutes).length >= max;
const wrongGuess = (key: string) => void attempts.set(key, [...recentTries(key, 60), now()]);
/** Drops login sessions that have run out and attempt counts older than an hour, so neither list grows for ever. */
function forgetOld(): void {
  const t = now();
  for (const [k, exp] of sessions) if (exp <= t) sessions.delete(k);
  for (const [k, times] of attempts) if (!times.some((x) => t - x < 3_600_000)) attempts.delete(k);
}
const cookie = (req: IncomingMessage, name: string) => (req.headers.cookie ?? "").split(/;\s*/).find((c) => c.startsWith(name + "="))?.slice(name.length + 1) ?? "";
const bearer = (req: IncomingMessage) => /^Bearer (.+)$/.exec(req.headers.authorization ?? "")?.[1] ?? "";
const LOOPBACK = new Set(["127.0.0.1", "::1", "::ffff:127.0.0.1"]);
/** Who is asking. Behind a reverse proxy (TRUST_PROXY=true) the real address is the one the proxy passes on. */
function clientIp(req: IncomingMessage): string {
  const direct = req.socket.remoteAddress ?? "";
  if (!config.trustProxy) return direct;
  const forwarded = String(req.headers["x-forwarded-for"] ?? "").split(",").map((x) => x.trim()).filter(Boolean);
  return forwarded.at(-1) ?? direct;
}
function staffOk(req: IncomingMessage): boolean {
  // With no password set, the staff screens only open on the machine the system runs on.
  if (!config.adminPassword) return !config.trustProxy && LOOPBACK.has(req.socket.remoteAddress ?? "");
  const exp = sessions.get(store.sha(cookie(req, "sid")));
  return !!exp && exp > now();
}
/** Screens send changes from their own pages only. This turns away a form on another website using a logged-in controller's cookie. */
function sameSite(req: IncomingMessage): boolean {
  const origin = req.headers.origin;
  if (!origin) return req.headers["sec-fetch-site"] === undefined || req.headers["sec-fetch-site"] === "same-origin" || req.headers["sec-fetch-site"] === "none";
  try {
    return new URL(origin).host === req.headers.host;
  } catch {
    return false;
  }
}

// ---- What goes out -----------------------------------------------------------------------------
const publicDriver = (d: Driver) => ({ ...d, pin_hash: undefined, token_hash: undefined, problems: store.driverProblems(d), state: engine.driverState(d) });
const driverCard = (b: Booking) => {
  const d = b.driver_id && ["assigned", "arrived", "on_board"].includes(b.status) ? store.getDriver(b.driver_id) : null;
  const v = d ? store.getVehicle(d.vehicle_id) : null;
  return d ? { name: d.name.replace(/ \(demo\)$/, ""), car: v ? `${v.colour} ${v.make_model}` : "", reg: v?.reg ?? "" } : undefined;
};
const WIRE_STATUS: Record<Booking["status"], string> = { booked: "booked", offered: "booked", assigned: "driver_assigned", arrived: "driver_assigned", on_board: "driver_assigned", completed: "completed", cancelled: "cancelled", no_show: "cancelled" };
/** A booking as other systems see it (docs/PARTNER-API.md). */
const wire = (b: Booking) => ({
  ref: b.ref,
  status: WIRE_STATUS[b.status],
  phone: b.phone,
  passenger_name: b.passenger_name,
  pickup: b.pickup,
  dropoff: b.dropoff,
  pickup_at: b.prebooked ? new Date(b.due_at).toISOString() : null,
  vehicle_type: b.vehicle_type,
  passengers: b.passengers,
  payment: b.payment,
  notes: b.notes || null,
  fare_gbp: b.fare,
  eta_minutes: engine.etaFor(b),
  driver: driverCard(b),
  created_at: new Date(b.created_at).toISOString(),
});
/** What a passenger may see of their own booking. */
const tracked = (b: Booking) => ({ ref: b.ref, status: b.status, pickup: b.pickup.label, dropoff: b.dropoff.label, pickup_at: b.prebooked ? b.due_at : null, fare: b.fare, waiting_charge: b.waiting_charge, payment: b.payment, eta_minutes: engine.etaFor(b), driver: driverCard(b), can_cancel: ["booked", "offered", "assigned", "arrived"].includes(b.status) });

const when = (v: unknown): number | null => {
  if (v == null || v === "") return null;
  const t = typeof v === "number" ? v : Date.parse(String(v));
  if (!Number.isFinite(t)) throw new Refused("The pickup time could not be read.");
  return t;
};
const journey = (body: any) => ({ pickup: body?.pickup, dropoff: body?.dropoff, pickup_at: when(body?.pickup_at), vehicle_type: (body?.vehicle_type ?? "saloon") as VehicleType, account_id: body?.account_id ? Number(body.account_id) : null });
const newBooking = (body: any, source: string) => ({ ...journey(body), phone: body?.phone, passenger_name: body?.passenger_name, passengers: body?.passengers ?? 1, payment: body?.payment ?? "cash", notes: body?.notes, source });
const found = <T,>(x: T | null | undefined, what = "That record"): T => {
  if (!x) throw new HttpError(404, `${what} was not found.`);
  return x;
};

// ---- Staff: login ------------------------------------------------------------------------------
on("POST", "/api/login", "open", ({ body, res, ip }) => {
  if (lockedOut(`login:${ip}`, 8, 15)) throw new HttpError(429, "Too many wrong passwords. Wait 15 minutes and try again.");
  if (!config.adminPassword) throw new HttpError(401, "No staff password has been set on this system yet. Whoever runs it needs to set ADMIN_PASSWORD.");
  if (!store.sameSecret(String(body?.password ?? ""), config.adminPassword)) {
    wrongGuess(`login:${ip}`);
    throw new HttpError(401, "Wrong password.");
  }
  const token = store.newToken();
  sessions.set(store.sha(token), now() + SESSION_MS);
  res.setHeader("set-cookie", `sid=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${SESSION_MS / 1000}${config.publicUrl.startsWith("https") ? "; Secure" : ""}`);
  return { ok: true };
});
on("POST", "/api/logout", "open", ({ req, res }) => {
  sessions.delete(store.sha(cookie(req, "sid")));
  res.setHeader("set-cookie", "sid=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0");
  return { ok: true };
});

// ---- Staff: the controller's screen --------------------------------------------------------------
on("GET", "/api/board", "staff", () => ({ ...engine.board(), zones: ZONES.map((z) => ({ id: z.id, name: z.name, lat: z.lat, lng: z.lng })), accounts: store.listAccounts().filter((a) => a.active) }));
on("GET", "/api/places", "staff", async ({ url }) => ({ places: await findAddress(url.searchParams.get("q") ?? "") }));
on("GET", "/api/customers/:phone", "staff", ({ params }) => found(store.getCustomer(normalisePhone(params[0])), "That customer"));
on("POST", "/api/quote", "staff", ({ body }) => engine.quoteJourney(journey(body)));
on("POST", "/api/bookings", "staff", ({ body }) => engine.createBooking(newBooking(body, "controller")));
on("GET", "/api/bookings/:ref", "staff", ({ params }) => {
  const b = found(store.getBooking(params[0]), "That booking");
  return { booking: { ...b, eta_minutes: engine.etaFor(b), track_token: undefined }, events: store.eventsFor(b.ref) };
});
on("POST", "/api/bookings/:ref/cancel", "staff", ({ params, body }) => engine.cancelBooking(params[0], body?.reason ?? "", "the controller"));
on("POST", "/api/bookings/:ref/assign", "staff", ({ params, body }) => engine.manualAssign(params[0], Number(body?.driver_id)));
on("POST", "/api/bookings/:ref/unassign", "staff", ({ params }) => engine.unassign(params[0]));
on("POST", "/api/busy", "staff", ({ body }) => {
  const t = store.getTariff();
  const m = Number(body?.multiplier);
  if (!(m >= 1 && m <= t.busy_cap)) throw new Refused(`The busy uplift must be between 1 and ${t.busy_cap}.`);
  store.setTariff({ ...t, busy_multiplier: m });
  return { busy_multiplier: m };
});

// ---- Staff: the office -----------------------------------------------------------------------------
on("GET", "/api/tariff", "staff", () => store.getTariff());
on("PUT", "/api/tariff", "staff", ({ body }) => {
  const problems = tariffProblems(body);
  if (problems.length) throw new Refused(problems.join(". ") + ".");
  store.setTariff(body);
  return store.getTariff();
});
const docs = (v: unknown) => (Array.isArray(v) ? v : []).filter((d) => d && typeof d.kind === "string" && /^\d{4}-\d{2}-\d{2}$/.test(d.expires)).map((d) => ({ kind: String(d.kind).slice(0, 40), expires: d.expires }));
const text = (v: unknown, n = 80) => String(v ?? "").trim().slice(0, n);
/** A phone number typed by the office: empty is allowed, but something that is not a UK number is a mistake. */
const officePhone = (v: unknown): string => {
  if (!text(v)) return "";
  const phone = normalisePhone(v);
  if (!phone) throw new Refused("That does not look like a UK phone number.");
  return phone;
};

on("GET", "/api/drivers", "staff", () => ({ drivers: store.listDrivers().map(publicDriver), vehicles: store.listVehicles() }));
on("POST", "/api/drivers", "staff", ({ body }) => {
  const callsign = text(body?.callsign, 8).toUpperCase();
  if (!/^[A-Z0-9]{1,8}$/.test(callsign)) throw new Refused("A call sign is 1 to 8 letters or numbers.");
  if (store.driverByCallsign(callsign)) throw new Refused(`Call sign ${callsign} is already in use.`);
  if (!/^\d{4,8}$/.test(String(body?.pin ?? ""))) throw new Refused("The PIN must be 4 to 8 digits.");
  if (!text(body?.name)) throw new Refused("The driver needs a name.");
  const commission = Number(body?.commission_percent ?? config.commissionPercent);
  if (!(commission >= 0 && commission <= 50)) throw new Refused("Commission must be between 0 and 50 percent.");
  const vehicle_id = body?.vehicle_id ? found(store.getVehicle(Number(body.vehicle_id)), "That vehicle").id : null;
  return publicDriver(store.saveDriver({ callsign, name: text(body.name), phone: officePhone(body?.phone), pin_hash: store.hashPin(String(body.pin)), token_hash: "", vehicle_id, active: true, commission_percent: commission, status: "off", lat: null, lng: null, pos_at: null, idle_since: now(), auto_accept: !!body?.auto_accept, demo: false, documents: docs(body?.documents) }));
});
on("PUT", "/api/drivers/:id", "staff", ({ params, body }) => {
  const d = found(store.getDriver(Number(params[0])), "That driver");
  if (body?.name !== undefined) d.name = text(body.name) || d.name;
  if (body?.phone !== undefined) d.phone = officePhone(body.phone);
  if (body?.vehicle_id !== undefined) d.vehicle_id = body.vehicle_id ? found(store.getVehicle(Number(body.vehicle_id)), "That vehicle").id : null;
  if (body?.active !== undefined) d.active = !!body.active;
  if (body?.auto_accept !== undefined) d.auto_accept = !!body.auto_accept;
  if (body?.commission_percent !== undefined) {
    const c = Number(body.commission_percent);
    if (!(c >= 0 && c <= 50)) throw new Refused("Commission must be between 0 and 50 percent.");
    d.commission_percent = c;
  }
  if (body?.documents !== undefined) d.documents = docs(body.documents);
  if (body?.pin) {
    if (!/^\d{4,8}$/.test(String(body.pin))) throw new Refused("The PIN must be 4 to 8 digits.");
    d.pin_hash = store.hashPin(String(body.pin));
    d.token_hash = ""; // signs the driver out everywhere
  }
  return publicDriver(store.saveDriver(d));
});
on("POST", "/api/vehicles", "staff", ({ body }) => {
  const reg = text(body?.reg, 10).toUpperCase();
  if (!reg) throw new Refused("The vehicle needs a registration.");
  if (store.listVehicles().some((v) => v.reg === reg)) throw new Refused(`${reg} is already on the system.`);
  if (!["saloon", "estate", "mpv", "wav"].includes(body?.type)) throw new Refused("The vehicle type must be saloon, estate, mpv or wav.");
  return store.saveVehicle({ reg, make_model: text(body?.make_model), colour: text(body?.colour, 20), type: body.type, seats: Math.min(8, Math.max(1, Number(body?.seats) || 4)), documents: docs(body?.documents) });
});
on("PUT", "/api/vehicles/:id", "staff", ({ params, body }) => {
  const v = found(store.getVehicle(Number(params[0])), "That vehicle");
  if (body?.make_model !== undefined) v.make_model = text(body.make_model);
  if (body?.colour !== undefined) v.colour = text(body.colour, 20);
  if (body?.type !== undefined && ["saloon", "estate", "mpv", "wav"].includes(body.type)) v.type = body.type;
  if (body?.seats !== undefined) v.seats = Math.min(8, Math.max(1, Number(body.seats) || v.seats));
  if (body?.documents !== undefined) v.documents = docs(body.documents);
  return store.saveVehicle(v);
});
on("GET", "/api/accounts", "staff", () => ({ accounts: store.listAccounts(), invoices: store.listInvoices() }));
on("POST", "/api/accounts", "staff", ({ body }) => {
  if (!text(body?.name)) throw new Refused("The account needs a name.");
  const discount = Number(body?.discount_percent ?? 0);
  if (!(discount >= 0 && discount <= 50)) throw new Refused("The discount must be between 0 and 50 percent.");
  return store.saveAccount({ name: text(body.name), contact_email: text(body?.contact_email, 120), discount_percent: discount, active: true });
});
on("PUT", "/api/accounts/:id", "staff", ({ params, body }) => {
  const a = found(store.getAccount(Number(params[0])), "That account");
  if (body?.name !== undefined) a.name = text(body.name) || a.name;
  if (body?.contact_email !== undefined) a.contact_email = text(body.contact_email, 120);
  if (body?.active !== undefined) a.active = !!body.active;
  if (body?.discount_percent !== undefined) {
    const discount = Number(body.discount_percent);
    if (!(discount >= 0 && discount <= 50)) throw new Refused("The discount must be between 0 and 50 percent.");
    a.discount_percent = discount;
  }
  return store.saveAccount(a);
});
on("POST", "/api/invoices", "staff", ({ body }) => engine.createInvoice(Number(body?.account_id), String(body?.from ?? ""), String(body?.to ?? "")));
const range = (url: URL) => {
  const [from, to] = [url.searchParams.get("from") || store.today(), url.searchParams.get("to") || store.today()];
  engine.checkDates(from, to);
  return [from, to] as const;
};
on("GET", "/api/report", "staff", ({ url }) => engine.report(...range(url)));
on("GET", "/api/statements", "staff", ({ url }) => ({ statements: engine.statements(...range(url)) }));
on("GET", "/api/bookings.csv", "staff", ({ url, res }) => {
  const [from, to] = range(url);
  // A cell that starts with = + - or @ could run as a formula when the file is opened in a spreadsheet.
  const cell = (v: unknown) => {
    const s = String(v ?? "");
    return `"${(/^[=+\-@]/.test(s) ? "'" + s : s).replace(/"/g, '""')}"`;
  };
  const head = ["ref", "status", "date", "time", "passenger", "phone", "pickup", "dropoff", "vehicle", "payment", "fare", "waiting_charge", "driver", "source"];
  const rows = store
    .bookingsBetween(Date.parse(`${from}T00:00:00Z`) - 3_600_000, Date.parse(`${to}T00:00:00Z`) + 25 * 3_600_000)
    .filter((b) => store.today(b.due_at) >= from && store.today(b.due_at) <= to)
    .map((b) => [b.ref, b.status, store.today(b.due_at), new Date(b.due_at).toLocaleTimeString("en-GB", { timeZone: "Europe/London", hour: "2-digit", minute: "2-digit" }), b.passenger_name, b.phone, b.pickup.label, b.dropoff.label, b.vehicle_type, b.payment, b.fare.toFixed(2), b.waiting_charge.toFixed(2), b.driver_id ? (store.getDriver(b.driver_id)?.callsign ?? "") : "", b.source].map(cell).join(","));
  res.writeHead(200, { "content-type": "text/csv; charset=utf-8", "content-disposition": `attachment; filename="bookings-${from}-to-${to}.csv"` });
  res.end([head.join(","), ...rows].join("\n"));
});

// ---- Drivers -------------------------------------------------------------------------------------
const driverView = (d: Driver) => {
  const jobs = store.bookingsForDriver(d.id);
  const job = (b?: Booking) => b && { ref: b.ref, status: b.status, passenger_name: b.passenger_name, phone: b.phone, pickup: b.pickup, dropoff: b.dropoff, pickup_at: b.prebooked ? b.due_at : null, passengers: b.passengers, payment: b.payment, fare: b.fare, waiting_charge: b.waiting_charge, notes: b.notes, arrived_at: b.arrived_at, due_at: b.due_at };
  const offer = jobs.find((b) => b.status === "offered");
  const current = jobs.find((b) => b.status === "on_board") ?? jobs.find((b) => b.status === "arrived") ?? jobs.find((b) => b.status === "assigned");
  const day = store.today();
  const done = store.bookingsBetween(now() - 26 * 3_600_000, now() + 3_600_000).filter((b) => b.driver_id === d.id && b.status === "completed" && store.today(b.completed_at ?? 0) === day);
  const v = store.getVehicle(d.vehicle_id);
  return {
    now: now(),
    operator: config.operatorName,
    driver: { callsign: d.callsign, name: d.name, status: d.status, state: engine.driverState(d, jobs), auto_accept: d.auto_accept, vehicle: v ? `${v.colour} ${v.make_model}, ${v.reg}` : null },
    problems: store.driverProblems(d, v),
    offer: offer ? { ...job(offer)!, seconds_left: Math.max(0, Math.round(((offer.offer_expires ?? 0) - now()) / 1000)) } : null,
    job: job(current) ?? null,
    next: job(jobs.find((b) => b.status === "assigned" && b.ref !== current?.ref)) ?? null,
    today: { jobs: done.length, fares: Math.round(done.reduce((s, b) => s + b.fare + b.waiting_charge, 0) * 100) / 100 },
  };
};
on("POST", "/driver-api/login", "open", ({ body, ip }) => {
  const callsign = text(body?.callsign, 8).toUpperCase();
  if (lockedOut(`pin:${callsign}:${ip}`, 6, 15)) throw new HttpError(429, "Too many wrong PINs. Wait 15 minutes, or ask the office to reset your PIN.");
  const d = store.driverByCallsign(callsign);
  if (!d || !store.checkPin(String(body?.pin ?? ""), d.pin_hash)) {
    wrongGuess(`pin:${callsign}:${ip}`);
    throw new HttpError(401, "Wrong call sign or PIN.");
  }
  const token = store.newToken();
  d.token_hash = store.sha(token);
  store.saveDriver(d);
  return { token, ...driverView(d) };
});
on("GET", "/driver-api/state", "driver", ({ driver }) => driverView(driver!));
on("POST", "/driver-api/shift", "driver", ({ driver, body }) => {
  if (!["off", "available", "break"].includes(body?.status)) throw new Refused("Status must be off, available or break.");
  if (body.auto_accept !== undefined) driver!.auto_accept = !!body.auto_accept;
  return driverView(engine.setShift(driver!, body.status));
});
on("POST", "/driver-api/position", "driver", ({ driver, body }) => {
  engine.updatePosition(driver!, Number(body?.lat), Number(body?.lng));
  return { ok: true };
});
on("POST", "/driver-api/offer", "driver", ({ driver, body }) => {
  engine.respondToOffer(driver!, String(body?.ref ?? ""), !!body?.accept);
  return driverView(store.getDriver(driver!.id)!);
});
on("POST", "/driver-api/job", "driver", ({ driver, body }) => {
  if (!["arrived", "on_board", "complete", "no_show"].includes(body?.action)) throw new Refused("That is not a step in a job.");
  engine.jobAction(driver!, String(body?.ref ?? ""), body.action);
  return driverView(store.getDriver(driver!.id)!);
});
on("POST", "/driver-api/logout", "driver", ({ driver }) => {
  if (driver!.status !== "off") engine.setShift(driver!, "off");
  driver!.token_hash = "";
  store.saveDriver(driver!);
  return { ok: true };
});

// ---- Passengers -------------------------------------------------------------------------------------
on("GET", "/public/info", "public", () => ({ operator: config.operatorName }));
on("GET", "/public/places", "public", async ({ url, ip }) => {
  if (limited(`places:${ip}`, 120, 10)) throw new HttpError(429, "Too many searches. Try again in a few minutes.");
  return { places: await findAddress(url.searchParams.get("q") ?? "") };
});
on("POST", "/public/quote", "public", ({ body, ip }) => {
  if (limited(`quote:${ip}`, 60, 10)) throw new HttpError(429, "Too many requests. Try again in a few minutes.");
  const q = engine.quoteJourney({ ...journey(body), account_id: null });
  return { fare: q.fare, lines: q.lines, miles: q.miles, eta_minutes: q.eta_minutes, prebooked: q.prebooked, at: q.at };
});
on("POST", "/public/bookings", "public", ({ body, ip }) => {
  if (limited(`book:${ip}`, 10, 60)) throw new HttpError(429, "Too many bookings from this connection. Please ring us instead.");
  if (body?.payment === "account") throw new Refused("Account bookings are made through your account manager.");
  const b = engine.createBooking({ ...newBooking(body, "web"), account_id: null });
  return { ...tracked(b), track_token: b.track_token };
});
const trackedBooking = (params: string[], url: URL) => {
  const b = store.getBooking(params[0]);
  if (!b || !store.sameSecret(url.searchParams.get("t") ?? "", b.track_token)) throw new HttpError(404, "That booking was not found.");
  return b;
};
on("GET", "/public/track/:ref", "public", ({ params, url }) => tracked(trackedBooking(params, url)));
on("POST", "/public/track/:ref/cancel", "public", ({ params, url }) => tracked(engine.cancelBooking(trackedBooking(params, url).ref, "", "the passenger")));

// ---- Other systems (the AI phone line) -------------------------------------------------------------------
on("GET", "/partner/callers/:phone", "partner", ({ params }) => {
  const c = found(store.getCustomer(normalisePhone(params[0])), "That caller");
  return { name: c.name, notes: c.notes || undefined, saved: c.saved };
});
on("POST", "/partner/quotes", "partner", ({ body }) => {
  const q = engine.quoteJourney(journey(body));
  return { fare_gbp: q.fare, eta_minutes: q.eta_minutes };
});
on("POST", "/partner/bookings", "partner", ({ body }) => {
  const b = engine.createBooking(newBooking(body, text(body?.source, 20) || "partner"));
  // Give the dispatcher one go straight away, so the caller can be told a car is on its way.
  if (!b.prebooked) engine.dispatch();
  return wire(store.getBooking(b.ref)!);
});
on("GET", "/partner/bookings", "partner", ({ url }) => ({ bookings: store.bookingsForPhone(normalisePhone(url.searchParams.get("phone")), url.searchParams.get("active") === "true").map(wire) }));
on("POST", "/partner/bookings/:ref/cancel", "partner", ({ params, body }) => {
  const b = found(store.getBooking(params[0]), "That booking");
  if (b.phone !== normalisePhone(body?.phone)) throw new HttpError(403, "That booking was made from a different phone number, so it cannot be cancelled from this one.");
  return wire(engine.cancelBooking(b.ref, "", "the caller"));
});

// ---- Pages -------------------------------------------------------------------------------------------
const PUBLIC_DIR = resolve("public");
const PAGES: Record<string, { file: string; staff: boolean }> = { "/": { file: "console.html", staff: true }, "/office": { file: "office.html", staff: true }, "/login": { file: "login.html", staff: false }, "/driver": { file: "driver.html", staff: false }, "/book": { file: "book.html", staff: false } };
const TYPES: Record<string, string> = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".svg": "image/svg+xml", ".json": "application/json" };
const HEADERS = { "x-content-type-options": "nosniff", "referrer-policy": "same-origin", "x-frame-options": "DENY", "content-security-policy": "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'" };

async function servePage(req: IncomingMessage, res: ServerResponse, path: string): Promise<boolean> {
  const page = PAGES[path];
  if (page?.staff && !staffOk(req)) {
    res.writeHead(302, { location: "/login" }).end();
    return true;
  }
  const file = page ? page.file : path.slice(1);
  if (!/^[\w.-]+\.(html|js|css|svg)$/.test(file) || file.includes("..")) return false;
  try {
    const data = await readFile(join(PUBLIC_DIR, file));
    res.writeHead(200, { ...HEADERS, "content-type": TYPES[extname(file)] ?? "application/octet-stream", "cache-control": "no-cache" }).end(data);
    return true;
  } catch {
    return false;
  }
}

async function readBody(req: IncomingMessage): Promise<any> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const c of req) {
    size += c.length;
    if (size > 100_000) throw new HttpError(413, "That request is too large.");
    chunks.push(c as Buffer);
  }
  if (!size) return {};
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw new HttpError(400, "The request was not valid JSON.");
  }
}

export const server = createServer(async (req, res) => {
  const url = new URL(req.url ?? "/", "http://localhost");
  const send = (status: number, body: unknown) => {
    if (res.writableEnded) return;
    res.writeHead(status, { ...HEADERS, "content-type": "application/json; charset=utf-8", "cache-control": "no-store" }).end(JSON.stringify(body));
  };
  try {
    if (req.method === "GET" && url.pathname === "/healthz") return send(200, { ok: true });
    const route = routes.find((r) => r.method === req.method && r.path.test(url.pathname));
    if (!route) {
      if (req.method === "GET" && (await servePage(req, res, url.pathname))) return;
      return send(404, { message: "Not found." });
    }
    let params: string[];
    try {
      params = route.path.exec(url.pathname)!.slice(1).map((x) => decodeURIComponent(x));
    } catch {
      throw new HttpError(400, "That address is not valid.");
    }
    const r: Req = { req, res, url, params, body: {}, ip: clientIp(req) };
    if (route.raw.startsWith("/api/")) {
      if (req.method !== "GET" && !sameSite(req)) throw new HttpError(403, "That request did not come from this system's own pages.");
      if (route.door === "staff" && !staffOk(req)) throw new HttpError(401, "Please log in.");
    } else if (route.door === "driver") {
      r.driver = store.driverByToken(bearer(req)) ?? undefined;
      if (!r.driver) throw new HttpError(401, "Please log in again.");
    } else if (route.door === "partner") {
      if (!config.partnerApiKey) throw new HttpError(503, "The partner connection is switched off (PARTNER_API_KEY is not set).");
      if (!store.sameSecret(bearer(req), config.partnerApiKey)) throw new HttpError(401, "The API key is missing or wrong.");
    }
    if (req.method !== "GET") r.body = await readBody(req);
    const out = await route.run(r);
    if (!res.writableEnded) send(200, out ?? { ok: true });
  } catch (err) {
    if (err instanceof Refused) return send(400, { message: err.message });
    if (err instanceof HttpError) return send(err.status, { message: err.message });
    console.error("[server]", err);
    send(500, { message: "Something went wrong on our side." });
  }
});

let timer: NodeJS.Timeout | null = null;
/** Starts the web server and the dispatcher's clock. Tests pass `tick: false` and move the dispatcher on by hand. */
export function start(port = config.port, opts: { tick?: boolean } = {}): Promise<void> {
  if (config.seedDemoData) seedDemoData();
  let ticks = 0;
  if (opts.tick !== false) {
    timer = setInterval(() => {
      try {
        engine.tick();
        if (++ticks % 300 === 0) forgetOld();
      } catch (err) {
        console.error("[dispatch]", err);
      }
    }, 2000);
  }
  return new Promise((done) => server.listen(port, done));
}
export function stop(): Promise<void> {
  if (timer) clearInterval(timer);
  return new Promise((done) => server.close(() => done()));
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  await start();
  console.log(`${config.operatorName} dispatch running on port ${config.port}. Dispatch rule: ${config.rule.name}.`);
  for (const w of startupWarnings()) console.log(`Warning: ${w}`);
  if (config.demoFleet) (await import("./demo-fleet.js")).startDemoFleet();
}

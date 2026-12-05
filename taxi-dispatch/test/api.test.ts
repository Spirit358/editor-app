// Checks for the working system: a real server on a spare port, a throwaway database, and a clock the
// test moves by hand. Each test carries on from the one before, the way a shift does.

import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";

// A stand-in for the postcode lookup service, so the checks never touch the internet.
const postcodes = createServer((req, res) => {
  const known = decodeURIComponent(req.url ?? "").endsWith("/LS6 3DP");
  res.writeHead(known ? 200 : 404, { "content-type": "application/json" }).end(JSON.stringify(known ? { result: { latitude: 53.8175, longitude: -1.5822 } } : { error: "not found" }));
});
await new Promise<void>((done) => postcodes.listen(0, done));

const dataDir = mkdtempSync(join(tmpdir(), "taxi-dispatch-test-"));
Object.assign(process.env, {
  DATA_DIR: dataDir,
  ADMIN_PASSWORD: "office-test-password",
  PARTNER_API_KEY: "partner-test-key",
  SEED_DEMO_DATA: "true",
  DEMO_FLEET: "false",
  OFFER_SECONDS: "25",
  COMMISSION_PERCENT: "15",
  DISPATCH_RULE: "",
  POSTCODE_LOOKUP_URL: `http://127.0.0.1:${(postcodes.address() as AddressInfo).port}/postcodes/`,
});

const { setClock } = await import("../src/clock.js");
let clock = Date.parse("2026-06-10T13:00:00Z"); // a Wednesday, 2pm in Leeds: day rate, no special date
setClock(() => clock);
const minutes = (n: number) => void (clock += n * 60_000);

const { config } = await import("../src/config.js");
const engine = await import("../src/engine.js");
const store = await import("../src/store.js");
const { server, start, stop } = await import("../src/server.js");
await start(0, { tick: false });
const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

after(async () => {
  await stop();
  postcodes.close();
  store.db.close();
  rmSync(dataDir, { recursive: true, force: true });
});

interface Opts {
  body?: unknown;
  cookie?: string;
  bearer?: string;
  headers?: Record<string, string>;
}
async function call(method: string, path: string, o: Opts = {}) {
  const headers: Record<string, string> = { ...o.headers };
  if (o.body !== undefined) headers["content-type"] = "application/json";
  if (o.cookie) headers.cookie = o.cookie;
  if (o.bearer) headers.authorization = `Bearer ${o.bearer}`;
  const res = await fetch(base + path, { method, headers, redirect: "manual", body: o.body === undefined ? undefined : typeof o.body === "string" ? o.body : JSON.stringify(o.body) });
  const text = await res.text();
  let json: any = null;
  try {
    json = JSON.parse(text);
  } catch {
    /* not JSON */
  }
  return { status: res.status, json, text, headers: res.headers };
}
const ok = async (method: string, path: string, o: Opts = {}) => {
  const r = await call(method, path, o);
  assert.equal(r.status, 200, `${method} ${path} gave ${r.status}: ${r.text.slice(0, 200)}`);
  return r.json;
};
const refused = async (status: number, method: string, path: string, o: Opts = {}, message?: RegExp) => {
  const r = await call(method, path, o);
  assert.equal(r.status, status, `${method} ${path} gave ${r.status}: ${r.text.slice(0, 200)}`);
  assert.equal(typeof r.json?.message, "string", "a refusal always says why, in words");
  if (message) assert.match(r.json.message, message);
  return r.json.message as string;
};
/** Lets the dispatcher run now, whatever its timer says. */
const dispatchNow = () => {
  engine.resetDispatchTimer();
  engine.tick();
};

const station = { label: "Leeds Railway Station", lat: 53.795, lng: -1.5476, postcode: "LS1 4DY" };
const stadium = { label: "Headingley Stadium", lat: 53.8175, lng: -1.5822, postcode: "LS6 3DP" };
const morley = { label: "Morley (centre of the area)", lat: 53.744, lng: -1.599 };
const whiteRose = { label: "White Rose Shopping Centre", lat: 53.759, lng: -1.577 };
const trip = { pickup: station, dropoff: stadium, vehicle_type: "saloon" };
const passenger = { phone: "07700 900777", passenger_name: "Test Passenger", passengers: 2, payment: "cash" };

let staff = ""; // the controller's login cookie
const drivers: Record<string, string> = {}; // call sign -> the driver app's key
async function driverLogin(callsign: string, at: { lat: number; lng: number } = station) {
  const r = await ok("POST", "/driver-api/login", { body: { callsign, pin: "1234" } });
  drivers[callsign] = r.token;
  await ok("POST", "/driver-api/position", { bearer: r.token, body: { lat: at.lat, lng: at.lng } });
  return r;
}
const here = (callsign: string, at: { lat: number; lng: number } = station) => ok("POST", "/driver-api/position", { bearer: drivers[callsign], body: { lat: at.lat, lng: at.lng } });
const shift = (callsign: string, status: string, auto_accept?: boolean) => ok("POST", "/driver-api/shift", { bearer: drivers[callsign], body: { status, auto_accept } });
const step = (callsign: string, ref: string, action: string) => ok("POST", "/driver-api/job", { bearer: drivers[callsign], body: { ref, action } });
const booking = async (ref: string) => (await ok("GET", `/api/bookings/${ref}`, { cookie: staff })).booking;
const idOf = (callsign: string) => store.driverByCallsign(callsign)!.id;

// ---- The four doors -----------------------------------------------------------------------------
test("nothing opens without the right key", async () => {
  assert.deepEqual(await ok("GET", "/healthz"), { ok: true });
  await refused(401, "GET", "/api/board");
  await refused(401, "POST", "/api/bookings", { body: { ...trip, ...passenger } });
  await refused(401, "GET", "/api/bookings.csv");
  await refused(401, "GET", "/driver-api/state");
  await refused(401, "GET", "/driver-api/state", { bearer: "made-up" });
  await refused(401, "GET", "/partner/bookings?phone=07700900123");
  await refused(401, "POST", "/partner/quotes", { bearer: "wrong-key", body: trip });
  await refused(401, "POST", "/partner/quotes", { bearer: config.adminPassword, body: trip });

  const home = await call("GET", "/");
  assert.equal(home.status, 302, "the controller's screen sends a stranger to the login page");
  assert.equal(home.headers.get("location"), "/login");
  assert.equal((await call("GET", "/office")).status, 302);

  for (const sneaky of ["/..%2f.env", "/%2e%2e/package.json", "/.env", "/server.ts", "/../src/server.ts"]) assert.equal((await call("GET", sneaky)).status, 404, sneaky);
});

test("the controller logs in with the password", async () => {
  await refused(401, "POST", "/api/login", { body: { password: "guess" } }, /Wrong password/);
  await refused(401, "POST", "/api/login", { body: {} });
  const r = await call("POST", "/api/login", { body: { password: "office-test-password" } });
  assert.equal(r.status, 200);
  const set = r.headers.get("set-cookie") ?? "";
  assert.match(set, /HttpOnly/);
  assert.match(set, /SameSite=Strict/);
  staff = set.split(";")[0];
  const board = await ok("GET", "/api/board", { cookie: staff });
  assert.equal(board.operator, "Northbank Cars");
  assert.equal(board.drivers.length, 20);
  assert.equal(board.rule, "best match across all cars, every 20 seconds, including cars about to drop off");
  assert.ok(board.zones.length > 20);
  assert.equal((await call("GET", "/", { cookie: staff })).status === 302, false, "once logged in, the controller's screen is no longer redirected");
});

test("a logged-in controller's cookie cannot be used from another website", async () => {
  await refused(403, "POST", "/api/bookings", { cookie: staff, body: { ...trip, ...passenger }, headers: { origin: "https://evil.example" } });
  await refused(403, "POST", "/api/busy", { cookie: staff, body: { multiplier: 1.5 }, headers: { "sec-fetch-site": "cross-site" } });
  assert.equal((await ok("GET", "/api/board", { cookie: staff })).today.booked, 0, "nothing was booked by those attempts");
});

test("bad requests are turned away with a reason, not a crash", async () => {
  const r = await call("POST", "/api/quote", { cookie: staff, body: "{not json" });
  assert.equal(r.status, 400);
  assert.equal((await call("POST", "/api/quote", { cookie: staff, body: "x".repeat(150_000) })).status, 413);
  await refused(400, "POST", "/api/quote", { cookie: staff, body: {} }, /pickup address is missing/);
  await refused(400, "POST", "/api/quote", { cookie: staff, body: { ...trip, dropoff: { label: "London", lat: 51.5, lng: -0.12 } } }, /outside the area/);
  await refused(400, "POST", "/api/quote", { cookie: staff, body: { ...trip, dropoff: station } }, /same place/);
  await refused(400, "POST", "/api/quote", { cookie: staff, body: { ...trip, vehicle_type: "limo" } }, /vehicle type/);
  await refused(400, "POST", "/api/quote", { cookie: staff, body: { ...trip, pickup_at: "next Tuesday-ish" } }, /could not be read/);
  await refused(400, "POST", "/api/quote", { cookie: staff, body: { ...trip, pickup_at: clock - 3_600_000 } }, /already passed/);
  await refused(400, "POST", "/api/quote", { cookie: staff, body: { ...trip, pickup_at: clock + 100 * 86_400_000 } }, /90 days/);
  await refused(400, "POST", "/api/bookings", { cookie: staff, body: { ...trip, ...passenger, phone: "12" } }, /phone number/);
  await refused(400, "POST", "/api/bookings", { cookie: staff, body: { ...trip, ...passenger, passengers: 12 } }, /1 to 6 passengers/);
  await refused(400, "POST", "/api/bookings", { cookie: staff, body: { ...trip, ...passenger, payment: "iou" } }, /Payment must be/);
  await refused(400, "POST", "/api/bookings", { cookie: staff, body: { ...trip, ...passenger, payment: "account" } }, /active account/);
  await refused(404, "GET", "/api/bookings/NB-999999", { cookie: staff });
  await refused(404, "GET", "/api/nothing-here", { cookie: staff });
});

test("places are found by name or by postcode", async () => {
  const byName = await ok("GET", "/api/places?q=railway", { cookie: staff });
  assert.equal(byName.places[0].label, "Leeds Railway Station");
  const byPostcode = await ok("GET", `/api/places?q=${encodeURIComponent("12 St Michael's Lane LS6 3DP")}`, { cookie: staff });
  assert.equal(byPostcode.places.length, 1);
  assert.equal(byPostcode.places[0].postcode, "LS6 3DP");
  assert.equal(byPostcode.places[0].lat, 53.8175);
  assert.deepEqual((await ok("GET", `/api/places?q=${encodeURIComponent("ZZ99 9ZZ")}`, { cookie: staff })).places, [], "a postcode that does not exist finds nothing");
  assert.deepEqual((await ok("GET", "/api/places?q=x", { cookie: staff })).places, []);
  assert.ok((await ok("GET", "/public/places?q=airport")).places.length >= 1, "the passenger page can search too");
});

// ---- A job from booking to drop-off ---------------------------------------------------------------
let firstRef = "";
let firstFare = 0;

test("the controller prices and books a job", async () => {
  const q = await ok("POST", "/api/quote", { cookie: staff, body: trip });
  assert.ok(q.fare > 6 && q.fare < 12, `station to the stadium is £${q.fare}`);
  assert.equal(q.eta_minutes, null, "no drivers are on shift yet, so no arrival time is promised");
  assert.equal(q.prebooked, false);

  const b = await ok("POST", "/api/bookings", { cookie: staff, body: { ...trip, ...passenger, notes: "  Side   entrance  " } });
  assert.match(b.ref, /^NB-\d+$/);
  assert.equal(b.status, "booked");
  assert.equal(b.phone, "+447700900777");
  assert.equal(b.fare, q.fare);
  assert.equal(b.notes, "Side entrance");
  assert.equal(b.source, "controller");
  firstRef = b.ref;
  firstFare = b.fare;

  const board = await ok("GET", "/api/board", { cookie: staff });
  assert.equal(board.bookings.length, 1);
  assert.equal(board.bookings[0].track_token, undefined, "the passenger's secret link is not shown on the board");
  assert.equal(board.today.waiting_now, 1);
  const known = await ok("GET", `/api/customers/${encodeURIComponent("07700 900777")}`, { cookie: staff });
  assert.equal(known.name, "Test Passenger", "a new caller is remembered for next time");
  const sixSeats = await ok("POST", "/api/bookings", { cookie: staff, body: { ...trip, ...passenger, passengers: 6 } });
  assert.equal(sixSeats.vehicle_type, "mpv", "six people are given the larger vehicle whatever was ticked");
  await ok("POST", `/api/bookings/${sixSeats.ref}/cancel`, { cookie: staff, body: { reason: "test" } });
});

test("drivers log in with a call sign and PIN, and must be allowed to work", async () => {
  await refused(401, "POST", "/driver-api/login", { body: { callsign: "D01", pin: "0000" } }, /Wrong call sign or PIN/);
  await refused(401, "POST", "/driver-api/login", { body: { callsign: "NOBODY", pin: "1234" } }, /Wrong call sign or PIN/);
  const d1 = await driverLogin("D01");
  assert.equal(d1.driver.callsign, "D01");
  assert.equal(d1.driver.status, "off");
  assert.equal(d1.pin_hash, undefined);
  await refused(400, "POST", "/driver-api/position", { bearer: drivers.D01, body: { lat: 51.5, lng: -0.12 } }, /outside the area/);
  await refused(400, "POST", "/driver-api/shift", { bearer: drivers.D01, body: { status: "asleep" } });

  // Driver 20's badge ran out three days ago.
  await driverLogin("D20");
  const why = await refused(400, "POST", "/driver-api/shift", { bearer: drivers.D20, body: { status: "available" } }, /private hire badge expired/);
  assert.match(why, /Speak to the office/);
  await refused(400, "POST", `/api/bookings/${firstRef}/assign`, { cookie: staff, body: { driver_id: idOf("D20") } }, /cannot be given work/);

  // Too many wrong PINs locks that call sign out for a while.
  for (let i = 0; i < 6; i++) await refused(401, "POST", "/driver-api/login", { body: { callsign: "D19", pin: "9999" } });
  await refused(429, "POST", "/driver-api/login", { body: { callsign: "D19", pin: "1234" } }, /Too many wrong PINs/);
  // ...but correct logins never count: a driver can log in as often as they like.
  for (let i = 0; i < 10; i++) await ok("POST", "/driver-api/login", { body: { callsign: "D18", pin: "1234" } });
});

test("a job is offered, turned down, times out, and is then given out by hand", async () => {
  dispatchNow();
  assert.equal((await booking(firstRef)).status, "booked", "nobody is on shift, so the job waits");

  await shift("D01", "available");
  dispatchNow();
  let b = await booking(firstRef);
  assert.equal(b.status, "offered");
  assert.equal(b.driver_id, idOf("D01"));
  let s = await ok("GET", "/driver-api/state", { bearer: drivers.D01 });
  assert.equal(s.offer.ref, firstRef);
  assert.equal(s.offer.seconds_left, 25);
  assert.equal(s.offer.pickup.label, "Leeds Railway Station");
  assert.equal(s.driver.state, "offered");

  // D01 says no: the job goes back in the queue and D01 is not asked again.
  s = await ok("POST", "/driver-api/offer", { bearer: drivers.D01, body: { ref: firstRef, accept: false } });
  assert.equal(s.offer, null);
  dispatchNow();
  b = await booking(firstRef);
  assert.equal(b.status, "booked");
  assert.deepEqual(b.excluded, [idOf("D01")]);
  await refused(400, "POST", "/driver-api/offer", { bearer: drivers.D01, body: { ref: firstRef, accept: true } }, /no longer open/);

  // D02 comes on, is offered it, and does not answer.
  await driverLogin("D02");
  await shift("D02", "available");
  dispatchNow();
  assert.equal((await booking(firstRef)).driver_id, idOf("D02"));
  clock += 26_000;
  await here("D01");
  await here("D02");
  engine.tick();
  b = await booking(firstRef);
  assert.equal(b.status, "booked", "the offer ran out");
  assert.deepEqual(b.excluded, [idOf("D01"), idOf("D02")]);

  // The controller gives it to D01 by hand, takes it back, and gives it again.
  b = await ok("POST", `/api/bookings/${firstRef}/assign`, { cookie: staff, body: { driver_id: idOf("D01") } });
  assert.equal(b.status, "assigned");
  assert.equal(b.manual, true);
  assert.ok(b.eta_at > clock);
  b = await ok("POST", `/api/bookings/${firstRef}/unassign`, { cookie: staff });
  assert.equal(b.status, "booked");
  await ok("POST", `/api/bookings/${firstRef}/assign`, { cookie: staff, body: { driver_id: idOf("D01") } });
  await refused(400, "POST", `/api/bookings/${firstRef}/assign`, { cookie: staff, body: { driver_id: 9999 } });

  const history = (await ok("GET", `/api/bookings/${firstRef}`, { cookie: staff })).events.map((e: any) => e.kind);
  assert.deepEqual(history, ["created", "offered", "offer_declined", "offered", "offer_declined", "assigned", "unassigned", "assigned"]);
});

test("the driver works the job step by step, and the waiting charge is added", async () => {
  await refused(400, "POST", "/driver-api/job", { bearer: drivers.D01, body: { ref: firstRef, action: "on_board" } }, /arrived first/);
  await refused(400, "POST", "/driver-api/job", { bearer: drivers.D02, body: { ref: firstRef, action: "arrived" } }, /not your job/);
  await refused(400, "POST", "/driver-api/job", { bearer: drivers.D01, body: { ref: firstRef, action: "teleport" } });
  await refused(400, "POST", "/driver-api/shift", { bearer: drivers.D01, body: { status: "off" } }, /Finish your current job/);

  let s = await step("D01", firstRef, "arrived");
  assert.equal(s.job.status, "arrived");
  assert.equal(s.driver.state, "waiting");
  await refused(400, "POST", "/driver-api/job", { bearer: drivers.D01, body: { ref: firstRef, action: "no_show" } }, /at least 5 minutes/);
  await refused(400, "POST", "/driver-api/job", { bearer: drivers.D01, body: { ref: firstRef, action: "complete" } }, /not on board/);

  minutes(7); // the passenger keeps the driver waiting: five minutes free, two charged
  s = await step("D01", firstRef, "on_board");
  assert.equal(s.driver.state, "on_trip");
  await refused(400, "POST", `/api/bookings/${firstRef}/cancel`, { cookie: staff, body: {} }, /already started/);
  minutes(9);
  s = await step("D01", firstRef, "complete");
  assert.equal(s.job, null);
  assert.equal(s.today.jobs, 1);
  assert.equal(s.today.fares, Math.round((firstFare + 0.6) * 100) / 100);

  const b = await booking(firstRef);
  assert.equal(b.status, "completed");
  assert.equal(b.waiting_charge, 0.6);
  const board = await ok("GET", "/api/board", { cookie: staff });
  assert.equal(board.today.completed, 1);
  assert.equal(board.today.revenue, s.today.fares);
  assert.equal(board.recent[0].ref, firstRef);

  const day = store.today(clock);
  const st = (await ok("GET", `/api/statements?from=${day}&to=${day}`, { cookie: staff })).statements;
  assert.equal(st.length, 1);
  assert.equal(st[0].callsign, "D01");
  assert.equal(st[0].fares, s.today.fares);
  assert.equal(st[0].paid_to_driver, s.today.fares, "a cash job is paid straight to the driver");
  assert.equal(st[0].commission, Math.round(s.today.fares * 15) / 100);
  assert.equal(st[0].firm_owes_driver, -st[0].commission, "so the driver owes the firm its commission");
});

// ---- Account work and invoices ----------------------------------------------------------------------
test("an account job gets the account's discount and is billed once", async () => {
  await shift("D01", "off");
  await shift("D02", "off");
  await driverLogin("D03");
  const on = await shift("D03", "available", true);
  assert.equal(on.driver.auto_accept, true);

  const hotel = (await ok("GET", "/api/accounts", { cookie: staff })).accounts.find((a: any) => a.discount_percent === 10);
  const plain = await ok("POST", "/api/quote", { cookie: staff, body: trip });
  const b = await ok("POST", "/api/bookings", { cookie: staff, body: { ...trip, ...passenger, payment: "account", account_id: hotel.id } });
  assert.ok(Math.abs(b.fare - plain.fare * 0.9) < 0.11, `£${b.fare} against £${plain.fare} without the discount`);
  assert.ok(b.fare_lines.some((l: any) => /Account discount 10%/.test(l.label)));

  dispatchNow();
  const got = await booking(b.ref);
  assert.equal(got.status, "assigned", "D03 accepts jobs automatically");
  assert.equal(got.driver_id, idOf("D03"));
  await step("D03", b.ref, "arrived");
  await step("D03", b.ref, "on_board");
  minutes(8);
  await step("D03", b.ref, "complete");

  const day = store.today(clock);
  await refused(400, "POST", "/api/invoices", { cookie: staff, body: { account_id: hotel.id, from: "10/06/2026", to: day } }, /YYYY-MM-DD/);
  await refused(400, "POST", "/api/invoices", { cookie: staff, body: { account_id: 999, from: day, to: day } }, /no such account/);
  const inv = await ok("POST", "/api/invoices", { cookie: staff, body: { account_id: hotel.id, from: day, to: day } });
  assert.equal(inv.lines.length, 1);
  assert.equal(inv.lines[0].ref, b.ref);
  assert.equal(inv.total, b.fare);
  await refused(400, "POST", "/api/invoices", { cookie: staff, body: { account_id: hotel.id, from: day, to: day } }, /no unbilled/);
  assert.equal((await ok("GET", "/api/accounts", { cookie: staff })).invoices.length, 1);

  const st = (await ok("GET", `/api/statements?from=${day}&to=${day}`, { cookie: staff })).statements.find((x: any) => x.callsign === "D03");
  assert.equal(st.account_work, b.fare);
  assert.equal(st.paid_to_driver, 0);
  assert.equal(st.firm_owes_driver, Math.round((b.fare - (b.fare * 15) / 100) * 100) / 100, "the firm collects from the account and passes on the fare less commission");
});

// ---- The two extras in the chosen dispatch rule --------------------------------------------------------
test("a driver about to drop off is lined up for the next job nearby", async () => {
  assert.ok(config.rule.chainMinutes > 0, "the chosen rule offers jobs to cars that are about to drop off");
  await here("D03");
  const a = await ok("POST", "/api/bookings", { cookie: staff, body: { ...passenger, pickup: station, dropoff: morley, vehicle_type: "saloon" } });
  dispatchNow();
  await step("D03", a.ref, "arrived");
  await step("D03", a.ref, "on_board");

  const next = await ok("POST", "/api/bookings", { cookie: staff, body: { ...passenger, phone: "07700 900778", pickup: whiteRose, dropoff: station, vehicle_type: "saloon" } });
  await here("D03");
  dispatchNow();
  assert.equal((await booking(next.ref)).status, "booked", "D03 has most of the journey still to go, so is not offered it yet");

  minutes(15); // about two minutes from Morley now
  await here("D03", morley);
  engine.tick();
  const b = await booking(next.ref);
  assert.equal(b.status, "assigned");
  assert.equal(b.driver_id, idOf("D03"));
  const kinds = (await ok("GET", `/api/bookings/${next.ref}`, { cookie: staff })).events.map((e: any) => e.kind);
  assert.deepEqual(kinds, ["created", "needs_attention", "offered", "assigned"], "the controller was warned once it had waited over 8 minutes");
  assert.equal(b.attention, false, "and the warning cleared when a driver took it");
  assert.ok(b.eta_minutes >= 3 && b.eta_minutes <= 15, `the passenger is told ${b.eta_minutes} minutes: the rest of this trip, then the drive over`);

  let s = await ok("GET", "/driver-api/state", { bearer: drivers.D03 });
  assert.equal(s.job.ref, a.ref);
  assert.equal(s.next.ref, next.ref);
  await refused(400, "POST", "/driver-api/job", { bearer: drivers.D03, body: { ref: next.ref, action: "arrived" } }, /Finish your current job/);
  minutes(2);
  s = await step("D03", a.ref, "complete");
  assert.equal(s.job.ref, next.ref);
  assert.equal(s.next, null);
  minutes(5);
  await step("D03", next.ref, "arrived");
  await step("D03", next.ref, "on_board");
  minutes(10);
  await step("D03", next.ref, "complete");
});

test("a pre-booked job is held back until a car needs to set off", async () => {
  assert.equal(config.rule.release, "adaptive");
  const due = clock + 60 * 60_000;
  const q = await ok("POST", "/api/quote", { cookie: staff, body: { ...trip, pickup_at: new Date(due).toISOString() } });
  assert.equal(q.prebooked, true);
  assert.equal(q.eta_minutes, null);
  const b = await ok("POST", "/api/bookings", { cookie: staff, body: { ...trip, ...passenger, pickup_at: due } });
  assert.equal(b.prebooked, true);
  assert.equal(b.due_at, due);

  await here("D03");
  dispatchNow();
  assert.equal((await booking(b.ref)).status, "booked", "an hour ahead: not yet");
  minutes(50);
  await here("D03");
  dispatchNow();
  assert.equal((await booking(b.ref)).status, "booked", "ten minutes ahead with a car a minute away: still not yet, so the car stays free for other work");
  minutes(5);
  await here("D03");
  dispatchNow();
  const got = await booking(b.ref);
  assert.equal(got.status, "assigned");
  assert.ok(got.eta_at >= due, "the car is expected at the booked time, not before");
  assert.equal(got.attention, false);

  const cancelled = await ok("POST", `/api/bookings/${b.ref}/cancel`, { cookie: staff, body: { reason: "Meeting moved" } });
  assert.equal(cancelled.status, "cancelled");
  assert.equal(cancelled.cancel_reason, "Meeting moved");
  assert.equal((await ok("GET", "/driver-api/state", { bearer: drivers.D03 })).job, null, "the driver's screen clears");
  assert.equal((await ok("POST", `/api/bookings/${b.ref}/cancel`, { cookie: staff, body: {} })).status, "cancelled", "cancelling twice does no harm");
});

// ---- The passenger's page ------------------------------------------------------------------------------
test("a passenger books, follows and cancels without logging in", async () => {
  assert.deepEqual(await ok("GET", "/public/info"), { operator: "Northbank Cars" });
  await here("D03");
  const q = await ok("POST", "/public/quote", { body: trip });
  assert.ok(q.fare > 0);
  assert.ok(q.eta_minutes >= 2, "with a driver free, the passenger is told how long");
  await refused(400, "POST", "/public/bookings", { body: { ...trip, ...passenger, payment: "account", account_id: 1 } }, /account manager/);

  const b = await ok("POST", "/public/bookings", { body: { ...trip, ...passenger, phone: "07700 900779", passenger_name: "Web Passenger" } });
  assert.equal(b.status, "booked");
  assert.ok(b.track_token.length >= 20);
  assert.equal(b.phone, undefined, "the tracking view carries no personal details");
  assert.equal((await booking(b.ref)).source, "web");

  await refused(404, "GET", `/public/track/${b.ref}`);
  await refused(404, "GET", `/public/track/${b.ref}?t=guess`);
  await refused(404, "POST", `/public/track/${b.ref}/cancel?t=guess`);
  await refused(404, "GET", `/public/track/${firstRef}?t=${b.track_token}`, {}, /not found/);

  dispatchNow();
  const t = await ok("GET", `/public/track/${b.ref}?t=${b.track_token}`);
  assert.equal(t.status, "assigned");
  assert.deepEqual(t.driver, { name: "Callum", car: "black Kia Niro", reg: "DEMO 03" });
  assert.ok(t.eta_minutes >= 1);
  assert.equal(t.can_cancel, true);

  const gone = await ok("POST", `/public/track/${b.ref}/cancel?t=${b.track_token}`);
  assert.equal(gone.status, "cancelled");
  assert.equal(gone.can_cancel, false);
  assert.equal(gone.driver, undefined);
  const events = (await ok("GET", `/api/bookings/${b.ref}`, { cookie: staff })).events;
  assert.match(events.at(-1).detail, /by the passenger/);
});

test("the passenger page cannot be used to flood the firm with bookings", async () => {
  const made: { ref: string; track_token: string }[] = [];
  let last = 0;
  for (let i = 0; i < 12; i++) {
    const r = await call("POST", "/public/bookings", { body: { ...trip, ...passenger, phone: "07700 900780" } });
    last = r.status;
    if (r.status === 200) made.push(r.json);
  }
  assert.equal(last, 429);
  assert.ok(made.length <= 10, `${made.length} bookings got through in an hour`);
  for (const b of made) await ok("POST", `/public/track/${b.ref}/cancel?t=${b.track_token}`);
  minutes(61);
  await here("D03");
  assert.equal((await call("POST", "/public/quote", { body: trip })).status, 200, "after an hour the limit has passed");
});

// ---- The connection for the AI phone line ------------------------------------------------------------------
const partner = { bearer: "partner-test-key" };
test("the phone line can look up a caller, quote, book, list and cancel", async () => {
  const caller = await ok("GET", `/partner/callers/${encodeURIComponent("+447700900123")}`, partner);
  assert.equal(caller.name, "Sarah Whitaker");
  assert.equal(caller.saved[0].label, "Home");
  assert.equal(caller.saved[0].address.postcode, "LS7 3QH");
  await refused(404, "GET", "/partner/callers/07700900999", partner);

  await here("D03");
  const q = await ok("POST", "/partner/quotes", { ...partner, body: trip });
  assert.deepEqual(Object.keys(q).sort(), ["eta_minutes", "fare_gbp"]);
  assert.ok(q.fare_gbp > 0 && q.eta_minutes >= 2);

  const b = await ok("POST", "/partner/bookings", { ...partner, body: { ...trip, phone: "+447700900123", passenger_name: "Sarah Whitaker", passengers: 1, payment: "card_in_car", notes: "Booked by phone", source: "ai-phone", pickup_at: null } });
  assert.equal(b.status, "driver_assigned", "the dispatcher has one go straight away, so the caller can be told a car is coming");
  assert.deepEqual(b.driver, { name: "Callum", car: "black Kia Niro", reg: "DEMO 03" });
  assert.equal(b.fare_gbp, q.fare_gbp);
  assert.equal(b.pickup_at, null);
  assert.equal(b.payment, "card_in_car");
  assert.equal(typeof b.eta_minutes, "number");
  assert.equal(b.track_token, undefined);
  assert.equal((await booking(b.ref)).source, "ai-phone");

  const later = await ok("POST", "/partner/bookings", { ...partner, body: { ...trip, phone: "+447700900123", passenger_name: "Sarah Whitaker", passengers: 1, payment: "cash", pickup_at: new Date(clock + 3 * 3_600_000).toISOString() } });
  assert.equal(later.status, "booked");
  assert.equal(later.pickup_at, new Date(clock + 3 * 3_600_000).toISOString());
  assert.equal(later.driver, undefined);

  // "Put it on the account" works for a caller the office has linked to an account, and for nobody else.
  await refused(400, "POST", "/partner/bookings", { ...partner, body: { ...trip, phone: "+447700900123", passenger_name: "Sarah Whitaker", payment: "account" } }, /active account/);
  const onAccount = await ok("POST", "/partner/bookings", { ...partner, body: { ...trip, phone: "+447700900456", passenger_name: "Dev Patel", payment: "account", pickup_at: new Date(clock + 2 * 3_600_000).toISOString() } });
  assert.equal(onAccount.payment, "account");
  assert.ok(onAccount.fare_gbp < q.fare_gbp, "with the hotel's 10% discount");
  assert.equal((await ok("POST", `/partner/bookings/${onAccount.ref}/cancel`, { ...partner, body: { phone: "+447700900456" } })).status, "cancelled");

  const mine = (await ok("GET", `/partner/bookings?phone=${encodeURIComponent("07700 900123")}&active=true`, partner)).bookings;
  assert.deepEqual(mine.map((x: any) => x.ref).sort(), [b.ref, later.ref].sort());
  assert.deepEqual((await ok("GET", "/partner/bookings?phone=07700900999&active=true", partner)).bookings, []);

  await refused(403, "POST", `/partner/bookings/${b.ref}/cancel`, { ...partner, body: { phone: "07700 900456" } }, /different phone number/);
  await refused(404, "POST", "/partner/bookings/NB-999999/cancel", { ...partner, body: { phone: "07700 900123" } });
  assert.equal((await ok("POST", `/partner/bookings/${b.ref}/cancel`, { ...partner, body: { phone: "07700 900123" } })).status, "cancelled");
  assert.equal((await ok("POST", `/partner/bookings/${later.ref}/cancel`, { ...partner, body: { phone: "07700 900123" } })).status, "cancelled");
  assert.deepEqual((await ok("GET", `/partner/bookings?phone=${encodeURIComponent("07700 900123")}&active=true`, partner)).bookings, []);
  const all = (await ok("GET", `/partner/bookings?phone=${encodeURIComponent("07700 900123")}`, partner)).bookings;
  assert.equal(all.length, 2, "without active=true, past bookings are listed too");
});

// ---- The office ------------------------------------------------------------------------------------------
test("the office adds a vehicle and a driver, and can suspend them", async () => {
  const v = await ok("POST", "/api/vehicles", { cookie: staff, body: { reg: "test 21", make_model: "Toyota Corolla", colour: "blue", type: "saloon", seats: 4, documents: [{ kind: "MOT", expires: "2027-03-01" }, { kind: "junk", expires: "soon" }] } });
  assert.equal(v.reg, "TEST 21");
  assert.equal(v.documents.length, 1, "a document without a proper expiry date is not stored");
  await refused(400, "POST", "/api/vehicles", { cookie: staff, body: { reg: "TEST 21", type: "saloon" } }, /already on the system/);
  await refused(400, "POST", "/api/vehicles", { cookie: staff, body: { reg: "TEST 22", type: "spaceship" } });

  await refused(400, "POST", "/api/drivers", { cookie: staff, body: { callsign: "D01", name: "Copy", pin: "4321" } }, /already in use/);
  await refused(400, "POST", "/api/drivers", { cookie: staff, body: { callsign: "T21", name: "New", pin: "12" } }, /PIN must be/);
  await refused(400, "POST", "/api/drivers", { cookie: staff, body: { callsign: "T21", name: "New", pin: "4321", commission_percent: 95 } }, /between 0 and 50/);
  const d = await ok("POST", "/api/drivers", { cookie: staff, body: { callsign: "t21", name: "New Driver", phone: "07700 900321", pin: "4321", vehicle_id: v.id, documents: [{ kind: "private hire badge", expires: "2027-01-01" }] } });
  assert.equal(d.callsign, "T21");
  assert.equal(d.pin_hash, undefined, "PINs never leave the system");
  assert.equal(d.token_hash, undefined);
  assert.deepEqual(d.problems, []);

  const login = await ok("POST", "/driver-api/login", { body: { callsign: "T21", pin: "4321" } });
  await ok("POST", "/driver-api/position", { bearer: login.token, body: { lat: station.lat, lng: station.lng } });
  await ok("POST", "/driver-api/shift", { bearer: login.token, body: { status: "available" } });

  // Suspended while on shift: taken off at the next check, and cannot come back on.
  const off = await ok("PUT", `/api/drivers/${d.id}`, { cookie: staff, body: { active: false } });
  assert.deepEqual(off.problems, ["Suspended by the office"]);
  engine.tick();
  assert.equal((await ok("GET", "/driver-api/state", { bearer: login.token })).driver.status, "off");
  await refused(400, "POST", "/driver-api/shift", { bearer: login.token, body: { status: "available" } }, /Suspended/);
  assert.deepEqual((await ok("PUT", `/api/drivers/${d.id}`, { cookie: staff, body: { active: true } })).problems, []);

  // An expired vehicle document stops the driver too.
  await ok("PUT", `/api/vehicles/${v.id}`, { cookie: staff, body: { documents: [{ kind: "MOT", expires: "2026-01-01" }] } });
  await refused(400, "POST", "/driver-api/shift", { bearer: login.token, body: { status: "available" } }, /Vehicle's MOT expired/);

  // A new PIN signs the driver out everywhere.
  await refused(400, "PUT", `/api/drivers/${d.id}`, { cookie: staff, body: { commission_percent: 80 } }, /between 0 and 50/);
  await ok("PUT", `/api/drivers/${d.id}`, { cookie: staff, body: { pin: "8765" } });
  await refused(401, "GET", "/driver-api/state", { bearer: login.token });
  await refused(401, "POST", "/driver-api/login", { body: { callsign: "T21", pin: "4321" } });
  await ok("POST", "/driver-api/login", { body: { callsign: "T21", pin: "8765" } });
  await refused(404, "PUT", "/api/drivers/9999", { cookie: staff, body: { name: "Ghost" } });
  // A mistyped phone number is refused, not saved as blank; a vehicle must exist.
  await refused(400, "PUT", `/api/drivers/${d.id}`, { cookie: staff, body: { phone: "abc" } }, /UK phone number/);
  assert.equal((await ok("GET", "/api/drivers", { cookie: staff })).drivers.find((x: any) => x.id === d.id).phone, "+447700900321");
  assert.equal((await ok("PUT", `/api/drivers/${d.id}`, { cookie: staff, body: { phone: "" } })).phone, "", "clearing the number on purpose is allowed");
  await refused(400, "POST", "/api/drivers", { cookie: staff, body: { callsign: "T22", name: "Probe", pin: "4321", phone: "abc" } }, /UK phone number/);
  await refused(404, "POST", "/api/drivers", { cookie: staff, body: { callsign: "T22", name: "Probe", pin: "4321", vehicle_id: 9999 } }, /vehicle/);
});

test("the office changes fares, and the controller can switch on a busy uplift", async () => {
  const before = (await ok("POST", "/api/quote", { cookie: staff, body: trip })).fare;
  const tariff = await ok("GET", "/api/tariff", { cookie: staff });
  await refused(400, "PUT", "/api/tariff", { cookie: staff, body: { ...tariff, per_mile: -2 } }, /per_mile must be a number/);
  await refused(400, "PUT", "/api/tariff", { cookie: staff, body: { flag_fall: 3 } });
  assert.equal((await ok("POST", "/api/quote", { cookie: staff, body: trip })).fare, before, "a refused tariff changes nothing");

  await ok("PUT", "/api/tariff", { cookie: staff, body: { ...tariff, per_mile: tariff.per_mile + 1 } });
  const dearer = (await ok("POST", "/api/quote", { cookie: staff, body: trip })).fare;
  assert.ok(dearer > before + 1, `£${dearer} after, £${before} before`);
  await ok("PUT", "/api/tariff", { cookie: staff, body: tariff });

  assert.deepEqual(await ok("POST", "/api/busy", { cookie: staff, body: { multiplier: 1.2 } }), { busy_multiplier: 1.2 });
  const busy = await ok("POST", "/api/quote", { cookie: staff, body: trip });
  assert.ok(Math.abs(busy.fare - before * 1.2) < 0.11);
  assert.ok(busy.lines.some((l: any) => l.label === "Busy period"), "the passenger can see why it costs more");
  assert.equal((await ok("GET", "/api/board", { cookie: staff })).busy_multiplier, 1.2);
  await refused(400, "POST", "/api/busy", { cookie: staff, body: { multiplier: 2 } }, /between 1 and 1.5/);
  await ok("POST", "/api/busy", { cookie: staff, body: { multiplier: 1 } });
  assert.equal((await ok("POST", "/api/quote", { cookie: staff, body: trip })).fare, before);

  const acc = await ok("POST", "/api/accounts", { cookie: staff, body: { name: "Test Clinic", contact_email: "clinic@example.com", discount_percent: 5 } });
  await refused(400, "POST", "/api/accounts", { cookie: staff, body: { name: "Too generous", discount_percent: 90 } });
  assert.equal((await ok("PUT", `/api/accounts/${acc.id}`, { cookie: staff, body: { active: false } })).active, false);
  await refused(400, "POST", "/api/bookings", { cookie: staff, body: { ...trip, ...passenger, payment: "account", account_id: acc.id } }, /active account/);
});

test("reports add up, and the spreadsheet export cannot run formulas", async () => {
  const risky = await ok("POST", "/api/bookings", { cookie: staff, body: { ...trip, ...passenger, passenger_name: '=HYPERLINK("http://evil.example","click")' } });
  await ok("POST", `/api/bookings/${risky.ref}/cancel`, { cookie: staff, body: { reason: "test" } });

  const day = store.today(clock);
  const rep = await ok("GET", `/api/report?from=${day}&to=${day}`, { cookie: staff });
  assert.equal(rep.completed, 4);
  assert.equal(rep.bookings, rep.by_hour.reduce((s: number, n: number) => s + n, 0));
  assert.equal(rep.by_hour.length, 24);
  assert.equal(rep.bookings, Object.values(rep.by_source).reduce((s: number, n: any) => s + n, 0));
  assert.ok(rep.by_source.web >= 1 && rep.by_source["ai-phone"] === 1 && rep.by_source.controller >= 5);
  assert.ok(rep.revenue > 0 && Math.abs(rep.average_fare - rep.revenue / 4) < 0.01);
  assert.ok(rep.average_wait_min > 0);
  await refused(400, "GET", `/api/report?from=${day}&to=2026-01-01`, { cookie: staff });
  await refused(400, "GET", `/api/bookings.csv?from=${encodeURIComponent('x"\r\ny')}&to=${day}`, { cookie: staff }, /YYYY-MM-DD/);
  await refused(400, "GET", `/api/statements?from=yesterday&to=${day}`, { cookie: staff });
  await refused(400, "GET", "/api/report?from=2026-13-45&to=2026-13-46", { cookie: staff }, /YYYY-MM-DD/);
  await refused(400, "GET", "/api/customers/%E0%A4%A", { cookie: staff }, /not valid/);

  const csv = await call("GET", `/api/bookings.csv?from=${day}&to=${day}`, { cookie: staff });
  assert.equal(csv.status, 200);
  assert.match(csv.headers.get("content-type") ?? "", /text\/csv/);
  const lines = csv.text.split("\n");
  assert.equal(lines[0], "ref,status,date,time,passenger,phone,pickup,dropoff,vehicle,payment,fare,waiting_charge,driver,source");
  assert.equal(lines.length - 1, rep.bookings);
  const row = lines.find((l) => l.includes(risky.ref))!;
  assert.ok(row.includes(`"'=HYPERLINK(""http://evil.example"",""click"")"`), row);
  assert.ok(lines.some((l) => l.includes(`"'+447700900777"`)), "phone numbers start with +, so they are guarded the same way");
});

test("logging out closes the door again", async () => {
  await ok("POST", "/driver-api/logout", { bearer: drivers.D03 });
  await refused(401, "GET", "/driver-api/state", { bearer: drivers.D03 });
  assert.equal(store.driverByCallsign("D03")!.status, "off", "logging out also ends the shift");
  await ok("POST", "/api/logout", { cookie: staff });
  await refused(401, "GET", "/api/board", { cookie: staff });
});

// Checks that the AI phone line (the taxi-voice-demo project next door) can use this system as its
// dispatch system, through its own unchanged connector. Skipped if that project is not alongside.

import assert from "node:assert/strict";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";

const connector = resolve("../taxi-voice-demo/src/dispatch/http.ts");
const available = existsSync(connector) && existsSync(resolve("../taxi-voice-demo/node_modules"));

test("the AI phone line books through this system", { skip: available ? false : "taxi-voice-demo is not installed alongside" }, async () => {
  const dataDir = mkdtempSync(join(tmpdir(), "taxi-dispatch-phone-"));
  Object.assign(process.env, { DATA_DIR: dataDir, ADMIN_PASSWORD: "pw", PARTNER_API_KEY: "phone-line-key", SEED_DEMO_DATA: "true", DEMO_FLEET: "false", DISPATCH_RULE: "" });
  const dispatch = await import("../src/server.js");
  const store = await import("../src/store.js");
  await dispatch.start(0, { tick: false });
  const port = (dispatch.server.address() as AddressInfo).port;
  // The three settings the phone line needs (its .env): which connector, where, and the key.
  Object.assign(process.env, { DISPATCH_ADAPTER: "http", DISPATCH_API_URL: `http://127.0.0.1:${port}/partner`, DISPATCH_API_KEY: "phone-line-key" });

  try {
    const { HttpDispatch } = await import(connector);
    const { registerAddress } = await import(resolve("../taxi-voice-demo/src/gazetteer.ts"));
    const line = new HttpDispatch();

    // A driver is on shift near the station and accepts jobs automatically.
    const call = async (path: string, body: unknown, bearer?: string) => (await fetch(`http://127.0.0.1:${port}${path}`, { method: "POST", headers: { "content-type": "application/json", ...(bearer ? { authorization: `Bearer ${bearer}` } : {}) }, body: JSON.stringify(body) })).json() as Promise<any>;
    const { token } = await call("/driver-api/login", { callsign: "D05", pin: "1234" });
    await call("/driver-api/position", { lat: 53.796, lng: -1.548 }, token);
    await call("/driver-api/shift", { status: "available", auto_accept: true }, token);

    // "Hello Sarah": the caller is recognised by her number, with her saved addresses.
    const caller = await line.lookupCaller("07700900123");
    assert.equal(caller.name, "Sarah Whitaker");
    assert.deepEqual(caller.saved.map((s: any) => s.label), ["Home", "Work"]);
    assert.equal(await line.lookupCaller("07700900999"), null, "an unknown number is simply a new caller");

    const pickup = registerAddress({ label: "Leeds Railway Station", lat: 53.795, lng: -1.5476, postcode: "LS1 4DY" });
    const dropoff = registerAddress({ label: "Headingley Stadium", lat: 53.8175, lng: -1.5822, postcode: "LS6 3DP" });
    const now = { label: "ASAP", at: new Date(), asap: true };

    const quote = await line.quote({ pickup, dropoff, when: now, vehicle_type: "saloon" });
    assert.ok(quote.fare > 5 && quote.fare < 15, `quoted £${quote.fare}`);
    assert.ok(quote.eta_minutes >= 2 && quote.eta_minutes <= 10, `car in ${quote.eta_minutes} minutes`);

    const booking = await line.createBooking({ pickup, dropoff, when: now, vehicle_type: "saloon", phone: "07700900123", passenger_name: "Sarah Whitaker", passengers: 1, payment: "card_in_car", notes: "Booked by the AI phone line", call_id: "CA-test" });
    assert.match(booking.ref, /^NB-\d+$/);
    assert.equal(booking.status, "driver_assigned", "the caller can be told a car is on its way before she hangs up");
    assert.deepEqual(booking.driver, { name: "Eddie", car: "blue Toyota Corolla", reg: "DEMO 05" });
    assert.equal(booking.fare, quote.fare);
    assert.ok(booking.eta_at > Date.now());
    const stored = store.getBooking(booking.ref)!;
    assert.equal(stored.source, "ai-phone", "the office can see which bookings the phone line took");
    assert.equal(stored.notes, "Booked by the AI phone line");
    assert.equal(stored.phone, "+447700900123");

    // A pre-booked job for tomorrow morning.
    const tomorrow = new Date(Date.now() + 20 * 3_600_000);
    const later = await line.createBooking({ pickup, dropoff, when: { label: "tomorrow", at: tomorrow, asap: false }, vehicle_type: "mpv", phone: "07700900123", passenger_name: "Sarah Whitaker", passengers: 6, payment: "cash" });
    assert.equal(later.status, "booked");
    assert.equal(later.pickup_at, tomorrow.getTime());
    assert.equal(later.vehicle_type, "mpv");

    // "Where's my taxi?" and "cancel it please".
    const mine = await line.activeBookings("07700900123");
    assert.deepEqual(mine.map((b: any) => b.ref).sort(), [booking.ref, later.ref].sort());
    assert.equal(mine.find((b: any) => b.ref === booking.ref).driver.reg, "DEMO 05");
    await assert.rejects(() => line.cancelBooking(booking.ref, "07700900456"), /different phone number/, "another caller cannot cancel her booking");
    await assert.rejects(() => line.cancelBooking("NB-999999", "07700900123"), /No booking found/);
    assert.equal((await line.cancelBooking(booking.ref, "07700900123")).status, "cancelled");
    assert.equal((await line.cancelBooking(later.ref, "07700900123")).status, "cancelled");
    assert.deepEqual(await line.activeBookings("07700900123"), []);

    // A refusal comes back in words the assistant can say.
    const leedsToLondon = registerAddress({ label: "Trafalgar Square", lat: 51.508, lng: -0.128 });
    await assert.rejects(() => line.quote({ pickup, dropoff: leedsToLondon, when: now, vehicle_type: "saloon" }), /outside the area we cover/);
  } finally {
    await dispatch.stop();
    store.db.close();
    rmSync(dataDir, { recursive: true, force: true });
  }
});

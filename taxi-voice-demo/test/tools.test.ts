// The assistant's actions and guardrails, without calling Claude: npm test
import { PORTS } from "./env.js";
import assert from "node:assert/strict";
import { config } from "../src/config.js";
import { findAddress, findLocal, resolveAddressId } from "../src/gazetteer.js";
import { runTool, TOOLS, CallSession, type ToolContext } from "../src/agent.js";
import { HttpDispatch } from "../src/dispatch/http.js";
import { seedDemoData } from "../src/dispatch/mock.js";
import { DispatchError } from "../src/dispatch/types.js";
import { normalisePhone, prettyPhone, toE164 } from "../src/phone.js";
import * as store from "../src/store.js";
import { londonLocalToDate, parsePickupTime } from "../src/time.js";
import { startStubs } from "./stubs.js";

const stubs = startStubs(PORTS.stubs);
let passed = 0;
async function test(name: string, fn: () => unknown) {
  await fn();
  passed++;
  console.log(`ok - ${name}`);
}

seedDemoData();
const ctx = (phone: string): ToolContext => ({ phone, callId: null, channel: "web" });
const KNOWN = ctx("07700900123");
const WITH_BOOKING = ctx("07700900456");
const WITHHELD = ctx("");

await test("phone numbers are normalised", () => {
  assert.equal(normalisePhone("+447700900123"), "07700900123");
  assert.equal(normalisePhone("07700 900123"), "07700900123");
  assert.equal(normalisePhone("anonymous"), "");
  assert.equal(normalisePhone("+266696687"), "");
  assert.equal(toE164("07700 900123"), "+447700900123");
  assert.equal(prettyPhone("+447700900123"), "07700 900123");
});

await test("London times convert correctly in winter and summer", () => {
  assert.equal(londonLocalToDate(2026, 12, 25, 7, 30).toISOString(), "2026-12-25T07:30:00.000Z");
  assert.equal(londonLocalToDate(2027, 7, 1, 7, 30).toISOString(), "2027-07-01T06:30:00.000Z");
  const now = new Date("2026-12-01T10:00:00Z");
  assert.equal((parsePickupTime("asap", now) as any).asap, true);
  assert.equal((parsePickupTime("2026-12-02T07:30", now) as any).label, "2026-12-02 07:30");
  assert.ok("error" in parsePickupTime("2026-11-30T07:30", now));
  assert.ok("error" in parsePickupTime("tomorrow morning", now));
});

await test("local nicknames resolve", () => {
  assert.equal(findLocal("Jimmy's")[0].address_id, "st-jamess");
  assert.equal(findLocal("the LGI")[0].address_id, "lgi");
  assert.equal(findLocal("LBA")[0].address_id, "lba");
  assert.equal(findLocal("train station")[0].address_id, "leeds-station");
  assert.equal(findLocal("the original oak in headingley")[0].address_id, "original-oak");
});

await test("streets need a house number", () => {
  const m = findLocal("Otley Road");
  assert.equal(m[0].needs_house_number, true);
  assert.equal(m[0].address_id, null);
  assert.equal(findLocal("12 Otley Road")[0].address_id, "otley-road-ls6#12");
});

await test("ambiguous streets return both areas", () => {
  const areas = findLocal("3 Station Road").map((m) => m.area);
  assert.ok(areas.includes("Horsforth") && areas.includes("Crossgates"));
  assert.equal(findLocal("3 Station Road Horsforth")[0].area, "Horsforth");
  assert.equal(findLocal("3 Station Road", "Crossgates")[0].area, "Crossgates");
});

await test("any postcode can be looked up, and needs a house number", async () => {
  const bare = await findAddress("LS8 2HH");
  assert.equal(bare.matches[0].needs_house_number, true);
  const full = await findAddress("7 ls82hh");
  assert.equal(full.matches[0].address_id, "pc-LS82HH#7");
  const r = resolveAddressId("pc-LS82HH#7")!;
  assert.equal(r.label, "7, LS8 2HH, Roundhay");
  assert.equal(r.district, "Leeds");
  assert.equal((await findAddress("ZZ9 9ZZ")).matches.length, 0);
  assert.match((await findAddress("some unknown cul de sac")).hint!, /postcode/);
});

await test("pickups outside the service area are refused", async () => {
  await findAddress("1 M1 1AE");
  const r = await runTool("get_quote", { pickup_address_id: "pc-M11AE#1", dropoff_address_id: "lba", pickup_time: "asap", vehicle_type: "saloon" }, KNOWN);
  assert.equal(r.isError, true);
  assert.match(String(r.result), /Manchester/);
  // ...but a long trip out of Leeds is fine
  assert.ok(!(await runTool("get_quote", { pickup_address_id: "lba", dropoff_address_id: "pc-M11AE#1", pickup_time: "asap", vehicle_type: "saloon" }, KNOWN)).isError);
});

await test("quote returns a sensible fare and ETA", async () => {
  const r = await runTool("get_quote", { pickup_address_id: "leeds-station", dropoff_address_id: "lba", pickup_time: "asap", vehicle_type: "saloon" }, KNOWN);
  const q = r.result as any;
  assert.ok(!r.isError);
  assert.ok(Number(q.estimated_fare_gbp) > 15 && Number(q.estimated_fare_gbp) < 30, q.estimated_fare_gbp);
  assert.ok(q.eta_minutes >= 3 && q.eta_minutes <= 15);
});

const booking = { passenger_name: "Sarah Whitaker", pickup_address_id: "stainbeck-lane-ls7#14", dropoff_address_id: "lgi", pickup_time: "asap", vehicle_type: "saloon", passengers: 1, payment: "card_in_car", confirmed_with_caller: true };

await test("booking refused without confirmation, or with too many passengers", async () => {
  assert.equal((await runTool("create_booking", { ...booking, confirmed_with_caller: false }, KNOWN)).isError, true);
  assert.equal((await runTool("create_booking", { ...booking, passengers: 6 }, KNOWN)).isError, true);
});

await test("confirmed booking is saved", async () => {
  const before = store.recentBookings(100).length;
  const r = await runTool("create_booking", booking, KNOWN);
  assert.ok(!r.isError, JSON.stringify(r.result));
  assert.match((r.result as any).booking_ref, /^LDS-\d+$/);
  assert.equal((r.result as any).confirmation_text, "not sent");
  assert.equal(store.recentBookings(100).length, before + 1);
  assert.equal(store.getBooking(r.bookingRef!)!.phone, "07700900123");
});

await test("withheld numbers must give a contact number, and cannot look up bookings", async () => {
  assert.equal((await runTool("create_booking", booking, WITHHELD)).isError, true);
  const r = await runTool("create_booking", { ...booking, contact_phone: "07700 900321" }, WITHHELD);
  assert.ok(!r.isError);
  assert.equal(store.getBooking(r.bookingRef!)!.phone, "07700900321");
  assert.equal((await runTool("get_booking_status", {}, WITHHELD)).isError, true);
});

await test("status and cancel only for the caller's own bookings", async () => {
  const s = (await runTool("get_booking_status", {}, WITH_BOOKING)).result as any;
  assert.equal(s.bookings.length, 1);
  assert.equal((await runTool("cancel_booking", { booking_ref: "LDS-4821", confirmed_with_caller: true }, KNOWN)).isError, true);
  assert.equal((await runTool("cancel_booking", { booking_ref: "LDS-4821", confirmed_with_caller: false }, WITH_BOOKING)).isError, true);
  assert.ok(!(await runTool("cancel_booking", { booking_ref: "LDS-4821", confirmed_with_caller: true }, WITH_BOOKING)).isError);
  assert.equal(store.getBooking("LDS-4821")!.status, "cancelled");
});

await test("transfer, lost property and end_call", async () => {
  assert.equal((await runTool("transfer_to_human", { reason: "complaint", summary: "Driver was late" }, KNOWN)).endsCall, "transferred");
  assert.equal(store.recentHandoffs()[0].summary, "Driver was late");
  assert.match(((await runTool("log_lost_property", { description: "black phone", journey_details: "last night" }, KNOWN)).result as any).ticket, /^LP-/);
  assert.equal((await runTool("end_call", { outcome: "done" }, KNOWN)).endsCall, "ended");
});

await test("bad input is rejected, not run", async () => {
  assert.equal((await runTool("get_quote", { pickup_address_id: "lgi" }, KNOWN)).isError, true);
  assert.equal((await runTool("nope", {}, KNOWN)).isError, true);
});

await test("tool schemas are plain JSON schema objects", () => {
  for (const t of TOOLS) {
    assert.equal((t.input_schema as any).type, "object");
    assert.equal("$schema" in (t.input_schema as any), false);
  }
});

await test("greetings disclose the assistant and use caller ID", async () => {
  store.wipeOperationalData();
  seedDemoData();
  const calls = await Promise.all(["07700900999", "+447700900123", "07700 900456", "anonymous"].map((phone) => CallSession.start({ phone, channel: "web" })));
  assert.match(calls[0].greeting, /automated booking assistant/);
  assert.match(calls[1].greeting, /^Hello Sarah.*from home/);
  assert.match(calls[2].greeting, /your car to Leeds Railway Station/);
  assert.equal(calls[3].phone, "");
  for (const c of calls) c.finish();
  assert.equal(store.listCalls().filter((c) => c.outcome === "abandoned").length, 4);
});

await test("HTTP dispatch adapter speaks the documented contract", async () => {
  config.dispatch.apiUrl = `http://127.0.0.1:${PORTS.stubs}/dispatch`;
  const http = new HttpDispatch();
  const caller = (await http.lookupCaller("07700900777"))!;
  assert.equal(caller.name, "Priya Shah");
  const home = resolveAddressId(caller.saved[0].address_id)!;
  assert.equal(home.label, "9 Park Lane, Roundhay, LS8 2EJ");
  assert.equal(await http.lookupCaller("07700900000"), null);
  const when = parsePickupTime("asap") as any;
  const req = { pickup: home, dropoff: resolveAddressId("lba")!, when, vehicle_type: "saloon" as const };
  assert.deepEqual(await http.quote(req), { fare: 12.4, eta_minutes: 6 });
  const b = await http.createBooking({ ...req, phone: "07700900777", passenger_name: "Priya", passengers: 2, payment: "cash" });
  assert.equal(b.ref, "VZ-1001");
  assert.equal(b.driver!.name, "Sam");
  assert.equal((await http.activeBookings("07700900777")).length, 1);
  assert.equal((await http.cancelBooking("VZ-1001", "07700900777")).status, "cancelled");
  config.dispatch.apiUrl = `http://127.0.0.1:${PORTS.stubs}/dispatch/down`;
  await assert.rejects(http.quote(req), (e) => e instanceof DispatchError && e.kind === "unavailable");
});

await test("old transcripts are deleted after the retention period", () => {
  store.startCallRecord({ id: "old-call", channel: "phone", phone: "07700900123" });
  store.addCallEvent("old-call", "caller", "hello");
  config.transcriptRetentionDays = -1;
  assert.ok(store.purgeOldData().transcripts >= 1);
  assert.equal(store.callEvents("old-call").length, 0);
  config.transcriptRetentionDays = 30;
});

stubs.close();
console.log(`\n${passed} tests passed`);

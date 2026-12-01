// Checks the mock dispatch tools without calling Claude: npm test
import assert from "node:assert/strict";
import { findAddress } from "../src/gazetteer.js";
import { runTool, TOOLS, greetingFor } from "../src/agent.js";
import { bookings, seed } from "../src/dispatch.js";

let passed = 0;
function test(name: string, fn: () => void) {
  fn();
  passed++;
  console.log(`ok - ${name}`);
}

seed();
const KNOWN = "07700 900123";
const WITH_BOOKING = "07700 900456";

test("local nicknames resolve", () => {
  assert.equal(findAddress("Jimmy's")[0].address_id, "st-jamess");
  assert.equal(findAddress("the LGI")[0].address_id, "lgi");
  assert.equal(findAddress("LBA")[0].address_id, "lba");
  assert.equal(findAddress("train station")[0].address_id, "leeds-station");
  assert.equal(findAddress("the original oak in headingley")[0].address_id, "original-oak");
});

test("streets need a house number", () => {
  const m = findAddress("Otley Road");
  assert.equal(m[0].needs_house_number, true);
  assert.equal(m[0].address_id, null);
  assert.equal(findAddress("12 Otley Road")[0].address_id, "otley-road-ls6#12");
});

test("ambiguous streets return both areas", () => {
  const areas = findAddress("3 Station Road").map((m) => m.area);
  assert.ok(areas.includes("Horsforth") && areas.includes("Crossgates"));
  assert.equal(findAddress("3 Station Road Horsforth")[0].area, "Horsforth");
  assert.equal(findAddress("3 Station Road", "Crossgates")[0].area, "Crossgates");
});

test("quote returns a sensible fare and ETA", () => {
  const r = runTool("get_quote", { pickup_address_id: "leeds-station", dropoff_address_id: "lba", pickup_time: "asap", vehicle_type: "saloon" }, KNOWN);
  const q = r.result as any;
  assert.ok(!r.isError);
  assert.ok(Number(q.estimated_fare_gbp) > 15 && Number(q.estimated_fare_gbp) < 30, q.estimated_fare_gbp);
  assert.ok(q.eta_minutes >= 3 && q.eta_minutes <= 15);
});

test("booking refused without confirmation", () => {
  const r = runTool("create_booking", { passenger_name: "Sarah", pickup_address_id: "stainbeck-lane-ls7#14", dropoff_address_id: "lgi", pickup_time: "asap", vehicle_type: "saloon", passengers: 1, payment: "cash", confirmed_with_caller: false }, KNOWN);
  assert.equal(r.isError, true);
});

test("booking refused for too many passengers", () => {
  const r = runTool("create_booking", { passenger_name: "Sarah", pickup_address_id: "lgi", dropoff_address_id: "arena", pickup_time: "asap", vehicle_type: "saloon", passengers: 6, payment: "cash", confirmed_with_caller: true }, KNOWN);
  assert.equal(r.isError, true);
});

test("confirmed booking lands on the board", () => {
  const before = bookings.length;
  const r = runTool("create_booking", { passenger_name: "Sarah Whitaker", pickup_address_id: "stainbeck-lane-ls7#14", dropoff_address_id: "lgi", pickup_time: "asap", vehicle_type: "saloon", passengers: 1, payment: "card_in_car", confirmed_with_caller: true }, KNOWN);
  assert.ok(!r.isError, JSON.stringify(r.result));
  assert.equal(bookings.length, before + 1);
  assert.match((r.result as any).booking_ref, /^LDS-\d+$/);
});

test("status and cancel only for the caller's own bookings", () => {
  const s = runTool("get_booking_status", {}, WITH_BOOKING).result as any;
  assert.equal(s.bookings.length, 1);
  const ref = bookings.find((b) => b.phone === WITH_BOOKING)!.ref;
  assert.equal(runTool("cancel_booking", { booking_ref: ref, confirmed_with_caller: true }, KNOWN).isError, true);
  assert.ok(!runTool("cancel_booking", { booking_ref: ref, confirmed_with_caller: true }, WITH_BOOKING).isError);
});

test("transfer and end_call end the AI's part of the call", () => {
  assert.equal(runTool("transfer_to_human", { reason: "complaint", summary: "Driver was late" }, KNOWN).endsCall, "transferred");
  assert.equal(runTool("end_call", { outcome: "done" }, KNOWN).endsCall, "ended");
});

test("bad input is rejected, not run", () => {
  assert.equal(runTool("get_quote", { pickup_address_id: "lgi" }, KNOWN).isError, true);
  assert.equal(runTool("nope", {}, KNOWN).isError, true);
});

test("tool schemas are plain JSON schema objects", () => {
  for (const t of TOOLS) {
    assert.equal((t.input_schema as any).type, "object");
    assert.equal("$schema" in (t.input_schema as any), false);
  }
});

test("greetings disclose the assistant and use caller ID", () => {
  seed();
  assert.match(greetingFor("07700 900999"), /automated booking assistant/);
  assert.match(greetingFor(KNOWN), /^Hello Sarah/);
  assert.match(greetingFor(WITH_BOOKING), /your car to Leeds Railway Station/);
});

console.log(`\n${passed} tests passed`);

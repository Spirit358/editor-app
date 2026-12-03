// The same assistant running on the US dumpster rental profile.
process.env.TEST_PROFILE = "profiles/us-dumpster-rental.json";
const { at } = await import("./env.js");
import assert from "node:assert/strict";
const { runTool } = await import("../src/agent.js");
const { setClock } = await import("../src/clock.js");
const { earliestDate, officeOpen } = await import("../src/dates.js");
const { normalisePhone, prettyPhone } = await import("../src/phone.js");
const { areaFor } = await import("../src/pricing.js");
const { seedDemoData } = await import("../src/seed.js");
const store = await import("../src/store.js");

let passed = 0;
async function test(name: string, fn: () => unknown) {
  await fn();
  passed++;
  console.log(`ok - ${name}`);
}
// 15:00 UTC on Thursday 3 December 2026 is 9am in Texas.
setClock(at("15:00"));
seedDemoData();
const ctx = (phone: string) => ({ phone: normalisePhone(phone), callId: null, channel: "web" as const, verified: new Set<string>() });
const run = async (name: string, input: unknown, phone = "(214) 555-0199") => runTool(name, input, ctx(phone));

await test("US phone numbers and zip codes", () => {
  assert.equal(normalisePhone("(214) 555-0123"), "+12145550123");
  assert.equal(normalisePhone("+1 214 555 0123"), "+12145550123");
  assert.equal(normalisePhone("12145550123"), "+12145550123");
  assert.equal(normalisePhone("+447700900123"), "");
  assert.equal(prettyPhone("+12145550123"), "(214) 555-0123");
  assert.equal((areaFor("75023") as any).area.surcharge, 0);
  assert.equal((areaFor("75214-1234") as any).area.surcharge, 40);
  assert.equal(areaFor("76102").ok, false); // Fort Worth: not covered
  assert.equal(areaFor("7502").ok, false);
});

await test("local time, hours and the same-day cut-off use the business's time zone", () => {
  assert.equal(officeOpen(), true);
  assert.equal(earliestDate(), "2026-12-03");
  setClock(at("03:00", "2026-12-04")); // 9pm Thursday in Texas
  assert.equal(officeOpen(), false);
  assert.equal(earliestDate(), "2026-12-04");
  setClock(at("15:00"));
});

await test("dumpster prices, heavy debris and street placement", async () => {
  const q = (await run("get_quote", { service: "hire", size_id: "20yd", postcode: "75024" })).result as any;
  assert.equal(q.total, "$449");
  assert.match(q.covers, /7 days\. Extra days are \$15 each/);
  assert.equal(q.price_note, "Prices are before sales tax.");
  assert.match(String((await run("get_quote", { service: "hire", size_id: "20yd", postcode: "75024", heavy_waste: true })).result), /cannot take heavy waste \(concrete, dirt, brick, block or rock\).*Offer 10-yard dumpster/);
  const street = (await run("get_quote", { service: "hire", size_id: "10yd", postcode: "75024", heavy_waste: true, on_road: true })).result as any;
  assert.equal(street.total, "$349"); // the customer arranges the city permit, so no permit charge
  assert.match(street.on_road, /permit from the city, which the customer arranges/);
  assert.match(street.earliest_date, /2026-12-03/);
  const junk = (await run("get_quote", { service: "clearance", size_id: "half_load", postcode: "75002", extra_items: [{ id: "mattress", quantity: 2 }] })).result as any;
  assert.equal(junk.total, "$459");
});

await test("an order and a late pickup on the US profile", async () => {
  const q = (await run("get_quote", { service: "hire", size_id: "15yd", postcode: "75024" })).result as any;
  const made = (await run("create_order", { quote_id: q.quote_id, date: "2026-12-07", slot: "pm", customer_name: "Chris Nguyen", address: "5501 Legacy Drive, Plano", postcode: "75024", waste_description: "Kitchen remodel debris", payment: "payment_link", confirmed_with_caller: true })).result as any;
  assert.equal(made.order_ref, "TY-1043");
  assert.match(made.booked, /15-yard dumpster, 5501 Legacy Drive, Plano, 75024, Monday, December 7, between noon and 5/);
  assert.equal(store.getOrder("TY-1043")!.phone, "+12145550199");
  // Maria's 20-yard went out on 1 December with 7 days included.
  const late = (await run("book_collection", { order_ref: "TY-1041", date: "2026-12-10", confirmed_with_caller: false }, "(214) 555-0123")).result as any;
  assert.equal(late.extra_days_charge, "2 extra days at $15: $30");
});

console.log(`\n${passed} tests passed`);
process.exit(0);

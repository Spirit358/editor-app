// The assistant's actions and guardrails, without calling Claude: npm test
import { at, PORTS } from "./env.js";
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { runTool, TOOLS, transferAvailable, type ToolContext } from "../src/agent.js";
import { setClock } from "../src/clock.js";
import { config } from "../src/config.js";
import { earliestDate, nextOpening, officeOpen } from "../src/dates.js";
import { ownerText, startNotifications, webhookSignature } from "../src/notify.js";
import { normalisePhone, prettyPhone } from "../src/phone.js";
import { areaFor, parsePostcode } from "../src/pricing.js";
import { loadProfile, profile } from "../src/profile.js";
import { seedDemoData } from "../src/seed.js";
import * as store from "../src/store.js";
import { startWebhookCatcher } from "./stubs.js";

let passed = 0;
async function test(name: string, fn: () => unknown) {
  await fn();
  passed++;
  console.log(`ok - ${name}`);
}

setClock(at("09:00")); // Thursday 3 December 2026, office open, before the same-day cut-off
seedDemoData();
const ctx = (phone: string): ToolContext => ({ phone: normalisePhone(phone), callId: null, channel: "web", verified: new Set() });
const SARAH = ctx("07700 900123"); // 6-yard skip on site, delivered Tue 24 Nov, price covers until Tue 8 Dec
const DEV = ctx("07700 900456"); // 4-yard delivery booked for Fri 4 Dec
const NEW = ctx("07700 900999");
const WITHHELD = ctx("");
const run = async (name: string, input: unknown, c = NEW) => runTool(name, input, c);
const quote = async (input: Record<string, unknown>) => ((await run("get_quote", { service: "hire", size_id: "6yd", postcode: "LS7 3QH", ...input })).result as any);
const orderInput = (quote_id: string, more: Record<string, unknown> = {}) => ({ quote_id, date: "2026-12-08", slot: "am", customer_name: "Alex Green", address: "7 Oak Road, Roundhay, Leeds", postcode: "LS7 3QH", waste_description: "Kitchen units", payment: "card_on_delivery", confirmed_with_caller: true, ...more });

await test("phone numbers are normalised", () => {
  assert.equal(normalisePhone("07700 900123"), "+447700900123");
  assert.equal(normalisePhone("+447700900123"), "+447700900123");
  assert.equal(normalisePhone("0113 496 0000"), "+441134960000");
  assert.equal(normalisePhone("anonymous"), "");
  assert.equal(normalisePhone("+266696687"), "");
  assert.equal(prettyPhone("+447700900123"), "07700 900123");
});

await test("postcodes are tidied and checked against the service area", () => {
  assert.deepEqual(parsePostcode("ls7 3qh"), { postcode: "LS7 3QH", outward: "LS7", full: true });
  assert.deepEqual(parsePostcode("LS8"), { postcode: "LS8", outward: "LS8", full: false });
  assert.equal(parsePostcode("seven"), null);
  const a = (pc: string) => areaFor(pc) as any;
  assert.equal(a("LS7 3QH").area.surcharge, 0);
  assert.equal(a("LS21 1AA").area.surcharge, 20); // outer zone
  assert.equal(a("BD1 1AA").area.surcharge, 20);
  assert.equal(a("BD10 9AA").ok, true);
  assert.equal(a("BD5 0AA").ok, false); // BD1 on the list must not let BD5 in
  assert.match(a("M1 1AE").message, /outside our area/);
});

await test("a business profile with mistakes is explained in plain words", () => {
  const bad = join(process.env.DATA_DIR!, "bad.json");
  writeFileSync(bad, JSON.stringify({ ...profile, containers: [{ ...profile.containers[0], price: "cheap" }], same_day_cutoff: "10am" }));
  assert.throws(() => loadProfile(bad), /has mistakes:[\s\S]*same_day_cutoff: use HH:MM[\s\S]*containers\.0\.price: /);
});

await test("the earliest date follows the cut-off, closed days and the permit wait", () => {
  assert.equal(earliestDate(), "2026-12-03"); // 9am Thursday: today
  assert.equal(earliestDate(true), "2026-12-07"); // permit: three working days (Fri, Sat, Mon)
  setClock(at("11:00"));
  assert.equal(earliestDate(), "2026-12-04"); // after the 10am cut-off: tomorrow
  setClock(at("13:00", "2026-12-05"));
  assert.equal(earliestDate(), "2026-12-07"); // Saturday afternoon: Monday
  setClock(at("15:00", "2026-12-24"));
  assert.equal(earliestDate(), "2026-12-29"); // Christmas closure
  setClock(at("09:00"));
});

await test("office hours decide whether a caller can be put through", () => {
  assert.equal(officeOpen(), true);
  setClock(at("18:00"));
  assert.equal(officeOpen(), false);
  assert.equal(nextOpening(), "tomorrow from 7:30am");
  assert.equal(transferAvailable("web"), false);
  setClock(at("13:00", "2026-12-05"));
  assert.equal(nextOpening(), "on Monday from 7:30am");
  setClock(at("06:00"));
  assert.equal(nextOpening(), "today from 7:30am");
  setClock(at("09:00"));
});

await test("prices come from the profile: size, permit, zone and extra items", async () => {
  const q = await quote({});
  assert.equal(q.total, "£270");
  assert.match(q.covers, /14 days\. Extra days are £5 each/);
  assert.match(q.earliest_date, /Thursday 3 December \(2026-12-03\)/);
  const road = await quote({ on_road: true });
  assert.deepEqual(road.price_lines, ["6-yard builders skip: £270", "Road permit: £45"]);
  assert.equal(road.total, "£315");
  assert.match(road.earliest_date, /2026-12-07/);
  assert.equal((await quote({ postcode: "BD1 1AA" })).total, "£290");
  assert.equal((await quote({ extra_items: [{ id: "mattress", quantity: 2 }, { id: "fridge_freezer", quantity: 1 }] })).total, "£365");
  const part = await quote({ postcode: "LS8" });
  assert.match(part.before_booking, /part postcode/);
  const van = (await run("get_quote", { service: "clearance", size_id: "half_load", postcode: "LS6 1LJ" })).result as any;
  assert.equal(van.total, "£200");
  assert.match(van.covers, /estimate/);
});

await test("quotes we should not give are refused with a reason", async () => {
  const heavy = await run("get_quote", { service: "hire", size_id: "12yd", postcode: "LS7 3QH", heavy_waste: true });
  assert.ok(heavy.isError);
  assert.match(String(heavy.result), /cannot take heavy waste.*Offer 2-yard mini skip/);
  assert.match(String((await run("get_quote", { service: "hire", size_id: "12yd", postcode: "LS7 3QH", on_road: true })).result), /too big to go on the road/);
  assert.match(String((await run("get_quote", { service: "hire", size_id: "6yd", postcode: "M1 1AE" })).result), /outside our area.*Do not quote or book/);
  assert.ok((await run("get_quote", { service: "hire", size_id: "40yd", postcode: "LS7 3QH" })).isError); // not a size we sell
  assert.ok((await run("get_quote", { service: "hire", size_id: "6yd", postcode: "LS7 3QH", extra_items: [{ id: "piano", quantity: 1 }] })).isError);
});

await test("an order needs a yes, a full postcode, a free day and a number to ring", async () => {
  const q = await quote({});
  assert.match(String((await run("create_order", orderInput(q.quote_id, { confirmed_with_caller: false }))).result), /read the order back/);
  assert.match(String((await run("create_order", orderInput(q.quote_id, { postcode: "LS7" }))).result), /only part of the postcode/);
  assert.match(String((await run("create_order", orderInput(q.quote_id, { date: "2026-12-06" }))).result), /do not deliver or collect on Sunday 6 December.*Next free days: Monday 7 December/);
  assert.match(String((await run("create_order", orderInput(q.quote_id, { date: "2026-12-01" }))).result), /in the past/);
  assert.match(String((await run("create_order", orderInput(q.quote_id, { postcode: "BD1 1AA" }))).result), /price for BD1 1AA is different/);
  assert.match(String((await run("create_order", orderInput(q.quote_id), WITHHELD)).result), /number is withheld/);
  assert.match(String((await run("create_order", orderInput("Q-ZZZZZ"))).result), /Call get_quote again/);
  assert.ok((await run("create_order", orderInput(q.quote_id, { payment: "bitcoin" }))).isError);
  const road = await quote({ on_road: true });
  assert.match(String((await run("create_order", orderInput(road.quote_id, { date: "2026-12-04" }))).result), /road permit takes about 3 working days/);
});

await test("a confirmed order is saved at the quoted price, and a repeat is not booked twice", async () => {
  const q = await quote({ extra_items: [{ id: "mattress", quantity: 1 }] });
  const out = await run("create_order", orderInput(q.quote_id, { site_notes: "On the drive, right-hand side" }));
  const r = out.result as any;
  assert.equal(r.order_ref, "TY-1043");
  assert.equal(r.total, "£295");
  assert.match(r.booked, /6-yard builders skip, 7 Oak Road, Roundhay, Leeds, LS7 3QH, Tuesday 8 December, between 8 and 12/);
  assert.equal(r.confirmation_text, "not sent");
  assert.equal(out.orderRef, "TY-1043");
  const o = store.getOrder("ty 1043")!; // however the caller says it
  assert.equal(o.total, 295);
  assert.equal(o.status, "booked");
  assert.equal(o.source, "ai");
  assert.equal(o.phone, "+447700900999");
  assert.equal(store.getCustomer("07700900999")!.name, "Alex Green");
  assert.equal(((await run("create_order", orderInput(q.quote_id))).result as any).order_ref, "TY-1043");
  const other = await run("create_order", orderInput(q.quote_id, { contact_phone: "07700 900222" }), WITHHELD);
  assert.equal((other.result as any).order_ref, "TY-1044");
});

await test("a full day is not offered", async () => {
  const before = profile.daily_job_capacity;
  profile.daily_job_capacity = 2; // two jobs are already in for Tuesday 8 December
  const r = (await run("check_date", { date: "2026-12-08" })).result as any;
  assert.equal(r.available, false);
  assert.match(r.why, /fully booked/);
  assert.match(r.next_free_dates[0], /Wednesday 9 December/);
  profile.daily_job_capacity = before;
  assert.equal(((await run("check_date", { date: "2026-12-08" })).result as any).available, true);
});

await test("callers only hear about their own orders", async () => {
  const mine = (await run("find_orders", {}, SARAH)).result as any;
  assert.equal(mine.orders.length, 1);
  assert.match(mine.orders[0].status, /on site since Tuesday 24 November/);
  assert.equal(mine.orders[0].price_covers_until, "Tuesday 8 December");
  assert.equal(mine.orders[0].exchange_price, "£270");
  const stranger = ctx("07700 900777");
  assert.ok((await run("book_collection", { order_ref: "TY-1041", date: "2026-12-04", confirmed_with_caller: true }, stranger)).isError);
  assert.match(String((await run("find_orders", { order_ref: "TY-1041" }, stranger)).result), /different number.*postcode/);
  assert.match(String((await run("find_orders", { order_ref: "TY-1041", postcode: "LS1 1AA" }, stranger)).result), /does not match/);
  assert.equal(store.getOrder("TY-1041")!.status, "on_hire");
  // The right reference and postcode unlock that one order for the rest of the call.
  assert.equal(((await run("find_orders", { order_ref: "T Y 1041", postcode: "ls73qh" }, stranger)).result as any).orders.length, 1);
  assert.equal(((await run("book_collection", { order_ref: "TY-1041", date: "2026-12-04", confirmed_with_caller: false }, stranger)).result as any).not_booked_yet, true);
});

await test("a collection is checked first, then booked, with extra days charged", async () => {
  const early = (await run("book_collection", { order_ref: "TY-1041", date: "2026-12-04", confirmed_with_caller: false }, SARAH)).result as any;
  assert.equal(early.extra_days_charge, "none");
  const late = (await run("book_collection", { order_ref: "TY-1041", date: "2026-12-14", confirmed_with_caller: false }, SARAH)).result as any;
  assert.equal(late.extra_days_charge, "6 extra days at £5: £30");
  assert.equal(store.getOrder("TY-1041")!.status, "on_hire"); // nothing booked yet
  assert.equal(((await run("book_collection", { order_ref: "TY-1041", date: "2026-12-06", confirmed_with_caller: true }, SARAH)).result as any).not_booked, true); // Sunday
  const done = await run("book_collection", { order_ref: "TY-1041", date: "2026-12-14", confirmed_with_caller: true }, SARAH);
  assert.equal(done.resolved, true);
  const o = store.getOrder("TY-1041")!;
  assert.equal(o.status, "collection_booked");
  assert.equal(o.collection_date, "2026-12-14");
  assert.equal(o.extra_charge, 30);
  assert.match(ownerText("collection_booked", o)!, /Collection TY-1041: 6-yard builders skip, 14 Stainbeck Lane.*Mon 14 Dec\. Extra days £30\. Sarah Whitaker 07700 900123/);
  // Not delivered yet: nothing to collect.
  assert.match(String((await run("book_collection", { order_ref: "TY-1042", date: "2026-12-08", confirmed_with_caller: true }, DEV)).result), /has not been delivered yet/);
});

await test("an exchange books the collection and a new delivery at the list price", async () => {
  seedDemoData(); // put Sarah's skip back on site
  const preview = (await run("book_exchange", { order_ref: "TY-1041", date: "2026-12-07", confirmed_with_caller: false }, SARAH)).result as any;
  assert.equal(preview.exchange_price, "£270");
  const done = (await run("book_exchange", { order_ref: "TY-1041", date: "2026-12-07", confirmed_with_caller: true }, SARAH)).result as any;
  const fresh = store.getOrder(done.new_order_ref)!;
  assert.equal(fresh.exchange_of, "TY-1041");
  assert.equal(fresh.date, "2026-12-07");
  assert.equal(fresh.total, 270);
  assert.equal(store.getOrder("TY-1041")!.status, "collection_booked");
});

await test("an order can be cancelled before its day, with a check first", async () => {
  assert.match(String((await run("cancel_order", { order_ref: "TY-1041", confirmed_with_caller: true }, SARAH)).result), /cannot be cancelled.*book_collection/);
  assert.equal(((await run("cancel_order", { order_ref: "TY-1042", confirmed_with_caller: false }, DEV)).result as any).not_cancelled_yet, true);
  assert.equal(store.getOrder("TY-1042")!.status, "booked");
  setClock(at("09:00", "2026-12-04")); // on the day itself the lorry may be on its way
  assert.match(String((await run("cancel_order", { order_ref: "TY-1042", confirmed_with_caller: true }, DEV)).result), /due today/);
  setClock(at("09:00"));
  assert.equal(((await run("cancel_order", { order_ref: "TY-1042", confirmed_with_caller: true }, DEV)).result as any).cancelled, "TY-1042");
  assert.equal(store.getOrder("TY-1042")!.status, "cancelled");
  assert.equal(store.activeOrdersFor("07700900456").length, 0);
});

await test("messages and transfers follow office hours", async () => {
  assert.match(String((await run("take_message", { topic: "other", caller_name: "Sam", summary: "Wants a call" }, WITHHELD)).result), /No number to ring back on/);
  const open = await run("transfer_to_human", { reason: "complaint", summary: "Late delivery" }, SARAH);
  assert.equal(open.endsCall, "transferred");
  setClock(at("19:30"));
  const shut = await run("transfer_to_human", { reason: "complaint", summary: "Late delivery" }, SARAH);
  assert.ok(shut.isError);
  assert.match(String(shut.result), /office is closed\. It opens tomorrow from 7:30am.*take_message/);
  assert.equal((await run("transfer_to_human", { reason: "emergency_or_safety", summary: "Skip on fire" }, SARAH)).endsCall, "transferred");
  const msg = await run("take_message", { topic: "trade_account_or_regular_work", caller_name: "Jo Marsh", summary: "Builder, wants a trade account for three sites", urgent: false }, NEW);
  assert.equal(msg.messageTaken, true);
  assert.match((msg.result as any).tell_caller, /when it opens, tomorrow from 7:30am/);
  const saved = store.recentMessages().find((m) => m.kind === "callback")!;
  assert.equal(saved.done, false);
  assert.match(saved.summary, /^Jo Marsh: Builder/);
  setClock(at("09:00"));
});

await test("new orders and messages are sent to the business's own web address, signed", async () => {
  const hook = startWebhookCatcher(PORTS.hook);
  config.webhookUrl = `http://127.0.0.1:${PORTS.hook}/orders`;
  config.webhookSecret = "s3cret";
  startNotifications();
  const q = await quote({ postcode: "LS6 1LJ" });
  const r = (await run("create_order", orderInput(q.quote_id, { postcode: "LS6 1LJ", date: "2026-12-09" }), ctx("07700 900333"))).result as any;
  await run("take_message", { topic: "other", caller_name: "Pat", summary: "Asked about a waste transfer note" }, ctx("07700 900333"));
  for (let i = 0; i < 50 && hook.received.length < 2; i++) await new Promise((res) => setTimeout(res, 20));
  const [first, second] = hook.received;
  assert.equal(first.json.event, "order.created");
  assert.equal(first.json.order.ref, r.order_ref);
  assert.equal(first.json.order.total, 270);
  assert.equal(first.headers["x-signature"], webhookSignature("s3cret", first.raw));
  assert.equal(second.json.event, "message.created");
  assert.match(ownerText("created", first.json.order)!, /^New order TY-\d+: 6-yard builders skip, 7 Oak Road, Roundhay, Leeds, LS6 1LJ, Wed 9 Dec am, £270, card on delivery\. Alex Green 07700 900333$/);
  config.webhookUrl = "";
  hook.server.close();
});

await test("bad input from the model is rejected, and every action has a schema", async () => {
  assert.ok((await run("get_quote", { service: "hire" })).isError);
  assert.ok((await run("create_order", { quote_id: "Q-1" })).isError);
  assert.ok((await run("delete_everything", {})).isError);
  assert.equal(TOOLS.length, 10);
  for (const t of TOOLS) assert.equal((t.input_schema as any).type, "object");
});

console.log(`\n${passed} tests passed`);
process.exit(0);

// A demonstration profile made from one row of the prospect sheet. The firm here is made up.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
const { buildDemoProfile, findRow, parseCsv, slug } = await import("../src/demo-profile.js");

let passed = 0;
async function test(name: string, fn: () => unknown) {
  await fn();
  passed++;
  console.log(`ok - ${name}`);
}

const SHEET = `﻿Rank,Firm,Registered postcode,Services seen,Sizes seen,Message
1,Northgate Skips & Grab,HG1 2AB,"skip hire, grab hire, aggregates",4 to 8 yard,"Hi,

A message with a comma, a ""quote"" and line breaks."
2,Harbour Skip Hire,YO11 1AA,"skip hire, rubbish clearance",,Hello
3,Harbour Waste,YO12 1AA,skip hire,2 to 40 yard,Hello
`;
const rows = parseCsv(SHEET);
const example = JSON.parse(readFileSync("profiles/uk-skip-hire.json", "utf8"));

await test("the prospect sheet is read, and a firm is found by rank or by name", () => {
  assert.equal(rows.length, 3);
  assert.equal(rows[0]["Message"], 'Hi,\n\nA message with a comma, a "quote" and line breaks.');
  assert.equal(findRow(rows, "1")["Firm"], "Northgate Skips & Grab");
  assert.equal(findRow(rows, "northgate")["Rank"], "1");
  assert.throws(() => findRow(rows, "harbour"), /matches 2 firms: 2 Harbour Skip Hire, 3 Harbour Waste/);
  assert.throws(() => findRow(rows, "nobody"), /No firm on the sheet/);
  assert.equal(slug("Northgate Skips & Grab"), "northgate-skips-and-grab");
});

const made = buildDemoProfile(example, rows[0]);
await test("the demonstration profile carries the firm's name, area, sizes and services", () => {
  assert.equal(made.business_name, "Northgate Skips & Grab");
  assert.equal(made.ref_prefix, "NSG");
  assert.deepEqual(made.service_area.postcode_prefixes, ["HG"]);
  assert.deepEqual(made.containers.map((c: any) => c.id), ["4yd", "6yd", "8yd"]);
  assert.deepEqual(made.other_services.map((s: any) => s.id), ["grab_hire", "aggregates"]);
  assert.equal(made.clearance.enabled, false);
  assert.match(made.demo_notice, /demonstration built for Northgate Skips & Grab/);
  assert.equal(example.business_name, "Tidy Yard Skips"); // the example itself is untouched
  const second = buildDemoProfile(example, rows[1]);
  assert.equal(second.clearance.enabled, true);
  assert.equal(second.containers.length, example.containers.length); // no sizes seen: keep them all
  assert.deepEqual(second.other_services, []);
});

// Run the assistant on the profile just made.
const dir = join(process.env.TMPDIR || "/tmp", `waste-demo-${process.pid}`);
mkdirSync(dir, { recursive: true });
const file = join(dir, "northgate.json");
writeFileSync(file, JSON.stringify(made));
process.env.TEST_PROFILE = file;
const { at } = await import("./env.js");
const { CallSession, runTool, STATIC_SYSTEM } = await import("../src/agent.js");
const { setClock } = await import("../src/clock.js");
const { seedDemoData } = await import("../src/seed.js");
const store = await import("../src/store.js");
setClock(at("19:30")); // Thursday evening, office shut
seedDemoData();

await test("every call on a demonstration profile says it is a demonstration", async () => {
  const call = await CallSession.start({ phone: "07700 900999", channel: "web" });
  assert.match(call.greeting, /you're through to Northgate Skips & Grab\. I'm the automated assistant\. This is a demonstration built for Northgate Skips & Grab\. The prices are examples, and nothing booked on this call is real\. The office is closed just now/);
  assert.match(STATIC_SYSTEM, /This line is a demonstration, not the firm's live line/);
});

await test("services only the office can price are offered and taken as quote requests", async () => {
  assert.match(STATIC_SYSTEM, /only the office can price them:\n- grab lorry hire: .* Find out: what the material is/);
  assert.match(STATIC_SYSTEM, /- aggregates and topsoil:/);
  assert.doesNotMatch(STATIC_SYSTEM, /roll-on roll-off|wait and load/); // this firm does not offer them
  assert.match(STATIC_SYSTEM, /call take_message with topic quote_request/);
  const ctx = { phone: "+447700900999", callId: null, channel: "web" as const, verified: new Set<string>() };
  const msg = await runTool("take_message", { topic: "quote_request", caller_name: "Lee Carr", summary: "Grab lorry: about ten tonnes of soil, HG2 7QR, lorry can reach it, wants Monday" }, ctx);
  assert.equal(msg.messageTaken, true);
  assert.equal(msg.summary, "Message taken: quote request");
  assert.equal(store.recentMessages()[0].topic, "quote_request");
  assert.equal(((await runTool("get_quote", { service: "hire", size_id: "6yd", postcode: "HG2 7QR", on_road: false, heavy_waste: false }, ctx)).result as any).total !== undefined, true);
  assert.ok((await runTool("get_quote", { service: "hire", size_id: "6yd", postcode: "LS7 3QH", on_road: false, heavy_waste: false }, ctx)).isError); // outside this firm's area
  assert.ok((await runTool("get_quote", { service: "hire", size_id: "12yd", postcode: "HG2 7QR", on_road: false, heavy_waste: false }, ctx)).isError); // not a size this firm showed
});

console.log(`\n${passed} demonstration-profile checks passed`);
process.exit(0);

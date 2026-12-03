// A simulated phone line: this test plays the part of Twilio, and a scripted stand-in plays Claude.
import { at, PORTS } from "./env.js";
import assert from "node:assert/strict";
import { WebSocket } from "ws";
import { setClock } from "../src/clock.js";
import { config } from "../src/config.js";
import { twilioSignature } from "../src/twilio.js";
import * as store from "../src/store.js";
import { startFakeClaude } from "./stubs.js";

setClock(at("09:00")); // Thursday 3 December 2026, office open
const claude = startFakeClaude(PORTS.claude);
await import("../src/server.js");
await new Promise((r) => setTimeout(r, 300));

const BASE = `http://127.0.0.1:${PORTS.app}`;
const AUTH = { authorization: "Basic " + Buffer.from("admin:pw").toString("base64") };
let passed = 0;
async function test(name: string, fn: () => unknown) {
  await fn();
  passed++;
  console.log(`ok - ${name}`);
}

async function twilioPost(path: string, params: Record<string, string>, sign = true) {
  const res = await fetch(BASE + path, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded", ...(sign ? { "x-twilio-signature": twilioSignature("test-token", "https://test.example" + path, params) } : {}) },
    body: new URLSearchParams(params),
  });
  return { status: res.status, text: await res.text() };
}

let sidCounter = 0;
/** Ring the number and open the live connection, as Twilio would. */
async function ring(from: string) {
  const callSid = `CA${String(++sidCounter).padStart(32, "0")}`;
  const { status, text: twiml } = await twilioPost("/twilio/voice", { CallSid: callSid, From: from, To: "+441135550000" });
  assert.equal(status, 200);
  const token = twiml.match(/<Parameter name="token" value="(\w+)"/)?.[1];
  assert.ok(token, "TwiML should carry a one-time token: " + twiml);
  const ws = new WebSocket(`ws://127.0.0.1:${PORTS.app}/twilio/relay`);
  const inbox: any[] = [];
  let notify: (() => void) | null = null;
  ws.on("message", (m) => {
    inbox.push(JSON.parse(m.toString()));
    notify?.();
  });
  await new Promise((r) => ws.on("open", r));
  ws.send(JSON.stringify({ type: "setup", callSid, from, to: "+441135550000", customParameters: { token } }));
  const waitFor = async (pred: (m: any) => boolean, ms = 8000) => {
    const deadline = Date.now() + ms;
    for (;;) {
      const i = inbox.findIndex(pred);
      if (i >= 0) return inbox.splice(0, i + 1);
      if (Date.now() > deadline) throw new Error("timed out waiting; got " + JSON.stringify(inbox));
      await new Promise<void>((r) => {
        notify = r;
        setTimeout(r, 100);
      });
    }
  };
  return {
    callSid,
    twiml,
    ws,
    say: (voicePrompt: string) => ws.send(JSON.stringify({ type: "prompt", voicePrompt, lang: "en-GB", last: true })),
    send: (m: unknown) => ws.send(JSON.stringify(m)),
    /** Everything the assistant says until it finishes its turn. */
    reply: async () => (await waitFor((m) => m.type === "text" && m.last === true)).filter((m) => m.type === "text").map((m) => m.token).join(""),
    ended: async () => (await waitFor((m) => m.type === "end")).at(-1),
    hangupTwiml: async (extra: Record<string, string> = {}) => (await twilioPost("/twilio/handoff", { CallSid: callSid, SessionStatus: "ended", ...extra })).text,
  };
}
const callRecord = (sid: string) => store.listCalls(200).find((c) => c.twilio_sid === sid)!;

await test("webhooks without a valid Twilio signature are rejected", async () => {
  assert.equal((await twilioPost("/twilio/voice", { CallSid: "CAx", From: "+447700900456" }, false)).status, 403);
});

await test("dashboard and its data need the password; the health check does not", async () => {
  assert.equal((await fetch(BASE + "/")).status, 401);
  assert.equal((await fetch(BASE + "/api/admin/calls")).status, 401);
  assert.equal((await fetch(BASE + "/api/admin/calls", { headers: { authorization: "Basic " + Buffer.from("admin:wrong").toString("base64") } })).status, 401);
  assert.equal((await fetch(BASE + "/api/admin/calls", { headers: AUTH })).status, 200);
  assert.equal((await fetch(BASE + "/healthz")).status, 200);
  assert.equal((await fetch(BASE + "/style.css")).status, 401);
});

await test("a caller asks when their skip is coming, interrupts, and says goodbye", async () => {
  const call = await ring("+447700900456");
  assert.match(call.twiml, /<ConversationRelay [^>]*url="wss:\/\/test\.example\/twilio\/relay"/);
  assert.match(call.twiml, /welcomeGreeting="Hello Dev, you&apos;re through to Tidy Yard Skips\. I&apos;m the automated assistant\. Are you calling about your skip delivery on Friday 4 December\?"/);
  assert.match(call.twiml, /language="en-GB"/);
  assert.match(call.twiml, /hints="[^"]*plasterboard[^"]*6-yard builders skip/);
  assert.match(call.twiml, /<Connect action="https:\/\/test\.example\/twilio\/handoff">/);

  call.say("when is my skip coming");
  assert.match(await call.reply(), /Let me check that for you\..*Friday morning/s);

  call.send({ type: "interrupt", utteranceUntilInterrupt: "Your skip is coming on", durationUntilInterruptMs: 900 });
  call.say("ok thanks bye");
  assert.match(await call.reply(), /Thanks for calling/);
  const end = await call.ended();
  assert.equal(JSON.parse(end.handoffData).action, "hangup");
  assert.match(await call.hangupTwiml({ HandoffData: end.handoffData }), /<Hangup\/>/);

  const req = claude.requests.at(-1);
  const lastUser = req.messages.findLast((m: any) => typeof m.content === "string");
  assert.match(lastUser.content, /Phone system note: The caller interrupted you\. They only heard: "Your skip is coming on"/);
  // What the assistant was told about this call.
  const system = req.system.map((b: any) => b.text).join("\n");
  assert.match(system, /id 6yd: 6-yard builders skip/);
  assert.doesNotMatch(req.system[0].text, /£(160|220|270|310|390)/); // the price list is not in the instructions: prices only come from get_quote
  assert.match(system, /Calendar: today Thu 3 Dec = 2026-12-03; tomorrow Fri 4 Dec = 2026-12-04;.*Sun 6 Dec = 2026-12-06 \(no deliveries\)/);
  assert.match(system, /The office is open now\./);
  assert.match(system, /Orders from this number: \[\{"ref":"TY-1042"/);
  const rec = callRecord(call.callSid);
  assert.equal(rec.outcome, "completed");
  assert.equal(rec.channel, "phone");
  assert.equal(rec.summary, "done");
  assert.ok(rec.llm_usd > 0);
  const kinds = store.callEvents(rec.id).map((e) => e.kind);
  assert.ok(kinds.includes("caller") && kinds.includes("assistant") && kinds.includes("tool"));
});

await test("a caller who gets a price and hangs up is logged as a quote to chase", async () => {
  const call = await ring("+447700900999");
  call.say("how much is a six yard skip in LS8");
  assert.match(await call.reply(), /two hundred and seventy pounds/);
  call.ws.close();
  await new Promise((r) => setTimeout(r, 200));
  const rec = callRecord(call.callSid);
  assert.equal(rec.outcome, "quoted");
  assert.equal(rec.quoted, 270);
  assert.equal(rec.order_ref, null);
});

await test("an order taken by phone is recorded against the call", async () => {
  const call = await ring("+447700900999");
  call.say("how much is a six yard skip in LS8");
  await call.reply();
  call.say("yes book it");
  assert.match(await call.reply(), /booked in/);
  call.ws.close(); // caller hangs up without saying goodbye
  await new Promise((r) => setTimeout(r, 200));
  const rec = callRecord(call.callSid);
  assert.equal(rec.outcome, "booked");
  const o = store.getOrder(rec.order_ref!)!;
  assert.equal(o.call_id, rec.id);
  assert.equal(o.total, 270);
  assert.equal(o.date, "2026-12-08");
  assert.equal(o.postcode, "LS8 2HH");
  assert.match(await call.hangupTwiml(), /<Hangup\/>/);
});

await test("a complaint in office hours is put through to the human line", async () => {
  const call = await ring("+447700900123");
  call.say("I want to complain about my delivery");
  assert.match(await call.reply(), /putting you through/);
  const end = await call.ended();
  assert.deepEqual(JSON.parse(end.handoffData), { action: "transfer", reason: "complaint", summary: "Driver cracked a paving slab on delivery" });
  assert.match(await call.hangupTwiml({ HandoffData: end.handoffData }), /<Dial[^>]*>\+441130000000<\/Dial>/);
  assert.equal(callRecord(call.callSid).outcome, "transferred");
});

await test("out of hours the same complaint becomes a message for the office", async () => {
  setClock(at("20:00"));
  const call = await ring("+447700900123");
  assert.match(call.twiml, /The office is closed just now, but I can still give you a price/);
  call.say("I want to complain about my delivery");
  assert.match(await call.reply(), /putting you through.*office is closed.*ring you back/s);
  call.say("no that's all, bye");
  await call.reply();
  await call.ended();
  assert.match(await call.hangupTwiml(), /<Hangup\/>/);
  const rec = callRecord(call.callSid);
  assert.equal(rec.outcome, "message");
  const m = store.recentMessages()[0];
  assert.equal(m.kind, "callback");
  assert.equal(m.topic, "complaint");
  assert.equal(m.done, false);
  assert.equal(m.phone, "+447700900123");
  setClock(at("09:00"));
});

await test("pressing 0 reaches a person in hours, and the assistant out of hours", async () => {
  const call = await ring("+447700900999");
  call.send({ type: "dtmf", digit: "0" });
  assert.match(await call.reply(), /putting you through/);
  await call.ended();
  assert.match(await call.hangupTwiml(), /<Dial/);
  assert.equal(store.recentMessages()[0].topic, "caller_request");

  setClock(at("20:00"));
  const late = await ring("+447700900999");
  late.send({ type: "dtmf", digit: "0" });
  assert.match(await late.reply(), /office is closed at the moment\. Can I take a message/);
  assert.match(claude.requests.at(-1).messages.at(-1).content, /Phone system note: The caller pressed 0 on their keypad to ask for a person\.\]\n\(pressed 0\)/);
  late.ws.close();
  setClock(at("09:00"));
});

await test("if the assistant fails twice the caller is handed to a person", async () => {
  const call = await ring("+447700900999");
  call.say("boom");
  await call.reply(); // end of the failed turn
  assert.match(await call.reply(), /didn't catch that/);
  call.say("boom again");
  await call.reply();
  assert.match(await call.reply(), /putting you through/);
  await call.ended();
  assert.match(await call.hangupTwiml(), /<Dial/);
  assert.equal(callRecord(call.callSid).outcome, "transferred");
});

await test("when the caller speaks again, the earlier answer is dropped", async () => {
  const call = await ring("+447700900123");
  call.say("slow question");
  await new Promise((r) => setTimeout(r, 200));
  call.say("actually never mind, bye");
  const heard = await call.reply();
  assert.doesNotMatch(heard, /never be heard/);
  assert.match(heard, /Thanks for calling/);
  await call.ended();
});

await test("a silent caller is asked once, then the call is ended", async () => {
  config.idleSeconds = 0.3;
  const call = await ring("+447700900888");
  assert.match(await call.reply(), /still there/);
  assert.match(await call.reply(), /can't hear anyone/);
  assert.equal(JSON.parse((await call.ended()).handoffData).action, "hangup");
  config.idleSeconds = 20;
  assert.equal(callRecord(call.callSid).outcome, "abandoned");
});

await test("a failed phone session, or one we know nothing about, goes to a person", async () => {
  assert.match((await twilioPost("/twilio/handoff", { CallSid: "CAunknown", SessionStatus: "failed", ErrorCode: "64105" })).text, /<Say[^>]*>Sorry about that.*<Dial/s);
});

await test("a live connection with the wrong token is refused", async () => {
  const ws = new WebSocket(`ws://127.0.0.1:${PORTS.app}/twilio/relay`);
  await new Promise((r) => ws.on("open", r));
  const closed = new Promise<number>((r) => ws.on("close", (code) => r(code)));
  ws.send(JSON.stringify({ type: "setup", callSid: "CAnope", customParameters: { token: "guess" } }));
  assert.equal(await closed, 1008);
});

await test("the off switch sends calls straight to the human line", async () => {
  const off = await fetch(BASE + "/api/admin/ai-enabled", { method: "POST", headers: { ...AUTH, "content-type": "application/json" }, body: JSON.stringify({ enabled: false }) });
  assert.equal(off.status, 200);
  const { text } = await twilioPost("/twilio/voice", { CallSid: "CAoff", From: "+447700900123" });
  assert.match(text, /<Dial[^>]*>\+441130000000<\/Dial>/);
  assert.doesNotMatch(text, /ConversationRelay/);
  await fetch(BASE + "/api/admin/ai-enabled", { method: "POST", headers: { ...AUTH, "content-type": "application/json" }, body: JSON.stringify({ enabled: true }) });
});

await test("the dashboard can work the order book and tick off messages", async () => {
  const post = (path: string) => fetch(BASE + path, { method: "POST", headers: AUTH });
  const book: any = await (await fetch(BASE + "/api/admin/orders", { headers: AUTH })).json();
  assert.equal(book.today, "2026-12-03");
  const ai = book.orders.find((o: any) => o.source === "ai");
  assert.equal(ai.phone, "07700 900999");
  assert.equal(ai.status, "booked");
  assert.equal((await post(`/api/admin/orders/${ai.ref}/collected`)).status, 409); // not delivered yet
  const delivered: any = await (await post(`/api/admin/orders/${ai.ref}/delivered`)).json();
  assert.equal(delivered.order.status, "on_hire");
  assert.equal(delivered.order.hire_ends, "2026-12-22");
  assert.equal((await post(`/api/admin/orders/${ai.ref}/collected`)).status, 200);
  assert.equal(store.getOrder(ai.ref)!.status, "collected");
  assert.equal((await post("/api/admin/orders/TY-1042/cancel")).status, 200);
  assert.equal((await post("/api/admin/orders/TY-9999/cancel")).status, 404);
  const open = book.messages.find((m: any) => m.kind === "callback" && !m.done);
  assert.equal(((await (await post(`/api/admin/messages/${open.id}/done`)).json()) as any).message.done, true);
});

await test("reports and the orders export reflect the calls", async () => {
  const s: any = await (await fetch(BASE + "/api/admin/summary?days=7&channel=phone", { headers: AUTH })).json();
  assert.equal(s.calls, 10);
  assert.deepEqual(s.outcomes, { booked: 1, completed: 2, quoted: 1, message: 1, transferred: 3, abandoned: 2, error: 0 });
  assert.equal(s.handledByAiPct, 50);
  assert.equal(s.orders, 1);
  assert.equal(s.orderValue, 270);
  assert.equal(s.perDay.length, 7);
  const csv = await (await fetch(BASE + "/api/admin/orders.csv", { headers: AUTH })).text();
  assert.match(csv, /Reference,Taken at,Taken by,Type,Item,Status,Customer,Phone,Address,Postcode/);
  assert.match(csv, /TY-1043,[^\n]*AI assistant,hire,6-yard builders skip,collected,Alex Green,07700 900999,"7 Oak Road, Roundhay, Leeds",LS8 2HH,2026-12-08,am/);
  const list: any = await (await fetch(BASE + "/api/admin/calls", { headers: AUTH })).json();
  const detail: any = await (await fetch(BASE + "/api/admin/calls/" + list.calls[0].id, { headers: AUTH })).json();
  assert.ok(detail.events.length > 0);
});

await test("changes from another website are refused, and password guessing is locked out", async () => {
  const cross = await fetch(BASE + "/api/admin/ai-enabled", { method: "POST", headers: { ...AUTH, origin: "https://evil.example", "content-type": "text/plain" }, body: JSON.stringify({ enabled: false }) });
  assert.equal(cross.status, 403);
  assert.equal(store.aiEnabled(), true);
  const wrong = { authorization: "Basic " + Buffer.from("admin:nope").toString("base64"), "x-forwarded-for": "203.0.113.9" };
  for (let i = 0; i < 10; i++) assert.equal((await fetch(BASE + "/api/config", { headers: wrong })).status, 401);
  assert.equal((await fetch(BASE + "/api/config", { headers: { ...AUTH, "x-forwarded-for": "203.0.113.9" } })).status, 429);
  assert.equal((await fetch(BASE + "/api/config", { headers: AUTH })).status, 200);
});

console.log(`\n${passed} tests passed`);
process.exit(0);

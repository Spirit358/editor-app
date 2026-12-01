// A simulated phone line: this test plays the part of Twilio, and a scripted stand-in plays Claude.
import { PORTS } from "./env.js";
import assert from "node:assert/strict";
import { WebSocket } from "ws";
import { config } from "../src/config.js";
import { twilioSignature } from "../src/twilio.js";
import * as store from "../src/store.js";
import { startFakeClaude } from "./stubs.js";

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

await test("dashboard and its data need the password; health check and calculator do not", async () => {
  assert.equal((await fetch(BASE + "/")).status, 401);
  assert.equal((await fetch(BASE + "/api/admin/calls")).status, 401);
  assert.equal((await fetch(BASE + "/api/admin/calls", { headers: { authorization: "Basic " + Buffer.from("admin:wrong").toString("base64") } })).status, 401);
  assert.equal((await fetch(BASE + "/api/admin/calls", { headers: AUTH })).status, 200);
  assert.equal((await fetch(BASE + "/healthz")).status, 200);
  assert.equal((await fetch(BASE + "/calculator.html")).status, 200);
});

await test("a caller asks where their taxi is, interrupts, and says goodbye", async () => {
  const call = await ring("+447700900456");
  assert.match(call.twiml, /<ConversationRelay [^>]*url="wss:\/\/test\.example\/twilio\/relay"/);
  assert.match(call.twiml, /welcomeGreeting="Hello Dev, you&apos;re through to Leeds Cars/);
  assert.match(call.twiml, /language="en-GB"/);
  assert.match(call.twiml, /hints="[^"]*Headingley/);
  assert.match(call.twiml, /<Connect action="https:\/\/test\.example\/twilio\/handoff">/);

  call.say("where is my taxi");
  assert.match(await call.reply(), /Let me check that for you\..*Imran.*four minutes/s);

  call.send({ type: "interrupt", utteranceUntilInterrupt: "Your driver Imran is", durationUntilInterruptMs: 900 });
  call.say("ok thanks bye");
  assert.match(await call.reply(), /Thanks for calling/);
  const end = await call.ended();
  assert.equal(JSON.parse(end.handoffData).action, "hangup");
  assert.match(await call.hangupTwiml({ HandoffData: end.handoffData }), /<Hangup\/>/);

  const lastUser = claude.requests.at(-1).messages.findLast((m: any) => typeof m.content === "string");
  assert.match(lastUser.content, /Phone system note: The caller interrupted you\. They only heard: "Your driver Imran is"/);
  const rec = callRecord(call.callSid);
  assert.equal(rec.outcome, "completed");
  assert.equal(rec.channel, "phone");
  assert.ok(rec.llm_usd > 0);
  const kinds = store.callEvents(rec.id).map((e) => e.kind);
  assert.ok(kinds.includes("caller") && kinds.includes("assistant") && kinds.includes("tool"));
});

await test("a booking made by phone is recorded against the call", async () => {
  const call = await ring("+447700900456");
  call.say("yes book it");
  assert.match(await call.reply(), /booked/);
  call.ws.close(); // caller hangs up without saying goodbye
  await new Promise((r) => setTimeout(r, 200));
  const rec = callRecord(call.callSid);
  assert.equal(rec.outcome, "booked");
  const b = store.getBooking(rec.booking_ref!)!;
  assert.equal(b.call_id, rec.id);
  assert.equal(b.dropoff.address_id, "lba");
  assert.match(await call.hangupTwiml(), /<Hangup\/>/);
});

await test("a complaint is put through to the human line", async () => {
  const call = await ring("+447700900123");
  call.say("I want to complain about my driver");
  assert.match(await call.reply(), /putting you through/);
  const end = await call.ended();
  assert.deepEqual(JSON.parse(end.handoffData), { action: "transfer", reason: "complaint", summary: "Driver was rude last night" });
  assert.match(await call.hangupTwiml({ HandoffData: end.handoffData }), /<Dial[^>]*>\+441130000000<\/Dial>/);
  assert.equal(callRecord(call.callSid).outcome, "transferred");
});

await test("pressing 0 reaches a person", async () => {
  const call = await ring("+447700900999");
  call.send({ type: "dtmf", digit: "0" });
  assert.match(await call.reply(), /putting you through/);
  await call.ended();
  assert.match(await call.hangupTwiml(), /<Dial/);
  assert.equal(store.recentHandoffs()[0].reason, "caller_request");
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
  const call = await ring("+447700900999");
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

await test("reports and the bookings export reflect the calls", async () => {
  const s: any = await (await fetch(BASE + "/api/admin/summary?days=7&channel=phone", { headers: AUTH })).json();
  assert.equal(s.calls, 7);
  assert.deepEqual(s.outcomes, { booked: 1, completed: 2, transferred: 3, abandoned: 1, error: 0 });
  assert.equal(s.handledByAiPct, 43);
  assert.equal(s.perDay.length, 7);
  const csv = await (await fetch(BASE + "/api/admin/bookings.csv", { headers: AUTH })).text();
  assert.match(csv, /Reference,Booked at,Booked by/);
  assert.match(csv, /LDS-\d+,[^\n]*AI assistant,Dev Patel,07700 900456/);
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

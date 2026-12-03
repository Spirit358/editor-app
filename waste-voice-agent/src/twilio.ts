// The phone line, using Twilio ConversationRelay.
//
// 1. A call arrives at the Twilio number. Twilio asks POST /twilio/voice what to do.
// 2. We answer with instructions to open a live connection (WebSocket) to /twilio/relay.
//    Twilio turns the caller's speech into text and our text into speech.
// 3. When the assistant finishes or hands over, Twilio asks POST /twilio/handoff what to
//    do next: hang up, or dial the human line.
// If anything fails, the caller is sent to the human line rather than left in silence.
// "The human line" is HUMAN_TRANSFER_NUMBER: the office phone or the owner's mobile.

import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import type { IncomingMessage } from "node:http";
import type { Duplex } from "node:stream";
import { WebSocketServer, type WebSocket } from "ws";
import { CallSession, liveCalls, transferAvailable } from "./agent.js";
import { config, phoneLineReady } from "./config.js";
import { profile } from "./profile.js";
import * as store from "./store.js";

// ---- Request signing ----------------------------------------------------------
/** Twilio signs each webhook: HMAC-SHA1 of the full URL plus the sorted form fields. */
export function twilioSignature(authToken: string, url: string, params: Record<string, string>): string {
  const data = url + Object.keys(params).sort().map((k) => k + params[k]).join("");
  return createHmac("sha1", authToken).update(Buffer.from(data, "utf-8")).digest("base64");
}

export function validTwilioRequest(signature: string | undefined, path: string, params: Record<string, string>): boolean {
  if (!config.twilio.validateSignature) return true;
  if (!signature || !config.twilio.authToken) return false;
  const expected = Buffer.from(twilioSignature(config.twilio.authToken, config.publicUrl + path, params));
  const got = Buffer.from(signature);
  return expected.length === got.length && timingSafeEqual(expected, got);
}

// ---- TwiML (Twilio's instruction format) --------------------------------------
const xml = (s: string) => s.replace(/[<>&'"]/g, (c) => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;", "'": "&apos;", '"': "&quot;" })[c]!);
const twiml = (inner: string) => `<?xml version="1.0" encoding="UTF-8"?><Response>${inner}</Response>`;

function dialHuman(sayFirst: string): string {
  if (!config.humanTransferNumber) {
    return twiml(`<Say language="${xml(config.voice.language)}">Sorry, we can't take your call right now. Please try again in a few minutes.</Say><Hangup/>`);
  }
  return twiml(`${sayFirst ? `<Say language="${xml(config.voice.language)}">${xml(sayFirst)}</Say>` : ""}<Dial answerOnBridge="true">${xml(config.humanTransferNumber)}</Dial>`);
}

// ---- Calls waiting for their live connection ----------------------------------
interface Pending {
  session: CallSession;
  token: string;
  timer: NodeJS.Timeout;
}
const pendingBySid = new Map<string, Pending>();
/** Result of each finished phone call, kept briefly for the /twilio/handoff request. */
const resultBySid = new Map<string, { transfer: boolean; at: number }>();

function rememberResult(callSid: string, transfer: boolean) {
  resultBySid.set(callSid, { transfer, at: Date.now() });
  for (const [sid, r] of resultBySid) if (Date.now() - r.at > 10 * 60_000) resultBySid.delete(sid);
}

/** POST /twilio/voice: a call has arrived. */
export async function handleIncomingCall(params: Record<string, string>): Promise<string> {
  const callSid = params.CallSid || "";
  const phoneCalls = [...liveCalls.values()].filter((c) => c.channel === "phone").length;
  if (!callSid || !phoneLineReady() || !config.anthropicKeyPresent || !store.aiEnabled() || phoneCalls >= config.maxConcurrentCalls) {
    return dialHuman("");
  }

  let session: CallSession;
  try {
    session = await CallSession.start({ phone: params.From || "", channel: "phone", twilioSid: callSid });
  } catch (err) {
    console.error("[twilio] could not start call:", err);
    return dialHuman("");
  }
  const token = randomBytes(24).toString("hex");
  // If Twilio never opens the live connection, tidy up.
  const timer = setTimeout(() => {
    if (pendingBySid.delete(callSid)) session.finish("error");
  }, 30_000);
  pendingBySid.set(callSid, { session, token, timer });

  const v = config.voice;
  const attrs: Record<string, string> = {
    url: config.publicUrl.replace(/^http/, "ws") + "/twilio/relay",
    welcomeGreeting: session.greeting,
    language: v.language,
    dtmfDetection: "true",
    hints: [...profile.speech_hints, ...profile.containers.map((c) => c.name)].join(", ").slice(0, 900),
    ...(v.ttsProvider ? { ttsProvider: v.ttsProvider } : {}),
    ...(v.ttsVoice ? { voice: v.ttsVoice } : {}),
    ...(v.sttProvider ? { transcriptionProvider: v.sttProvider } : {}),
    ...(v.sttModel ? { speechModel: v.sttModel } : {}),
  };
  const attrText = Object.entries(attrs).map(([k, val]) => `${k}="${xml(val)}"`).join(" ");
  return twiml(
    `<Connect action="${xml(config.publicUrl + "/twilio/handoff")}"><ConversationRelay ${attrText}><Parameter name="token" value="${token}"/></ConversationRelay></Connect>`,
  );
}

/** POST /twilio/handoff: the live session is over. Hang up, or put the caller through. */
export function handleSessionEnd(params: Record<string, string>): string {
  const callSid = params.CallSid || "";
  const result = resultBySid.get(callSid);
  resultBySid.delete(callSid);
  let wantsTransfer = result?.transfer ?? false;
  try {
    if (params.HandoffData && JSON.parse(params.HandoffData).action === "transfer") wantsTransfer = true;
  } catch {
    /* ignore malformed handoff data */
  }
  // A session that failed, or one we know nothing about, also goes to a person.
  const failed = params.SessionStatus === "failed" || !!params.ErrorCode;
  if (wantsTransfer) return dialHuman("");
  if (failed || !result) return dialHuman("Sorry about that. I'm putting you through to one of the team.");
  return twiml("<Hangup/>");
}

// ---- The live connection ------------------------------------------------------
const SPEAKING_MS_PER_CHAR = 65; // about 15 characters a second
const APOLOGY = "Sorry, I didn't catch that. Could you say it again?";
const HANDOVER = "Sorry, I'm having trouble on my end. I'm putting you through to one of the team now.";

class RelayConnection {
  private session: CallSession | null = null;
  private callSid = "";
  private queue: string[] = [];
  private running = false;
  private current: AbortController | null = null;
  private partial = "";
  private closing = false;
  private setupTimer: NodeJS.Timeout;
  private idleTimer: NodeJS.Timeout | null = null;
  private idleWarned = false;
  private maxTimer: NodeJS.Timeout | null = null;

  constructor(private readonly ws: WebSocket) {
    this.setupTimer = setTimeout(() => !this.session && ws.close(1008, "no setup"), 8000);
    ws.on("message", (raw) => this.onMessage(raw.toString()));
    ws.on("close", () => this.onClose());
    ws.on("error", (err) => console.error("[relay] socket error:", err.message));
  }

  private send(msg: unknown) {
    if (this.ws.readyState === this.ws.OPEN) this.ws.send(JSON.stringify(msg));
  }
  private say(text: string) {
    this.send({ type: "text", token: text, last: true });
    if (this.session) store.addCallEvent(this.session.id, "assistant", text);
  }

  private onMessage(raw: string) {
    let msg: any;
    try {
      msg = JSON.parse(raw);
    } catch {
      return;
    }
    if (msg.type === "setup") return this.onSetup(msg);
    if (!this.session || this.closing) return;
    if (msg.type === "prompt" || msg.type === "interrupt" || msg.type === "dtmf") {
      this.idleWarned = false;
      this.stopIdle();
    }

    switch (msg.type) {
      case "prompt": {
        // Speech arrives as text. With partial results on, wait for the final piece.
        const text = String(msg.voicePrompt ?? "");
        if (msg.last === false) {
          this.partial += text;
          return;
        }
        const said = (this.partial + text).trim();
        this.partial = "";
        if (said) this.heard(said);
        else this.armIdle();
        return;
      }
      case "interrupt":
        this.session.noteInterruption(String(msg.utteranceUntilInterrupt ?? ""));
        this.current?.abort();
        return;
      case "dtmf":
        if (String(msg.digit) !== "0") return;
        if (transferAvailable("phone")) {
          this.current?.abort();
          this.session.forceTransfer("caller_request", "Caller pressed 0 for a person.");
          this.endAfterSpeaking("No problem, I'm putting you through now.");
        } else {
          // Nobody to put them through to (office closed): let the assistant explain and offer to take a message.
          this.session.addNote("The caller pressed 0 on their keypad to ask for a person.");
          this.heard("(pressed 0)");
        }
        return;
      case "error":
        console.error("[relay] Twilio reported:", msg.description);
        store.addCallEvent(this.session.id, "system", "Phone line error", { description: msg.description });
        return;
    }
  }

  private onSetup(msg: any) {
    clearTimeout(this.setupTimer);
    const callSid = String(msg.callSid ?? "");
    const pending = pendingBySid.get(callSid);
    const token = String(msg.customParameters?.token ?? "");
    const ok = pending && token.length === pending.token.length && timingSafeEqual(Buffer.from(token), Buffer.from(pending.token));
    if (!pending || !ok) {
      this.ws.close(1008, "unknown call");
      return;
    }
    clearTimeout(pending.timer);
    pendingBySid.delete(callSid);
    this.session = pending.session;
    this.callSid = callSid;
    this.armIdle(this.session.greeting.length);
    this.maxTimer = setTimeout(() => {
      if (this.closing || !this.session) return;
      this.current?.abort();
      this.session.forceTransfer("other", "Call went over the time limit.");
      this.endAfterSpeaking("I'm going to put you through to one of the team to finish this off.");
    }, config.maxCallMinutes * 60_000);
  }

  /** Callers who go quiet are asked once if they are still there, then the call is ended. */
  private armIdle(charsBeingSpoken = 0) {
    this.stopIdle();
    if (this.closing || !this.session) return;
    this.idleTimer = setTimeout(() => {
      if (this.closing || this.running) return;
      if (!this.idleWarned) {
        this.idleWarned = true;
        const line = "Are you still there?";
        this.say(line);
        this.armIdle(line.length);
      } else {
        this.session!.ended = "ended";
        this.endAfterSpeaking("I can't hear anyone, so I'll end the call. Please ring back if you need us. Goodbye.", 0, "abandoned");
      }
    }, config.idleSeconds * 1000 + charsBeingSpoken * SPEAKING_MS_PER_CHAR);
  }
  private stopIdle() {
    if (this.idleTimer) clearTimeout(this.idleTimer);
    this.idleTimer = null;
  }

  private heard(text: string) {
    this.queue.push(text);
    this.current?.abort(); // the caller has moved on: stop answering the earlier words
    if (!this.running) void this.drain();
  }

  private async drain() {
    this.running = true;
    try {
      while (this.queue.length && this.session && !this.closing) {
        await this.runTurn(this.queue.splice(0).join(" "));
      }
    } finally {
      this.running = false;
    }
  }

  private async runTurn(text: string) {
    const session = this.session!;
    const ac = new AbortController();
    this.current = ac;
    let spokenChars = 0;
    let failed = false;
    try {
      for await (const ev of session.turn(text, ac.signal)) {
        if (ac.signal.aborted) break;
        if (ev.type === "text") {
          spokenChars += ev.delta.length;
          this.send({ type: "text", token: ev.delta, last: false });
        } else if (ev.type === "error") {
          failed = true;
        }
      }
    } catch (err) {
      console.error("[relay] turn failed:", err);
      failed = true;
    } finally {
      if (this.current === ac) this.current = null;
    }
    if (ac.signal.aborted || this.closing) return;
    this.send({ type: "text", token: "", last: true });

    if (session.ended) return this.endAfterSpeaking("", spokenChars);
    if (failed) {
      if (session.errors >= 2) {
        session.forceTransfer("system_problem", "The assistant failed twice on this call.");
        return this.endAfterSpeaking(HANDOVER);
      }
      this.say(APOLOGY);
      return this.armIdle(APOLOGY.length);
    }
    this.armIdle(spokenChars);
  }

  /** Let Twilio finish speaking, then end the live session (Twilio then asks /twilio/handoff what to do). */
  private endAfterSpeaking(sayFirst: string, alreadySpokenChars = 0, outcome?: store.CallOutcome) {
    if (this.closing) return;
    this.closing = true;
    this.stopIdle();
    if (this.maxTimer) clearTimeout(this.maxTimer);
    if (sayFirst) this.say(sayFirst);
    const session = this.session!;
    const transfer = session.ended === "transferred";
    rememberResult(this.callSid, transfer);
    const wait = Math.min(15_000, 700 + (sayFirst.length + alreadySpokenChars) * SPEAKING_MS_PER_CHAR);
    setTimeout(() => {
      this.send({ type: "end", handoffData: JSON.stringify(transfer ? { action: "transfer", ...session.handoff } : { action: "hangup" }) });
      session.finish(outcome);
    }, wait);
  }

  private onClose() {
    clearTimeout(this.setupTimer);
    this.stopIdle();
    if (this.maxTimer) clearTimeout(this.maxTimer);
    this.current?.abort();
    if (!this.session) return;
    if (!this.closing) rememberResult(this.callSid, false); // caller hung up
    this.session.finish();
  }
}

const wss = new WebSocketServer({ noServer: true, maxPayload: 64 * 1024 });
wss.on("connection", (ws) => new RelayConnection(ws));

/** Accept the live connection from Twilio on /twilio/relay. */
export function handleRelayUpgrade(req: IncomingMessage, socket: Duplex, head: Buffer): void {
  if (!phoneLineReady()) {
    socket.destroy();
    return;
  }
  wss.handleUpgrade(req, socket, head, (ws) => wss.emit("connection", ws, req));
}

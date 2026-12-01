// HTTP server: the phone line webhooks, the dashboard and test console, and their APIs.

import { timingSafeEqual } from "node:crypto";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { readFile } from "node:fs/promises";
import { extname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";
import { CallSession, liveCalls, MODEL, OPERATOR_NAME } from "./agent.js";
import { config, configErrors, configWarnings, phoneLineReady, smsReady } from "./config.js";
import { dispatch } from "./dispatch/index.js";
import { seedDemoData } from "./dispatch/mock.js";
import { prettyPhone } from "./phone.js";
import * as store from "./store.js";
import { handleIncomingCall, handleRelayUpgrade, handleSessionEnd, validTwilioRequest } from "./twilio.js";

const errors = configErrors();
if (errors.length) {
  for (const e of errors) console.error("Config error: " + e);
  process.exit(1);
}

const PUBLIC = fileURLToPath(new URL("../public/", import.meta.url));
const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
};
const isMock = dispatch.name === "mock";

// ---- helpers ------------------------------------------------------------------
function json(res: ServerResponse, status: number, body: unknown) {
  res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" });
  res.end(JSON.stringify(body));
}
function xmlReply(res: ServerResponse, body: string) {
  res.writeHead(200, { "content-type": "text/xml; charset=utf-8" });
  res.end(body);
}
async function readBody(req: IncomingMessage, limit = 50_000): Promise<string> {
  let raw = "";
  for await (const chunk of req) {
    raw += chunk;
    if (raw.length > limit) throw new Error("body too large");
  }
  return raw;
}
const readJson = async (req: IncomingMessage) => {
  const raw = await readBody(req);
  return raw ? JSON.parse(raw) : {};
};
function sse(res: ServerResponse) {
  res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache", connection: "keep-alive", "x-accel-buffering": "no" });
  return (data: unknown) => res.write(`data: ${JSON.stringify(data)}\n\n`);
}

/** The dashboard is behind a password whenever one is set (always, once deployed). */
function authorised(req: IncomingMessage): boolean {
  if (!config.adminPassword) return true;
  const header = req.headers.authorization || "";
  if (!header.startsWith("Basic ")) return false;
  const given = Buffer.from(Buffer.from(header.slice(6), "base64").toString("utf8").split(":").slice(1).join(":"));
  const want = Buffer.from(config.adminPassword);
  return given.length === want.length && timingSafeEqual(given, want);
}

// Slow down password guessing: 10 wrong passwords from one address locks it out for 5 minutes.
const failedLogins = new Map<string, { count: number; until: number }>();
const clientIp = (req: IncomingMessage) => String(req.headers["fly-client-ip"] || String(req.headers["x-forwarded-for"] || "").split(",")[0].trim() || req.socket.remoteAddress || "?");
function lockedOut(ip: string): boolean {
  const f = failedLogins.get(ip);
  if (f && f.until < Date.now()) failedLogins.delete(ip);
  return !!f && f.until >= Date.now() && f.count >= 10;
}
function noteFailedLogin(ip: string) {
  if (failedLogins.size > 5000) failedLogins.clear();
  const f = failedLogins.get(ip) ?? { count: 0, until: 0 };
  failedLogins.set(ip, { count: f.count + 1, until: Date.now() + 5 * 60_000 });
}

/** Changes must come from our own pages, not from another website open in the same browser. */
function sameOrigin(req: IncomingMessage): boolean {
  const origin = req.headers.origin;
  if (!origin) return true;
  try {
    return new URL(origin).host === req.headers.host;
  } catch {
    return false;
  }
}

const csvCell = (v: unknown) => {
  let s = String(v ?? "");
  if (/^[=+\-@\t\r]/.test(s)) s = "'" + s; // stop spreadsheets treating text as formulas
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};
const londonStamp = (ms: number) => new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/London", dateStyle: "short", timeStyle: "short" }).format(new Date(ms));

function publicConfig() {
  return {
    operator: OPERATOR_NAME,
    model: MODEL,
    apiKeyPresent: config.anthropicKeyPresent,
    voiceStackUsdPerMin: config.voice.usdPerMinute,
    usdToGbp: config.usdToGbp,
    dispatch: dispatch.name,
    canReset: isMock,
    phoneLine: phoneLineReady(),
    humanNumberSet: !!config.humanTransferNumber,
    sms: smsReady(),
    aiEnabled: store.aiEnabled(),
    webhookUrl: config.publicUrl ? config.publicUrl + "/twilio/voice" : null,
    warnings: configWarnings(),
    callers: isMock
      ? [
          { phone: "07700900123", label: "Sarah Whitaker (07700 900123)" },
          { phone: "07700900456", label: "Dev Patel (07700 900456)" },
          { phone: "07700900999", label: "New caller (07700 900999)" },
          { phone: "", label: "Withheld number" },
        ]
      : [{ phone: "", label: "Withheld number" }],
  };
}

// ---- routes -------------------------------------------------------------------
const server = createServer(async (req, res) => {
  try {
    const url = new URL(req.url || "/", "http://localhost");
    const path = url.pathname;

    // Health check for the hosting platform. No auth, no data.
    if (path === "/healthz") return json(res, 200, { ok: true, liveCalls: liveCalls.size });

    // --- Phone line webhooks (authenticated by Twilio's signature, not the dashboard password) ---
    if (req.method === "POST" && (path === "/twilio/voice" || path === "/twilio/handoff")) {
      const params = Object.fromEntries(new URLSearchParams(await readBody(req)));
      if (!validTwilioRequest(req.headers["x-twilio-signature"] as string | undefined, path + url.search, params)) {
        console.warn(`[twilio] rejected ${path}: bad signature (check PUBLIC_URL and TWILIO_AUTH_TOKEN)`);
        return json(res, 403, { error: "invalid signature" });
      }
      return xmlReply(res, path === "/twilio/voice" ? await handleIncomingCall(params) : handleSessionEnd(params));
    }

    // The savings calculator has no customer data and can be shown without logging in.
    const isPublicAsset = req.method === "GET" && (path === "/calculator.html" || path === "/style.css");
    if (!isPublicAsset) {
      const ip = clientIp(req);
      if (lockedOut(ip)) {
        res.writeHead(429, { "retry-after": "300" });
        return res.end("Too many wrong passwords. Try again in 5 minutes.");
      }
      if (!authorised(req)) {
        if (req.headers.authorization) noteFailedLogin(ip);
        res.writeHead(401, { "www-authenticate": 'Basic realm="Booking line dashboard", charset="UTF-8"' });
        return res.end("Password required");
      }
      if (req.method !== "GET" && !sameOrigin(req)) return json(res, 403, { error: "cross-site request refused" });
    }

    if (req.method === "GET" && path === "/api/config") return json(res, 200, publicConfig());

    if (req.method === "GET" && path === "/api/board") {
      const send = sse(res);
      send({ type: "snapshot", ...store.snapshot() });
      const onEvent = (e: unknown) => send(e);
      store.board.on("event", onEvent);
      const ping = setInterval(() => res.write(": ping\n\n"), 20_000);
      req.on("close", () => {
        store.board.off("event", onEvent);
        clearInterval(ping);
      });
      return;
    }

    if (req.method === "POST" && path === "/api/reset") {
      if (!isMock) return json(res, 409, { error: "Reset is only available with the mock dispatch system" });
      for (const c of liveCalls.values()) if (c.channel === "web") c.finish("abandoned");
      store.wipeOperationalData();
      seedDemoData();
      store.board.emit("event", { type: "snapshot", ...store.snapshot() });
      return json(res, 200, { ok: true });
    }

    // --- Browser test console: talk to the assistant without a phone ---
    if (req.method === "POST" && path === "/api/calls") {
      const body = await readJson(req);
      const call = await CallSession.start({ phone: String(body.phone || "").slice(0, 30), channel: "web" });
      // Abandoned browser calls are closed after 15 minutes.
      setTimeout(() => call.finish(), 15 * 60_000).unref();
      return json(res, 200, { id: call.id, greeting: call.greeting });
    }
    const turnMatch = path.match(/^\/api\/calls\/([\w-]+)\/(turn|hangup)$/);
    if (req.method === "POST" && turnMatch) {
      const call = liveCalls.get(turnMatch[1]);
      if (!call || call.channel !== "web") return json(res, 404, { error: "No such call" });
      if (turnMatch[2] === "hangup") {
        call.finish();
        return json(res, 200, { ok: true });
      }
      if (call.ended) return json(res, 409, { error: "Call has ended" });
      if (call.busy) return json(res, 409, { error: "Still answering the last thing you said" });
      const text = String((await readJson(req)).text || "").trim().slice(0, 1000);
      if (!text) return json(res, 400, { error: "Nothing was said" });

      call.busy = true;
      const send = sse(res);
      try {
        for await (const event of call.turn(text)) send(event);
      } catch (err) {
        send({ type: "error", message: String(err) });
      } finally {
        call.busy = false;
        const minutes = (Date.now() - call.startedAt) / 60_000;
        send({ type: "done", minutes, voiceUsd: minutes * config.voice.usdPerMinute, llmUsd: call.llmCostUsd() });
        if (call.ended) call.finish();
        res.end();
      }
      return;
    }

    // --- Reports ---
    if (req.method === "GET" && path === "/api/admin/summary") {
      const days = Math.min(90, Math.max(1, Number(url.searchParams.get("days")) || 7));
      const channel = url.searchParams.get("channel");
      return json(res, 200, { ...store.stats(days, channel === "phone" || channel === "web" ? channel : undefined), liveCalls: liveCalls.size });
    }
    if (req.method === "GET" && path === "/api/admin/calls") {
      return json(res, 200, { calls: store.listCalls(100).map((c) => ({ ...c, phone: prettyPhone(c.phone), live: liveCalls.has(c.id) })) });
    }
    const callMatch = path.match(/^\/api\/admin\/calls\/([\w-]+)$/);
    if (req.method === "GET" && callMatch) {
      const call = store.getCallRecord(callMatch[1]);
      if (!call) return json(res, 404, { error: "No such call" });
      return json(res, 200, { call: { ...call, phone: prettyPhone(call.phone) }, events: store.callEvents(call.id) });
    }
    if (req.method === "POST" && path === "/api/admin/ai-enabled") {
      const on = !!(await readJson(req)).enabled;
      store.setSetting("ai_enabled", String(on));
      console.log(`[admin] AI answering switched ${on ? "ON" : "OFF"}`);
      return json(res, 200, { aiEnabled: on });
    }
    if (req.method === "GET" && path === "/api/admin/bookings.csv") {
      const days = Math.min(400, Math.max(1, Number(url.searchParams.get("days")) || 30));
      const rows = store.bookingsSince(Date.now() - days * 86_400_000);
      const head = ["Reference", "Booked at", "Booked by", "Passenger", "Phone", "Pickup", "Destination", "Pickup time", "Vehicle", "Passengers", "Payment", "Quoted fare (GBP)", "Status", "Driver", "Vehicle reg", "Notes"];
      const lines = rows.map((b) =>
        [b.ref, londonStamp(b.created_at), b.source === "ai" ? "AI assistant" : b.source, b.passenger_name, prettyPhone(b.phone), b.pickup.label, b.dropoff.label, b.pickup_time, b.vehicle_type, b.passengers, b.payment, b.fare.toFixed(2), b.status, b.driver?.name ?? "", b.driver?.reg ?? "", b.notes ?? ""].map(csvCell).join(","),
      );
      res.writeHead(200, { "content-type": "text/csv; charset=utf-8", "content-disposition": `attachment; filename="bookings-last-${days}-days.csv"` });
      return res.end("﻿" + [head.join(","), ...lines].join("\r\n"));
    }

    // --- Pages ---
    if (req.method === "GET") {
      const rel = path === "/" ? "index.html" : path === "/admin" ? "admin.html" : path.slice(1);
      const file = normalize(join(PUBLIC, rel));
      if (!file.startsWith(PUBLIC)) return json(res, 403, { error: "forbidden" });
      try {
        let data: Buffer | string = await readFile(file);
        // calculator.html is also published as a standalone page, so it has no doctype of its own.
        if (extname(file) === ".html" && !/^\s*<!doctype/i.test(data.toString("utf8", 0, 50))) {
          data = `<!doctype html><meta charset="utf-8">\n${data.toString("utf8")}`;
        }
        res.writeHead(200, { "content-type": MIME[extname(file)] || "application/octet-stream" });
        return res.end(data);
      } catch {
        return json(res, 404, { error: "not found" });
      }
    }

    json(res, 404, { error: "not found" });
  } catch (err) {
    console.error("[server]", err);
    if (!res.headersSent) json(res, 500, { error: "Something went wrong" });
    else res.end();
  }
});

// The live speech connection from Twilio.
server.on("upgrade", (req, socket, head) => {
  if (new URL(req.url || "/", "http://localhost").pathname === "/twilio/relay") handleRelayUpgrade(req, socket, head);
  else socket.destroy();
});

// ---- startup ------------------------------------------------------------------
store.closeOrphanedCalls();
if (isMock && config.seedDemoData) seedDemoData();
store.purgeOldData();
setInterval(() => store.purgeOldData(), 6 * 3600_000).unref();

server.listen(config.port, () => {
  console.log(`${OPERATOR_NAME} booking line running on port ${config.port} (model ${MODEL}, dispatch: ${dispatch.name})`);
  console.log(phoneLineReady() ? `Phone line ready. Twilio voice webhook: ${config.publicUrl}/twilio/voice` : "Phone line off. Test console: http://localhost:" + config.port);
  for (const w of configWarnings()) console.warn("Warning: " + w);
});

// Let calls in progress finish when the server is asked to stop.
function shutdown() {
  console.log("Shutting down...");
  server.close();
  const deadline = Date.now() + 25_000;
  const wait = setInterval(() => {
    if (liveCalls.size === 0 || Date.now() > deadline) {
      for (const c of liveCalls.values()) c.finish("error");
      clearInterval(wait);
      process.exit(0);
    }
  }, 500);
}
process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);

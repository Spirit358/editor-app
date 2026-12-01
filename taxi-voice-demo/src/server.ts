// Tiny HTTP server: serves the demo page, runs calls, and streams the dispatch board.

import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { readFile } from "node:fs/promises";
import { extname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";
import { CallSession, MODEL, OPERATOR_NAME, USD_TO_GBP, VOICE_STACK_USD_PER_MIN } from "./agent.js";
import { board, CALLERS, seed, snapshot } from "./dispatch.js";

const PORT = Number(process.env.PORT || 3000);
const PUBLIC = fileURLToPath(new URL("../public/", import.meta.url));
const calls = new Map<string, CallSession>();

const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
};

function json(res: ServerResponse, status: number, body: unknown) {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify(body));
}

async function readJson(req: IncomingMessage): Promise<any> {
  let raw = "";
  for await (const chunk of req) {
    raw += chunk;
    if (raw.length > 20_000) throw new Error("body too large");
  }
  return raw ? JSON.parse(raw) : {};
}

function sse(res: ServerResponse) {
  res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache", connection: "keep-alive" });
  return (data: unknown) => res.write(`data: ${JSON.stringify(data)}\n\n`);
}

const server = createServer(async (req, res) => {
  try {
    const url = new URL(req.url || "/", "http://localhost");
    const path = url.pathname;

    if (req.method === "GET" && path === "/api/config") {
      return json(res, 200, {
        operator: OPERATOR_NAME,
        model: MODEL,
        apiKeyPresent: !!process.env.ANTHROPIC_API_KEY,
        voiceStackUsdPerMin: VOICE_STACK_USD_PER_MIN,
        usdToGbp: USD_TO_GBP,
        callers: [
          ...CALLERS.map((c) => ({ phone: c.phone, label: `${c.name} (${c.phone})` })),
          { phone: "07700 900999", label: "New caller (07700 900999)" },
        ],
      });
    }

    if (req.method === "GET" && path === "/api/board") {
      const send = sse(res);
      send({ type: "snapshot", ...snapshot() });
      const onEvent = (e: unknown) => send(e);
      board.on("event", onEvent);
      const ping = setInterval(() => res.write(": ping\n\n"), 20_000);
      req.on("close", () => {
        board.off("event", onEvent);
        clearInterval(ping);
      });
      return;
    }

    if (req.method === "POST" && path === "/api/reset") {
      seed();
      calls.clear();
      board.emit("event", { type: "snapshot", ...snapshot() });
      return json(res, 200, { ok: true });
    }

    if (req.method === "POST" && path === "/api/calls") {
      const body = await readJson(req);
      const phone = String(body.phone || "").slice(0, 30);
      const call = new CallSession(phone);
      calls.set(call.id, call);
      board.emit("event", { type: "call", phone, state: "started" });
      return json(res, 200, { id: call.id, greeting: call.greeting });
    }

    const turnMatch = path.match(/^\/api\/calls\/([\w-]+)\/turn$/);
    if (req.method === "POST" && turnMatch) {
      const call = calls.get(turnMatch[1]);
      if (!call) return json(res, 404, { error: "No such call" });
      if (call.ended) return json(res, 409, { error: "Call has ended" });
      if (call.busy) return json(res, 409, { error: "Still answering the last thing you said" });
      const body = await readJson(req);
      const text = String(body.text || "").trim().slice(0, 1000);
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
        send({ type: "done", minutes, voiceUsd: minutes * VOICE_STACK_USD_PER_MIN, llmUsd: call.llmCostUsd() });
        if (call.ended) board.emit("event", { type: "call", phone: call.phone, state: call.ended });
        res.end();
      }
      return;
    }

    if (req.method === "GET") {
      const rel = path === "/" ? "index.html" : path.slice(1);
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
    if (!res.headersSent) json(res, 500, { error: String(err) });
    else res.end();
  }
});

server.listen(PORT, () => {
  console.log(`Taxi voice demo running at http://localhost:${PORT}  (model ${MODEL}, operator "${OPERATOR_NAME}")`);
  if (!process.env.ANTHROPIC_API_KEY) console.warn("ANTHROPIC_API_KEY is not set: calls will fail until you add it to .env");
});

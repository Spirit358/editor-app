// Stand-ins for outside services so the tests need no internet, keys or phone line.
import { createServer, type Server } from "node:http";

async function body(req: any): Promise<any> {
  let raw = "";
  for await (const c of req) raw += c;
  return raw ? JSON.parse(raw) : {};
}

/** Postcode lookup + a dispatch system speaking the contract in docs/DISPATCH-API.md. */
export function startStubs(port: number): Server {
  const bookings: any[] = [];
  return createServer(async (req, res) => {
    const url = new URL(req.url!, "http://x");
    const send = (status: number, obj: unknown) => {
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify(obj));
    };
    const pc = url.pathname.match(/^\/postcodes\/(\w+)$/);
    if (pc) {
      if (pc[1] === "LS82HH") return send(200, { status: 200, result: { postcode: "LS8 2HH", latitude: 53.838, longitude: -1.499, admin_district: "Leeds", admin_ward: "Roundhay" } });
      if (pc[1] === "M11AE") return send(200, { status: 200, result: { postcode: "M1 1AE", latitude: 53.4794, longitude: -2.2453, admin_district: "Manchester", admin_ward: "Piccadilly" } });
      return send(404, { status: 404, error: "Postcode not found" });
    }
    if (url.pathname.startsWith("/dispatch/callers/")) {
      return decodeURIComponent(url.pathname).endsWith("+447700900777")
        ? send(200, { name: "Priya Shah", saved: [{ label: "Home", address: { label: "9 Park Lane, Roundhay, LS8 2EJ", lat: 53.84, lng: -1.5, postcode: "LS8 2EJ" } }] })
        : send(404, {});
    }
    if (url.pathname === "/dispatch/quotes") return send(200, { fare_gbp: 12.4, eta_minutes: 6 });
    if (url.pathname === "/dispatch/bookings" && req.method === "POST") {
      const b = await body(req);
      const saved = { ...b, ref: "VZ-1001", status: "driver_assigned", fare_gbp: 12.4, eta_minutes: 6, driver: { name: "Sam", car: "blue Toyota Corolla", reg: "YA23 ABC" } };
      bookings.push(saved);
      return send(201, saved);
    }
    if (url.pathname === "/dispatch/bookings") return send(200, { bookings });
    if (url.pathname === "/dispatch/bookings/VZ-1001/cancel") return send(200, { ...bookings[0], status: "cancelled" });
    if (url.pathname === "/dispatch/down/quotes") return send(503, {});
    send(404, {});
  }).listen(port);
}

/** A scripted stand-in for the Claude API (streaming). Picks its reply from the caller's last words. */
export function startFakeClaude(port: number) {
  const requests: any[] = [];
  let n = 0;
  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
  function events(blocks: ({ text: string } | { tool: string; input: unknown })[], stop: string) {
    const id = `msg_fake_${++n}`;
    const ev: any[] = [{ type: "message_start", message: { id, type: "message", role: "assistant", model: "claude-opus-5-5", content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 1200, output_tokens: 1, cache_read_input_tokens: 800, cache_creation_input_tokens: 0 } } }];
    blocks.forEach((b, i) => {
      if ("text" in b) {
        ev.push({ type: "content_block_start", index: i, content_block: { type: "text", text: "" } });
        for (const part of b.text.match(/.{1,12}/g)!) ev.push({ type: "content_block_delta", index: i, delta: { type: "text_delta", text: part } });
      } else {
        ev.push({ type: "content_block_start", index: i, content_block: { type: "tool_use", id: `toolu_${n}_${i}`, name: b.tool, input: {} } });
        ev.push({ type: "content_block_delta", index: i, delta: { type: "input_json_delta", partial_json: JSON.stringify(b.input) } });
      }
      ev.push({ type: "content_block_stop", index: i });
    });
    ev.push({ type: "message_delta", delta: { stop_reason: stop, stop_sequence: null }, usage: { output_tokens: 60 } });
    ev.push({ type: "message_stop" });
    return ev;
  }
  const server = createServer(async (req, res) => {
    const j = await body(req);
    requests.push(j);
    const last = j.messages.at(-1);
    const content = Array.isArray(last.content) ? last.content : [{ type: "text", text: last.content }];
    const toolResult = content.find((c: any) => c.type === "tool_result");
    const said = String(content.find((c: any) => c.type === "text")?.text || "").toLowerCase();
    let out: any[];
    if (said.includes("boom")) {
      res.writeHead(500, { "content-type": "application/json", "x-should-retry": "false" });
      return res.end(JSON.stringify({ type: "error", error: { type: "api_error", message: "boom" } }));
    }
    if (toolResult && String(toolResult.content).includes("LDS-4821")) out = events([{ text: "Your driver Imran is in a silver Toyota Prius. He's about four minutes away. Anything else?" }], "end_turn");
    else if (toolResult && String(toolResult.content).includes("booking_ref")) out = events([{ text: "That's booked." }], "end_turn");
    else if (said.includes("slow")) {
      await sleep(1500);
      out = events([{ text: "This slow answer should never be heard." }], "end_turn");
    } else if (said.includes("where")) out = events([{ text: "Let me check that for you." }, { tool: "get_booking_status", input: {} }], "tool_use");
    else if (said.includes("book it")) out = events([{ tool: "create_booking", input: { passenger_name: "Dev Patel", pickup_address_id: "cardigan-road-ls6#27", dropoff_address_id: "lba", pickup_time: "asap", vehicle_type: "saloon", passengers: 1, payment: "cash", confirmed_with_caller: true } }], "tool_use");
    else if (said.includes("bye")) out = events([{ text: "Thanks for calling, bye now." }, { tool: "end_call", input: { outcome: "done" } }], "tool_use");
    else if (said.includes("complain")) out = events([{ text: "I'm sorry to hear that. I'm putting you through now." }, { tool: "transfer_to_human", input: { reason: "complaint", summary: "Driver was rude last night" } }], "tool_use");
    else out = events([{ text: "Sorry, could you say that again?" }], "end_turn");
    res.writeHead(200, { "content-type": "text/event-stream" });
    for (const e of out) res.write(`event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`);
    res.end();
  }).listen(port);
  return { requests, server };
}

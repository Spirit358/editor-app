// Tells the business when something happens: a text to the owner's mobile, and a JSON message
// to a web address of their choice (Zapier, Make, a spreadsheet, their own job software).

import { createHmac } from "node:crypto";
import { config } from "./config.js";
import { shortDate } from "./dates.js";
import { prettyPhone } from "./phone.js";
import { money$, profile } from "./profile.js";
import { sendSms } from "./sms.js";
import { board, type OfficeMessage, type Order } from "./store.js";

export function webhookSignature(secret: string, body: string): string {
  return "sha256=" + createHmac("sha256", secret).update(body).digest("hex");
}

async function postWebhook(event: string, payload: Record<string, unknown>): Promise<void> {
  if (!config.webhookUrl) return;
  const body = JSON.stringify({ event, at: new Date().toISOString(), business: profile.business_name, ...payload });
  const headers: Record<string, string> = { "content-type": "application/json", "user-agent": "waste-voice-agent" };
  if (config.webhookSecret) headers["x-signature"] = webhookSignature(config.webhookSecret, body);
  for (let attempt = 1; attempt <= 2; attempt++) {
    try {
      const res = await fetch(config.webhookUrl, { method: "POST", headers, body, signal: AbortSignal.timeout(6000) });
      if (res.ok) return;
      console.error(`[webhook] ${event}: the receiving address answered ${res.status}`);
    } catch (err) {
      console.error(`[webhook] ${event}: ${(err as Error).message}`);
    }
    if (attempt === 1) await new Promise((r) => setTimeout(r, 2000));
  }
}

const who = (o: Order) => `${o.customer_name} ${prettyPhone(o.phone)}`;
const where = (o: Order) => `${o.address}, ${o.postcode}`;

export function ownerText(event: string, o: Order): string | null {
  if (event === "created") {
    const road = o.on_road ? " ON ROAD." : "";
    return `New order ${o.ref}: ${o.item_name}, ${where(o)}, ${shortDate(o.date)} ${o.slot}, ${money$(o.total)}, ${o.payment.replace(/_/g, " ")}.${road} ${who(o)}`;
  }
  if (event === "collection_booked") return `Collection ${o.ref}: ${o.item_name}, ${where(o)}, ${shortDate(o.collection_date!)}.${o.extra_charge ? ` Extra days ${money$(o.extra_charge)}.` : ""} ${who(o)}`;
  if (event === "cancelled") return `CANCELLED ${o.ref}: ${o.item_name}, ${where(o)}, was ${shortDate(o.date)}. ${who(o)}`;
  return null;
}
export function messageText(m: OfficeMessage): string {
  return `${m.urgent ? "URGENT call back" : "Call back"} ${prettyPhone(m.phone)}: ${m.topic.replace(/_/g, " ")}. ${m.summary}`;
}

/** Start listening for order and message events. Called once at startup. */
export function startNotifications(): void {
  board.on("event", (e: any) => {
    if (e.type === "order" && e.event !== "silent") {
      const o = e.order as Order;
      void postWebhook(`order.${e.event}`, { order: o });
      // Orders changed by staff on the dashboard do not need a text to the owner.
      const text = o.source === "ai" ? ownerText(e.event, o) : null;
      if (text && config.ownerAlertNumber) void sendSms(config.ownerAlertNumber, text);
    } else if (e.type === "message" && e.event === "created") {
      const m = e.message as OfficeMessage;
      void postWebhook("message.created", { message: m });
      if (m.kind === "callback" && config.ownerAlertNumber) void sendSms(config.ownerAlertNumber, messageText(m));
    }
  });
}

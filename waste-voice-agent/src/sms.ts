// Texts through Twilio's REST API: confirmations to customers and alerts to the owner.
import { config, smsReady } from "./config.js";
import { isMobile, normalisePhone } from "./phone.js";

export const canText = (phone: string) => smsReady() && isMobile(phone);

export async function sendSms(phone: string, body: string): Promise<boolean> {
  if (!canText(phone)) return false;
  const { accountSid, authToken, smsFrom } = config.twilio;
  try {
    const res = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${accountSid}/Messages.json`, {
      method: "POST",
      headers: {
        authorization: "Basic " + Buffer.from(`${accountSid}:${authToken}`).toString("base64"),
        "content-type": "application/x-www-form-urlencoded",
      },
      body: new URLSearchParams({ To: normalisePhone(phone), From: smsFrom, Body: body.slice(0, 480) }),
      signal: AbortSignal.timeout(8000),
    });
    if (!res.ok) console.error(`[sms] Twilio returned ${res.status}`);
    return res.ok;
  } catch (err) {
    console.error("[sms] failed:", (err as Error).message);
    return false;
  }
}

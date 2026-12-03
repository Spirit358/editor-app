// Technical settings come from environment variables (see .env.example).
// What the business sells and charges is in the business profile (see profile.ts).

import { profile } from "./profile.js";

function env(name: string, fallback = ""): string {
  return (process.env[name] ?? fallback).trim();
}
const flag = (name: string, fallback: boolean) => (env(name) ? env(name).toLowerCase() !== "false" : fallback);
const num = (name: string, fallback: number) => (Number.isFinite(Number(env(name))) && env(name) ? Number(env(name)) : fallback);

export const config = {
  port: num("PORT", 3000),
  model: env("VOICE_AGENT_MODEL", "claude-opus-5-5"),
  effort: env("VOICE_AGENT_EFFORT", "low") as "low" | "medium" | "high",
  anthropicKeyPresent: !!env("ANTHROPIC_API_KEY"),

  /** Public https address of this server. Needed for the phone line. */
  publicUrl: env("PUBLIC_URL").replace(/\/+$/, ""),
  adminPassword: env("ADMIN_PASSWORD"),
  dataDir: env("DATA_DIR", "./data"),
  seedDemoData: flag("SEED_DEMO_DATA", true),

  twilio: {
    accountSid: env("TWILIO_ACCOUNT_SID"),
    authToken: env("TWILIO_AUTH_TOKEN"),
    smsFrom: env("TWILIO_SMS_FROM"),
    validateSignature: flag("TWILIO_VALIDATE_SIGNATURE", true),
  },
  /** Where calls go when the AI hands over, is switched off, or fails. International format, e.g. +441135550100 */
  humanTransferNumber: env("HUMAN_TRANSFER_NUMBER"),
  /** Put callers through outside office hours too (for an owner who answers their mobile at any time). */
  transferOutOfHours: flag("TRANSFER_OUT_OF_HOURS", false),
  /** Mobile that gets a text for every new order, collection request and message. */
  ownerAlertNumber: env("OWNER_ALERT_NUMBER"),
  /** Every new or changed order and every message is also sent here as JSON (Zapier, Make, your own software). */
  webhookUrl: env("ORDER_WEBHOOK_URL"),
  webhookSecret: env("ORDER_WEBHOOK_SECRET"),

  voice: {
    language: env("VOICE_LANGUAGE", profile.voice_language),
    ttsProvider: env("TTS_PROVIDER"),
    ttsVoice: env("TTS_VOICE"),
    sttProvider: env("STT_PROVIDER"),
    sttModel: env("STT_MODEL"),
    /** Phone line + speech services, USD per call minute, for the cost estimates. */
    usdPerMinute: num("VOICE_USD_PER_MINUTE", 0.08),
  },
  /** Used only to show running costs in the business's own currency. */
  usdToLocal: num("USD_TO_LOCAL", profile.currency === "GBP" ? 0.78 : 1),

  privacyNotice: env("PRIVACY_NOTICE", "This call is transcribed for our records."),
  maxConcurrentCalls: num("MAX_CONCURRENT_CALLS", 10),
  /** Seconds of silence before the assistant asks "are you still there?" (and the same again before it hangs up). */
  idleSeconds: num("IDLE_SECONDS", 20),
  /** Calls longer than this are handed over. */
  maxCallMinutes: num("MAX_CALL_MINUTES", 15),
  transcriptRetentionDays: num("TRANSCRIPT_RETENTION_DAYS", 30),
  orderRetentionDays: num("ORDER_RETENTION_DAYS", 800),
};

export const phoneLineReady = () => !!(config.publicUrl && config.twilio.authToken);
export const smsReady = () => !!(config.twilio.accountSid && config.twilio.authToken && config.twilio.smsFrom);

/** Problems that should stop the server starting. */
export function configErrors(): string[] {
  const errs: string[] = [];
  if (config.publicUrl && !config.adminPassword) errs.push("PUBLIC_URL is set, so ADMIN_PASSWORD must be set too (the dashboard shows customer data).");
  if (config.publicUrl && !/^https:\/\//.test(config.publicUrl)) errs.push("PUBLIC_URL must start with https://");
  if (config.webhookUrl && !/^https?:\/\//.test(config.webhookUrl)) errs.push("ORDER_WEBHOOK_URL must start with https://");
  return errs;
}

/** Things worth warning about at startup. */
export function configWarnings(): string[] {
  const w: string[] = [];
  if (!config.anthropicKeyPresent) w.push("ANTHROPIC_API_KEY is not set: the assistant cannot answer until it is.");
  if (!config.publicUrl) w.push("PUBLIC_URL is not set: the phone line is off (browser test console only).");
  else if (!config.twilio.authToken) w.push("TWILIO_AUTH_TOKEN is not set: the phone line is off.");
  if (phoneLineReady() && !config.humanTransferNumber) w.push("HUMAN_TRANSFER_NUMBER is not set: callers cannot be put through to a person, and there is no fallback if the AI fails.");
  if (phoneLineReady() && !smsReady()) w.push("Texts are not set up (TWILIO_ACCOUNT_SID, TWILIO_SMS_FROM): no confirmation texts and no order alerts.");
  if (phoneLineReady() && smsReady() && !config.ownerAlertNumber && !config.webhookUrl) w.push("Neither OWNER_ALERT_NUMBER nor ORDER_WEBHOOK_URL is set: new orders only appear on the dashboard.");
  if (config.seedDemoData) w.push("SEED_DEMO_DATA is on: made-up customers and orders are in the order book. Set it to false before going live.");
  return w;
}

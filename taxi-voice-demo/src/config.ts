// All settings come from environment variables (see .env.example).

function env(name: string, fallback = ""): string {
  return (process.env[name] ?? fallback).trim();
}
const flag = (name: string, fallback: boolean) => (env(name) ? env(name).toLowerCase() !== "false" : fallback);
const num = (name: string, fallback: number) => (Number.isFinite(Number(env(name))) && env(name) ? Number(env(name)) : fallback);

export const config = {
  port: num("PORT", 3000),
  operatorName: env("OPERATOR_NAME", "Leeds Cars"),
  model: env("VOICE_AGENT_MODEL", "claude-opus-5-5"),
  effort: env("VOICE_AGENT_EFFORT", "low") as "low" | "medium" | "high",
  anthropicKeyPresent: !!env("ANTHROPIC_API_KEY"),

  /** Public https address of this server, e.g. https://booking.example.co.uk. Needed for the phone line. */
  publicUrl: env("PUBLIC_URL").replace(/\/+$/, ""),
  adminPassword: env("ADMIN_PASSWORD"),
  dataDir: env("DATA_DIR", "./data"),

  dispatch: {
    adapter: env("DISPATCH_ADAPTER", "mock") as "mock" | "http",
    apiUrl: env("DISPATCH_API_URL").replace(/\/+$/, ""),
    apiKey: env("DISPATCH_API_KEY"),
  },
  seedDemoData: flag("SEED_DEMO_DATA", true),

  twilio: {
    accountSid: env("TWILIO_ACCOUNT_SID"),
    authToken: env("TWILIO_AUTH_TOKEN"),
    smsFrom: env("TWILIO_SMS_FROM"),
    validateSignature: flag("TWILIO_VALIDATE_SIGNATURE", true),
  },
  /** Where calls go when the AI hands over, is switched off, or fails. E.164, e.g. +441132022112 */
  humanTransferNumber: env("HUMAN_TRANSFER_NUMBER"),

  voice: {
    language: env("VOICE_LANGUAGE", "en-GB"),
    ttsProvider: env("TTS_PROVIDER"),
    ttsVoice: env("TTS_VOICE"),
    sttProvider: env("STT_PROVIDER"),
    sttModel: env("STT_MODEL"),
    /** Phone line + speech services, USD per call minute, for the cost estimates. */
    usdPerMinute: num("VOICE_USD_PER_MINUTE", 0.08),
  },
  usdToGbp: num("USD_TO_GBP", 0.78),

  privacyNotice: env("PRIVACY_NOTICE", "This call is transcribed for our booking records."),
  maxConcurrentCalls: num("MAX_CONCURRENT_CALLS", 20),
  /** Seconds of silence before the assistant asks "are you still there?" (and the same again before it hangs up). */
  idleSeconds: num("IDLE_SECONDS", 20),
  /** Calls longer than this are handed to a person. */
  maxCallMinutes: num("MAX_CALL_MINUTES", 12),
  transcriptRetentionDays: num("TRANSCRIPT_RETENTION_DAYS", 30),
  bookingRetentionDays: num("BOOKING_RETENTION_DAYS", 400),

  postcodeApiUrl: env("POSTCODE_API_URL", "https://api.postcodes.io").replace(/\/+$/, ""),
  /** Council districts where pickups are accepted. */
  serviceDistricts: env("SERVICE_DISTRICTS", "Leeds,Bradford,Wakefield,Kirklees,Calderdale,North Yorkshire,York")
    .split(",")
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean),
};

export const phoneLineReady = () => !!(config.publicUrl && config.twilio.authToken);
export const smsReady = () => !!(config.twilio.accountSid && config.twilio.authToken && config.twilio.smsFrom);

/** Problems that should stop the server starting. */
export function configErrors(): string[] {
  const errs: string[] = [];
  if (config.publicUrl && !config.adminPassword) errs.push("PUBLIC_URL is set, so ADMIN_PASSWORD must be set too (the dashboard shows customer data).");
  if (config.publicUrl && !/^https:\/\//.test(config.publicUrl)) errs.push("PUBLIC_URL must start with https://");
  if (config.dispatch.adapter === "http" && !config.dispatch.apiUrl) errs.push("DISPATCH_ADAPTER=http needs DISPATCH_API_URL.");
  if (!["mock", "http"].includes(config.dispatch.adapter)) errs.push("DISPATCH_ADAPTER must be 'mock' or 'http'.");
  return errs;
}

/** Things worth warning about at startup. */
export function configWarnings(): string[] {
  const w: string[] = [];
  if (!config.anthropicKeyPresent) w.push("ANTHROPIC_API_KEY is not set: the assistant cannot answer until it is.");
  if (!config.publicUrl) w.push("PUBLIC_URL is not set: the phone line is off (browser test console only).");
  else if (!config.twilio.authToken) w.push("TWILIO_AUTH_TOKEN is not set: the phone line is off.");
  if (phoneLineReady() && !config.humanTransferNumber) w.push("HUMAN_TRANSFER_NUMBER is not set: callers cannot be put through to a person.");
  if (phoneLineReady() && !smsReady()) w.push("SMS is not configured (TWILIO_ACCOUNT_SID, TWILIO_SMS_FROM): no confirmation texts.");
  if (config.dispatch.adapter === "mock") w.push("Using the MOCK dispatch system: bookings are not sent to a real dispatch system.");
  return w;
}

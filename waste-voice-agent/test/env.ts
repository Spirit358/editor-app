// Test settings. Imported first by every test so they apply before the app loads.
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export const PORTS = { app: 4697, claude: 4698, hook: 4699 };
Object.assign(process.env, {
  DATA_DIR: mkdtempSync(join(tmpdir(), "waste-test-")),
  PORT: String(PORTS.app),
  ANTHROPIC_API_KEY: "test-key",
  ANTHROPIC_BASE_URL: `http://127.0.0.1:${PORTS.claude}`,
  PUBLIC_URL: "https://test.example",
  TWILIO_AUTH_TOKEN: "test-token",
  ADMIN_PASSWORD: "pw",
  HUMAN_TRANSFER_NUMBER: "+441130000000",
  BUSINESS_PROFILE: process.env.TEST_PROFILE || "profiles/uk-skip-hire.json",
  VOICE_AGENT_MODEL: "claude-opus-5-5",
  VOICE_AGENT_EFFORT: "low",
  PRIVACY_NOTICE: "",
  SEED_DEMO_DATA: "true",
});
for (const k of ["TWILIO_ACCOUNT_SID", "TWILIO_SMS_FROM", "TWILIO_VALIDATE_SIGNATURE", "BUSINESS_NAME", "OWNER_ALERT_NUMBER", "ORDER_WEBHOOK_URL", "ORDER_WEBHOOK_SECRET", "TRANSFER_OUT_OF_HOURS", "VOICE_LANGUAGE", "USD_TO_LOCAL"]) delete process.env[k];

/** A fixed moment in UK time, so date rules give the same answer every run. Thursday 3 December 2026. */
export const at = (hhmm: string, ymd = "2026-12-03") => () => new Date(`${ymd}T${hhmm}:00Z`);

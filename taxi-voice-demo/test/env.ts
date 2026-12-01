// Test settings. Imported first by every test so they apply before the app loads.
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export const PORTS = { app: 4597, claude: 4598, stubs: 4599 };
Object.assign(process.env, {
  DATA_DIR: mkdtempSync(join(tmpdir(), "taxi-test-")),
  PORT: String(PORTS.app),
  ANTHROPIC_API_KEY: "test-key",
  ANTHROPIC_BASE_URL: `http://127.0.0.1:${PORTS.claude}`,
  POSTCODE_API_URL: `http://127.0.0.1:${PORTS.stubs}`,
  PUBLIC_URL: "https://test.example",
  TWILIO_AUTH_TOKEN: "test-token",
  ADMIN_PASSWORD: "pw",
  HUMAN_TRANSFER_NUMBER: "+441130000000",
  DISPATCH_ADAPTER: "mock",
  OPERATOR_NAME: "Leeds Cars",
  VOICE_AGENT_MODEL: "claude-opus-5-5",
  VOICE_AGENT_EFFORT: "low",
  PRIVACY_NOTICE: "",
});
for (const k of ["TWILIO_ACCOUNT_SID", "TWILIO_SMS_FROM", "DISPATCH_API_URL", "SERVICE_DISTRICTS", "TWILIO_VALIDATE_SIGNATURE"]) delete process.env[k];

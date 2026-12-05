// Settings, read from the environment (.env). Every setting is described in .env.example.
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { DEFAULTS, type Params } from "./strategies.js";

const env = (k: string, fallback = "") => (process.env[k] ?? "").trim() || fallback;
const num = (k: string, fallback: number) => (Number.isFinite(Number(env(k))) && env(k) !== "" ? Number(env(k)) : fallback);
const bool = (k: string, fallback: boolean) => (env(k) === "" ? fallback : /^(1|true|yes|on)$/i.test(env(k)));

/** The dispatch rule: the winner of the last `npm run backtest -- --tune`, unless DISPATCH_RULE says otherwise. */
function dispatchRule(): Params {
  const file = resolve("src/chosen-strategy.json");
  const chosen: Params = existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : { ...DEFAULTS, name: "Batch matching", kind: "batch", batchSeconds: 20 };
  const kind = env("DISPATCH_RULE");
  if (!kind) return chosen;
  if (!["nearest", "zone_queue", "plot_queue", "eta_loaded", "batch"].includes(kind)) throw new Error(`DISPATCH_RULE "${kind}" is not one of nearest, zone_queue, plot_queue, eta_loaded, batch.`);
  return { ...chosen, kind: kind as Params["kind"], name: kind };
}

export const config = {
  port: num("PORT", 3100),
  dataDir: env("DATA_DIR", "data"),
  operatorName: env("OPERATOR_NAME", "Northbank Cars"),
  refPrefix: env("REF_PREFIX", "NB").toUpperCase().replace(/[^A-Z]/g, "").slice(0, 4) || "NB",
  publicUrl: env("PUBLIC_URL").replace(/\/$/, ""),
  adminPassword: env("ADMIN_PASSWORD"),
  /** True when the system sits behind a reverse proxy that sets X-Forwarded-For (most hosting does). */
  trustProxy: bool("TRUST_PROXY", false),
  partnerApiKey: env("PARTNER_API_KEY"),
  seedDemoData: bool("SEED_DEMO_DATA", true),
  /** Pretend drivers and passengers, so the screens have something to show. Never on a live system. */
  demoFleet: bool("DEMO_FLEET", false),
  demoSpeed: Math.min(30, Math.max(1, num("DEMO_SPEED", 6))),
  demoBookingsPerHour: num("DEMO_BOOKINGS_PER_HOUR", 60),
  offerSeconds: num("OFFER_SECONDS", 25),
  commissionPercent: num("COMMISSION_PERCENT", 15),
  postcodeLookupUrl: env("POSTCODE_LOOKUP_URL", "https://api.postcodes.io/postcodes/"),
  rule: dispatchRule(),
};

export function startupWarnings(): string[] {
  const w: string[] = [];
  if (!config.adminPassword) w.push("ADMIN_PASSWORD is not set: the controller and office screens only open on this machine itself. Set a password to use them from anywhere else.");
  if (!config.partnerApiKey) w.push("PARTNER_API_KEY is not set: the connection for the AI phone line is switched off.");
  if (config.seedDemoData) w.push("SEED_DEMO_DATA is on: made-up drivers, vehicles and customers are loaded. Set it to false before going live.");
  if (config.demoFleet) w.push("DEMO_FLEET is on: pretend drivers and passengers are generating bookings. Set it to false before going live.");
  return w;
}

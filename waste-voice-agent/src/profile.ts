// The business profile: one JSON file that says what this firm sells, where, when and for how much.
// Example files are in profiles/. Choose one with BUSINESS_PROFILE in .env.

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { z } from "zod";

const DAYS = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"] as const;
export type Day = (typeof DAYS)[number];
const hours = z.string().regex(/^\d{2}:\d{2}-\d{2}:\d{2}$/, "use HH:MM-HH:MM").nullable();
const hhmm = z.string().regex(/^\d{2}:\d{2}$/, "use HH:MM");
const id = z.string().regex(/^[a-z0-9_]+$/, "ids use lower-case letters, numbers and _");
const money = z.number().min(0);

const schema = z.object({
  business_name: z.string().min(1),
  trade: z.string().min(1),
  base: z.string().min(1),
  country: z.enum(["GB", "US"]),
  currency: z.enum(["GBP", "USD"]),
  timezone: z.string().min(1),
  voice_language: z.string().min(2),
  ref_prefix: z.string().regex(/^[A-Z]{1,4}$/),
  words: z.object({
    container: z.string(),
    containers: z.string(),
    hire: z.string(),
    clearance: z.string(),
    postcode: z.string(),
    private_land: z.string(),
    road: z.string(),
    emergency_number: z.string(),
    price_note: z.string(),
  }),
  service_area: z.object({
    description: z.string(),
    postcode_prefixes: z.array(z.string().min(1)).min(1),
    zones: z.array(z.object({ name: z.string(), postcode_prefixes: z.array(z.string().min(1)).min(1), surcharge: money })).default([]),
  }),
  office_hours: z.object(Object.fromEntries(DAYS.map((d) => [d, hours])) as Record<Day, typeof hours>),
  delivery_days: z.array(z.enum(DAYS)).min(1),
  closed_dates: z.array(z.string().regex(/^\d{4}-\d{2}-\d{2}$/)).default([]),
  same_day_cutoff: hhmm.nullable(),
  daily_job_capacity: z.number().int().min(1),
  slots: z.object({ am: z.string(), pm: z.string(), any: z.string() }),
  containers: z
    .array(
      z.object({
        id,
        name: z.string(),
        holds: z.string(),
        good_for: z.string(),
        price: money,
        hire_days: z.number().int().min(1),
        heavy_waste_ok: z.boolean(),
        on_road_ok: z.boolean(),
      }),
    )
    .min(1),
  extra_day_price: money,
  heavy_waste_means: z.string(),
  road_permit: z.object({
    mode: z.enum(["we_arrange", "customer_arranges", "not_allowed"]),
    price: money,
    lead_working_days: z.number().int().min(0),
    note: z.string(),
  }),
  chargeable_items: z.array(z.object({ id, name: z.string(), price: money })).default([]),
  prohibited_items: z.array(z.string()).default([]),
  prohibited_advice: z.string().default(""),
  clearance: z.object({
    enabled: z.boolean(),
    what_it_is: z.string(),
    loads: z.array(z.object({ id, name: z.string(), describes: z.string(), price: money })),
    price_note: z.string(),
  }),
  payment_methods: z.array(z.object({ id, say: z.string() })).min(1),
  // Things the firm sells that only the office can price. The assistant takes the details and leaves a quote request.
  other_services: z.array(z.object({ id, name: z.string(), what_it_is: z.string(), ask: z.string() })).default([]),
  // Spoken at the start of every call when this profile is a sales demonstration and not the firm's live line.
  demo_notice: z.string().default(""),
  facts: z.array(z.string()).default([]),
  speech_hints: z.array(z.string()).default([]),
  demo: z
    .object({
      callers: z.array(
        z.object({
          phone: z.string(),
          name: z.string(),
          address: z.string(),
          postcode: z.string(),
          scenario: z.enum(["on_hire", "delivery_booked", "new"]),
          container_id: z.string().optional(),
        }),
      ),
      things_to_try: z.array(z.object({ caller: z.number().int().min(0), text: z.string() })).default([]),
    })
    .default({ callers: [], things_to_try: [] }),
});

export type Profile = z.infer<typeof schema>;
export type Container = Profile["containers"][number];

export function loadProfile(file: string): Profile {
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(resolve(file), "utf8"));
  } catch (err) {
    throw new Error(`Could not read the business profile ${file}: ${(err as Error).message}`);
  }
  const parsed = schema.safeParse(raw);
  if (!parsed.success) {
    const problems = parsed.error.issues.map((i) => `  ${i.path.join(".") || "(file)"}: ${i.message}`).join("\n");
    throw new Error(`The business profile ${file} has mistakes:\n${problems}`);
  }
  const p = parsed.data;
  const ids = [...p.containers.map((c) => c.id), ...p.clearance.loads.map((l) => l.id)];
  const repeated = ids.find((x, i) => ids.indexOf(x) !== i);
  if (repeated) throw new Error(`The business profile ${file} uses the id "${repeated}" twice. Every size and load needs its own id.`);
  if (process.env.BUSINESS_NAME?.trim()) p.business_name = process.env.BUSINESS_NAME.trim();
  return p;
}

export const profileFile = (process.env.BUSINESS_PROFILE ?? "").trim() || "profiles/uk-skip-hire.json";
export const profile: Profile = loadProfile(profileFile);

const symbol = profile.currency === "GBP" ? "£" : "$";
/** £270 or £270.50 */
export const money$ = (n: number) => symbol + (Number.isInteger(n) ? String(n) : n.toFixed(2));

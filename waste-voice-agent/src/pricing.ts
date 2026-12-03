// Prices, service area and the diary. Everything here comes from the business profile:
// the assistant never works out a price or a date itself.

import { randomInt } from "node:crypto";
import { addDays, earliestDate, isWorkingDay, latestDate, sayDate, today, validDate } from "./dates.js";
import { money$, profile } from "./profile.js";
import { jobsOn, type PriceLine } from "./store.js";

// ---- Postcodes / zip codes ------------------------------------------------------
export interface Area { postcode: string; outward: string; full: boolean; surcharge: number; zoneName: string | null }

/** Tidy what the caller gave: "ls7 3qh" -> "LS7 3QH", "LS8" stays a part postcode. */
export function parsePostcode(raw: string): { postcode: string; outward: string; full: boolean } | null {
  const s = String(raw ?? "").toUpperCase().replace(/[^A-Z0-9]/g, "");
  if (profile.country === "US") {
    const m = s.match(/^(\d{5})(\d{4})?$/);
    return m ? { postcode: m[1], outward: m[1], full: true } : null;
  }
  const full = s.match(/^([A-Z]{1,2}\d[A-Z\d]?)(\d[A-Z]{2})$/);
  if (full) return { postcode: `${full[1]} ${full[2]}`, outward: full[1], full: true };
  return /^[A-Z]{1,2}\d[A-Z\d]?$/.test(s) ? { postcode: s, outward: s, full: false } : null;
}

function prefixMatches(prefix: string, outward: string): boolean {
  const p = prefix.toUpperCase().replace(/\s/g, "");
  if (profile.country === "US") return outward.startsWith(p);
  // "LS" covers every LS postcode; "BD1" means BD1 only, not BD10.
  return /^[A-Z]+$/.test(p) ? outward.replace(/\d.*$/, "") === p : outward === p;
}

export function areaFor(raw: string): { ok: true; area: Area } | { ok: false; message: string } {
  const w = profile.words;
  const pc = parsePostcode(raw);
  if (!pc) return { ok: false, message: `"${raw}" is not a valid ${w.postcode}. Ask the caller to say it again slowly.` };
  if (!profile.service_area.postcode_prefixes.some((p) => prefixMatches(p, pc.outward))) {
    return { ok: false, message: `${pc.postcode} is outside our area (${profile.service_area.description}). Tell the caller we do not cover it. Do not quote or book.` };
  }
  const zone = profile.service_area.zones.find((z) => z.postcode_prefixes.some((p) => prefixMatches(p, pc.outward)));
  return { ok: true, area: { ...pc, surcharge: zone?.surcharge ?? 0, zoneName: zone?.name ?? null } };
}

// ---- Quotes ---------------------------------------------------------------------
export interface Quote {
  id: string;
  service: "hire" | "clearance";
  item_id: string;
  item_name: string;
  postcode: string;
  outward: string;
  on_road: boolean;
  needs_permit: boolean;
  heavy_waste: boolean;
  lines: PriceLine[];
  total: number;
  hire_days: number;
  created_at: number;
}
export interface QuoteRequest {
  service: "hire" | "clearance";
  size_id: string;
  postcode: string;
  on_road?: boolean;
  heavy_waste?: boolean;
  extra_items?: { id: string; quantity: number }[];
}

const quotes = new Map<string, Quote>();
const QUOTE_LIFE_MS = 3 * 3600_000;
const ID_CHARS = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const newQuoteId = () => "Q-" + Array.from({ length: 5 }, () => ID_CHARS[randomInt(ID_CHARS.length)]).join("");

export function getQuote(id: string): Quote | null {
  const q = quotes.get(String(id).toUpperCase().trim());
  return q && Date.now() - q.created_at < QUOTE_LIFE_MS ? q : null;
}

export function makeQuote(req: QuoteRequest): { ok: true; quote: Quote } | { ok: false; message: string } {
  const w = profile.words;
  const found = areaFor(req.postcode);
  if (!found.ok) return found;
  const { area } = found;
  const lines: PriceLine[] = [];
  let itemName: string;
  let hireDays = 0;
  let needsPermit = false;
  const onRoad = req.service === "hire" && !!req.on_road;
  const heavy = req.service === "hire" && !!req.heavy_waste;

  if (req.service === "hire") {
    const c = profile.containers.find((x) => x.id === req.size_id);
    if (!c) return { ok: false, message: `Unknown size "${req.size_id}". Sizes: ${profile.containers.map((x) => x.id).join(", ")}.` };
    if (heavy && !c.heavy_waste_ok) {
      const ok = profile.containers.filter((x) => x.heavy_waste_ok).map((x) => x.name);
      return { ok: false, message: `The ${c.name} cannot take heavy waste (${profile.heavy_waste_means}): it would be too heavy to lift. Offer ${ok.join(" or ")} instead.` };
    }
    if (onRoad) {
      const permit = profile.road_permit;
      if (permit.mode === "not_allowed") return { ok: false, message: `We cannot put a ${w.container} on ${w.road}. It has to go on ${w.private_land}. Offer ${w.clearance} if they have no space.` };
      if (!c.on_road_ok) {
        const ok = profile.containers.filter((x) => x.on_road_ok).map((x) => x.name);
        return { ok: false, message: `The ${c.name} is too big to go on ${w.road}. On ${w.road} we can offer: ${ok.join(", ")}.` };
      }
      needsPermit = permit.mode === "we_arrange";
    }
    itemName = c.name;
    hireDays = c.hire_days;
    lines.push({ label: c.name, amount: c.price });
    if (needsPermit && profile.road_permit.price > 0) lines.push({ label: "Road permit", amount: profile.road_permit.price });
  } else {
    if (!profile.clearance.enabled) return { ok: false, message: `We do not offer ${w.clearance}.` };
    const l = profile.clearance.loads.find((x) => x.id === req.size_id);
    if (!l) return { ok: false, message: `Unknown load "${req.size_id}". Loads: ${profile.clearance.loads.map((x) => x.id).join(", ")}.` };
    itemName = `${w.clearance}, ${l.name}`;
    lines.push({ label: `${w.clearance[0].toUpperCase()}${w.clearance.slice(1)}, ${l.name}`, amount: l.price });
  }

  if (area.surcharge > 0) lines.push({ label: area.zoneName ?? "Delivery surcharge", amount: area.surcharge });
  for (const x of req.extra_items ?? []) {
    const item = profile.chargeable_items.find((i) => i.id === x.id);
    if (!item) return { ok: false, message: `Unknown extra item "${x.id}". Chargeable items: ${profile.chargeable_items.map((i) => i.id).join(", ")}.` };
    const qty = Math.max(1, Math.min(50, Math.round(x.quantity)));
    lines.push({ label: `${qty} x ${item.name}`, amount: item.price * qty });
  }

  const quote: Quote = {
    id: newQuoteId(),
    service: req.service,
    item_id: req.size_id,
    item_name: itemName,
    postcode: area.postcode,
    outward: area.outward,
    on_road: onRoad,
    needs_permit: needsPermit,
    heavy_waste: heavy,
    lines,
    total: lines.reduce((sum, l) => sum + l.amount, 0),
    hire_days: hireDays,
    created_at: Date.now(),
  };
  for (const [id, q] of quotes) if (Date.now() - q.created_at > QUOTE_LIFE_MS) quotes.delete(id);
  quotes.set(quote.id, quote);
  return { ok: true, quote };
}

/** The price of swapping a full container for an empty one: a new hire, without a second permit. */
export function exchangePrice(itemId: string, postcode: string): { lines: PriceLine[]; total: number } | null {
  const c = profile.containers.find((x) => x.id === itemId);
  const found = areaFor(postcode);
  if (!c || !found.ok) return null;
  const lines: PriceLine[] = [{ label: `${c.name} (exchange)`, amount: c.price }];
  if (found.area.surcharge > 0) lines.push({ label: found.area.zoneName ?? "Delivery surcharge", amount: found.area.surcharge });
  return { lines, total: lines.reduce((s, l) => s + l.amount, 0) };
}

export const sayLines = (lines: PriceLine[]) => lines.map((l) => `${l.label}: ${money$(l.amount)}`);

// ---- The diary ------------------------------------------------------------------
export type DateCheck = { ok: true; date: string; label: string } | { ok: false; message: string; alternatives: string[] };

const describe = (ymd: string) => `${sayDate(ymd)} (${ymd})`;

/** The next days with room in the diary, starting from a date. */
export function nextAvailable(from: string, count = 3, needsPermit = false): string[] {
  const out: string[] = [];
  const first = earliestDate(needsPermit);
  let d = from < first ? first : from;
  for (let i = 0; i < 60 && out.length < count; i++, d = addDays(d, 1)) {
    if (d > latestDate()) break;
    if (isWorkingDay(d) && jobsOn(d) < profile.daily_job_capacity) out.push(d);
  }
  return out;
}

/** Can we deliver, collect or visit on this date? If not, why, and what are the next free days. */
export function checkDate(ymd: unknown, needsPermit = false): DateCheck {
  if (!validDate(ymd)) return { ok: false, message: "The date must be YYYY-MM-DD. Work it out from the calendar you were given.", alternatives: nextAvailable(today(), 3, needsPermit).map(describe) };
  const first = earliestDate(needsPermit);
  const alt = (from: string) => nextAvailable(from, 3, needsPermit).map(describe);
  if (ymd < today()) return { ok: false, message: `${sayDate(ymd)} is in the past. Check the date with the caller.`, alternatives: alt(first) };
  if (ymd < first) {
    const why = needsPermit && profile.road_permit.lead_working_days > 0 ? `the road permit takes about ${profile.road_permit.lead_working_days} working days` : ymd === today() ? "it is too late for today" : "that is too soon";
    return { ok: false, message: `We cannot do ${sayDate(ymd)}: ${why}. The earliest is ${sayDate(first)}.`, alternatives: alt(first) };
  }
  if (ymd > latestDate()) return { ok: false, message: "We only book up to 60 days ahead. Offer an earlier date or take a message.", alternatives: [] };
  if (!isWorkingDay(ymd)) return { ok: false, message: `We do not deliver or collect on ${sayDate(ymd)}.`, alternatives: alt(ymd) };
  if (jobsOn(ymd) >= profile.daily_job_capacity) return { ok: false, message: `${sayDate(ymd)} is fully booked.`, alternatives: alt(ymd) };
  return { ok: true, date: ymd, label: sayDate(ymd) };
}

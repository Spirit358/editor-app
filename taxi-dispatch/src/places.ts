// Turning what someone types into a point on the map.
// A short built-in list of well-known Leeds places, plus any full UK postcode (looked up at postcodes.io).
// For every street address, put a licensed address service (Royal Mail PAF, OS Places) behind findAddress().

import { config } from "./config.js";
import { ZONES } from "./geo.js";
import type { Address } from "./store.js";

const LANDMARKS: Address[] = [
  { label: "Leeds Railway Station", lat: 53.795, lng: -1.5476, postcode: "LS1 4DY" },
  { label: "Leeds Bradford Airport", lat: 53.8659, lng: -1.6606, postcode: "LS19 7TU" },
  { label: "Leeds General Infirmary", lat: 53.8019, lng: -1.552, postcode: "LS1 3EX" },
  { label: "St James's University Hospital", lat: 53.8076, lng: -1.5205, postcode: "LS9 7TF" },
  { label: "Leeds Bus Station", lat: 53.7967, lng: -1.5372, postcode: "LS2 7HU" },
  { label: "First Direct Arena", lat: 53.8037, lng: -1.5413, postcode: "LS2 8BY" },
  { label: "Trinity Leeds", lat: 53.7965, lng: -1.5442, postcode: "LS1 5AT" },
  { label: "University of Leeds, Parkinson Building", lat: 53.8067, lng: -1.555, postcode: "LS2 9JT" },
  { label: "Headingley Stadium", lat: 53.8175, lng: -1.5822, postcode: "LS6 3DP" },
  { label: "Elland Road Stadium", lat: 53.7778, lng: -1.5722, postcode: "LS11 0ES" },
  { label: "White Rose Shopping Centre", lat: 53.759, lng: -1.577, postcode: "LS11 8LU" },
  { label: "Royal Armouries", lat: 53.7918, lng: -1.5323, postcode: "LS10 1LT" },
  { label: "Roundhay Park", lat: 53.838, lng: -1.499, postcode: "LS8 2HH" },
  { label: "Kirkstall Abbey", lat: 53.8205, lng: -1.607, postcode: "LS5 3EH" },
];
const AREAS: Address[] = ZONES.filter((z) => !["airport", "stjames", "whiterose", "dock"].includes(z.id)).map((z) => ({ label: `${z.name} (centre of the area)`, lat: z.lat, lng: z.lng, postcode: null }));
const PLACES = [...LANDMARKS, ...AREAS];

const POSTCODE = /\b([A-Z]{1,2}\d[A-Z\d]?)\s*(\d[A-Z]{2})\b/i;
const cache = new Map<string, { lat: number; lng: number } | null>();

export async function lookupPostcode(raw: string): Promise<{ postcode: string; lat: number; lng: number } | null> {
  const m = POSTCODE.exec(raw);
  if (!m) return null;
  const postcode = `${m[1]} ${m[2]}`.toUpperCase();
  if (!cache.has(postcode)) {
    try {
      const res = await fetch(config.postcodeLookupUrl + encodeURIComponent(postcode), { signal: AbortSignal.timeout(3000) });
      const json: any = res.ok ? await res.json() : null;
      const r = json?.result;
      cache.set(postcode, r && typeof r.latitude === "number" ? { lat: r.latitude, lng: r.longitude } : null);
    } catch {
      return null; // lookup service unreachable: do not remember the failure
    }
  }
  const hit = cache.get(postcode);
  return hit ? { postcode, ...hit } : null;
}

/** Up to eight matches for what was typed: a postcode if there is one in it, otherwise well-known places. */
export async function findAddress(text: string): Promise<Address[]> {
  const q = String(text ?? "").trim().slice(0, 120);
  if (q.length < 2) return [];
  const pc = await lookupPostcode(q);
  if (pc) return [{ label: q.replace(/\s+/g, " "), lat: pc.lat, lng: pc.lng, postcode: pc.postcode }];
  const words = q.toLowerCase().split(/\s+/);
  return PLACES.filter((p) => words.every((w) => p.label.toLowerCase().includes(w))).slice(0, 8);
}

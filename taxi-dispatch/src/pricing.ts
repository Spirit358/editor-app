// Fares. One tariff object describes how the firm charges; quote() turns a journey into a price
// with a line-by-line breakdown. The tariff is kept in the database, so the office can change it.

import { roadMiles, zoneOf, type Point, type VehicleType } from "./geo.js";

export interface Tariff {
  flag_fall: number;
  per_mile: number;
  minimum_fare: number;
  vehicle_multiplier: Record<VehicleType, number>;
  /** Night rate between these hours (from 23 to 6 means 11pm to 6am). */
  night: { from: number; to: number; multiplier: number };
  /** Days with their own rate, such as Christmas Day. */
  special_dates: { date: string; name: string; multiplier: number }[];
  /** The controller's "we are busy" uplift. 1 means off. Never more than busy_cap. */
  busy_multiplier: number;
  busy_cap: number;
  /** Set prices between two areas, for a saloon. They ignore distance, night rate and the busy uplift. */
  fixed_fares: { from: string; to: string; fare: number; both_ways: boolean }[];
  airport_pickup_fee: number;
  waiting: { free_minutes: number; per_minute: number };
  cancellation_fee: number;
}

export const DEFAULT_TARIFF: Tariff = {
  flag_fall: 3.5,
  per_mile: 1.95,
  minimum_fare: 5.5,
  vehicle_multiplier: { saloon: 1, estate: 1.1, mpv: 1.5, wav: 1 },
  night: { from: 23, to: 6, multiplier: 1.25 },
  special_dates: [
    { date: "2026-12-25", name: "Christmas Day", multiplier: 2 },
    { date: "2026-12-26", name: "Boxing Day", multiplier: 1.5 },
    { date: "2027-01-01", name: "New Year's Day", multiplier: 1.5 },
  ],
  busy_multiplier: 1,
  busy_cap: 1.5,
  fixed_fares: [
    { from: "centre", to: "airport", fare: 32, both_ways: true },
    { from: "headingley", to: "airport", fare: 26, both_ways: true },
  ],
  airport_pickup_fee: 3,
  waiting: { free_minutes: 5, per_minute: 0.3 },
  cancellation_fee: 5,
};

export interface QuoteInput {
  pickup: Point;
  dropoff: Point;
  vehicle: VehicleType;
  /** Local hour of the pickup, 0 to 23. */
  hour: number;
  /** Local date of the pickup, YYYY-MM-DD. */
  date?: string;
  /** An account customer's discount, as a percentage. */
  discountPercent?: number;
}

export interface FareQuote {
  fare: number;
  miles: number;
  fixed: boolean;
  lines: { label: string; amount: number }[];
}

const round10p = (n: number) => Math.round(n * 10) / 10;
export const isNight = (t: Tariff, hour: number) => (t.night.from > t.night.to ? hour >= t.night.from || hour < t.night.to : hour >= t.night.from && hour < t.night.to);

export function quote(t: Tariff, q: QuoteInput): FareQuote {
  const miles = roadMiles(q.pickup, q.dropoff);
  const from = zoneOf(q.pickup).id;
  const to = zoneOf(q.dropoff).id;
  const lines: FareQuote["lines"] = [];
  const vm = t.vehicle_multiplier[q.vehicle] ?? 1;
  let fare: number;

  const fixed = t.fixed_fares.find((f) => (f.from === from && f.to === to) || (f.both_ways && f.from === to && f.to === from));
  if (fixed) {
    fare = fixed.fare;
    lines.push({ label: "Fixed price", amount: fixed.fare });
  } else {
    const metered = t.flag_fall + t.per_mile * miles;
    fare = Math.max(t.minimum_fare, metered);
    lines.push({ label: fare > metered ? "Minimum fare" : `${miles.toFixed(1)} miles`, amount: round10p(fare) });
    const special = q.date ? t.special_dates.find((d) => d.date === q.date) : undefined;
    const timeRate = special ? special.multiplier : isNight(t, q.hour) ? t.night.multiplier : 1;
    if (timeRate !== 1) {
      lines.push({ label: special ? special.name : "Night rate", amount: round10p(fare * (timeRate - 1)) });
      fare *= timeRate;
    }
    const busy = Math.min(t.busy_cap, Math.max(1, t.busy_multiplier));
    if (busy > 1) {
      lines.push({ label: "Busy period", amount: round10p(fare * (busy - 1)) });
      fare *= busy;
    }
  }
  if (vm !== 1) {
    lines.push({ label: q.vehicle === "mpv" ? "Larger vehicle" : "Vehicle type", amount: round10p(fare * (vm - 1)) });
    fare *= vm;
  }
  if (from === "airport" && t.airport_pickup_fee > 0) {
    lines.push({ label: "Airport pickup fee", amount: t.airport_pickup_fee });
    fare += t.airport_pickup_fee;
  }
  if (q.discountPercent) {
    const off = fare * (Math.min(100, Math.max(0, q.discountPercent)) / 100);
    lines.push({ label: `Account discount ${q.discountPercent}%`, amount: -round10p(off) });
    fare -= off;
  }
  return { fare: round10p(fare), miles: Math.round(miles * 10) / 10, fixed: !!fixed, lines };
}

/** What to add when the driver was kept waiting at the pickup. */
export function waitingCharge(t: Tariff, minutesWaited: number): number {
  return round10p(Math.max(0, minutesWaited - t.waiting.free_minutes) * t.waiting.per_minute);
}

/** Checks a tariff typed in by the office. Returns the problems, or an empty list. */
export function tariffProblems(x: any): string[] {
  const bad: string[] = [];
  const num = (v: unknown, name: string, min = 0, max = 1000) => {
    if (typeof v !== "number" || !Number.isFinite(v) || v < min || v > max) bad.push(`${name} must be a number from ${min} to ${max}`);
  };
  if (!x || typeof x !== "object") return ["The tariff is not valid."];
  num(x.flag_fall, "flag_fall");
  num(x.per_mile, "per_mile", 0.1, 50);
  num(x.minimum_fare, "minimum_fare");
  for (const v of ["saloon", "estate", "mpv", "wav"]) num(x.vehicle_multiplier?.[v], `vehicle_multiplier.${v}`, 0.5, 5);
  num(x.night?.from, "night.from", 0, 23);
  num(x.night?.to, "night.to", 0, 23);
  num(x.night?.multiplier, "night.multiplier", 1, 3);
  num(x.busy_multiplier, "busy_multiplier", 1, 3);
  num(x.busy_cap, "busy_cap", 1, 3);
  num(x.airport_pickup_fee, "airport_pickup_fee", 0, 50);
  num(x.waiting?.free_minutes, "waiting.free_minutes", 0, 60);
  num(x.waiting?.per_minute, "waiting.per_minute", 0, 5);
  num(x.cancellation_fee, "cancellation_fee", 0, 100);
  if (!Array.isArray(x.special_dates) || x.special_dates.some((d: any) => !/^\d{4}-\d{2}-\d{2}$/.test(d?.date) || typeof d?.name !== "string" || typeof d?.multiplier !== "number" || !(d.multiplier >= 1 && d.multiplier <= 5))) bad.push("special_dates needs a date (YYYY-MM-DD), a name and a multiplier from 1 to 5 for each entry");
  if (!Array.isArray(x.fixed_fares) || x.fixed_fares.some((f: any) => typeof f?.from !== "string" || typeof f?.to !== "string" || typeof f?.fare !== "number" || !(f.fare > 0 && f.fare <= 1000))) bad.push("fixed_fares needs from, to and a fare up to 1000 for each entry");
  if (Array.isArray(x.special_dates) && x.special_dates.length > 60) bad.push("special_dates can hold up to 60 days");
  if (Array.isArray(x.fixed_fares) && x.fixed_fares.length > 200) bad.push("fixed_fares can hold up to 200 prices");
  return bad;
}

// Dates and opening hours, in the business's own time zone. Dates are YYYY-MM-DD strings.

import { now } from "./clock.js";
import { profile, type Day } from "./profile.js";

const DOW: Day[] = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];
const locale = profile.country === "GB" ? "en-GB" : "en-US";
const partsFmt = new Intl.DateTimeFormat("en-CA", { timeZone: profile.timezone, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" });

/** Today's date and the minutes since midnight, where the business is. */
export function localNow(at = now()): { ymd: string; minutes: number } {
  const p = Object.fromEntries(partsFmt.formatToParts(at).map((x) => [x.type, x.value]));
  return { ymd: `${p.year}-${p.month}-${p.day}`, minutes: Number(p.hour) * 60 + Number(p.minute) };
}
export const today = () => localNow().ymd;

const noon = (ymd: string) => new Date(ymd + "T12:00:00Z");
export const addDays = (ymd: string, n: number) => new Date(noon(ymd).getTime() + n * 86_400_000).toISOString().slice(0, 10);
export const dayOf = (ymd: string): Day => DOW[noon(ymd).getUTCDay()];
export const daysBetween = (from: string, to: string) => Math.round((noon(to).getTime() - noon(from).getTime()) / 86_400_000);
export function validDate(s: unknown): s is string {
  return typeof s === "string" && /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(noon(s).getTime()) && noon(s).toISOString().slice(0, 10) === s;
}

/** "Tuesday 8 December" */
export const sayDate = (ymd: string) => new Intl.DateTimeFormat(locale, { weekday: "long", day: "numeric", month: "long", timeZone: "UTC" }).format(noon(ymd));
/** "Tue 8 Dec" */
export const shortDate = (ymd: string) => new Intl.DateTimeFormat(locale, { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" }).format(noon(ymd));
export const stamp = (ms: number) => new Intl.DateTimeFormat(locale, { timeZone: profile.timezone, dateStyle: "short", timeStyle: "short" }).format(new Date(ms));
export const sayNow = () => new Intl.DateTimeFormat(locale, { weekday: "long", year: "numeric", month: "long", day: "numeric", hour: "2-digit", minute: "2-digit", timeZone: profile.timezone }).format(now());

const mins = (hhmm: string) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5));
const clock12 = (hhmm: string) => {
  const m = mins(hhmm);
  const h = Math.floor(m / 60);
  return `${h % 12 || 12}${m % 60 ? ":" + String(m % 60).padStart(2, "0") : ""}${h < 12 ? "am" : "pm"}`;
};

// ---- Working days ---------------------------------------------------------------
export const isWorkingDay = (ymd: string) => profile.delivery_days.includes(dayOf(ymd)) && !profile.closed_dates.includes(ymd);
export function nextWorkingDay(after: string): string {
  let d = addDays(after, 1);
  for (let i = 0; i < 30 && !isWorkingDay(d); i++) d = addDays(d, 1);
  return d;
}
export function addWorkingDays(from: string, n: number): string {
  let d = from;
  for (let i = 0; i < n; i++) d = nextWorkingDay(d);
  return d;
}

/** The first day we could deliver or collect. Road permits arranged by us take extra working days. */
export function earliestDate(needsPermit = false): string {
  const { ymd, minutes } = localNow();
  const sameDay = isWorkingDay(ymd) && profile.same_day_cutoff !== null && minutes < mins(profile.same_day_cutoff);
  let d = sameDay ? ymd : nextWorkingDay(ymd);
  if (needsPermit && profile.road_permit.lead_working_days > 0) {
    const afterPermit = addWorkingDays(ymd, profile.road_permit.lead_working_days);
    if (afterPermit > d) d = afterPermit;
  }
  return d;
}
/** Bookings are taken up to this date. */
export const latestDate = () => addDays(today(), 60);

// ---- Office hours ---------------------------------------------------------------
function hoursOn(ymd: string): [number, number] | null {
  const h = profile.closed_dates.includes(ymd) ? null : profile.office_hours[dayOf(ymd)];
  return h ? [mins(h.slice(0, 5)), mins(h.slice(6))] : null;
}
export function officeOpen(): boolean {
  const { ymd, minutes } = localNow();
  const h = hoursOn(ymd);
  return !!h && minutes >= h[0] && minutes < h[1];
}
/** "today from 7:30am", "tomorrow from 8am", "on Monday from 7:30am" */
export function nextOpening(): string {
  const { ymd, minutes } = localNow();
  for (let i = 0; i < 14; i++) {
    const d = addDays(ymd, i);
    const h = hoursOn(d);
    if (!h || (i === 0 && minutes >= h[0])) continue;
    const open = clock12(profile.office_hours[dayOf(d)]!.slice(0, 5));
    return `${i === 0 ? "today" : i === 1 ? "tomorrow" : "on " + new Intl.DateTimeFormat(locale, { weekday: "long", timeZone: "UTC" }).format(noon(d))} from ${open}`;
  }
  return "when the office reopens";
}
/** "Monday to Friday 7:30am to 5pm, Saturday 8am to 12pm" style summary for the assistant. */
export function hoursSummary(): string {
  return (["mon", "tue", "wed", "thu", "fri", "sat", "sun"] as Day[])
    .map((d) => {
      const h = profile.office_hours[d];
      return `${d}: ${h ? `${clock12(h.slice(0, 5))} to ${clock12(h.slice(6))}` : "closed"}`;
    })
    .join(", ");
}

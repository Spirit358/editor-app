// Pickup times. Callers and the assistant talk in London local time.
import type { PickupTime } from "./dispatch/types.js";

const parts = new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/London", hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" });

/** Minutes London is ahead of UTC at this instant (0 in winter, 60 in summer). */
function londonOffsetMinutes(at: Date): number {
  const p = Object.fromEntries(parts.formatToParts(at).map((x) => [x.type, x.value]));
  const asUtc = Date.UTC(Number(p.year), Number(p.month) - 1, Number(p.day), Number(p.hour), Number(p.minute));
  return Math.round((asUtc - at.getTime()) / 60_000);
}

export function londonLocalToDate(y: number, mo: number, d: number, h: number, mi: number): Date {
  const guess = Date.UTC(y, mo - 1, d, h, mi);
  const first = new Date(guess - londonOffsetMinutes(new Date(guess)) * 60_000);
  return new Date(guess - londonOffsetMinutes(first) * 60_000);
}

export function parsePickupTime(input: string, now = new Date()): PickupTime | { error: string } {
  const s = input.trim().toLowerCase();
  if (s === "asap" || s === "now") return { label: "ASAP", at: now, asap: true };
  const m = s.match(/^(\d{4})-(\d{2})-(\d{2})[t ](\d{2}):(\d{2})/);
  if (!m) return { error: "pickup_time must be 'asap' or London local time as YYYY-MM-DDTHH:MM" };
  const [y, mo, d, h, mi] = m.slice(1).map(Number);
  if (mo < 1 || mo > 12 || d < 1 || d > 31 || h > 23 || mi > 59) return { error: "That is not a valid date and time." };
  const at = londonLocalToDate(y, mo, d, h, mi);
  const mins = (at.getTime() - now.getTime()) / 60_000;
  if (mins < -5) return { error: "That time is in the past. Check the date with the caller." };
  if (mins < 10) return { label: "ASAP", at: now, asap: true };
  if (mins > 60 * 24 * 60) return { error: "We only take bookings up to 60 days ahead." };
  return { label: `${m[1]}-${m[2]}-${m[3]} ${m[4]}:${m[5]}`, at, asap: false };
}

export function nowInLeeds(now = new Date()): string {
  return new Intl.DateTimeFormat("en-GB", { weekday: "long", year: "numeric", month: "long", day: "numeric", hour: "2-digit", minute: "2-digit", timeZone: "Europe/London" }).format(now);
}

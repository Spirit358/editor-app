// Mock dispatch system. Everything here is in memory and resets on restart.
// In production these functions become calls to the operator's dispatch API
// (bookings, fare engine, driver tracking, caller lookup).

import { EventEmitter } from "node:events";
import { milesBetween, resolveAddressId, type ResolvedAddress } from "./gazetteer.js";

export const board = new EventEmitter();
board.setMaxListeners(100);

// ---- Demo tariff (not any real operator's tariff) ---------------------------
export const TARIFF = {
  flagFall: 3.5, // £
  perMile: 1.95, // £ per road mile
  minimumFare: 5.5,
  roadFactor: 1.3, // straight line -> road miles
  nightMultiplier: 1.25, // 23:00-05:59
  vehicle: { saloon: 1, estate: 1.1, mpv: 1.5, wav: 1 } as Record<VehicleType, number>,
};

export type VehicleType = "saloon" | "estate" | "mpv" | "wav";
export type Payment = "cash" | "card_in_car" | "account";

export interface CallerProfile {
  phone: string;
  name: string;
  saved: { label: string; address_id: string }[];
  notes?: string;
}

export interface Booking {
  ref: string;
  phone: string;
  passenger_name: string;
  pickup: ResolvedAddress;
  dropoff: ResolvedAddress;
  pickup_time: string; // "ASAP" or local "YYYY-MM-DD HH:MM"
  vehicle_type: VehicleType;
  passengers: number;
  payment: Payment;
  fare: number;
  notes?: string;
  status: "booked" | "driver_assigned" | "cancelled";
  driver?: { name: string; car: string; reg: string };
  eta_at?: number; // epoch ms when the car is due (ASAP jobs)
  created_at: number;
  source: "ai" | "seed";
}

export interface HandoffTicket {
  id: string;
  phone: string;
  reason: string;
  summary: string;
  at: number;
}

export interface LostPropertyTicket {
  id: string;
  phone: string;
  description: string;
  journey: string;
  at: number;
}

// ---- Seed data (fictional people, Ofcom drama-range numbers) ---------------
export const CALLERS: CallerProfile[] = [
  {
    phone: "07700 900123",
    name: "Sarah Whitaker",
    saved: [
      { label: "Home", address_id: "stainbeck-lane-ls7#14" },
      { label: "Work", address_id: "lgi" },
    ],
    notes: "Regular caller. Usually pays by card in the car.",
  },
  {
    phone: "07700 900456",
    name: "Dev Patel",
    saved: [{ label: "Home", address_id: "cardigan-road-ls6#27" }],
  },
];

export const bookings: Booking[] = [];
export const handoffs: HandoffTicket[] = [];
export const lostProperty: LostPropertyTicket[] = [];

let refCounter = 4821;
const newRef = () => `LDS-${refCounter++}`;

const DRIVERS = [
  { name: "Imran", car: "silver Toyota Prius", reg: "YD21 KXP" },
  { name: "Joanne", car: "white Skoda Octavia", reg: "YK70 FNL" },
  { name: "Tariq", car: "black Kia Niro", reg: "YH22 OWB" },
  { name: "Gary", car: "grey Ford Galaxy", reg: "YB19 MZT" },
];

export function seed(): void {
  bookings.length = 0;
  handoffs.length = 0;
  lostProperty.length = 0;
  refCounter = 4821;
  const pickup = resolveAddressId("original-oak")!;
  const dropoff = resolveAddressId("leeds-station")!;
  bookings.push({
    ref: newRef(),
    phone: "07700 900456",
    passenger_name: "Dev Patel",
    pickup,
    dropoff,
    pickup_time: "ASAP",
    vehicle_type: "saloon",
    passengers: 2,
    payment: "card_in_car",
    fare: quoteFare(pickup, dropoff, new Date(), "saloon"),
    status: "driver_assigned",
    driver: DRIVERS[0],
    eta_at: Date.now() + 4 * 60_000,
    created_at: Date.now() - 6 * 60_000,
    source: "seed",
  });
}
seed();

export function callerByPhone(phone: string): CallerProfile | undefined {
  const digits = phone.replace(/\D/g, "");
  return CALLERS.find((c) => c.phone.replace(/\D/g, "") === digits);
}

// ---- Fares and ETAs ---------------------------------------------------------
function londonHour(d: Date): number {
  return Number(new Intl.DateTimeFormat("en-GB", { hour: "numeric", hour12: false, timeZone: "Europe/London" }).format(d)) % 24;
}

export function quoteFare(pickup: ResolvedAddress, dropoff: ResolvedAddress, when: Date, vehicle: VehicleType): number {
  const miles = milesBetween(pickup.place, dropoff.place) * TARIFF.roadFactor;
  let fare = Math.max(TARIFF.minimumFare, TARIFF.flagFall + TARIFF.perMile * miles);
  const h = londonHour(when);
  if (h >= 23 || h < 6) fare *= TARIFF.nightMultiplier;
  fare *= TARIFF.vehicle[vehicle];
  return Math.round(fare * 10) / 10;
}

/** Minutes until a car could reach this pickup (deterministic, demo only). */
export function estimateEta(pickup: ResolvedAddress, vehicle: VehicleType): number {
  const base = pickup.place.area === "City Centre" ? 4 : pickup.place.id === "lba" ? 12 : 7;
  const jitter = (pickup.place.lat * 1000 + new Date().getMinutes()) % 3;
  const vehicleExtra = vehicle === "wav" ? 10 : vehicle === "mpv" ? 5 : 0;
  return Math.round(base + jitter + vehicleExtra);
}

export function parsePickupTime(input: string): { label: string; date: Date } | { error: string } {
  const s = input.trim().toLowerCase();
  if (s === "asap" || s === "now") return { label: "ASAP", date: new Date() };
  const m = s.match(/^(\d{4}-\d{2}-\d{2})[t ](\d{2}):(\d{2})$/);
  if (!m) return { error: "pickup_time must be 'asap' or local London time as YYYY-MM-DDTHH:MM" };
  // Treat as London local time; for the demo this is only used for display and the night tariff.
  const date = new Date(`${m[1]}T${m[2]}:${m[3]}:00Z`);
  if (Number.isNaN(date.getTime())) return { error: "invalid date" };
  return { label: `${m[1]} ${m[2]}:${m[3]}`, date };
}

// ---- Operations the agent can perform ---------------------------------------
export function createBooking(input: {
  phone: string;
  passenger_name: string;
  pickup: ResolvedAddress;
  dropoff: ResolvedAddress;
  pickup_time: { label: string; date: Date };
  vehicle_type: VehicleType;
  passengers: number;
  payment: Payment;
  notes?: string;
}): Booking {
  const fare = quoteFare(input.pickup, input.dropoff, input.pickup_time.date, input.vehicle_type);
  const asap = input.pickup_time.label === "ASAP";
  const booking: Booking = {
    ref: newRef(),
    phone: input.phone,
    passenger_name: input.passenger_name,
    pickup: input.pickup,
    dropoff: input.dropoff,
    pickup_time: input.pickup_time.label,
    vehicle_type: input.vehicle_type,
    passengers: input.passengers,
    payment: input.payment,
    fare,
    notes: input.notes,
    status: asap ? "driver_assigned" : "booked",
    driver: asap ? (input.vehicle_type === "mpv" ? DRIVERS[3] : DRIVERS[1 + (refCounter % 2)]) : undefined,
    eta_at: asap ? Date.now() + estimateEta(input.pickup, input.vehicle_type) * 60_000 : undefined,
    created_at: Date.now(),
    source: "ai",
  };
  bookings.unshift(booking);
  board.emit("event", { type: "booking", booking });
  return booking;
}

export function activeBookingsFor(phone: string): Booking[] {
  const digits = phone.replace(/\D/g, "");
  return bookings.filter((b) => b.phone.replace(/\D/g, "") === digits && b.status !== "cancelled");
}

export function cancelBooking(ref: string, phone: string): Booking | { error: string } {
  const b = bookings.find((x) => x.ref.toLowerCase() === ref.trim().toLowerCase());
  if (!b) return { error: `No booking found with reference ${ref}` };
  if (b.phone.replace(/\D/g, "") !== phone.replace(/\D/g, "")) {
    return { error: "That booking was not made from this phone number. Transfer to a human to verify identity." };
  }
  if (b.status === "cancelled") return { error: "Booking is already cancelled" };
  b.status = "cancelled";
  board.emit("event", { type: "booking", booking: b });
  return b;
}

export function addHandoff(phone: string, reason: string, summary: string): HandoffTicket {
  const t = { id: `H-${handoffs.length + 101}`, phone, reason, summary, at: Date.now() };
  handoffs.unshift(t);
  board.emit("event", { type: "handoff", handoff: t });
  return t;
}

export function addLostProperty(phone: string, description: string, journey: string): LostPropertyTicket {
  const t = { id: `LP-${lostProperty.length + 301}`, phone, description, journey, at: Date.now() };
  lostProperty.unshift(t);
  board.emit("event", { type: "lost_property", ticket: t });
  return t;
}

export function snapshot() {
  return { bookings, handoffs, lostProperty };
}

// The contract between the AI assistant and a dispatch system.
// Implement DispatchAdapter to connect a real dispatch system (see http.ts for a template).

import type { ResolvedAddress } from "../gazetteer.js";

export type VehicleType = "saloon" | "estate" | "mpv" | "wav";
export type Payment = "cash" | "card_in_car" | "account";

export interface CallerProfile {
  phone: string;
  name: string;
  saved: { label: string; address_id: string }[];
  notes?: string;
}

export interface Driver {
  name: string;
  car: string;
  reg: string;
}

export interface Booking {
  ref: string;
  phone: string;
  passenger_name: string;
  pickup: ResolvedAddress;
  dropoff: ResolvedAddress;
  pickup_time: string; // "ASAP" or London local "YYYY-MM-DD HH:MM"
  pickup_at: number | null; // epoch ms for pre-booked jobs
  vehicle_type: VehicleType;
  passengers: number;
  payment: Payment;
  fare: number;
  notes?: string;
  status: "booked" | "driver_assigned" | "cancelled" | "completed";
  driver?: Driver;
  eta_at?: number; // epoch ms when the car is due (ASAP jobs)
  created_at: number;
  source: "ai" | "seed" | "external";
  call_id?: string;
}

export interface PickupTime {
  label: string; // "ASAP" or "YYYY-MM-DD HH:MM" (London)
  at: Date;
  asap: boolean;
}

export interface QuoteRequest {
  pickup: ResolvedAddress;
  dropoff: ResolvedAddress;
  when: PickupTime;
  vehicle_type: VehicleType;
}

export interface Quote {
  fare: number;
  eta_minutes: number | null;
}

export interface NewBooking extends QuoteRequest {
  phone: string;
  passenger_name: string;
  passengers: number;
  payment: Payment;
  notes?: string;
  call_id?: string;
}

/** Thrown when the dispatch system refuses or cannot be reached. `message` is safe to show the assistant. */
export class DispatchError extends Error {
  constructor(
    message: string,
    readonly kind: "refused" | "unavailable" = "refused",
  ) {
    super(message);
  }
}

export interface DispatchAdapter {
  readonly name: string;
  lookupCaller(phone: string): Promise<CallerProfile | null>;
  quote(req: QuoteRequest): Promise<Quote>;
  createBooking(req: NewBooking): Promise<Booking>;
  /** Bookings from this phone number that are not finished or cancelled. */
  activeBookings(phone: string): Promise<Booking[]>;
  /** Cancels only if the booking belongs to this phone number. */
  cancelBooking(ref: string, phone: string): Promise<Booking>;
}

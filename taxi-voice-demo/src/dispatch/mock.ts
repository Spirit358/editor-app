// Mock dispatch system: a made-up tariff, fictional drivers and customers.
// Lets the whole system run end to end before a real dispatch system is connected.

import { milesBetween, resolveAddressId, type ResolvedAddress } from "../gazetteer.js";
import * as store from "../store.js";
import { DispatchError, type Booking, type DispatchAdapter, type NewBooking, type Quote, type QuoteRequest, type VehicleType } from "./types.js";

export const TARIFF = {
  flagFall: 3.5, // £
  perMile: 1.95, // £ per road mile
  minimumFare: 5.5,
  roadFactor: 1.3, // straight line -> road miles
  nightMultiplier: 1.25, // 23:00-05:59
  vehicle: { saloon: 1, estate: 1.1, mpv: 1.5, wav: 1 } as Record<VehicleType, number>,
};

const DRIVERS = [
  { name: "Imran", car: "silver Toyota Prius", reg: "YD21 KXP" },
  { name: "Joanne", car: "white Skoda Octavia", reg: "YK70 FNL" },
  { name: "Tariq", car: "black Kia Niro", reg: "YH22 OWB" },
  { name: "Gary", car: "grey Ford Galaxy", reg: "YB19 MZT" },
];

function londonHour(d: Date): number {
  return Number(new Intl.DateTimeFormat("en-GB", { hour: "numeric", hour12: false, timeZone: "Europe/London" }).format(d)) % 24;
}

export function mockFare(pickup: ResolvedAddress, dropoff: ResolvedAddress, when: Date, vehicle: VehicleType): number {
  const miles = milesBetween(pickup, dropoff) * TARIFF.roadFactor;
  let fare = Math.max(TARIFF.minimumFare, TARIFF.flagFall + TARIFF.perMile * miles);
  const h = londonHour(when);
  if (h >= 23 || h < 6) fare *= TARIFF.nightMultiplier;
  fare *= TARIFF.vehicle[vehicle];
  return Math.round(fare * 10) / 10;
}

function mockEta(pickup: ResolvedAddress, vehicle: VehicleType): number {
  const base = pickup.area === "City Centre" ? 4 : pickup.address_id === "lba" ? 12 : 7;
  const jitter = Math.floor(pickup.lat * 1000 + new Date().getMinutes()) % 3;
  return base + jitter + (vehicle === "wav" ? 10 : vehicle === "mpv" ? 5 : 0);
}

export class MockDispatch implements DispatchAdapter {
  readonly name = "mock";

  async lookupCaller(phone: string) {
    return store.getCustomer(phone);
  }

  async quote(req: QuoteRequest): Promise<Quote> {
    return {
      fare: mockFare(req.pickup, req.dropoff, req.when.at, req.vehicle_type),
      eta_minutes: req.when.asap ? mockEta(req.pickup, req.vehicle_type) : null,
    };
  }

  async createBooking(req: NewBooking): Promise<Booking> {
    const q = await this.quote(req);
    const ref = store.nextBookingRef();
    const n = Number(ref.replace(/\D/g, ""));
    return {
      ref,
      phone: req.phone,
      passenger_name: req.passenger_name,
      pickup: req.pickup,
      dropoff: req.dropoff,
      pickup_time: req.when.label,
      pickup_at: req.when.asap ? null : req.when.at.getTime(),
      vehicle_type: req.vehicle_type,
      passengers: req.passengers,
      payment: req.payment,
      fare: q.fare,
      notes: req.notes,
      status: req.when.asap ? "driver_assigned" : "booked",
      driver: req.when.asap ? (req.vehicle_type === "mpv" ? DRIVERS[3] : DRIVERS[1 + (n % 2)]) : undefined,
      eta_at: req.when.asap ? Date.now() + (q.eta_minutes ?? 7) * 60_000 : undefined,
      created_at: Date.now(),
      source: "ai",
      call_id: req.call_id,
    };
  }

  async activeBookings(phone: string) {
    return store.activeBookingsFor(phone);
  }

  async cancelBooking(ref: string, phone: string): Promise<Booking> {
    const b = store.getBooking(ref);
    if (!b) throw new DispatchError(`No booking found with reference ${ref}.`);
    if (!phone || b.phone !== phone) throw new DispatchError("That booking was not made from this phone number. Transfer to a person to verify identity.");
    if (b.status === "cancelled") throw new DispatchError("That booking is already cancelled.");
    return { ...b, status: "cancelled" };
  }
}

/** Fictional customers and one car on the way, so the system can be shown working. Numbers are Ofcom drama-range. */
export function seedDemoData(): void {
  store.upsertCustomer({
    phone: "07700900123",
    name: "Sarah Whitaker",
    saved: [
      { label: "Home", address_id: "stainbeck-lane-ls7#14" },
      { label: "Work", address_id: "lgi" },
    ],
    notes: "Regular caller. Usually pays by card in the car.",
  });
  store.upsertCustomer({ phone: "07700900456", name: "Dev Patel", saved: [{ label: "Home", address_id: "cardigan-road-ls6#27" }] });
  if (!store.getSetting("next_ref")) store.setSetting("next_ref", "4822");
  const pickup = resolveAddressId("original-oak")!;
  const dropoff = resolveAddressId("leeds-station")!;
  const existing = store.getBooking("LDS-4821");
  if (existing?.status === "cancelled") return;
  store.saveBooking({
    ref: "LDS-4821",
    phone: "07700900456",
    passenger_name: "Dev Patel",
    pickup,
    dropoff,
    pickup_time: "ASAP",
    pickup_at: null,
    vehicle_type: "saloon",
    passengers: 2,
    payment: "card_in_car",
    fare: mockFare(pickup, dropoff, new Date(), "saloon"),
    status: "driver_assigned",
    driver: DRIVERS[0],
    eta_at: Date.now() + 4 * 60_000,
    created_at: Date.now() - 6 * 60_000,
    source: "seed",
  });
}

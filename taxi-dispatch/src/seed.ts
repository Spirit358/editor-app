// Made-up drivers, vehicles, customers and accounts, so the system can be shown working (SEED_DEMO_DATA=true).
// Every name, number plate and phone number here is invented. The demo PIN for every driver is 1234.

import { now } from "./clock.js";
import { config } from "./config.js";
import type { VehicleType } from "./geo.js";
import * as store from "./store.js";

const DRIVERS: [string, string, VehicleType, string][] = [
  ["Asif", "Toyota Prius", "saloon", "silver"], ["Bev", "Skoda Octavia", "saloon", "white"], ["Callum", "Kia Niro", "saloon", "black"], ["Dawn", "Ford Galaxy", "mpv", "grey"],
  ["Eddie", "Toyota Corolla", "saloon", "blue"], ["Farah", "Hyundai Ioniq", "saloon", "white"], ["Greg", "Skoda Superb", "estate", "black"], ["Halima", "Toyota Prius", "saloon", "red"],
  ["Ian", "VW Sharan", "mpv", "silver"], ["Jas", "Kia Niro", "saloon", "grey"], ["Kev", "Toyota Auris", "saloon", "silver"], ["Lena", "Peugeot Premier", "wav", "white"],
  ["Mo", "Toyota Prius", "saloon", "black"], ["Nadia", "Skoda Octavia", "saloon", "blue"], ["Owen", "Ford Tourneo", "mpv", "black"], ["Priya", "Toyota Corolla", "saloon", "white"],
  ["Ray", "Hyundai Ioniq", "saloon", "grey"], ["Shaz", "Toyota Prius", "saloon", "silver"], ["Tom", "Kia Niro", "saloon", "white"], ["Uma", "Skoda Octavia", "saloon", "silver"],
];
const inDays = (n: number) => store.today(now() + n * 86_400_000);

export function seedDemoData(): void {
  if (store.listDrivers().length) return;
  const pin = store.hashPin("1234");
  DRIVERS.forEach(([name, model, type, colour], i) => {
    const n = String(i + 1).padStart(2, "0");
    const v = store.saveVehicle({ reg: `DEMO ${n}`, make_model: model, colour, type, seats: type === "mpv" ? 6 : 4, documents: [{ kind: "MOT", expires: inDays(40 + i * 9) }, { kind: "insurance", expires: inDays(60 + i * 5) }, { kind: "council plate", expires: inDays(120 + i * 3) }] });
    store.saveDriver({
      callsign: `D${n}`, name: `${name} (demo)`, phone: `+4477009001${n}`, pin_hash: pin, token_hash: "", vehicle_id: v.id, active: true, commission_percent: config.commissionPercent,
      status: "off", lat: null, lng: null, pos_at: null, idle_since: now(), auto_accept: false, demo: true,
      // Driver 20's badge has run out, to show what the office and the driver see.
      documents: [{ kind: "private hire badge", expires: i === 19 ? inDays(-3) : inDays(200 + i * 7) }, { kind: "driving licence", expires: inDays(900) }],
    });
  });
  const hotel = store.saveAccount({ name: "Example Hotel (demo account)", contact_email: "accounts@example.com", discount_percent: 10, active: true });
  store.saveAccount({ name: "Example Solicitors (demo account)", contact_email: "office@example.com", discount_percent: 0, active: true });
  store.saveCustomer({ phone: "+447700900123", name: "Sarah Whitaker", notes: "Pays by card", account_id: null, saved: [
    { label: "Home", address: { label: "14 Stainbeck Lane, Chapel Allerton", lat: 53.831, lng: -1.543, postcode: "LS7 3QH", house: "14" } },
    { label: "Work", address: { label: "Leeds General Infirmary", lat: 53.8019, lng: -1.552, postcode: "LS1 3EX" } },
  ] });
  store.saveCustomer({ phone: "+447700900456", name: "Dev Patel", notes: "", account_id: hotel.id, saved: [] });
}

// Pretend drivers and passengers, so the screens can be shown with cars moving and jobs arriving
// (DEMO_FLEET=true). The pretend drivers use the same steps a real driver's phone would: go on shift,
// accept an offer, arrive, pick up, drop off. Never switch this on for a live firm.

import { now } from "./clock.js";
import { config } from "./config.js";
import * as engine from "./engine.js";
import { londonHour, milesBetween, ROAD_FACTOR, speedMph, ZONES, type Point } from "./geo.js";
import { makeJob, rng, START_HOUR } from "./sim.js";
import * as store from "./store.js";

const STEP_MS = 2000;
const r = rng(Date.now() % 100000);
const NAMES = ["Alex Green", "Sam Hall", "Chris Wood", "Jo Marsh", "Pat Kelly", "Ash Malik", "Robin Shaw", "Jamie Fox", "Lee Carr", "Morgan Dale"];
const ready = new Map<string, number>(); // booking ref -> when the pretend driver takes the next step

function moveToward(d: store.Driver, target: Point, miles: number): boolean {
  const from = { lat: d.lat!, lng: d.lng! };
  const left = milesBetween(from, target);
  const f = left <= miles ? 1 : miles / left;
  engine.updatePosition(d, from.lat + (target.lat - from.lat) * f, from.lng + (target.lng - from.lng) * f);
  return f === 1;
}

export function demoStep(): void {
  const t = now();
  const stepMiles = (speedMph(londonHour(t)) * ((STEP_MS / 1000) * config.demoSpeed)) / 3600 / ROAD_FACTOR;
  for (const d0 of store.listDrivers().filter((x) => x.demo)) {
    let d = d0;
    try {
      if (store.driverProblems(d).length) continue;
      if (d.status === "off") {
        const z = ZONES[Math.floor(r.next() * ZONES.length)];
        engine.updatePosition(d, z.lat + r.gauss() * 0.004, z.lng + r.gauss() * 0.006);
        d = engine.setShift(d, "available");
      }
      const jobs = store.bookingsForDriver(d.id);
      const offer = jobs.find((b) => b.status === "offered");
      if (offer) {
        if (!ready.has(offer.ref)) ready.set(offer.ref, t + r.between(3000, 8000));
        else if (t >= ready.get(offer.ref)!) (ready.delete(offer.ref), engine.respondToOffer(d, offer.ref, r.next() > 0.1));
      }
      const job = jobs.find((b) => b.status === "on_board") ?? jobs.find((b) => b.status === "arrived") ?? jobs.find((b) => b.status === "assigned");
      d = store.getDriver(d.id)!;
      if (!job) engine.updatePosition(d, d.lat!, d.lng!); // still here
      else if (job.status === "assigned") {
        if (moveToward(d, job.pickup, stepMiles)) (engine.jobAction(d, job.ref, "arrived"), ready.set(job.ref, Math.max(t, job.due_at) + r.between(45_000, 120_000) / config.demoSpeed));
      } else if (job.status === "arrived") {
        engine.updatePosition(d, d.lat!, d.lng!);
        if (t >= (ready.get(job.ref) ?? 0)) (ready.delete(job.ref), engine.jobAction(d, job.ref, "on_board"));
      } else if (moveToward(d, job.dropoff, stepMiles)) engine.jobAction(d, job.ref, "complete");
    } catch (err) {
      if (!(err instanceof engine.Refused)) console.error("[demo]", err);
    }
  }
  // Pretend passengers.
  if (r.next() < (config.demoBookingsPerHour * STEP_MS) / 3_600_000) {
    const sinceSix = ((londonHour(t) - START_HOUR + 24) % 24) * 3600;
    const j = makeJob(r, 0, sinceSix);
    const n = Math.floor(r.next() * NAMES.length);
    try {
      engine.createBooking({
        phone: `07700 9002${String(10 + n)}`, passenger_name: NAMES[n], passengers: j.vehicle === "mpv" ? 6 : 1 + Math.floor(r.next() * 3), payment: r.next() < 0.6 ? "cash" : "card_in_car", source: "demo", vehicle_type: j.vehicle,
        pickup: { label: `Pickup in ${nearest(j.pickup)}`, ...j.pickup }, dropoff: { label: `Drop-off in ${nearest(j.dropoff)}`, ...j.dropoff },
        pickup_at: r.next() < 0.2 ? t + r.between(10, 40) * 60_000 : null,
      });
    } catch (err) {
      if (!(err instanceof engine.Refused)) console.error("[demo]", err);
    }
  }
}
const nearest = (p: Point) => [...ZONES].sort((a, b) => milesBetween(a, p) - milesBetween(b, p))[0].name;

export function startDemoFleet(): NodeJS.Timeout {
  return setInterval(demoStep, STEP_MS);
}

// A pretend day in Leeds, for testing dispatch rules before they meet real passengers.
//
// makeWorld() invents a day's bookings and a fleet of drivers with shifts. simulate() plays the day
// through one dispatch rule, ten seconds at a time, and reports what passengers, drivers and the
// firm would have seen. The same bookings and drivers can be replayed through every rule, so the
// only thing that differs between runs is the rule.
//
// What the pretend world includes: demand that follows the clock (commuters, daytime, nights out),
// pre-booked and immediate jobs, journeys that take longer or shorter than estimated, drivers who
// turn down far-away pickups, and passengers who give up after waiting too long.
// What it leaves out: real roads and traffic, drivers moving while empty, and street hails.

import { driveMinutes, roadMiles, ZONES, type Point, type VehicleType, type ZoneKind } from "./geo.js";
import { DEFAULT_TARIFF, quote } from "./pricing.js";
import { assign, isReleased, type DCar, type DJob, type Params } from "./strategies.js";

export const START_HOUR = 6; // the pretend day runs 6am to 6am
const DAY = 86_400;
const TICK = 10;
const TAIL = 7200; // the pretend day runs on for two hours so the last jobs can finish

export interface Scenario {
  name: string;
  day: "weekday" | "saturday";
  jobs: number;
  drivers: number;
}

export interface SimJob {
  id: number;
  /** Seconds after 6am when the passenger asked. */
  requested: number;
  /** Seconds after 6am when they want the car. Same as requested for "as soon as possible". */
  due: number;
  prebooked: boolean;
  pickup: Point;
  dropoff: Point;
  vehicle: VehicleType;
  fare: number;
  miles: number;
  /** Seconds they will wait past the due time before giving up. */
  patience: number;
}

export interface SimDriver {
  id: number;
  vehicle: VehicleType;
  start: number;
  end: number;
  home: Point;
}

export interface World {
  jobs: SimJob[];
  drivers: SimDriver[];
}

// ---- Random numbers that repeat for the same seed -------------------------------------
export function rng(seed: number) {
  let a = seed >>> 0;
  const next = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const between = (lo: number, hi: number) => lo + next() * (hi - lo);
  const gauss = () => Math.sqrt(-2 * Math.log(1 - next())) * Math.cos(2 * Math.PI * next());
  const pick = <T,>(items: T[], weight: (x: T) => number): T => {
    let total = 0;
    for (const x of items) total += weight(x);
    let r = next() * total;
    for (const x of items) if ((r -= weight(x)) <= 0) return x;
    return items[items.length - 1];
  };
  return { next, between, gauss, pick };
}
type Rng = ReturnType<typeof rng>;

// ---- Demand ----------------------------------------------------------------------------
// Share of the day's jobs in each clock hour, midnight first.
const HOURLY: Record<Scenario["day"], number[]> = {
  weekday: [1.2, 0.8, 0.6, 0.4, 0.6, 1.2, 2.5, 4.5, 5.5, 4.0, 3.5, 3.5, 4.0, 3.8, 3.8, 4.5, 5.5, 6.0, 5.5, 5.0, 4.5, 4.5, 4.0, 2.5],
  saturday: [5.5, 5.0, 4.5, 3.5, 1.5, 1.0, 1.5, 2.0, 3.0, 3.8, 4.2, 4.5, 4.8, 4.5, 4.5, 4.5, 5.0, 5.5, 6.0, 6.5, 6.5, 6.0, 6.5, 7.0],
};

type Period = "morning" | "day" | "evening" | "night" | "late";
const period = (h: number): Period => (h >= 6 && h < 10 ? "morning" : h >= 10 && h < 16 ? "day" : h >= 16 && h < 20 ? "evening" : h >= 20 ? "night" : "late");
type KindWeights = Partial<Record<ZoneKind, number>>;

const ORIGIN: Record<Period, KindWeights> = {
  morning: { residential: 5, suburb: 3, student: 2, centre: 1, hospital: 0.3, airport: 0.2 },
  day: { residential: 3, suburb: 2, student: 1.5, centre: 3, hospital: 1, retail: 1, airport: 0.3 },
  evening: { centre: 4, residential: 3, suburb: 2, student: 2, hospital: 0.8, retail: 1, airport: 0.4 },
  night: { residential: 3, suburb: 2, student: 3, centre: 3, hospital: 0.3, airport: 0.3 },
  late: { centre: 6, student: 2, residential: 1.5, suburb: 0.5, hospital: 0.3, airport: 0.2 },
};

function destination(p: Period, from: ZoneKind): KindWeights {
  if (from === "centre") return { residential: 4, suburb: 2.5, student: p === "late" ? 3 : 2, centre: 0.8, airport: 0.3, hospital: 0.3 };
  if (from === "airport") return { centre: 3, residential: 3, suburb: 3, student: 1 };
  if (p === "morning") return { centre: 5, hospital: 1, student: 1, airport: 0.6, residential: 1, retail: 0.3 };
  if (p === "day") return { centre: 3, residential: 2, retail: 1.5, hospital: 1.2, suburb: 1, airport: 0.4 };
  if (p === "late") return { residential: 3, suburb: 2, centre: 1 };
  return { centre: 5, student: 2, residential: 2, suburb: 1, airport: 0.3 };
}

function pointIn(r: Rng, kinds: KindWeights): { p: Point; kind: ZoneKind } {
  const z = r.pick(ZONES, (x) => x.weight * (kinds[x.kind] ?? 0));
  const spread = z.radius / 1.5;
  return { p: { lat: z.lat + (r.gauss() * spread) / 69, lng: z.lng + (r.gauss() * spread) / (69 * 0.59) }, kind: z.kind };
}

export const clockHour = (t: number) => (START_HOUR + Math.floor(t / 3600)) % 24;

export function makeJob(r: Rng, id: number, due: number, opts: { pickup?: Point; dropoff?: Point; vehicle?: VehicleType; requested?: number } = {}): SimJob {
  const hour = clockHour(due);
  const p = period(hour);
  let from = pointIn(r, ORIGIN[p]);
  let to = pointIn(r, destination(p, from.kind));
  for (let i = 0; i < 5 && roadMiles(from.p, to.p) < 0.4; i++) to = pointIn(r, destination(p, from.kind));
  const pickup = opts.pickup ?? from.p;
  const dropoff = opts.dropoff ?? to.p;
  const airport = from.kind === "airport" || to.kind === "airport";
  const v = r.next();
  const vehicle = opts.vehicle ?? (v < 0.88 ? "saloon" : v < 0.92 ? "estate" : v < 0.99 ? "mpv" : "wav");
  const prebooked = opts.requested !== undefined ? opts.requested < due - 600 : r.next() < (airport ? 0.85 : p === "morning" ? 0.4 : 0.25);
  const requested = opts.requested ?? (prebooked ? Math.max(0, due - r.between(1800, 36_000)) : due);
  const q = quote(DEFAULT_TARIFF, { pickup, dropoff, vehicle, hour });
  return { id, requested, due, prebooked, pickup, dropoff, vehicle, fare: q.fare, miles: q.miles, patience: Math.min(2400, 600 - 480 * Math.log(1 - r.next())) };
}

function makeDrivers(r: Rng, count: number, demandTimes: number[]): SimDriver[] {
  const homes: KindWeights = { residential: 3, suburb: 2, student: 1 };
  // Drivers work when there is work. Each new driver takes the shift that covers the most
  // not-yet-covered demand, which is roughly how a self-employed fleet ends up spread over a day.
  const SLOT = 1800;
  const slots = Math.ceil((DAY + TAIL) / SLOT);
  const need = new Array(slots).fill(0);
  for (const t of demandTimes) need[Math.min(slots - 1, Math.floor(t / SLOT))] += 1 / 0.65; // one car handles about 0.65 jobs per half hour
  const have = new Array(slots).fill(0);
  return Array.from({ length: count }, (_, id) => {
    const v = r.next();
    const length = Math.round(r.between(14, 20)); // 7 to 10 hours, in half hours
    let bestStart = 0;
    let bestGain = -1;
    for (let s = 0; s + length <= slots; s++) {
      let gain = 0;
      for (let k = s; k < s + length; k++) gain += Math.max(0, Math.min(1, need[k] - have[k]));
      gain += r.next() * 0.5; // ties broken differently each time
      if (gain > bestGain) (bestGain = gain), (bestStart = s);
    }
    for (let k = bestStart; k < bestStart + length; k++) have[k]++;
    const start = bestStart * SLOT + r.between(-900, 900); // a shift may begin just before the pretend day does
    return { id, vehicle: v < 0.8 ? "saloon" : v < 0.85 ? "estate" : v < 0.97 ? "mpv" : "wav", start, end: start + length * SLOT, home: pointIn(r, homes).p } as SimDriver;
  });
}

/** Invents a day: the bookings and the drivers. The same seed always gives the same day. */
export function makeWorld(s: Scenario, seed: number): World {
  const r = rng(seed);
  const hours = Array.from({ length: 24 }, (_, i) => i);
  const jobs = Array.from({ length: s.jobs }, (_, id) => {
    const slot = r.pick(hours, (i) => HOURLY[s.day][(START_HOUR + i) % 24]);
    return makeJob(r, id, slot * 3600 + r.next() * 3600);
  }).sort((a, b) => a.requested - b.requested);
  return { jobs, drivers: makeDrivers(r, s.drivers, jobs.map((j) => j.due)) };
}

/** A day built from a firm's real bookings (see docs/BACKTEST.md for the file layout), with an invented fleet of the size given. */
export function worldFromBookings(rows: { requested: number; due: number; pickup: Point; dropoff: Point; vehicle?: VehicleType }[], drivers: number, seed: number): World {
  const r = rng(seed);
  const jobs = rows.map((row, id) => makeJob(r, id, row.due, row)).sort((a, b) => a.requested - b.requested);
  return { jobs, drivers: makeDrivers(r, drivers, jobs.map((j) => j.due)) };
}

// ---- Playing the day ---------------------------------------------------------------------
export interface Result {
  strategy: string;
  jobs: number;
  completed: number;
  lost: number;
  completedPct: number;
  revenue: number;
  /** Minutes from asking to the car arriving, for "as soon as possible" jobs that were picked up. */
  waitMean: number;
  waitMedian: number;
  waitP90: number;
  /** Share of all "as soon as possible" jobs picked up within 10 minutes. Jobs that gave up count as missed. */
  within10Pct: number;
  /** Share of all pre-booked jobs where the car was there no more than 3 minutes late. */
  prebookOnTimePct: number;
  /** Empty miles driven to pickups, per completed job. */
  deadMilesPerJob: number;
  /** Drivers' takings per hour on shift: the average, and the average of the worst-off tenth. */
  driverHourly: number;
  driverHourlyLow: number;
  /** How unevenly work was shared: 0 is perfectly even. (Spread of takings per hour divided by the average.) */
  unevenness: number;
  offersRejected: number;
  /** Jobs lost in each clock hour, midnight first. */
  lostByHour: number[];
}

type JobState = "future" | "waiting" | "offered" | "assigned" | "arrived" | "onboard" | "done" | "cancelled";
interface J {
  j: SimJob;
  d: DJob;
  state: JobState;
  car: Car | null;
  arrivedAt: number;
  eta: number;
}
interface Car {
  d: SimDriver;
  id: string;
  state: "off" | "idle" | "offered" | "to_pickup" | "waiting" | "on_trip" | "finished";
  pos: Point;
  from: Point;
  leftAt: number;
  eventAt: number;
  idleSince: number;
  job: J | null;
  next: J | null;
  earnings: number;
  deadMiles: number;
  jobs: number;
  onlineFrom: number;
  online: number;
}

export function simulate(world: World, p: Params, seed = 1): Result {
  const r = rng(seed * 7919 + 13);
  const noise = () => Math.exp(r.gauss() * 0.2);
  const jobs: J[] = world.jobs.map((j) => ({ j, d: { id: String(j.id), pickup: j.pickup, due: j.due, prebooked: j.prebooked, vehicle: j.vehicle, excluded: new Set() }, state: "future", car: null, arrivedAt: 0, eta: 0 }));
  const cars: Car[] = world.drivers.map((d) => ({ d, id: `c${d.id}`, state: "off", pos: d.home, from: d.home, leftAt: 0, eventAt: 0, idleSince: 0, job: null, next: null, earnings: 0, deadMiles: 0, jobs: 0, onlineFrom: 0, online: 0 }));
  const carById = new Map(cars.map((c) => [c.id, c]));
  const jobById = new Map(jobs.map((x) => [x.d.id, x]));
  let open: J[] = [];
  let nextJob = 0;
  let rejected = 0;

  const toPickup = (car: Car, x: J, at: number) => {
    x.state = "assigned";
    x.car = car;
    car.job = x;
    car.state = "to_pickup";
    car.from = car.pos;
    car.leftAt = at;
    car.eventAt = at + driveMinutes(car.pos, x.j.pickup, clockHour(at)) * noise() * 60;
  };
  const goIdle = (car: Car, at: number) => {
    car.job = null;
    if (at >= car.d.end) {
      car.state = "finished";
      car.online += at - car.onlineFrom;
    } else {
      car.state = "idle";
      car.idleSince = at;
    }
  };

  for (let t = 0; t <= DAY + TAIL; t += TICK) {
    while (nextJob < jobs.length && jobs[nextJob].j.requested <= t) {
      jobs[nextJob].state = "waiting";
      open.push(jobs[nextJob++]);
    }

    for (const car of cars) {
      if (car.state === "off") {
        if (t >= car.d.start && t < car.d.end) (car.state = "idle"), (car.idleSince = t), (car.onlineFrom = t);
        continue;
      }
      if (car.state === "idle" && t >= car.d.end) goIdle(car, t);
      // A car can pass several milestones inside one tick.
      while ((car.state === "offered" || car.state === "to_pickup" || car.state === "waiting" || car.state === "on_trip") && car.eventAt <= t) {
        const x = car.job!;
        const at = car.eventAt;
        if (car.state === "offered") {
          if (r.next() < Math.min(0.5, 0.03 + 0.012 * x.eta)) {
            rejected++;
            x.d.excluded!.add(car.id);
            x.state = "waiting";
            x.car = null;
            car.job = null;
            car.state = "idle"; // keeps its place in the queue
          } else toPickup(car, x, at);
        } else if (car.state === "to_pickup") {
          car.deadMiles += roadMiles(car.from, x.j.pickup);
          car.pos = x.j.pickup;
          x.state = "arrived";
          x.arrivedAt = at;
          car.state = "waiting";
          car.eventAt = Math.max(at, x.j.prebooked ? x.j.due : 0) + r.between(60, 180);
        } else if (car.state === "waiting") {
          x.state = "onboard";
          car.state = "on_trip";
          car.eventAt = at + driveMinutes(x.j.pickup, x.j.dropoff, clockHour(at)) * noise() * 60;
        } else {
          x.state = "done";
          car.earnings += x.j.fare;
          car.jobs++;
          car.pos = x.j.dropoff;
          const follow = car.next;
          car.next = null;
          if (follow && follow.state === "assigned") toPickup(car, follow, at);
          else goIdle(car, at);
        }
      }
    }

    // Passengers who have waited too long give up.
    let anyClosed = false;
    for (const x of open) {
      if (x.state === "arrived" || x.state === "onboard" || x.state === "done") {
        anyClosed = true;
        continue;
      }
      if (t <= x.j.due + x.j.patience) continue;
      const car = x.car;
      if (car && car.job === x) {
        if (car.state === "to_pickup") {
          const done = Math.min(1, (t - car.leftAt) / Math.max(1, car.eventAt - car.leftAt));
          car.pos = { lat: car.from.lat + (x.j.pickup.lat - car.from.lat) * done, lng: car.from.lng + (x.j.pickup.lng - car.from.lng) * done };
          car.deadMiles += roadMiles(car.from, car.pos);
        }
        goIdle(car, t);
      } else if (car && car.next === x) car.next = null;
      x.state = "cancelled";
      x.car = null;
      anyClosed = true;
    }
    if (anyClosed) open = open.filter((x) => x.state === "waiting" || x.state === "offered" || x.state === "assigned");

    if (t % p.batchSeconds === 0) {
      const hour = clockHour(t);
      const ctx = { now: t, drive: (a: Point, b: Point) => driveMinutes(a, b, hour) };
      const dcars: DCar[] = [];
      for (const c of cars) {
        if (c.state === "idle" && t < c.d.end) dcars.push({ id: c.id, pos: c.pos, freeAt: t, idleSince: c.idleSince, vehicle: c.d.vehicle });
        else if (p.chainMinutes > 0 && c.state === "on_trip" && !c.next && c.eventAt - t <= p.chainMinutes * 60 && c.eventAt < c.d.end) {
          dcars.push({ id: c.id, pos: c.job!.j.dropoff, freeAt: c.eventAt, idleSince: c.eventAt, vehicle: c.d.vehicle });
        }
      }
      if (dcars.length) {
        const waiting = open.filter((x) => x.state === "waiting" && isReleased(x.d, dcars, ctx, p)).map((x) => x.d);
        for (const a of assign(waiting, dcars, ctx, p)) {
          const x = jobById.get(a.jobId)!;
          const car = carById.get(a.carId)!;
          x.eta = a.etaMinutes;
          if (car.state === "idle") {
            x.state = "offered";
            x.car = car;
            car.job = x;
            car.state = "offered";
            car.eventAt = t + r.between(5, 15);
          } else if (r.next() < Math.min(0.5, 0.03 + 0.012 * a.etaMinutes)) {
            rejected++;
            x.d.excluded!.add(car.id);
          } else {
            x.state = "assigned";
            x.car = car;
            car.next = x;
          }
        }
      }
    }
  }
  for (const c of cars) if (c.state !== "off" && c.state !== "finished") c.online += DAY + TAIL - c.onlineFrom;

  // ---- The score sheet ----
  const done = jobs.filter((x) => x.state === "done" || x.state === "onboard" || x.state === "arrived");
  const asap = jobs.filter((x) => !x.j.prebooked);
  const pre = jobs.filter((x) => x.j.prebooked);
  const waits = done.filter((x) => !x.j.prebooked).map((x) => (x.arrivedAt - x.j.requested) / 60).sort((a, b) => a - b);
  const mean = (a: number[]) => (a.length ? a.reduce((s, v) => s + v, 0) / a.length : 0);
  const pct = (a: number[], q: number) => (a.length ? a[Math.min(a.length - 1, Math.floor(a.length * q))] : 0);
  const hourly = cars.filter((c) => c.online >= 7200).map((c) => c.earnings / (c.online / 3600)).sort((a, b) => a - b);
  const avg = mean(hourly);
  const sd = Math.sqrt(mean(hourly.map((h) => (h - avg) ** 2)));
  const picked = (x: J) => x.state === "done" || x.state === "onboard" || x.state === "arrived";
  const round = (n: number, dp = 1) => Math.round(n * 10 ** dp) / 10 ** dp;
  return {
    strategy: p.name,
    jobs: jobs.length,
    completed: done.length,
    lost: jobs.length - done.length,
    completedPct: round((100 * done.length) / Math.max(1, jobs.length)),
    revenue: Math.round(done.reduce((s, x) => s + x.j.fare, 0)),
    waitMean: round(mean(waits)),
    waitMedian: round(pct(waits, 0.5)),
    waitP90: round(pct(waits, 0.9)),
    within10Pct: round((100 * asap.filter((x) => picked(x) && x.arrivedAt - x.j.requested <= 600).length) / Math.max(1, asap.length)),
    prebookOnTimePct: round((100 * pre.filter((x) => picked(x) && x.arrivedAt - x.j.due <= 180).length) / Math.max(1, pre.length)),
    deadMilesPerJob: round(cars.reduce((s, c) => s + c.deadMiles, 0) / Math.max(1, done.length), 2),
    driverHourly: round(avg, 2),
    driverHourlyLow: round(mean(hourly.slice(0, Math.max(1, Math.floor(hourly.length / 10)))), 2),
    unevenness: round(avg ? sd / avg : 0, 3),
    offersRejected: rejected,
    lostByHour: Array.from({ length: 24 }, (_, h) => jobs.filter((x) => !picked(x) && clockHour(Math.min(DAY - 1, x.j.due)) === h).length),
  };
}

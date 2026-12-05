// How a job is matched to a car. Five approaches used by real dispatch systems, behind one function,
// so the same code runs in the live system (engine.ts) and in the backtester (sim.ts).
//
//   nearest      the car that can get there soonest
//   zone_queue   the traditional way: the car that has waited longest in the pickup's zone, then backup zones
//   plot_queue   the car that has waited longest among those within a few minutes of the pickup
//   eta_loaded   soonest, but each minute a driver has been waiting earns a head start
//   batch        look at every waiting job and every free car together and pick the set of pairings
//                with the least total driving, instead of settling jobs one at a time
//
// Three extras work with any of them: handing a job to a car that is about to drop off (chainMinutes),
// when a pre-booked job is released to drivers (release), and how often matching runs (batchSeconds).

import { zoneOf, zonesNearestFirst, type Point, type VehicleType } from "./geo.js";

export type StrategyKind = "nearest" | "zone_queue" | "plot_queue" | "eta_loaded" | "batch";

export interface Params {
  name: string;
  kind: StrategyKind;
  /** How often matching runs. Longer lets "batch" see more jobs at once. */
  batchSeconds: number;
  /** Offer a job to a car that will drop its passenger within this many minutes. 0 = only empty cars. */
  chainMinutes: number;
  /** eta_loaded and batch: minutes of head start per minute a driver has waited (capped at 30 minutes of waiting). */
  loader: number;
  /** plot_queue: how many minutes away a car can be and still count as "in the plot". */
  plotMinutes: number;
  /** batch: how strongly jobs that have waited longer are preferred when there are not enough cars. */
  ageWeight: number;
  /** Never send a car that is further away than this. The job waits for a nearer one. */
  maxEtaMinutes: number;
  /** When a pre-booked job goes to drivers: a fixed time before pickup, or just in time for the nearest car. */
  release: "fixed" | "adaptive";
  releaseMinutes: number;
}

export const DEFAULTS: Omit<Params, "name" | "kind"> = {
  batchSeconds: 10,
  chainMinutes: 0,
  loader: 0,
  plotMinutes: 6,
  ageWeight: 0.5,
  maxEtaMinutes: 30,
  release: "fixed",
  releaseMinutes: 10,
};

export interface DJob {
  id: string;
  pickup: Point;
  /** When the passenger wants the car, in seconds. For "as soon as possible" this is when they asked. */
  due: number;
  prebooked: boolean;
  vehicle: VehicleType;
  /** Cars that have already turned this job down. */
  excluded?: Set<string>;
}

export interface DCar {
  id: string;
  /** Where the car is, or where it will be when it drops its passenger. */
  pos: Point;
  /** When it is free, in seconds. Now or earlier for an empty car. */
  freeAt: number;
  /** When it last became free: the longer ago, the higher it is in the queue. */
  idleSince: number;
  vehicle: VehicleType;
}

export interface Ctx {
  /** Now, in seconds. */
  now: number;
  /** Estimated minutes to drive between two points right now. */
  drive(a: Point, b: Point): number;
}

export interface Assignment {
  jobId: string;
  carId: string;
  etaMinutes: number;
}

const BIG = 1e6;

/** Can this car do this job? A bigger car can do a smaller car's job, at a small cost so it is kept for the jobs that need it. */
export function vehiclePenalty(car: VehicleType, job: VehicleType): number {
  if (car === job) return 0;
  if (job === "saloon") return car === "estate" ? 1 : 3;
  if (job === "estate" && car === "mpv") return 1;
  return BIG;
}

/** Minutes until this car could be at the pickup. */
export function etaMinutes(car: DCar, job: DJob, ctx: Ctx): number {
  return Math.max(0, car.freeAt - ctx.now) / 60 + ctx.drive(car.pos, job.pickup);
}

/** Where the car stands in the queue: the moment it became free. A car still carrying a passenger joins at the back. */
const queuedSince = (car: DCar, ctx: Ctx) => (car.freeAt > ctx.now ? car.freeAt : car.idleSince);
const idleMinutes = (car: DCar, ctx: Ctx) => Math.max(0, (ctx.now - queuedSince(car, ctx)) / 60);
const waitedMinutes = (job: DJob, ctx: Ctx) => Math.max(0, (ctx.now - job.due) / 60);
const allowed = (car: DCar, job: DJob) => vehiclePenalty(car.vehicle, job.vehicle) < BIG && !job.excluded?.has(car.id);

/** Is it time to offer this job to drivers? "As soon as possible" jobs always are. */
export function isReleased(job: DJob, cars: DCar[], ctx: Ctx, p: Params): boolean {
  if (!job.prebooked) return true;
  const minutesToGo = (job.due - ctx.now) / 60;
  if (p.release === "fixed") return minutesToGo <= p.releaseMinutes;
  if (minutesToGo > 25) return false;
  if (minutesToGo <= 6) return true;
  // Adaptive: release when the nearest suitable car would only just make it, plus a margin for a driver saying no.
  let best = Infinity;
  for (const c of cars) if (allowed(c, job)) best = Math.min(best, etaMinutes(c, job, ctx));
  const need = Math.min(25, Math.max(6, (Number.isFinite(best) ? best : 15) + 4));
  return minutesToGo <= need;
}

/** Match waiting jobs to cars. Jobs must already be released; cars must be free or about to be. */
export function assign(jobs: DJob[], cars: DCar[], ctx: Ctx, p: Params): Assignment[] {
  if (!jobs.length || !cars.length) return [];
  if (p.kind === "batch") return batch(jobs, cars, ctx, p);
  const out: Assignment[] = [];
  const free = new Set(cars);
  // One job at a time, longest-waiting first.
  for (const job of [...jobs].sort((a, b) => a.due - b.due)) {
    const pool = [...free].filter((c) => allowed(c, job));
    if (!pool.length) continue;
    const car = p.kind === "zone_queue" ? zoneQueue(job, pool, ctx) : p.kind === "plot_queue" ? plotQueue(job, pool, ctx, p) : soonest(job, pool, ctx, p.kind === "eta_loaded" ? p.loader : 0);
    if (!car) continue;
    const eta = etaMinutes(car, job, ctx);
    if (eta > p.maxEtaMinutes) continue;
    free.delete(car);
    out.push({ jobId: job.id, carId: car.id, etaMinutes: eta });
  }
  return out;
}

function soonest(job: DJob, pool: DCar[], ctx: Ctx, loader: number): DCar | undefined {
  let best: DCar | undefined;
  let bestScore = Infinity;
  for (const c of pool) {
    const score = etaMinutes(c, job, ctx) + vehiclePenalty(c.vehicle, job.vehicle) - loader * Math.min(30, idleMinutes(c, ctx));
    if (score < bestScore) (bestScore = score), (best = c);
  }
  return best;
}


function zoneQueue(job: DJob, pool: DCar[], ctx: Ctx): DCar | undefined {
  const byZone = new Map<string, DCar[]>();
  for (const c of pool) {
    const z = zoneOf(c.pos).id;
    byZone.set(z, [...(byZone.get(z) ?? []), c]);
  }
  // The pickup's own zone, then its three nearest backup zones, then whoever is closest.
  for (const z of zonesNearestFirst(zoneOf(job.pickup).id).slice(0, 4)) {
    const queue = byZone.get(z);
    if (queue?.length) return queue.sort((a, b) => queuedSince(a, ctx) - queuedSince(b, ctx))[0];
  }
  return soonest(job, pool, ctx, 0);
}

function plotQueue(job: DJob, pool: DCar[], ctx: Ctx, p: Params): DCar | undefined {
  for (const reach of [p.plotMinutes, p.plotMinutes * 2]) {
    const inPlot = pool.filter((c) => etaMinutes(c, job, ctx) <= reach);
    if (inPlot.length) return inPlot.sort((a, b) => queuedSince(a, ctx) - queuedSince(b, ctx))[0];
  }
  return soonest(job, pool, ctx, 0);
}

function batch(jobs: DJob[], cars: DCar[], ctx: Ctx, p: Params): Assignment[] {
  const eta = jobs.map((j) => cars.map((c) => (allowed(c, j) ? etaMinutes(c, j, ctx) : BIG)));
  const cost = jobs.map((j, ji) =>
    cars.map((c, ci) => {
      const e = eta[ji][ci];
      if (e > p.maxEtaMinutes) return BIG;
      return e + vehiclePenalty(c.vehicle, j.vehicle) - p.loader * Math.min(30, idleMinutes(c, ctx)) - p.ageWeight * waitedMinutes(j, ctx);
    }),
  );
  const pairs = minCostAssignment(cost);
  const out: Assignment[] = [];
  pairs.forEach((ci, ji) => {
    if (ci >= 0 && cost[ji][ci] < BIG / 2) out.push({ jobId: jobs[ji].id, carId: cars[ci].id, etaMinutes: eta[ji][ci] });
  });
  return out;
}

/**
 * The pairing of rows to columns with the smallest total cost (the "Hungarian" method).
 * Returns, for each row, the column it got, or -1 when there are more rows than columns and it missed out.
 */
export function minCostAssignment(cost: number[][]): number[] {
  const n = cost.length;
  const m = cost[0]?.length ?? 0;
  if (!n || !m) return new Array(n).fill(-1);
  if (n > m) {
    // More jobs than cars: solve it the other way round.
    const flipped = minCostAssignment(Array.from({ length: m }, (_, c) => cost.map((row) => row[c])));
    const out = new Array(n).fill(-1);
    flipped.forEach((row, col) => {
      if (row >= 0) out[row] = col;
    });
    return out;
  }
  const u = new Array(n + 1).fill(0);
  const v = new Array(m + 1).fill(0);
  const match = new Array(m + 1).fill(0); // row matched to each column (1-based, 0 = none)
  const way = new Array(m + 1).fill(0);
  for (let i = 1; i <= n; i++) {
    match[0] = i;
    let j0 = 0;
    const minv = new Array(m + 1).fill(Infinity);
    const used = new Array(m + 1).fill(false);
    do {
      used[j0] = true;
      const i0 = match[j0];
      let delta = Infinity;
      let j1 = 0;
      for (let j = 1; j <= m; j++) {
        if (used[j]) continue;
        const cur = cost[i0 - 1][j - 1] - u[i0] - v[j];
        if (cur < minv[j]) (minv[j] = cur), (way[j] = j0);
        if (minv[j] < delta) (delta = minv[j]), (j1 = j);
      }
      for (let j = 0; j <= m; j++) {
        if (used[j]) (u[match[j]] += delta), (v[j] -= delta);
        else minv[j] -= delta;
      }
      j0 = j1;
    } while (match[j0] !== 0);
    do {
      const j1 = way[j0];
      match[j0] = match[j1];
      j0 = j1;
    } while (j0);
  }
  const out = new Array(n).fill(-1);
  for (let j = 1; j <= m; j++) if (match[j]) out[match[j] - 1] = j - 1;
  return out;
}

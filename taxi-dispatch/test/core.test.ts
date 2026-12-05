// Checks for the parts that are pure arithmetic: fares, the dispatch rules, the pretend day and the scoring.
// Nothing here touches the database or the network.

import assert from "node:assert/strict";
import { test } from "node:test";
import { candidates, readBookings, score, WEIGHTS, AS_SOLD } from "../src/backtest.js";
import { driveMinutes, milesBetween, zone, zoneOf, type Point } from "../src/geo.js";
import { normalisePhone, prettyPhone } from "../src/phone.js";
import { DEFAULT_TARIFF, isNight, quote, tariffProblems, waitingCharge } from "../src/pricing.js";
import { makeWorld, rng, simulate, worldFromBookings } from "../src/sim.js";
import { assign, DEFAULTS, isReleased, minCostAssignment, vehiclePenalty, type Ctx, type DCar, type DJob, type Params } from "../src/strategies.js";

const at = (id: string): Point => ({ lat: zone(id)!.lat, lng: zone(id)!.lng });
const centre = at("centre");
const airport = at("airport");
const headingley = at("headingley");
const morley = at("morley");

// ---- Places and phone numbers -------------------------------------------------------------
test("distances are about right for Leeds", () => {
  const miles = milesBetween(centre, airport);
  assert.ok(miles > 6 && miles < 8, `centre to airport is ${miles} miles as the crow flies`);
  assert.equal(zoneOf({ lat: 53.8176, lng: -1.5822 }).id, "headingley");
  assert.ok(driveMinutes(centre, airport, 8) > driveMinutes(centre, airport, 3), "the rush hour is slower than the middle of the night");
});

test("phone numbers are stored one way however they are typed", () => {
  for (const typed of ["07700 900123", "+44 7700 900123", "0044 7700 900 123", "447700900123", "(07700) 900-123"]) assert.equal(normalisePhone(typed), "+447700900123");
  for (const bad of ["", "12345", "hello", "+1 212 555 0100", null, undefined]) assert.equal(normalisePhone(bad), "");
  assert.equal(prettyPhone("+447700900123"), "07700 900 123");
});

// ---- Fares ------------------------------------------------------------------------------
const T = DEFAULT_TARIFF;
const day = { vehicle: "saloon" as const, hour: 14, date: "2026-06-10" };

test("a short hop costs the minimum fare", () => {
  const q = quote(T, { ...day, pickup: centre, dropoff: { lat: centre.lat + 0.002, lng: centre.lng } });
  assert.equal(q.fare, T.minimum_fare);
  assert.equal(q.lines[0].label, "Minimum fare");
});

test("a metered fare is the flag fall plus the miles", () => {
  const q = quote(T, { ...day, pickup: centre, dropoff: morley });
  assert.equal(q.fixed, false);
  assert.ok(Math.abs(q.fare - (T.flag_fall + T.per_mile * q.miles)) < 0.25, `fare ${q.fare} for ${q.miles} miles`);
  assert.ok(Number.isInteger(Math.round(q.fare * 10)), "fares are in whole 10p");
});

test("night rate, special days and the busy uplift each add their share", () => {
  const base = quote(T, { ...day, pickup: centre, dropoff: morley }).fare;
  const night = quote(T, { ...day, hour: 2, pickup: centre, dropoff: morley });
  assert.ok(Math.abs(night.fare - base * 1.25) < 0.11);
  assert.ok(night.lines.some((l) => l.label === "Night rate"));
  assert.equal(isNight(T, 23), true);
  assert.equal(isNight(T, 5), true);
  assert.equal(isNight(T, 6), false);

  const xmas = quote(T, { ...day, hour: 2, date: "2026-12-25", pickup: centre, dropoff: morley });
  assert.ok(Math.abs(xmas.fare - base * 2) < 0.11, "Christmas Day replaces the night rate, it does not stack on it");
  assert.ok(xmas.lines.some((l) => l.label === "Christmas Day"));

  const busy = quote({ ...T, busy_multiplier: 1.2 }, { ...day, pickup: centre, dropoff: morley });
  assert.ok(Math.abs(busy.fare - base * 1.2) < 0.11);
  const capped = quote({ ...T, busy_multiplier: 9 }, { ...day, pickup: centre, dropoff: morley });
  assert.ok(Math.abs(capped.fare - base * T.busy_cap) < 0.11, "the busy uplift can never go above the cap");
});

test("fixed prices ignore the meter, the night rate and the busy uplift", () => {
  const out = quote({ ...T, busy_multiplier: 1.5 }, { ...day, hour: 2, pickup: centre, dropoff: airport });
  assert.equal(out.fare, 32);
  assert.equal(out.fixed, true);
  const back = quote(T, { ...day, pickup: airport, dropoff: centre });
  assert.equal(back.fare, 35, "the same fixed price plus the airport pickup fee");
  const big = quote(T, { ...day, vehicle: "mpv", pickup: centre, dropoff: airport });
  assert.equal(big.fare, 48, "a six-seater costs half as much again");
  assert.equal(quote(T, { ...day, pickup: headingley, dropoff: airport }).fare, 26);
});

test("an account discount comes off the total, and the lines add up to the fare", () => {
  const full = quote(T, { ...day, pickup: centre, dropoff: morley });
  const off = quote(T, { ...day, pickup: centre, dropoff: morley, discountPercent: 10 });
  assert.ok(Math.abs(off.fare - full.fare * 0.9) < 0.11);
  for (const q of [full, off, quote(T, { ...day, hour: 1, vehicle: "mpv", pickup: airport, dropoff: morley, discountPercent: 10 })]) {
    const sum = q.lines.reduce((s, l) => s + l.amount, 0);
    assert.ok(Math.abs(sum - q.fare) < 0.31, `lines ${sum.toFixed(2)} against fare ${q.fare}`);
  }
});

test("waiting is free for five minutes, then charged by the minute", () => {
  assert.equal(waitingCharge(T, 3), 0);
  assert.equal(waitingCharge(T, 5), 0);
  assert.equal(waitingCharge(T, 15), 3);
  assert.equal(waitingCharge(T, -4), 0);
});

test("a tariff typed in wrongly is turned away with reasons", () => {
  assert.deepEqual(tariffProblems(T), []);
  assert.ok(tariffProblems({ ...T, per_mile: -1 }).length);
  assert.ok(tariffProblems({ ...T, per_mile: "1.95" }).length, "numbers typed as text are not accepted");
  assert.ok(tariffProblems({ ...T, fixed_fares: [{ from: "centre", to: "airport", fare: 0 }] }).length);
  assert.ok(tariffProblems({ ...T, special_dates: [{ date: "25/12/2026", multiplier: 2 }] }).length);
  assert.ok(tariffProblems({ ...T, special_dates: [{ date: "2026-12-25", name: "Christmas Day", multiplier: 50 }] }).length, "a fifty-times fare is a typing mistake");
  assert.ok(tariffProblems(null).length);
});

// ---- The dispatch rules ---------------------------------------------------------------------
// A flat world where one degree of latitude takes 60 minutes to drive, so 0.1 degrees is 6 minutes and 0.05 is 3.
const flat: Ctx = { now: 10_000, drive: (a, b) => Math.hypot(a.lat - b.lat, a.lng - b.lng) * 60 };
const P = (kind: Params["kind"], extra: Partial<Params> = {}): Params => ({ ...DEFAULTS, name: kind, kind, ...extra });
const job = (id: string, lat: number, extra: Partial<DJob> = {}): DJob => ({ id, pickup: { lat, lng: 0 }, due: flat.now, prebooked: false, vehicle: "saloon", ...extra });
const car = (id: string, lat: number, extra: Partial<DCar> = {}): DCar => ({ id, pos: { lat, lng: 0 }, freeAt: flat.now, idleSince: flat.now, vehicle: "saloon", ...extra });

test("the pairing method finds the cheapest total, checked against trying every pairing", () => {
  const r = rng(42);
  const best = (cost: number[][]) => {
    const rows = cost.length;
    const cols = cost[0].length;
    const used = new Array(cols).fill(false);
    const need = Math.min(rows, cols);
    let low = Infinity;
    const go = (row: number, placed: number, total: number) => {
      if (total >= low) return;
      if (row === rows) {
        if (placed === need) low = total;
        return;
      }
      if (rows - row > need - placed) go(row + 1, placed, total); // this row misses out
      for (let c = 0; c < cols; c++) {
        if (used[c]) continue;
        used[c] = true;
        go(row + 1, placed + 1, total + cost[row][c]);
        used[c] = false;
      }
    };
    go(0, 0, 0);
    return low;
  };
  for (let trial = 0; trial < 300; trial++) {
    const rows = 1 + Math.floor(r.next() * 6);
    const cols = 1 + Math.floor(r.next() * 6);
    const cost = Array.from({ length: rows }, () => Array.from({ length: cols }, () => Math.round(r.next() * 100)));
    const got = minCostAssignment(cost);
    assert.equal(got.length, rows);
    const cols_used = got.filter((c) => c >= 0);
    assert.equal(new Set(cols_used).size, cols_used.length, "no column is given to two rows");
    assert.equal(cols_used.length, Math.min(rows, cols), "as many pairs as possible are made");
    const total = got.reduce((s, c, i) => s + (c >= 0 ? cost[i][c] : 0), 0);
    assert.equal(total, best(cost), `trial ${trial}: ${JSON.stringify(cost)}`);
  }
  assert.deepEqual(minCostAssignment([]), []);
});

test("nearest car sends the car that is soonest there", () => {
  const got = assign([job("j", 0)], [car("far", 0.3), car("near", 0.05), car("mid", 0.1)], flat, P("nearest"));
  assert.deepEqual(got.map((a) => a.carId), ["near"]);
  assert.ok(Math.abs(got[0].etaMinutes - 3) < 1e-9);
});

test("one job at a time can leave a worse result than matching them together", () => {
  // Job A is 4 minutes from car X and 5 from car Y. Job B is 6 minutes from X and 15 from Y.
  // Sending X to A (nearest) leaves B with the 15-minute car. Matching together sends X to B and Y to A.
  const jobs = [job("A", 0, { due: flat.now - 60 }), job("B", 0.1667, { due: flat.now })];
  const cars = [car("X", 0.0667), car("Y", -0.0833)];
  const total = (as: ReturnType<typeof assign>) => as.reduce((s, a) => s + a.etaMinutes, 0);
  const greedy = assign(jobs, cars, flat, P("nearest"));
  const together = assign(jobs, cars, flat, P("batch"));
  assert.equal(greedy.find((a) => a.jobId === "A")!.carId, "X");
  assert.equal(together.find((a) => a.jobId === "A")!.carId, "Y");
  assert.ok(total(together) < total(greedy) - 5, `${total(together)} against ${total(greedy)}`);
});

test("zone queue sends the longest-waiting car in the pickup's own area", () => {
  const pickup = at("headingley");
  const j: DJob = { id: "j", pickup, due: flat.now, prebooked: false, vehicle: "saloon" };
  const cars: DCar[] = [
    { id: "new-and-close", pos: { lat: pickup.lat + 0.0005, lng: pickup.lng }, freeAt: flat.now, idleSince: flat.now - 60, vehicle: "saloon" },
    { id: "waited-longest", pos: { lat: pickup.lat + 0.003, lng: pickup.lng }, freeAt: flat.now, idleSince: flat.now - 3000, vehicle: "saloon" },
    { id: "other-area", pos: at("morley"), freeAt: flat.now, idleSince: flat.now - 9000, vehicle: "saloon" },
  ];
  assert.equal(assign([j], cars, flat, P("zone_queue"))[0].carId, "waited-longest");
  assert.equal(assign([j], cars, flat, P("nearest"))[0].carId, "new-and-close");
  assert.equal(assign([j], [cars[2]], flat, P("zone_queue"))[0].carId, "other-area", "with nobody nearby it falls back to whoever is closest");
});

test("area queue sends the longest-waiting car within reach, not one further out", () => {
  const cars = [car("close-new", 0.02, { idleSince: flat.now - 30 }), car("in-reach-old", 0.09, { idleSince: flat.now - 2000 }), car("out-of-reach-oldest", 0.25, { idleSince: flat.now - 9000 })];
  assert.equal(assign([job("j", 0)], cars, flat, P("plot_queue", { plotMinutes: 6 }))[0].carId, "in-reach-old");
  assert.equal(assign([job("j", 0)], [cars[2]], flat, P("plot_queue", { plotMinutes: 6, maxEtaMinutes: 30 }))[0].carId, "out-of-reach-oldest");
});

test("the fairness bonus only tips a close call", () => {
  const waitedLong = { idleSince: flat.now - 20 * 60 };
  const closeCall = [car("fresh", 0.05), car("patient", 0.07, waitedLong)]; // 3.0 against 4.2 minutes
  assert.equal(assign([job("j", 0)], closeCall, flat, P("eta_loaded", { loader: 0.1 }))[0].carId, "patient");
  assert.equal(assign([job("j", 0)], closeCall, flat, P("eta_loaded", { loader: 0 }))[0].carId, "fresh");
  const noContest = [car("fresh", 0.05), car("patient", 0.3, waitedLong)]; // 3 against 18 minutes
  assert.equal(assign([job("j", 0)], noContest, flat, P("eta_loaded", { loader: 0.1 }))[0].carId, "fresh");
  // The same bonus works inside batch matching.
  assert.equal(assign([job("j", 0)], closeCall, flat, P("batch", { loader: 0.1 }))[0].carId, "patient");
});

test("every rule respects vehicle type, refusals and the furthest a car may be sent", () => {
  assert.equal(vehiclePenalty("mpv", "saloon") > 0, true);
  for (const kind of ["nearest", "zone_queue", "plot_queue", "eta_loaded", "batch"] as const) {
    const p = P(kind);
    // A wheelchair job only goes to a wheelchair car, however far.
    const wav = assign([job("j", 0, { vehicle: "wav" })], [car("saloon", 0.01), car("wav", 0.2, { vehicle: "wav" })], flat, p);
    assert.deepEqual(wav.map((a) => a.carId), ["wav"], kind);
    assert.deepEqual(assign([job("j", 0, { vehicle: "mpv" })], [car("saloon", 0.01), car("estate", 0.01, { vehicle: "estate" })], flat, p), [], kind);
    // A driver who has said no is not asked again.
    const again = assign([job("j", 0, { excluded: new Set(["near"]) })], [car("near", 0.01), car("far", 0.2)], flat, p);
    assert.deepEqual(again.map((a) => a.carId), ["far"], kind);
    // Nobody is sent from further than the limit.
    assert.deepEqual(assign([job("j", 0)], [car("miles-away", 0.9)], flat, { ...p, maxEtaMinutes: 30 }), [], kind);
    // One car never gets two jobs, and one job never gets two cars.
    const many = assign([job("a", 0), job("b", 0.01), job("c", 0.02)], [car("x", 0), car("y", 0.02)], flat, p);
    assert.equal(many.length, 2, kind);
    assert.equal(new Set(many.map((a) => a.carId)).size, 2, kind);
    assert.equal(new Set(many.map((a) => a.jobId)).size, 2, kind);
    assert.deepEqual(assign([], [car("x", 0)], flat, p), [], kind);
    assert.deepEqual(assign([job("a", 0)], [], flat, p), [], kind);
  }
});

test("when cars are short, batch matching serves the passenger who has waited longest", () => {
  const jobs = [job("just-asked", 0.05), job("waiting-10-min", 0.06, { due: flat.now - 600 })];
  assert.deepEqual(assign(jobs, [car("x", 0.05)], flat, P("batch")).map((a) => a.jobId), ["waiting-10-min"]);
});

test("a car about to drop off is counted from when it will be free", () => {
  const busy = car("dropping-nearby", 0.01, { freeAt: flat.now + 120, idleSince: flat.now + 120 });
  const idle = car("empty-but-far", 0.2);
  const got = assign([job("j", 0)], [busy, idle], flat, P("nearest"));
  assert.equal(got[0].carId, "dropping-nearby");
  assert.ok(Math.abs(got[0].etaMinutes - 2.6) < 1e-9, "two minutes to drop off, then 0.6 minutes to drive");
});

test("pre-booked jobs are held back until it is time", () => {
  const inMinutes = (m: number) => job("pre", 0, { prebooked: true, due: flat.now + m * 60 });
  const fixed = P("nearest", { release: "fixed", releaseMinutes: 10 });
  assert.equal(isReleased(inMinutes(11), [], flat, fixed), false);
  assert.equal(isReleased(inMinutes(10), [], flat, fixed), true);
  assert.equal(isReleased(job("now", 0), [], flat, fixed), true, "a job wanted now is always released");

  const jit = P("nearest", { release: "adaptive" });
  const nearCar = [car("near", 0.02)]; // 1.2 minutes away
  const farCar = [car("far", 0.3)]; // 18 minutes away
  assert.equal(isReleased(inMinutes(40), farCar, flat, jit), false);
  assert.equal(isReleased(inMinutes(20), nearCar, flat, jit), false, "with a car round the corner there is no need to tie it up yet");
  assert.equal(isReleased(inMinutes(20), farCar, flat, jit), true, "with the nearest car 18 minutes away it must go out now");
  assert.equal(isReleased(inMinutes(6), nearCar, flat, jit), true);
  assert.equal(isReleased(inMinutes(12), [], flat, jit), true, "with no cars to measure, it assumes 15 minutes are needed");
});

// ---- The pretend day ------------------------------------------------------------------------
const small = { name: "Small test day", day: "weekday" as const, jobs: 260, drivers: 30 };

test("the same day played twice gives exactly the same result", () => {
  const a = simulate(makeWorld(small, 3), P("batch", { batchSeconds: 20 }), 3);
  const b = simulate(makeWorld(small, 3), P("batch", { batchSeconds: 20 }), 3);
  assert.deepEqual(a, b);
  const other = simulate(makeWorld(small, 4), P("batch", { batchSeconds: 20 }), 4);
  assert.notDeepEqual(a, other, "a different seed is a different day");
});

test("every job in the pretend day is accounted for, under every rule", () => {
  const world = makeWorld(small, 5);
  assert.equal(world.jobs.length, small.jobs);
  assert.equal(world.drivers.length, small.drivers);
  for (const p of AS_SOLD) {
    const r = simulate(world, p, 5);
    assert.equal(r.completed + r.lost, small.jobs, `${p.name}: ${r.completed} done + ${r.lost} lost`);
    assert.equal(r.lostByHour.reduce((s, n) => s + n, 0), r.lost, p.name);
    assert.ok(r.completedPct > 60 && r.completedPct <= 100, `${p.name}: ${r.completedPct}% completed`);
    assert.ok(r.waitMedian > 0 && r.waitMedian <= r.waitP90, p.name);
    assert.ok(r.deadMilesPerJob > 0 && r.deadMilesPerJob < 6, `${p.name}: ${r.deadMilesPerJob} empty miles a job`);
    assert.ok(r.driverHourly > 0 && r.driverHourlyLow <= r.driverHourly, p.name);
  }
});

test("more drivers means fewer lost jobs", () => {
  const few = simulate(makeWorld({ ...small, drivers: 14 }, 6), P("nearest"), 6);
  const plenty = simulate(makeWorld({ ...small, drivers: 45 }, 6), P("nearest"), 6);
  assert.ok(plenty.lost < few.lost, `${plenty.lost} lost with 45 drivers, ${few.lost} with 14`);
});

// ---- Scoring and a firm's own bookings ---------------------------------------------------------
test("the score is 100 for the baseline and falls when things improve", () => {
  const base = simulate(makeWorld(small, 7), P("nearest"), 7);
  assert.equal(score(base, base), 100);
  const better = { ...base, completedPct: base.completedPct + (100 - base.completedPct) / 2 }; // half as many lost
  assert.equal(score(better, base), 100 - WEIGHTS.lost / 2);
  const worse = { ...base, deadMilesPerJob: base.deadMilesPerJob * 2 };
  assert.equal(score(worse, base), 100 + WEIGHTS.deadMiles);
  assert.equal(Object.values(WEIGHTS).reduce((s, w) => s + w, 0), 100);
});

test("the search covers 180 different blends", () => {
  const all = candidates();
  assert.equal(all.length, 180);
  assert.equal(new Set(all.map((p) => p.name)).size, 180, "each blend has its own name");
  assert.equal(new Set(all.map((p) => p.kind)).size, 5, "all five rules are in the search");
});

test("a firm's own bookings file can be read and replayed", () => {
  const csv = ["requested_at,pickup_at,pickup_lat,pickup_lng,dropoff_lat,dropoff_lng,vehicle", "07:55,08:00,53.7975,-1.5437,53.8195,-1.579,saloon", "08:10,08:10,53.8195,-1.579,53.8659,-1.6606,mpv", "22:00,05:30,53.744,-1.599,53.8659,-1.6606,", ""].join("\r\n");
  const rows = readBookings("﻿" + csv);
  assert.equal(rows.length, 3);
  assert.equal(rows[0].due, 2 * 3600, "08:00 is two hours after the 6am start");
  assert.equal(rows[0].requested, 2 * 3600 - 300);
  assert.equal(rows[1].vehicle, "mpv");
  assert.equal(rows[2].due, 23.5 * 3600, "05:30 is the end of the working day, not the start");
  assert.equal(rows[2].vehicle, undefined);
  assert.throws(() => readBookings("pickup_at,pickup_lat\n08:00,53.8"), /no "requested_at" column/);
  assert.throws(() => readBookings("requested_at,pickup_at,pickup_lat,pickup_lng,dropoff_lat,dropoff_lng\n08:00,08:00,north,-1.5,53.8,-1.5"), /Row 2/);

  const r = simulate(worldFromBookings(rows, 4, 1), P("batch"), 1);
  assert.equal(r.completed + r.lost, 3);
});

// Tries every dispatch rule on the same pretend days and says which did best.
//
//   npm run backtest                 the five rules as sold, plus the chosen blend, on fresh days
//   npm run backtest -- --tune       search for the best blend first (takes several minutes), then test it
//   npm run backtest -- --replay bookings.csv --drivers 150     use a firm's real bookings
//
// It writes docs/BACKTEST.md (the results in words and tables) and, after --tune,
// src/chosen-strategy.json, which the live system reads at start-up.

import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import type { Point, VehicleType } from "./geo.js";
import { makeWorld, simulate, START_HOUR, worldFromBookings, type Result, type Scenario, type World } from "./sim.js";
import { DEFAULTS, type Params } from "./strategies.js";

export const SCENARIOS: Scenario[] = [
  { name: "Ordinary weekday", day: "weekday", jobs: 1800, drivers: 180 },
  { name: "Busy Saturday", day: "saturday", jobs: 2600, drivers: 230 },
  { name: "Weekday, short of drivers", day: "weekday", jobs: 1800, drivers: 145 },
];

/** The five rules roughly as dispatch vendors describe them, with no extras. */
export const AS_SOLD: Params[] = [
  { ...DEFAULTS, name: "Nearest car", kind: "nearest" },
  { ...DEFAULTS, name: "Zone queue", kind: "zone_queue" },
  { ...DEFAULTS, name: "Area queue", kind: "plot_queue" },
  { ...DEFAULTS, name: "Nearest, fairness bonus", kind: "eta_loaded", loader: 0.1 },
  { ...DEFAULTS, name: "Batch matching", kind: "batch", batchSeconds: 30 },
];

/** What matters, and how much. Each measure is compared with "Nearest car" on the same days. */
export const WEIGHTS = { lost: 35, latePrebooks: 15, waitP90: 15, deadMiles: 15, unevenness: 20 };
type Measures = Record<keyof typeof WEIGHTS, number>;

const measuresOf = (r: Result): Measures => ({ lost: 100 - r.completedPct, latePrebooks: 100 - r.prebookOnTimePct, waitP90: r.waitP90, deadMiles: r.deadMilesPerJob, unevenness: r.unevenness });

export function average(results: Result[]): Result {
  const out: any = { ...results[0] };
  for (const k of Object.keys(out)) {
    if (typeof out[k] === "number") out[k] = Math.round((results.reduce((s, r: any) => s + r[k], 0) / results.length) * 100) / 100;
  }
  out.lostByHour = results[0].lostByHour.map((_, h) => Math.round(results.reduce((s, r) => s + r.lostByHour[h], 0) / results.length));
  return out;
}

/** 100 means "the same as the baseline". Lower is better: 90 is ten percent better across the weighted measures. */
export function score(r: Result, baseline: Result, weights = WEIGHTS): number {
  const a = measuresOf(r);
  const b = measuresOf(baseline);
  let total = 0;
  let wsum = 0;
  for (const k of Object.keys(weights) as (keyof Measures)[]) {
    total += weights[k] * (b[k] > 0 ? a[k] / b[k] : 1);
    wsum += weights[k];
  }
  return Math.round((1000 * total) / wsum) / 10;
}

export interface Day {
  scenario: Scenario;
  seed: number;
  world: World;
}
export const makeDays = (scenarios: Scenario[], seeds: number[]): Day[] => scenarios.flatMap((scenario) => seeds.map((seed) => ({ scenario, seed, world: makeWorld(scenario, seed) })));

/** Runs one rule over every day. */
export const runEach = (days: Day[], p: Params): Result[] => days.map((d) => simulate(d.world, p, d.seed));

/** Averages each kind of day. */
export function byScenario(days: Day[], results: Result[]): Map<string, Result> {
  const by = new Map<string, Result[]>();
  days.forEach((d, i) => by.set(d.scenario.name, [...(by.get(d.scenario.name) ?? []), results[i]]));
  return new Map([...by].map(([name, rs]) => [name, average(rs)]));
}

/** Runs one rule over every day and averages within each scenario. */
export const runAll = (days: Day[], p: Params): Map<string, Result> => byScenario(days, runEach(days, p));

export const overall = (r: Map<string, Result>, base: Map<string, Result>) => Math.round(([...r].reduce((s, [name, x]) => s + score(x, base.get(name)!), 0) / r.size) * 10) / 10;

/** Every blend worth trying: each rule, with and without the three extras. */
export function candidates(): Params[] {
  const out: Params[] = [];
  const extras: Pick<Params, "chainMinutes" | "release" | "releaseMinutes">[] = [];
  for (const chainMinutes of [0, 3, 5]) {
    extras.push({ chainMinutes, release: "fixed", releaseMinutes: 10 }, { chainMinutes, release: "fixed", releaseMinutes: 15 }, { chainMinutes, release: "adaptive", releaseMinutes: 10 });
  }
  for (const e of extras) {
    const tag = `chain ${e.chainMinutes}, release ${e.release === "adaptive" ? "just in time" : e.releaseMinutes + " min"}`;
    out.push({ ...DEFAULTS, ...e, name: `nearest (${tag})`, kind: "nearest" });
    out.push({ ...DEFAULTS, ...e, name: `zone queue (${tag})`, kind: "zone_queue" });
    for (const plotMinutes of [4, 6, 8]) out.push({ ...DEFAULTS, ...e, plotMinutes, name: `area queue ${plotMinutes} min (${tag})`, kind: "plot_queue" });
    for (const loader of [0.05, 0.1, 0.2]) out.push({ ...DEFAULTS, ...e, loader, name: `nearest + bonus ${loader} (${tag})`, kind: "eta_loaded" });
    for (const batchSeconds of [10, 20, 30]) for (const loader of [0, 0.05, 0.1, 0.2]) out.push({ ...DEFAULTS, ...e, batchSeconds, loader, name: `batch ${batchSeconds}s + bonus ${loader} (${tag})`, kind: "batch" });
  }
  return out;
}

// ---- A firm's own bookings ---------------------------------------------------------------
function secondsAfterStart(v: string): number {
  const m = /(\d{1,2}):(\d{2})(?::(\d{2}))?/.exec(v);
  if (!m) throw new Error(`"${v}" is not a time. Use HH:MM.`);
  const t = Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3] ?? 0);
  return (t - START_HOUR * 3600 + 86_400) % 86_400;
}

/** Reads a bookings file: requested_at, pickup_at, pickup_lat, pickup_lng, dropoff_lat, dropoff_lng, and optionally vehicle. */
export function readBookings(csv: string) {
  const lines = csv.replace(/^﻿/, "").split(/\r?\n/).filter((l) => l.trim());
  const head = lines[0].split(",").map((h) => h.trim().toLowerCase());
  const col = (name: string) => {
    const i = head.indexOf(name);
    if (i < 0) throw new Error(`The bookings file has no "${name}" column.`);
    return i;
  };
  const [rq, pk, plat, plng, dlat, dlng] = ["requested_at", "pickup_at", "pickup_lat", "pickup_lng", "dropoff_lat", "dropoff_lng"].map(col);
  const veh = head.indexOf("vehicle");
  return lines.slice(1).map((line, n) => {
    const c = line.split(",").map((x) => x.trim());
    const num = (i: number) => {
      const v = Number(c[i]);
      if (!Number.isFinite(v)) throw new Error(`Row ${n + 2}: "${c[i]}" is not a number.`);
      return v;
    };
    const due = secondsAfterStart(c[pk]);
    let requested = secondsAfterStart(c[rq] || c[pk]);
    if (requested > due) requested = 0; // asked the day before
    const vehicle = veh >= 0 && ["saloon", "estate", "mpv", "wav"].includes(c[veh]) ? (c[veh] as VehicleType) : undefined;
    return { requested, due, pickup: { lat: num(plat), lng: num(plng) } as Point, dropoff: { lat: num(dlat), lng: num(dlng) } as Point, vehicle };
  });
}

// ---- The report --------------------------------------------------------------------------
const describe = (p: Params) =>
  [
    { nearest: "send the car that can get there soonest", zone_queue: "send the longest-waiting car in the pickup's zone", plot_queue: `send the longest-waiting car within ${p.plotMinutes} minutes of the pickup`, eta_loaded: `send the soonest car, with ${p.loader} minutes of head start per minute a driver has waited`, batch: `every ${p.batchSeconds} seconds, pair all waiting jobs with all free cars for the least total driving${p.loader ? `, with ${p.loader} minutes of head start per minute a driver has waited` : ""}` }[p.kind],
    p.chainMinutes ? `offer jobs to cars due to drop off within ${p.chainMinutes} minutes` : "only offer jobs to empty cars",
    p.release === "adaptive" ? "release pre-booked jobs just in time for the nearest car" : `release pre-booked jobs ${p.releaseMinutes} minutes ahead`,
  ].join("; ");

function table(rows: { name: string; r: Result; score: number }[]): string {
  const head = "| Rule | Score | Jobs completed | Jobs lost | Typical wait | Slow wait (9 in 10 under) | Pre-booked on time | Empty miles per job | Driver £/hour | Worst-off tenth £/hour |\n|---|---|---|---|---|---|---|---|---|---|";
  return [head, ...rows.map(({ name, r, score: s }) => `| ${name} | ${s} | ${r.completedPct}% | ${Math.round(r.lost)} | ${r.waitMedian} min | ${r.waitP90} min | ${r.prebookOnTimePct}% | ${r.deadMilesPerJob} | £${r.driverHourly.toFixed(2)} | £${r.driverHourlyLow.toFixed(2)} |`)].join("\n");
}

interface Search {
  blends: number;
  practiceDays: number;
  best: { name: string; score: number }[];
  worst: { name: string; score: number }[];
}
/** How much the exact settings matter: the gap between the best and the tenth best. */
const closeCall = (x: Search) => {
  const gap = (x.best.at(-1)!.score - x.best[0].score).toFixed(1);
  const kinds = new Set(x.best.map((b) => b.name.split(/[ (]/)[0]));
  return `The best ten are within ${gap} points of each other${kinds.size === 1 ? `, and all of them are ${[...kinds][0] === "batch" ? "batch matching" : [...kinds][0]}` : ""}: the kind of rule matters more than its exact settings.`;
};
const searchSection = (x: Search) =>
  `\n## The search\n\n${x.blends} blends were tried on ${x.practiceDays} practice days (different days from the ones scored above, so the winner is not marked on its own homework). The best ten:\n\n| Blend | Score on practice days |\n|---|---|\n${x.best.map((b) => `| ${b.name} | ${b.score} |`).join("\n")}\n\n${closeCall(x)}\n\nThe worst three, for contrast:\n\n| Blend | Score on practice days |\n|---|---|\n${x.worst.map((b) => `| ${b.name} | ${b.score} |`).join("\n")}\n`;

async function main() {
  const args = process.argv.slice(2);
  const flag = (name: string) => args.includes(`--${name}`);
  const value = (name: string) => (args.includes(`--${name}`) ? args[args.indexOf(`--${name}`) + 1] : undefined);
  const chosenFile = resolve("src/chosen-strategy.json");
  const testSeeds = Array.from({ length: Number(value("seeds") ?? 5) }, (_, i) => 11 + i);
  const replay = value("replay");
  let scenarios = SCENARIOS;
  let testDays: Day[];
  let tuneDays: Day[];
  if (replay) {
    const rows = readBookings(readFileSync(resolve(replay), "utf8"));
    const drivers = Number(value("drivers") ?? Math.round(rows.length / 10));
    scenarios = [{ name: `Your bookings (${rows.length} jobs, ${drivers} drivers)`, day: "weekday", jobs: rows.length, drivers }];
    testDays = testSeeds.map((seed) => ({ scenario: scenarios[0], seed, world: worldFromBookings(rows, drivers, seed) }));
    tuneDays = [1, 2].map((seed) => ({ scenario: scenarios[0], seed, world: worldFromBookings(rows, drivers, seed) }));
  } else {
    testDays = makeDays(scenarios, testSeeds);
    tuneDays = makeDays(scenarios, [1, 2]);
  }

  let chosen: Params | null = existsSync(chosenFile) ? (JSON.parse(readFileSync(chosenFile, "utf8")) as Params) : null;
  // The last search is kept, so a plain re-run of the report can still show how the blend was chosen.
  const searchFile = resolve("src/last-search.json");
  let tuning = !replay && !flag("tune") && existsSync(searchFile) ? searchSection(JSON.parse(readFileSync(searchFile, "utf8"))) : "";
  if (flag("tune") || !chosen) {
    const all = candidates();
    console.log(`Searching ${all.length} blends on ${tuneDays.length} practice days...`);
    const base = runAll(tuneDays, AS_SOLD[0]);
    const ranked = all.map((p, i) => {
      if (i % 20 === 0) console.log(`  ${i}/${all.length}`);
      return { p, s: overall(runAll(tuneDays, p), base) };
    });
    ranked.sort((a, b) => a.s - b.s);
    chosen = { ...ranked[0].p, name: "Chosen blend" };
    if (!replay) writeFileSync(chosenFile, JSON.stringify(chosen, null, 2) + "\n");
    const search = { blends: all.length, practiceDays: tuneDays.length, best: ranked.slice(0, 10).map((x) => ({ name: x.p.name, score: x.s })), worst: ranked.slice(-3).map((x) => ({ name: x.p.name, score: x.s })) };
    if (!replay) writeFileSync(searchFile, JSON.stringify(search, null, 2) + "\n");
    tuning = searchSection(search);
    console.log(`Best blend: ${ranked[0].p.name} (score ${ranked[0].s})`);
  }

  const rules = [...AS_SOLD, chosen!];
  const each = rules.map((p) => runEach(testDays, p));
  const results = each.map((rs) => byScenario(testDays, rs));
  const base = results[0];
  // How many single days the chosen blend beat nearest-car on, so one lucky day cannot carry the average.
  const wins = testDays.filter((_, i) => score(each[rules.length - 1][i], each[0][i]) < 100).length;
  const totals = rules.map((p, i) => ({ name: p.name, s: overall(results[i], base) }));
  console.log(`\nOverall score on ${testDays.length} fresh days (100 = nearest car; lower is better)`);
  for (const t of [...totals].sort((a, b) => a.s - b.s)) console.log(`  ${String(t.s).padStart(6)}  ${t.name}`);

  const sections = scenarios.map((sc) => {
    const rows = rules.map((p, i) => ({ name: p.name, r: results[i].get(sc.name)!, score: score(results[i].get(sc.name)!, base.get(sc.name)!) }));
    console.log(`\n${sc.name}`);
    for (const row of rows) console.log(`  ${row.name.padEnd(26)} score ${String(row.score).padStart(5)}  done ${row.r.completedPct}%  wait ${row.r.waitMedian}/${row.r.waitP90} min  pre-booked on time ${row.r.prebookOnTimePct}%  empty ${row.r.deadMilesPerJob} mi/job  £${row.r.driverHourly}/h`);
    return `### ${sc.name}\n\n${sc.jobs} jobs, ${sc.drivers} drivers.\n\n${table(rows)}`;
  });

  const winner = [...totals].sort((a, b) => a.s - b.s)[0];
  const cb = results[rules.length - 1];
  const more = (n: number, one: string, many: string) => (n === 0 ? `the same number of ${many}` : `${Math.abs(n)} ${n > 0 ? "more" : "fewer"} ${Math.abs(n) === 1 ? one : many}`);
  const gain = scenarios
    .map((sc) => {
      const jobs = Math.round(cb.get(sc.name)!.completed - base.get(sc.name)!.completed);
      const fares = Math.round(cb.get(sc.name)!.revenue - base.get(sc.name)!.revenue);
      const onTime = Math.round((cb.get(sc.name)!.prebookOnTimePct - base.get(sc.name)!.prebookOnTimePct) * 10) / 10;
      return `- **${sc.name}:** ${more(jobs, "job", "jobs")} completed a day (about £${Math.abs(fares)} ${fares >= 0 ? "more" : "less"} in fares), and pre-booked cars on time ${Math.abs(onTime)} points ${onTime >= 0 ? "more" : "less"} often.`;
    })
    .join("\n");
  // Which rule is best at each single measure, averaged over the kinds of day. Shows what the blend gives up.
  const mean = (i: number, f: (r: Result) => number) => scenarios.reduce((sum, sc) => sum + f(results[i].get(sc.name)!), 0) / scenarios.length;
  const bestAt = (label: string, f: (r: Result) => number, higher: boolean, show: (v: number) => string) => {
    const vals = rules.map((_, i) => mean(i, f));
    const best = vals.reduce((b, v, i) => ((higher ? v > vals[b] : v < vals[b]) ? i : b), 0);
    const mine = vals[rules.length - 1];
    return `| ${label} | ${rules[best].name} (${show(vals[best])}) | ${show(mine)} | ${show(vals[0])} |`;
  };
  const pct = (v: number) => `${v.toFixed(1)}%`;
  const measures = [
    bestAt("Jobs completed", (r) => r.completedPct, true, pct),
    bestAt("Pre-booked on time", (r) => r.prebookOnTimePct, true, pct),
    bestAt("Picked up within 10 minutes", (r) => r.within10Pct, true, pct),
    bestAt("Slow wait (9 in 10 under)", (r) => r.waitP90, false, (v) => `${v.toFixed(1)} min`),
    bestAt("Empty miles per job", (r) => r.deadMilesPerJob, false, (v) => v.toFixed(2)),
    bestAt("Driver takings per hour", (r) => r.driverHourly, true, (v) => `£${v.toFixed(2)}`),
    bestAt("Worst-off tenth of drivers, per hour", (r) => r.driverHourlyLow, true, (v) => `£${v.toFixed(2)}`),
    bestAt("Work shared evenly (lower is more even)", (r) => r.unevenness, false, (v) => v.toFixed(2)),
  ].join("\n");

  const md = `# Backtest: which dispatch rule works best

This file is written by \`npm run backtest\`. Last run: ${new Date().toISOString().slice(0, 10)}.

## The answer

**${winner.name}** scored best overall${winner.name === "Chosen blend" ? "" : " (the chosen blend did not beat it on these days)"}.

The chosen blend is: ${describe(chosen!)}.

Against simply sending the nearest car, on the same days:

${gain}

Taking each day on its own, the chosen blend scored better than nearest-car on ${wins} of the ${testDays.length} days.

| Rule | Overall score (100 = nearest car, lower is better) |
|---|---|
${[...totals].sort((a, b) => a.s - b.s).map((t) => `| ${t.name} | ${t.s} |`).join("\n")}

## What each rule is best at

No rule wins everything. Averaged over the kinds of day:

| Measure | Best rule | Chosen blend | Nearest car |
|---|---|---|---|
${measures}

## What was tested

Five dispatch rules that real systems use, plus one blend of their best parts:

${rules.map((p) => `- **${p.name}:** ${describe(p)}.`).join("\n")}

Each rule was played through the same ${testDays.length} days (${testSeeds.length} versions of each kind of day). Only the rule changed.

The score compares five measures with "Nearest car" and weights them: jobs lost ${WEIGHTS.lost}%, pre-booked jobs late ${WEIGHTS.latePrebooks}%, the slow end of waiting times ${WEIGHTS.waitP90}%, empty miles ${WEIGHTS.deadMiles}%, and how unevenly work is shared between drivers ${WEIGHTS.unevenness}%. The weights are a judgement: change \`WEIGHTS\` in \`src/backtest.ts\` if your firm cares more about one of them.

## Results by kind of day

${sections.join("\n\n")}

A job is "lost" when the passenger gives up waiting. "Pre-booked on time" means the car was there no more than 3 minutes after the booked time. "Worst-off tenth" is the average takings of the ten percent of drivers who earned least per hour.
${tuning}
## How far to trust this

${replay ? "The bookings came from the file you supplied; the drivers, their shifts and how they behave are invented." : "The days are invented. Bookings follow a plausible Leeds pattern (commuters, daytime, nights out, airport runs), not any firm's real records."} Journey times come from straight-line distance and typical speeds, not real roads. Drivers turn down far-away pickups more often than near ones, and passengers give up after roughly 10 to 40 minutes; both are assumptions.

So the ranking of the rules is more trustworthy than the exact numbers. The honest next step is to run this on a real firm's bookings: \`npm run backtest -- --replay bookings.csv --drivers 150\`. The file needs these columns: \`requested_at, pickup_at, pickup_lat, pickup_lng, dropoff_lat, dropoff_lng\` (times as HH:MM, one working day from 06:00 to 06:00), and optionally \`vehicle\`.
`;
  if (!replay) writeFileSync(resolve("docs/BACKTEST.md"), md);
  else writeFileSync(resolve("docs/BACKTEST-your-bookings.md"), md);
  console.log(`\nWritten: docs/${replay ? "BACKTEST-your-bookings.md" : "BACKTEST.md"}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) await main();

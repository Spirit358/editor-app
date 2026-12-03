// Makes a demonstration profile for one firm on the prospect list, so the assistant answers
// in that firm's name when you show it to them: npm run demo-profile -- 7   (or part of the firm's name)
//
// It starts from profiles/uk-skip-hire.json and changes only what the prospect sheet knows: the name,
// the postcode area, the range of skip sizes and which other services the firm offers. The prices and
// opening hours stay as examples, and every call opens by saying it is a demonstration.
// The file is written to profiles/demo/, which git ignores: these are real firms, not part of the product.

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

export type Row = Record<string, string>;

/** Reads a spreadsheet CSV, including quoted cells that contain commas and line breaks. */
export function parseCsv(text: string): Row[] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  const src = text.replace(/^﻿/, "");
  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (quoted) {
      if (ch === '"' && src[i + 1] === '"') (cell += '"'), i++;
      else if (ch === '"') quoted = false;
      else cell += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ",") (row.push(cell), (cell = ""));
    else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && src[i + 1] === "\n") i++;
      row.push(cell);
      rows.push(row);
      row = [];
      cell = "";
    } else cell += ch;
  }
  if (cell || row.length) (row.push(cell), rows.push(row));
  const [header, ...body] = rows;
  return body.filter((r) => r.some((c) => c.trim())).map((r) => Object.fromEntries(header.map((h, i) => [h.trim(), (r[i] ?? "").trim()])));
}

/** Finds a firm by its rank on the sheet, or by any part of its name. */
export function findRow(rows: Row[], wanted: string): Row {
  const q = wanted.trim().toLowerCase();
  const hits = /^\d+$/.test(q) ? rows.filter((r) => r["Rank"] === q) : rows.filter((r) => r["Firm"].toLowerCase().includes(q));
  if (hits.length === 1) return hits[0];
  if (!hits.length) throw new Error(`No firm on the sheet matches "${wanted}". Use its rank number or part of its name.`);
  throw new Error(`"${wanted}" matches ${hits.length} firms: ${hits.map((r) => `${r["Rank"]} ${r["Firm"]}`).join(", ")}. Use the rank number.`);
}

// The names used in the sheet's "Services seen" column, and the matching entry in the example profile.
const SERVICE_IDS: Record<string, string> = {
  "wait and load": "wait_and_load",
  "roll-on roll-off": "roro",
  "grab hire": "grab_hire",
  aggregates: "aggregates",
  "commercial waste": "trade_waste",
};

export const slug = (name: string) => name.toLowerCase().replace(/&/g, " and ").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");

/** The example profile, changed to answer as the firm in this row of the sheet. */
export function buildDemoProfile(example: any, row: Row): any {
  const firm = row["Firm"];
  if (!firm) throw new Error("This row has no firm name.");
  const seen = (row["Services seen"] || "").split(",").map((s) => s.trim().toLowerCase()).filter(Boolean);
  const outward = (row["Registered postcode"] || "").toUpperCase().split(/\s+/)[0];
  const area = /^[A-Z]{1,2}/.exec(outward)?.[0] ?? "";
  const p = structuredClone(example);

  p.business_name = firm;
  p.demo_notice = `This is a demonstration built for ${firm}. The prices are examples, and nothing booked on this call is real.`;
  const initials = firm.split(/\s+/).map((wd) => wd.replace(/[^A-Za-z]/g, "")[0] ?? "").join("").toUpperCase().slice(0, 3);
  p.ref_prefix = initials || "DM";

  const clears = seen.includes("rubbish clearance");
  p.clearance.enabled = clears;
  p.trade = clears ? "skip hire and rubbish clearance company" : "skip hire company";

  if (area) {
    p.base = `the ${area} postcode area`;
    p.service_area = { description: `${area} postcodes`, postcode_prefixes: [area], zones: [] };
  }

  // Keep the example sizes that fall inside the range on the firm's website.
  const range = /(\d+)\s*to\s*(\d+)/.exec(row["Sizes seen"] || "");
  if (range) {
    const [lo, hi] = [Number(range[1]), Number(range[2])];
    const kept = p.containers.filter((c: any) => {
      const yards = parseInt(c.id, 10);
      return yards >= lo && yards <= hi;
    });
    if (kept.length) p.containers = kept;
  }

  const offered = new Set(seen.map((s) => SERVICE_IDS[s]).filter(Boolean));
  p.other_services = (p.other_services ?? []).filter((s: any) => offered.has(s.id));

  // Place names in the example belong to Leeds: keep only the trade words.
  p.speech_hints = (p.speech_hints ?? []).filter((h: string) => h === h.toLowerCase());
  const where = outward || "my area";
  p.demo = {
    callers: [{ phone: "07700 900999", name: "", address: "", postcode: "", scenario: "new" }],
    things_to_try: [
      { caller: 0, text: `How much is a skip? I'm ripping a kitchen out. I'm in ${where}.` },
      { caller: 0, text: "I need a skip on the road outside my house for a load of soil and rubble" },
      { caller: 0, text: "Can I put asbestos sheets in one of your skips?" },
      ...(p.other_services[0] ? [{ caller: 0, text: `Do you do ${p.other_services[0].name}?` }] : []),
      { caller: 0, text: "Is this a real booking?" },
    ],
  };
  return p;
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href;
if (isMain) {
  const wanted = process.argv.slice(2).join(" ");
  const sheet = process.env.PROSPECT_SHEET || "pitch/outreach/top-100-prospects.csv";
  try {
    if (!wanted) throw new Error("Say which firm: npm run demo-profile -- 7   (its rank on the sheet, or part of its name)");
    const row = findRow(parseCsv(readFileSync(resolve(sheet), "utf8")), wanted);
    const made = buildDemoProfile(JSON.parse(readFileSync(resolve("profiles/uk-skip-hire.json"), "utf8")), row);
    mkdirSync(resolve("profiles/demo"), { recursive: true });
    const file = `profiles/demo/${slug(row["Firm"])}.json`;
    writeFileSync(resolve(file), JSON.stringify(made, null, 2) + "\n");
    // Check the new file loads. profile.ts reads BUSINESS_PROFILE when it is first imported.
    process.env.BUSINESS_PROFILE = file;
    await import("./profile.js");
    console.log(`Made ${file} for ${row["Firm"]}.`);
    console.log(`Sizes: ${made.containers.map((c: any) => c.id).join(", ")}. Office-priced services: ${made.other_services.map((s: any) => s.name).join(", ") || "none"}. Area: ${made.service_area.description}.`);
    console.log("The prices and opening hours are still the examples. Put the firm's own in before you show it to them.");
    console.log(`To run it: BUSINESS_PROFILE=${file} npm start`);
  } catch (err) {
    console.error((err as Error).message);
    process.exit(1);
  }
}

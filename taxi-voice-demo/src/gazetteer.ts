// A small Leeds address finder for the demo.
// Coordinates are approximate (good enough for fares and ETAs in a demo).
// In production this would be Royal Mail PAF / OS AddressBase plus a curated
// list of landmarks, pubs and venues the call handlers already use.

export interface Place {
  id: string;
  kind: "landmark" | "street";
  name: string; // how the agent reads it back
  area: string;
  postcode: string; // full postcode for landmarks, district for streets
  lat: number;
  lng: number;
  aliases: string[]; // what callers actually say
}

export const PLACES: Place[] = [
  { id: "leeds-station", kind: "landmark", name: "Leeds Railway Station, New Station Street", area: "City Centre", postcode: "LS1 4DY", lat: 53.795, lng: -1.5476, aliases: ["station", "train station", "leeds station", "railway station", "city station", "leeds train station"] },
  { id: "lgi", kind: "landmark", name: "Leeds General Infirmary, Great George Street", area: "City Centre", postcode: "LS1 3EX", lat: 53.8019, lng: -1.552, aliases: ["lgi", "infirmary", "general infirmary", "leeds general", "leeds general infirmary"] },
  { id: "st-jamess", kind: "landmark", name: "St James's University Hospital, Beckett Street", area: "Burmantofts", postcode: "LS9 7TF", lat: 53.8076, lng: -1.5205, aliases: ["jimmys", "jimmy's", "st jamess", "st james", "st james hospital", "saint james", "st jamess hospital"] },
  { id: "lba", kind: "landmark", name: "Leeds Bradford Airport, Whitehouse Lane", area: "Yeadon", postcode: "LS19 7TU", lat: 53.8659, lng: -1.6606, aliases: ["airport", "lba", "leeds bradford", "leeds airport", "yeadon airport", "leeds bradford airport"] },
  { id: "trinity", kind: "landmark", name: "Trinity Leeds, Albion Street", area: "City Centre", postcode: "LS1 5AT", lat: 53.7965, lng: -1.5442, aliases: ["trinity", "trinity centre", "trinity shopping centre"] },
  { id: "arena", kind: "landmark", name: "First Direct Arena, Arena Way", area: "City Centre", postcode: "LS2 8BY", lat: 53.8037, lng: -1.5413, aliases: ["arena", "leeds arena", "first direct arena", "first direct"] },
  { id: "headingley-stadium", kind: "landmark", name: "Headingley Stadium, St Michael's Lane", area: "Headingley", postcode: "LS6 3DP", lat: 53.8175, lng: -1.5822, aliases: ["headingley stadium", "the cricket", "headingley cricket ground", "the rugby", "headingley ground"] },
  { id: "elland-road", kind: "landmark", name: "Elland Road Stadium", area: "Beeston", postcode: "LS11 0ES", lat: 53.7778, lng: -1.5722, aliases: ["elland road", "the football", "leeds united", "elland road stadium", "the ground at elland road"] },
  { id: "white-rose", kind: "landmark", name: "White Rose Shopping Centre, Dewsbury Road", area: "Beeston", postcode: "LS11 8LU", lat: 53.759, lng: -1.577, aliases: ["white rose", "white rose centre", "white rose shopping centre"] },
  { id: "corn-exchange", kind: "landmark", name: "Corn Exchange, Call Lane", area: "City Centre", postcode: "LS1 7BR", lat: 53.7963, lng: -1.541, aliases: ["corn exchange", "the corn exchange"] },
  { id: "kirkgate-market", kind: "landmark", name: "Kirkgate Market, Vicar Lane", area: "City Centre", postcode: "LS2 7HY", lat: 53.7975, lng: -1.5395, aliases: ["kirkgate market", "the market", "leeds market", "city market"] },
  { id: "bus-station", kind: "landmark", name: "Leeds Bus Station, Dyer Street", area: "City Centre", postcode: "LS2 7HU", lat: 53.7967, lng: -1.5372, aliases: ["bus station", "coach station", "leeds bus station"] },
  { id: "uni-leeds", kind: "landmark", name: "University of Leeds, Parkinson Building, Woodhouse Lane", area: "Woodhouse", postcode: "LS2 9JT", lat: 53.8067, lng: -1.555, aliases: ["uni", "leeds uni", "university", "university of leeds", "parkinson building", "the parkinson"] },
  { id: "royal-armouries", kind: "landmark", name: "Royal Armouries, Armouries Drive", area: "Leeds Dock", postcode: "LS10 1LT", lat: 53.7918, lng: -1.5323, aliases: ["royal armouries", "armouries", "leeds dock"] },
  { id: "roundhay-park", kind: "landmark", name: "Roundhay Park, the Mansion", area: "Roundhay", postcode: "LS8 2HH", lat: 53.838, lng: -1.499, aliases: ["roundhay park", "the mansion", "roundhay mansion"] },
  { id: "kirkstall-abbey", kind: "landmark", name: "Kirkstall Abbey, Abbey Road", area: "Kirkstall", postcode: "LS5 3EH", lat: 53.8205, lng: -1.607, aliases: ["kirkstall abbey", "the abbey"] },
  { id: "victoria-gate", kind: "landmark", name: "Victoria Gate, George Street", area: "City Centre", postcode: "LS2 7AU", lat: 53.7985, lng: -1.5385, aliases: ["victoria gate", "john lewis", "victoria quarter"] },
  { id: "merrion-centre", kind: "landmark", name: "Merrion Centre, Merrion Way", area: "City Centre", postcode: "LS2 8NG", lat: 53.802, lng: -1.544, aliases: ["merrion centre", "the merrion"] },
  { id: "grand-theatre", kind: "landmark", name: "Leeds Grand Theatre, New Briggate", area: "City Centre", postcode: "LS1 6NZ", lat: 53.8002, lng: -1.541, aliases: ["grand theatre", "the grand", "leeds grand"] },
  { id: "o2-academy", kind: "landmark", name: "O2 Academy, Cookridge Street", area: "City Centre", postcode: "LS2 3AW", lat: 53.8017, lng: -1.5464, aliases: ["o2 academy", "the academy", "o2"] },
  { id: "chapel-allerton-hospital", kind: "landmark", name: "Chapel Allerton Hospital, Harehills Lane", area: "Chapel Allerton", postcode: "LS7 4SA", lat: 53.8285, lng: -1.532, aliases: ["chapel allerton hospital", "chapel a hospital"] },
  { id: "original-oak", kind: "landmark", name: "The Original Oak pub, Otley Road", area: "Headingley", postcode: "LS6 3AA", lat: 53.8195, lng: -1.5785, aliases: ["original oak", "the oak", "the original oak"] },
  { id: "skyrack", kind: "landmark", name: "The Skyrack pub, St Michael's Road", area: "Headingley", postcode: "LS6 3AW", lat: 53.8193, lng: -1.5778, aliases: ["skyrack", "the skyrack"] },
  { id: "whitelocks", kind: "landmark", name: "Whitelock's Ale House, Turk's Head Yard", area: "City Centre", postcode: "LS1 6HB", lat: 53.798, lng: -1.543, aliases: ["whitelocks", "whitelock's", "whitelocks pub"] },

  // Streets: the caller gives a house number, the agent must ask for one if missing.
  { id: "harrogate-road-ls7", kind: "street", name: "Harrogate Road", area: "Chapel Allerton", postcode: "LS7", lat: 53.829, lng: -1.539, aliases: ["harrogate road", "harrogate rd"] },
  { id: "stainbeck-lane-ls7", kind: "street", name: "Stainbeck Lane", area: "Chapel Allerton", postcode: "LS7", lat: 53.831, lng: -1.543, aliases: ["stainbeck lane", "stainbeck"] },
  { id: "otley-road-ls6", kind: "street", name: "Otley Road", area: "Headingley", postcode: "LS6", lat: 53.821, lng: -1.582, aliases: ["otley road", "otley rd"] },
  { id: "cardigan-road-ls6", kind: "street", name: "Cardigan Road", area: "Headingley", postcode: "LS6", lat: 53.814, lng: -1.573, aliases: ["cardigan road", "cardigan rd"] },
  { id: "roundhay-road-ls8", kind: "street", name: "Roundhay Road", area: "Harehills", postcode: "LS8", lat: 53.813, lng: -1.517, aliases: ["roundhay road", "roundhay rd"] },
  { id: "street-lane-ls8", kind: "street", name: "Street Lane", area: "Roundhay", postcode: "LS8", lat: 53.837, lng: -1.518, aliases: ["street lane"] },
  { id: "wetherby-road-ls8", kind: "street", name: "Wetherby Road", area: "Roundhay", postcode: "LS8", lat: 53.833, lng: -1.495, aliases: ["wetherby road", "wetherby rd"] },
  { id: "kirkstall-road-ls4", kind: "street", name: "Kirkstall Road", area: "Kirkstall", postcode: "LS4", lat: 53.803, lng: -1.58, aliases: ["kirkstall road", "kirkstall rd"] },
  { id: "town-street-ls18", kind: "street", name: "Town Street", area: "Horsforth", postcode: "LS18", lat: 53.841, lng: -1.64, aliases: ["town street"] },
  { id: "station-road-ls18", kind: "street", name: "Station Road", area: "Horsforth", postcode: "LS18", lat: 53.848, lng: -1.629, aliases: ["station road", "station rd"] },
  { id: "station-road-ls15", kind: "street", name: "Station Road", area: "Crossgates", postcode: "LS15", lat: 53.8058, lng: -1.4505, aliases: ["station road", "station rd"] },
  { id: "austhorpe-road-ls15", kind: "street", name: "Austhorpe Road", area: "Crossgates", postcode: "LS15", lat: 53.805, lng: -1.452, aliases: ["austhorpe road", "austhorpe rd"] },
  { id: "dewsbury-road-ls11", kind: "street", name: "Dewsbury Road", area: "Beeston", postcode: "LS11", lat: 53.775, lng: -1.556, aliases: ["dewsbury road", "dewsbury rd"] },
  { id: "low-road-ls10", kind: "street", name: "Low Road", area: "Hunslet", postcode: "LS10", lat: 53.781, lng: -1.53, aliases: ["low road", "low rd"] },
  { id: "york-road-ls9", kind: "street", name: "York Road", area: "Burmantofts", postcode: "LS9", lat: 53.802, lng: -1.51, aliases: ["york road", "york rd"] },
];

const byId = new Map(PLACES.map((p) => [p.id, p]));

export interface ResolvedAddress {
  address_id: string; // place id, with "#<house number>" for streets
  label: string; // full spoken form, e.g. "14 Stainbeck Lane, Chapel Allerton, LS7"
  place: Place;
  house_number?: string;
}

/** Turn an address_id (e.g. "otley-road-ls6#12") back into an address. */
export function resolveAddressId(addressId: string): ResolvedAddress | null {
  const [id, houseNumber] = addressId.split("#");
  const place = byId.get(id);
  if (!place) return null;
  if (place.kind === "street" && !houseNumber) return null;
  const label =
    place.kind === "street"
      ? `${houseNumber} ${place.name}, ${place.area}, ${place.postcode}`
      : `${place.name}, ${place.area}, ${place.postcode}`;
  return { address_id: houseNumber ? `${id}#${houseNumber}` : id, label, place, house_number: houseNumber };
}

function normalise(s: string): string {
  return s
    .toLowerCase()
    .replace(/[’']/g, "")
    .replace(/\bsaint\b/g, "st")
    .replace(/\brd\b/g, "road")
    .replace(/[^a-z0-9 ]+/g, " ")
    .replace(/\bthe\b/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export interface AddressMatch {
  address_id: string | null; // null when a house number is still needed
  label: string;
  kind: Place["kind"];
  area: string;
  needs_house_number: boolean;
  score: number;
}

/** Fuzzy search: what a caller said -> candidate addresses, best first. */
export function findAddress(query: string, nearArea?: string): AddressMatch[] {
  const raw = normalise(query);
  const numMatch = raw.match(/^(\d+[a-z]?)\s+(.*)$/);
  const houseNumber = numMatch?.[1];
  const q = numMatch ? numMatch[2] : raw;
  const qTokens = new Set(q.split(" ").filter((t) => t.length > 1));
  const area = nearArea ? normalise(nearArea) : "";

  const scored = PLACES.map((p) => {
    let best = 0;
    for (const alias of [...p.aliases, p.name].map(normalise)) {
      if (alias === q) best = Math.max(best, 100);
      else if (q.includes(alias) && alias.length >= 3) best = Math.max(best, 85);
      else if (alias.includes(q) && q.length >= 4) best = Math.max(best, 70);
      else {
        const aTokens = alias.split(" ").filter((t) => t.length > 1);
        const overlap = aTokens.filter((t) => qTokens.has(t)).length;
        if (aTokens.length) best = Math.max(best, Math.round((overlap / aTokens.length) * 60));
      }
    }
    const areaN = normalise(p.area);
    // Callers often add the area ("Station Road in Horsforth"); reward it.
    if (best > 0 && (q.includes(areaN) || (area && areaN.includes(area)) || (area && area.includes(areaN)))) best += 15;
    return { p, score: best };
  })
    .filter((x) => x.score >= 45)
    .sort((a, b) => b.score - a.score)
    .slice(0, 4);

  return scored.map(({ p, score }) => {
    const needsNumber = p.kind === "street" && !houseNumber;
    const resolved = needsNumber ? null : resolveAddressId(houseNumber && p.kind === "street" ? `${p.id}#${houseNumber.toUpperCase()}` : p.id);
    return {
      address_id: resolved?.address_id ?? null,
      label: resolved?.label ?? `${p.name}, ${p.area}, ${p.postcode} (house number needed)`,
      kind: p.kind,
      area: p.area,
      needs_house_number: needsNumber,
      score,
    };
  });
}

/** Straight-line miles between two points. */
export function milesBetween(a: Place, b: Place): number {
  const R = 3958.8;
  const toRad = (d: number) => (d * Math.PI) / 180;
  const dLat = toRad(b.lat - a.lat);
  const dLng = toRad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

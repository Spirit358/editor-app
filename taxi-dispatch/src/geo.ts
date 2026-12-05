// Distances, drive times and the areas of Leeds the system thinks in.
// Coordinates are approximate area centres. There is no road map here: road distance is the
// straight line times a factor, and speed depends on the time of day. Good enough to rank cars;
// a routing service (Google, Mapbox, OSRM) can replace driveMinutes() later.

export interface Point {
  lat: number;
  lng: number;
}
export type VehicleType = "saloon" | "estate" | "mpv" | "wav";
export const VEHICLE_TYPES: VehicleType[] = ["saloon", "estate", "mpv", "wav"];

const R_MILES = 3958.8;
const rad = (d: number) => (d * Math.PI) / 180;

export function milesBetween(a: Point, b: Point): number {
  const dLat = rad(b.lat - a.lat);
  const dLng = rad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * R_MILES * Math.asin(Math.sqrt(h));
}

export const ROAD_FACTOR = 1.3;
export const roadMiles = (a: Point, b: Point) => milesBetween(a, b) * ROAD_FACTOR;

/** Typical speed across town, in miles an hour, by hour of the day (0 to 23). */
export function speedMph(hour: number): number {
  if ((hour >= 7 && hour < 10) || (hour >= 16 && hour < 19)) return 15;
  if (hour >= 10 && hour < 16) return 19;
  if (hour >= 19 && hour < 23) return 22;
  return 26;
}

/** Estimated minutes to drive between two points at this hour, including a minute for junctions and pulling up. */
export function driveMinutes(a: Point, b: Point, hour: number): number {
  return (roadMiles(a, b) / speedMph(hour)) * 60 + 1;
}

/** The hour in Leeds for a moment in time. */
export function londonHour(ms: number): number {
  return Number(new Intl.DateTimeFormat("en-GB", { hour: "numeric", hour12: false, timeZone: "Europe/London" }).format(new Date(ms))) % 24;
}

export type ZoneKind = "centre" | "residential" | "student" | "suburb" | "airport" | "hospital" | "retail";
export interface Zone extends Point {
  id: string;
  name: string;
  kind: ZoneKind;
  /** Rough spread of the area in miles. */
  radius: number;
  /** How much work the area produces compared with the others. */
  weight: number;
}

export const ZONES: Zone[] = [
  { id: "centre", name: "City Centre", kind: "centre", lat: 53.7975, lng: -1.5437, radius: 0.5, weight: 10 },
  { id: "dock", name: "Leeds Dock", kind: "centre", lat: 53.7918, lng: -1.5323, radius: 0.3, weight: 2 },
  { id: "headingley", name: "Headingley", kind: "student", lat: 53.8195, lng: -1.579, radius: 0.6, weight: 6 },
  { id: "hydepark", name: "Hyde Park", kind: "student", lat: 53.81, lng: -1.565, radius: 0.4, weight: 4 },
  { id: "chapela", name: "Chapel Allerton", kind: "residential", lat: 53.829, lng: -1.538, radius: 0.6, weight: 4 },
  { id: "roundhay", name: "Roundhay", kind: "residential", lat: 53.837, lng: -1.505, radius: 0.8, weight: 4 },
  { id: "harehills", name: "Harehills", kind: "residential", lat: 53.813, lng: -1.515, radius: 0.6, weight: 5 },
  { id: "meanwood", name: "Meanwood", kind: "residential", lat: 53.83, lng: -1.56, radius: 0.5, weight: 2 },
  { id: "moortown", name: "Moortown", kind: "suburb", lat: 53.85, lng: -1.537, radius: 0.8, weight: 3 },
  { id: "kirkstall", name: "Kirkstall", kind: "residential", lat: 53.815, lng: -1.6, radius: 0.6, weight: 3 },
  { id: "armley", name: "Armley", kind: "residential", lat: 53.796, lng: -1.59, radius: 0.6, weight: 4 },
  { id: "bramley", name: "Bramley", kind: "residential", lat: 53.809, lng: -1.635, radius: 0.7, weight: 3 },
  { id: "pudsey", name: "Pudsey", kind: "suburb", lat: 53.796, lng: -1.663, radius: 0.8, weight: 3 },
  { id: "horsforth", name: "Horsforth", kind: "suburb", lat: 53.841, lng: -1.64, radius: 0.8, weight: 3 },
  { id: "beeston", name: "Beeston", kind: "residential", lat: 53.773, lng: -1.565, radius: 0.6, weight: 4 },
  { id: "hunslet", name: "Hunslet", kind: "residential", lat: 53.78, lng: -1.53, radius: 0.6, weight: 3 },
  { id: "middleton", name: "Middleton", kind: "suburb", lat: 53.747, lng: -1.545, radius: 0.8, weight: 3 },
  { id: "morley", name: "Morley", kind: "suburb", lat: 53.744, lng: -1.599, radius: 0.9, weight: 3 },
  { id: "crossgates", name: "Crossgates", kind: "suburb", lat: 53.806, lng: -1.45, radius: 0.8, weight: 3 },
  { id: "seacroft", name: "Seacroft", kind: "residential", lat: 53.822, lng: -1.46, radius: 0.7, weight: 3 },
  { id: "garforth", name: "Garforth", kind: "suburb", lat: 53.792, lng: -1.383, radius: 0.8, weight: 2 },
  { id: "stjames", name: "St James's Hospital", kind: "hospital", lat: 53.8076, lng: -1.5205, radius: 0.2, weight: 3 },
  { id: "whiterose", name: "White Rose Centre", kind: "retail", lat: 53.759, lng: -1.577, radius: 0.2, weight: 2 },
  { id: "airport", name: "Leeds Bradford Airport", kind: "airport", lat: 53.8659, lng: -1.6606, radius: 0.2, weight: 2 },
];

const zoneById = new Map(ZONES.map((z) => [z.id, z]));
export const zone = (id: string) => zoneById.get(id);

/** The area a point falls in: the nearest area centre. */
export function zoneOf(p: Point): Zone {
  let best = ZONES[0];
  let bestD = Infinity;
  for (const z of ZONES) {
    const d = (z.lat - p.lat) ** 2 + ((z.lng - p.lng) * 0.59) ** 2; // 0.59 = cos(53.8 degrees): makes a degree east as long as a degree north
    if (d < bestD) (bestD = d), (best = z);
  }
  return best;
}

// For each area, every other area from nearest to furthest: the "backup zones" of a traditional dispatch system.
const backups = new Map(ZONES.map((z) => [z.id, [...ZONES].sort((a, b) => milesBetween(z, a) - milesBetween(z, b)).map((x) => x.id)]));
export const zonesNearestFirst = (id: string): string[] => backups.get(id) ?? [id];

// Template adapter for a real dispatch system reached over HTTPS.
//
// Every dispatch product has its own API, so this speaks a small neutral JSON
// contract (documented in docs/DISPATCH-API.md). To connect a real system,
// either point DISPATCH_API_URL at a thin bridge that translates this contract
// to the vendor's API, or copy this file and call the vendor's API directly.

import { config } from "../config.js";
import { registerAddress, type ResolvedAddress } from "../gazetteer.js";
import { normalisePhone, toE164 } from "../phone.js";
import { DispatchError, type Booking, type CallerProfile, type DispatchAdapter, type NewBooking, type Quote, type QuoteRequest } from "./types.js";

const TIMEOUT_MS = 4000;

const wireAddress = (a: ResolvedAddress) => ({ label: a.label, lat: a.lat, lng: a.lng, postcode: a.postcode, house: a.house ?? null });

export class HttpDispatch implements DispatchAdapter {
  readonly name = "http";

  private async call<T>(method: "GET" | "POST", path: string, body?: unknown): Promise<{ status: number; json: T }> {
    let res: Response;
    try {
      res = await fetch(config.dispatch.apiUrl + path, {
        method,
        headers: {
          accept: "application/json",
          ...(body ? { "content-type": "application/json" } : {}),
          ...(config.dispatch.apiKey ? { authorization: `Bearer ${config.dispatch.apiKey}` } : {}),
        },
        body: body ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch {
      throw new DispatchError("The booking system is not responding.", "unavailable");
    }
    if (res.status >= 500) throw new DispatchError("The booking system is not responding.", "unavailable");
    const json = (await res.json().catch(() => ({}))) as T;
    if (res.status === 404) return { status: 404, json };
    if (!res.ok) throw new DispatchError(String((json as any)?.message || "The booking system refused the request."));
    return { status: res.status, json };
  }

  private toBooking(w: any, fallback?: Partial<Booking>): Booking {
    const addr = (a: any, fb?: ResolvedAddress) => (a?.label && typeof a.lat === "number" ? registerAddress(a) : fb!);
    return {
      ref: String(w.ref),
      phone: normalisePhone(w.phone) || fallback?.phone || "",
      passenger_name: w.passenger_name ?? fallback?.passenger_name ?? "",
      pickup: addr(w.pickup, fallback?.pickup),
      dropoff: addr(w.dropoff, fallback?.dropoff),
      pickup_time: w.pickup_time_label ?? fallback?.pickup_time ?? "ASAP",
      pickup_at: w.pickup_at ? Date.parse(w.pickup_at) : (fallback?.pickup_at ?? null),
      vehicle_type: w.vehicle_type ?? fallback?.vehicle_type ?? "saloon",
      passengers: w.passengers ?? fallback?.passengers ?? 1,
      payment: w.payment ?? fallback?.payment ?? "cash",
      fare: Number(w.fare_gbp ?? fallback?.fare ?? 0),
      notes: w.notes ?? fallback?.notes,
      status: w.status ?? "booked",
      driver: w.driver?.name ? { name: w.driver.name, car: w.driver.car ?? "", reg: w.driver.reg ?? "" } : undefined,
      eta_at: typeof w.eta_minutes === "number" ? Date.now() + w.eta_minutes * 60_000 : undefined,
      created_at: w.created_at ? Date.parse(w.created_at) : Date.now(),
      source: fallback?.source ?? "external",
      call_id: fallback?.call_id,
    };
  }

  async lookupCaller(phone: string): Promise<CallerProfile | null> {
    const { status, json } = await this.call<any>("GET", `/callers/${encodeURIComponent(toE164(phone))}`);
    if (status === 404 || !json?.name) return null;
    const saved = (Array.isArray(json.saved) ? json.saved : [])
      .filter((s: any) => s?.label && s?.address?.label && typeof s.address.lat === "number")
      .map((s: any) => ({ label: String(s.label), address_id: registerAddress(s.address).address_id }));
    return { phone, name: String(json.name), notes: json.notes ? String(json.notes) : undefined, saved };
  }

  async quote(req: QuoteRequest): Promise<Quote> {
    const { json } = await this.call<any>("POST", "/quotes", {
      pickup: wireAddress(req.pickup),
      dropoff: wireAddress(req.dropoff),
      pickup_at: req.when.asap ? null : req.when.at.toISOString(),
      vehicle_type: req.vehicle_type,
    });
    if (typeof json?.fare_gbp !== "number") throw new DispatchError("The booking system did not return a fare.", "unavailable");
    return { fare: json.fare_gbp, eta_minutes: typeof json.eta_minutes === "number" ? json.eta_minutes : null };
  }

  async createBooking(req: NewBooking): Promise<Booking> {
    const { json } = await this.call<any>("POST", "/bookings", {
      phone: toE164(req.phone),
      passenger_name: req.passenger_name,
      pickup: wireAddress(req.pickup),
      dropoff: wireAddress(req.dropoff),
      pickup_at: req.when.asap ? null : req.when.at.toISOString(),
      vehicle_type: req.vehicle_type,
      passengers: req.passengers,
      payment: req.payment,
      notes: req.notes ?? null,
      source: "ai-phone",
    });
    if (!json?.ref) throw new DispatchError("The booking system did not confirm the booking.", "unavailable");
    return this.toBooking(json, {
      phone: req.phone,
      passenger_name: req.passenger_name,
      pickup: req.pickup,
      dropoff: req.dropoff,
      pickup_time: req.when.label,
      pickup_at: req.when.asap ? null : req.when.at.getTime(),
      vehicle_type: req.vehicle_type,
      passengers: req.passengers,
      payment: req.payment,
      notes: req.notes,
      source: "ai",
      call_id: req.call_id,
    });
  }

  async activeBookings(phone: string): Promise<Booking[]> {
    const { json } = await this.call<any>("GET", `/bookings?phone=${encodeURIComponent(toE164(phone))}&active=true`);
    return (Array.isArray(json?.bookings) ? json.bookings : []).filter((b: any) => b?.ref && b?.pickup && b?.dropoff).map((b: any) => this.toBooking(b, { phone }));
  }

  async cancelBooking(ref: string, phone: string): Promise<Booking> {
    const { status, json } = await this.call<any>("POST", `/bookings/${encodeURIComponent(ref)}/cancel`, { phone: toE164(phone) });
    if (status === 404) throw new DispatchError(`No booking found with reference ${ref}.`);
    return this.toBooking({ ...json, status: "cancelled" }, { phone });
  }
}

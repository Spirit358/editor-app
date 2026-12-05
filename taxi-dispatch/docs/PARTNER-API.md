# Connecting other systems (the AI phone line)

Other systems book through the `/partner` door. It is the same five requests the AI phone line in `taxi-voice-demo` already speaks (its `docs/DISPATCH-API.md`), so the two connect with settings only:

In this project's `.env`:

```
PARTNER_API_KEY=<a long random key you make up>
```

In the phone line's `.env`:

```
DISPATCH_ADAPTER=http
DISPATCH_API_URL=https://<this system's address>/partner
DISPATCH_API_KEY=<the same key>
```

`npm test` proves this works: `test/phone-line.test.ts` runs the phone line's own, unchanged connector against this system (look up a caller, quote, book, list, cancel).

## Rules

- Every request carries `Authorization: Bearer <PARTNER_API_KEY>`. A missing or wrong key gets `401`. With no key set, the door is shut (`503`).
- Phone numbers are stored in international form (`+447700900123`); `07700 900123` is accepted too.
- Times are ISO 8601 (`2026-06-10T14:30:00Z`). `pickup_at: null` means as soon as possible.
- A refusal is `400` (or `403`/`404`) with `{ "message": "..." }`. The message is plain English, written to be read out to a caller.
- An address is `{ "label": "Leeds Railway Station", "lat": 53.795, "lng": -1.5476, "postcode": "LS1 4DY", "house": null }`. It must be inside the area the firm covers.

## The five requests

| Request | What it does | Reply |
|---|---|---|
| `GET /partner/callers/{phone}` | Looks up a customer | `{ name, notes?, saved: [{ label, address }] }`, or `404` for a new caller |
| `POST /partner/quotes` | Prices a journey: `{ pickup, dropoff, pickup_at, vehicle_type }` | `{ fare_gbp, eta_minutes }` (`eta_minutes` is `null` for pre-booked jobs, or when no car is free) |
| `POST /partner/bookings` | Books: the quote fields plus `{ phone, passenger_name, passengers, payment, notes, source }` | The booking (below) |
| `GET /partner/bookings?phone={phone}&active=true` | A caller's bookings ("where's my taxi?") | `{ bookings: [...] }` |
| `POST /partner/bookings/{ref}/cancel` | Cancels: `{ phone }` | The booking. `403` if it was made from a different number, `404` if there is no such booking |

`vehicle_type` is `saloon`, `estate`, `mpv` or `wav`. `payment` is `cash`, `card_in_car` or `account` (account only works for a caller the office has linked to an account). `source` is a short label such as `ai-phone`; the office sees it on every booking and in the reports.

A booking in a reply:

```json
{
  "ref": "NB-1001",
  "status": "driver_assigned",
  "phone": "+447700900123",
  "passenger_name": "Sarah Whitaker",
  "pickup": { "label": "Leeds Railway Station", "lat": 53.795, "lng": -1.5476, "postcode": "LS1 4DY", "house": null },
  "dropoff": { "label": "Headingley Stadium", "lat": 53.8175, "lng": -1.5822, "postcode": "LS6 3DP", "house": null },
  "pickup_at": null,
  "vehicle_type": "saloon",
  "passengers": 1,
  "payment": "card_in_car",
  "notes": "Main entrance",
  "fare_gbp": 9.6,
  "eta_minutes": 4,
  "driver": { "name": "Eddie", "car": "blue Toyota Corolla", "reg": "DEMO 05" },
  "created_at": "2026-06-10T13:00:00.000Z"
}
```

`status` is `booked` (looking for a driver), `driver_assigned`, `cancelled` or `completed`. `driver` appears once a driver has accepted.

When a booking for "now" arrives, the dispatcher has one go straight away instead of waiting for its next round, so the reply can already say a car is on its way if a driver accepts automatically. Otherwise the reply says `booked` and the caller is told a car is being found.

# Connecting a real dispatch system

The assistant never talks to a dispatch system directly. It calls a small adapter with five jobs:

| Job | Used for |
|---|---|
| Look up a caller by phone number | Greeting regulars by name, "home" and "work" |
| Quote a journey | Fare and arrival time |
| Create a booking | After the caller says yes |
| List a caller's active bookings | "Where's my taxi?" |
| Cancel a booking | Only for the phone number that made it |

The adapter interface is `DispatchAdapter` in `src/dispatch/types.ts`. Two are included:

- `mock.ts`: pretend dispatch for demos and tests.
- `http.ts`: a template that speaks the JSON contract below.

## Ready-made: our own dispatch system

The `taxi-dispatch` project next to this one already speaks the contract below. To connect the two, set in this project's `.env`:

```
DISPATCH_ADAPTER=http
DISPATCH_API_URL=https://<the dispatch system's address>/partner
DISPATCH_API_KEY=<the same value as its PARTNER_API_KEY>
```

Its tests run this project's `http.ts` against it unchanged (caller lookup, quote, book, list, cancel).

## Connecting someone else's system: two ways

1. **Build a small bridge.** A service that accepts the requests below and translates them to the dispatch vendor's API. Set `DISPATCH_ADAPTER=http`, `DISPATCH_API_URL` and `DISPATCH_API_KEY`. Nothing in this project changes.
2. **Write a native adapter.** Copy `http.ts`, call the vendor's API directly, and register it in `src/dispatch/index.ts`.

Either way you need the operator's dispatch vendor to grant API access. Ask early: this is usually the slowest part of the project.

## The contract (`DISPATCH_ADAPTER=http`)

All requests carry `Authorization: Bearer <DISPATCH_API_KEY>`. Phone numbers are in international format (`+447700900123`). Times are ISO 8601 in UTC. The assistant waits 4 seconds; after that, or on any 5xx reply, it apologises and puts the caller through to a person.

An address looks like this everywhere:

```json
{ "label": "14 Stainbeck Lane, Chapel Allerton, LS7", "lat": 53.831, "lng": -1.543, "postcode": "LS7", "house": "14" }
```

### `GET /callers/{phone}`

`200` for a known customer, `404` otherwise.

```json
{ "name": "Sarah Whitaker", "notes": "Pays by card", "saved": [ { "label": "Home", "address": { "label": "...", "lat": 53.83, "lng": -1.54, "postcode": "LS7 3QH" } } ] }
```

### `POST /quotes`

```json
{ "pickup": { }, "dropoff": { }, "pickup_at": null, "vehicle_type": "saloon" }
```

`pickup_at` is `null` for as soon as possible. `vehicle_type` is `saloon`, `estate`, `mpv` or `wav`.

Reply: `{ "fare_gbp": 12.40, "eta_minutes": 6 }` (`eta_minutes` may be `null` for pre-booked jobs).

### `POST /bookings`

```json
{ "phone": "+447700900123", "passenger_name": "Sarah Whitaker", "pickup": { }, "dropoff": { }, "pickup_at": null,
  "vehicle_type": "saloon", "passengers": 1, "payment": "card_in_car", "notes": "Main entrance", "source": "ai-phone" }
```

`payment` is `cash`, `card_in_car` or `account`.

Reply (must include `ref`):

```json
{ "ref": "VZ-1001", "status": "driver_assigned", "fare_gbp": 12.40, "eta_minutes": 6, "driver": { "name": "Sam", "car": "blue Toyota Corolla", "reg": "YA23 ABC" } }
```

`status` is `booked`, `driver_assigned`, `cancelled` or `completed`. `driver` and `eta_minutes` are optional.

### `GET /bookings?phone={phone}&active=true`

Reply: `{ "bookings": [ { "ref": "...", "status": "...", "pickup": { }, "dropoff": { }, "fare_gbp": 12.40, "eta_minutes": 4, "driver": { } } ] }`

Each booking must include `ref`, `pickup` and `dropoff`.

### `POST /bookings/{ref}/cancel`

Body: `{ "phone": "+447700900123" }`. The dispatch side must refuse if the booking was not made from that number.

`200` with the booking on success, `404` if there is no such booking, `4xx` with `{ "message": "..." }` to refuse. The message is read by the assistant, so write it in plain English.

## What the dispatch side must own

- **The fare.** The assistant never calculates one.
- **Driver allocation and tracking.**
- **Duplicate protection.** If the same booking arrives twice within a minute, return the first one.
- **The booking record of truth.** This system keeps its own copy for the dashboard and export.

## Testing a connection

`test/stubs.ts` contains a tiny pretend dispatch system that speaks this contract, and `test/tools.test.ts` ("HTTP dispatch adapter speaks the documented contract") runs the adapter against it. Point `DISPATCH_API_URL` at a test instance of the real bridge and make test calls from the browser console before using the phone line.

# Taxi dispatch system

A booking and dispatch system for a taxi or private hire firm, plus a test bench that plays whole days of bookings through different dispatch rules to find the best one.

It is our own system. It does the same kinds of job as the dispatch products firms buy today (Autocab, iCabbi, Cab9, Cordic and others), but shares no name, design or code with any of them, and has no connection to those companies.

**Status: a working system that has passed its own checks, but has never been used by a real firm.** See [What is proven and what is not](#what-is-proven-and-what-is-not).

## What is in it

| Part | Who uses it | Where |
|---|---|---|
| Controller's screen | The person taking calls and watching the fleet: live jobs, drivers, a map, new bookings, hand a job to a driver, cancel, switch on a busy uplift | `/` |
| Office | Drivers, vehicles, document expiry dates, accounts and invoices, fares, reports, driver statements, spreadsheet export | `/office` |
| Driver app | A web page for the driver's phone: go on shift, accept or decline offers, work a job step by step, today's takings | `/driver` |
| Passenger booking page | Price, book, follow the car, cancel. No login | `/book` |
| Phone line connection | Lets the AI phone line (`../taxi-voice-demo`) price and book straight into this system | `/partner` ([guide](docs/PARTNER-API.md)) |
| Test bench | Compares dispatch rules over pretend days, or a firm's real bookings | `npm run backtest` ([results](docs/BACKTEST.md)) |

## What it looks like

The controller's screen with the pretend fleet running, and the driver app part-way through a job (all names and numbers are made up):

![Controller's screen: new booking form, live jobs, map and drivers](docs/screenshots/controller.png)

<img src="docs/screenshots/driver-app.png" alt="Driver app on a phone: the current job, with the passenger, pickup, drop-off and fare" width="320">

## Try it

You need [Node.js](https://nodejs.org) version 22.13 or newer.

```
npm install
cp .env.example .env        # then open .env and set ADMIN_PASSWORD
DEMO_FLEET=true npm start
```

Then open:

- `http://localhost:3100/` and log in. With `DEMO_FLEET=true`, pretend drivers come on shift and pretend passengers book, so the screen is busy within a few seconds.
- `http://localhost:3100/driver` on a phone (or a narrow browser window). Demo drivers are `D01` to `D20`, PIN `1234`. `D20` has an expired badge on purpose, to show what a blocked driver sees. Run without `DEMO_FLEET` if you want to be the driver yourself, otherwise the pretend drivers take the work.
- `http://localhost:3100/book` to book as a passenger.

Everything in the demonstration is made up: the firm ("Northbank Cars"), the drivers, the number plates, the customers and their phone numbers.

## How jobs are handed out

This is the heart of a dispatch system, and the products on the market do it in different ways. We built the five main ways, then tested them against each other on the same days:

| Rule | How it works | Who does it this way |
|---|---|---|
| Nearest car | The car that can get there soonest | The simple default everywhere |
| Zone queue | The city is split into zones; the driver who has waited longest in the pickup's zone gets the job | The traditional taxi-office method |
| Area queue | The longest-waiting driver within a few minutes of the pickup | The "plot around every booking" approach |
| Nearest, with a fairness bonus | Nearest car, but a driver who has waited a long time gets a small head start | ETA dispatch with driver wait-time weighting |
| Batch matching | Every few seconds, look at all waiting jobs and all free cars together and choose the pairing with the least total driving | The ride-hailing apps |

and three extras that can be added to any of them:

- **Chaining:** offer a job to a driver who is about to drop off nearby, not only to empty cars.
- **Just-in-time release:** send a pre-booked job to drivers only when the nearest car needs to set off, instead of a fixed 10 or 15 minutes ahead, so cars are not tied up waiting.
- **How often to match:** every 10, 20 or 30 seconds.

**The winner was a blend:** batch matching every 20 seconds, with a small fairness bonus, chaining for cars within 3 minutes of dropping off, and just-in-time release. It was chosen from 180 blends on practice days and then scored on 15 fresh days it had not seen. Against plain nearest-car it:

- completed 1 more job on an ordinary weekday, 9 more on a busy Saturday, and 28 more on a weekday short of drivers;
- had pre-booked cars there on time 3.5 to 10 points more often;
- scored better on all 15 of the 15 days.

The two "queue" rules did worse than nearest-car on jobs completed and on empty miles, though they share work between drivers more evenly. Full tables are in [docs/BACKTEST.md](docs/BACKTEST.md).

The live system uses the winning rule (it reads `src/chosen-strategy.json`). The test bench and the live system run the same rule code (`src/strategies.ts`), so what was tested is what dispatches.

### Test it on a firm's real bookings

The pretend days are plausible but invented. The honest test is a real firm's bookings:

```
npm run backtest -- --replay bookings.csv --drivers 150
```

The file needs the columns `requested_at, pickup_at, pickup_lat, pickup_lng, dropoff_lat, dropoff_lng` (times as HH:MM, one working day from 06:00 to 06:00) and optionally `vehicle`. The result is written to `docs/BACKTEST-your-bookings.md`. Add `--tune` to search for the best blend for that firm (about 10 minutes).

## What it does

**Bookings.** Now or up to 90 days ahead; four vehicle types (standard, estate, six-seater, wheelchair accessible); cash, card in the car, or on account; notes for the driver. A party of five or six is given a six-seater automatically; six is the most one booking can carry. A customer is remembered by phone number.

**Fares.** Flag fall plus a price per mile, a minimum fare, night rate, special days (Christmas Day and so on), fixed prices between areas (for example city centre to the airport), an airport pickup fee, a multiplier for larger vehicles, account discounts, a waiting charge after five free minutes, and a busy uplift the controller can switch on, with a cap. Every quote comes with a line-by-line breakdown. The office can change all of it without a programmer.

**Dispatch.** Offers go to the driver's phone with a countdown. If the driver says no or does not answer, the job goes to the next best driver and the first is not asked again. A wheelchair job only goes to a wheelchair car. The controller can give any job to any driver by hand, or take it back. Jobs nobody has taken are flagged for the controller after 8 minutes (or 5 minutes before a pre-booked pickup).

**Compliance.** Each driver and vehicle has documents with expiry dates (badge, licence, MOT, insurance, plate). A driver with an expired document, no vehicle, or a suspension cannot go on shift and cannot be given work, and is taken off shift automatically if a document runs out. The office sees the reason.

**Money.** Driver statements for any period (fares, cash and card paid to the driver, account work, the firm's commission, who owes whom). Invoices for account customers, with each journey billed once only. A report of bookings, completed jobs, takings, waiting times, pre-booked punctuality and where bookings came from (controller, web, AI phone line). A spreadsheet export of every booking.

**History.** Every booking keeps a timed record of what happened to it: created, offered, declined, assigned, arrived, on board, completed.

## Connecting the AI phone line

The AI phone line in `../taxi-voice-demo` connects with three settings and no code changes. See [docs/PARTNER-API.md](docs/PARTNER-API.md). Bookings it takes show in the controller's list like any other, marked `ai-phone`.

## Security

- The controller and office screens need the password in `ADMIN_PASSWORD`. With no password set they only open on the computer the system runs on.
- Each driver logs in with their call sign and a PIN. PINs are stored scrambled. Six wrong tries locks that call sign out for 15 minutes (correct logins never count). Resetting a PIN signs the driver out everywhere.
- A passenger follows their booking with a secret link; a booking reference alone shows nothing.
- The phone line needs its own key, and can only cancel a booking from the phone number that made it.
- Login, PIN, search, quote and booking requests are rate-limited (a passenger connection can make 10 bookings an hour).
- The pages load no code from other websites.

Before putting it on the internet: set `ADMIN_PASSWORD` and `PUBLIC_URL`, run it behind HTTPS, set `TRUST_PROXY=true` if your hosting uses a proxy, set `SEED_DEMO_DATA=false` and `DEMO_FLEET=false`, and back up the `data` folder.

## What is proven and what is not

Proven by the checks in this project (`npm test`, 45 checks):

- Fares add up, including every surcharge and discount.
- Each dispatch rule picks the car it should; the batch pairing is checked against trying every possible pairing.
- A job can go from booking to drop-off through the real screens' connections: offered, declined, timed out, given by hand, arrived, on board, completed, with the waiting charge.
- Chaining and just-in-time release work in the live system, not only in the test bench.
- Blocked drivers cannot work. Invoices cannot bill a journey twice.
- None of the four doors opens without its key.
- The AI phone line's own connector books, lists and cancels through this system.

Not proven:

- **It has never run a real shift.** No real drivers, passengers or controllers have used it.
- **The backtest days are invented**, and so are driver and passenger behaviour (how often drivers decline, how long passengers wait). The ranking of the rules is more trustworthy than the exact numbers.
- **Journey times are estimates** from straight-line distance and typical speeds for the time of day. There is no road map, live traffic or turn-by-turn routing. A real system needs a routing service behind `driveMinutes` in `src/geo.ts`.

## What it does not do yet

- **Full address search.** It knows well-known Leeds places and any full UK postcode. Street-level search needs a licensed address service (connect it in `src/places.ts`).
- **Checking a passenger's phone number.** The booking page takes the number on trust (it does not text a code), so a firm may want that added before advertising the page widely.
- **Card payments.** "Card in car" assumes the driver has their own card reader.
- **Phone apps.** The driver app is a web page. It works on any phone, but the screen has to stay on for the driver's position to keep updating. A proper app from the app stores would fix that.
- **Cancellation and no-show fees.** The fee can be set in the fares, and no-shows are recorded, but nothing is charged for them yet.
- **Texts to passengers** ("your driver is outside"), flight tracking, sharing work with other firms, and school-run or contract scheduling.
- **A map with streets.** The controller's map is a simple diagram of areas, cars and jobs.
- **More than one office or firm** in the same installation.

A firm also has duties this software does not take care of by itself: operator licence conditions from the council (including how long booking records are kept), data protection for customer records, and telling callers if calls are recorded.

## For developers

```
npm test            # all checks
npm run check       # type check
npm run backtest    # re-score the rules on fresh pretend days (about 5 minutes)
npm run backtest -- --tune   # search 180 blends and save the winner (10 to 20 minutes)
```

| File | What it holds |
|---|---|
| `src/strategies.ts` | The five dispatch rules and the pairing method. Shared by the live system and the test bench |
| `src/sim.ts`, `src/backtest.ts` | The pretend day, the scoring, the search and the report |
| `src/engine.ts` | The working rules: bookings, offers, job steps, statements, invoices |
| `src/pricing.ts` | Fares |
| `src/store.ts` | The database (one SQLite file in `DATA_DIR`) |
| `src/server.ts` | The web server and its four doors |
| `src/places.ts`, `src/geo.ts` | Address lookup, areas, distances and journey times |
| `src/seed.ts`, `src/demo-fleet.ts` | Made-up demonstration data and the pretend fleet |
| `public/` | The screens |

No outside services are needed except postcode lookup (postcodes.io, free). The only installed packages are for running TypeScript.

# AI order line for skip hire, dumpster rental and rubbish removal

An AI phone assistant for a small waste firm. It answers every call, day and night, and does what the person in the yard office would do:

| It can | How |
|---|---|
| **Recommend a size and give a price** | From the firm's own price list, by postcode or zip code. Adds permits, delivery surcharges and extra-charge items (mattresses, fridges). |
| **Book a skip or dumpster** | Checks the diary, takes the address and placement, reads the order back, books it after a yes. |
| **Book a clearance (junk removal)** | Estimates the load from what the caller describes. The crew confirm the price on site. |
| **Arrange a collection or an exchange** | For a container already out. Tells the caller about extra-day charges before they agree. |
| **Answer "when is it coming?"** and cancel orders not yet delivered | Only for the caller's own orders. |
| **Refuse what the firm cannot take** | Asbestos, gas bottles, liquids and so on, with advice on where they can go. |
| **Take a message or put the caller through** | Complaints, trade accounts, discounts and anything unusual go to a person in office hours, or become a call-back message out of hours. |
| **Tell the owner** | A text for every order, a dashboard with the day's jobs, and a feed to a spreadsheet or job software. |

One file describes each business: sizes, prices, area, hours, rules. Two examples are included:

- `profiles/uk-skip-hire.json`: a Leeds skip hire and rubbish clearance firm (pounds, postcodes, council road permits).
- `profiles/us-dumpster-rental.json`: a Texas dumpster rental and junk removal firm (dollars, zip codes, tonnage allowances).

The business names, prices and customers in them are made up. See [docs/BUSINESS-PROFILE.md](docs/BUSINESS-PROFILE.md) to set up a real firm, and [docs/GO-LIVE.md](docs/GO-LIVE.md) to put it on a real phone number.

Who to sell it to first: `pitch/outreach/` has a ranked list of 100 UK firms with a message for each, and the plan for contacting them. `npm run demo-profile -- 7` makes a demonstration that answers in the name of firm number 7 on that list.

What to charge for it: `pitch/pricing-survey.html` is the source of a pricing survey page (four questions for firm owners, and the price range their answers point to). It saves answers only when opened as a published Claude artifact.

## Try it on your computer

You need [Node.js](https://nodejs.org) 22.13 or newer and an Anthropic API key from [console.anthropic.com](https://console.anthropic.com).

```bash
cd waste-voice-agent
npm install
cp .env.example .env      # then paste your key into ANTHROPIC_API_KEY
npm start
```

Open **http://localhost:3000** in **Chrome or Edge** and allow the microphone.

- **Test console** (`/`): talk to the assistant without a phone. Orders and messages appear as it takes them, with each step it took and what the call cost.
- **Orders and calls** (`/admin`): what the owner uses. The day's jobs, containers out on site, people to ring back, callers who got a price but did not book, transcripts, and the AI on/off switch.

For the US version, set `BUSINESS_PROFILE=profiles/us-dumpster-rental.json` in `.env` and restart.

The demo has three callers: one with a container on site (try "my skip's full"), one with a delivery booked (try "when's it coming?"), and a new caller. What the assistant offers depends on whether the office is open at the moment you test: out of hours it takes messages where it would otherwise put the caller through.

## How it fits together

```
Caller ──► Twilio number ──► POST /twilio/voice      "what do I do with this call?"
                              ◄── connect to /twilio/relay, greet the caller
           Twilio speech ◄──► /twilio/relay           caller's words in, assistant's words out
                              POST /twilio/handoff    "session over": hang up, or ring the office

profiles/         one file per business: sizes, prices, area, hours, rules
src/agent.ts      the assistant: instructions, actions, guardrails
src/pricing.ts    prices, service area and the diary
src/twilio.ts     the phone line
src/store.ts      orders, customers, calls, transcripts, reports
src/notify.ts     texts to the owner and the order feed
src/server.ts     web server, dashboard, test console
public/           the pages
```

The assistant never works out a price or a date itself. Prices come from the profile through a quote, the order is booked at the quoted price, and dates are checked against opening days, the same-day cut-off, permit waiting time and how many jobs a day the firm can do.

## Checks

```bash
npm test        # 42 checks, no API key or phone line needed
npm run check   # TypeScript
```

The tests cover the UK and US profiles and include a simulated phone call: the test plays the part of Twilio and a script plays the part of Claude.

## What is and is not proven

- **Tested here:** every action and guardrail on both profiles, the phone-line logic against a simulated Twilio, both pages in a browser.
- **Not yet tested against the real services:** a live Twilio call and a live Claude conversation. No keys for either were available when this was built. Do both before showing anyone, and expect to adjust the wording of the instructions after hearing real calls.
- **Not connected:** card payments (the assistant never takes card details; "payment link" means the office sends one), lorry tracking, and any particular job-management software. New orders go out as a text, on the dashboard, and as JSON to a web address you choose.

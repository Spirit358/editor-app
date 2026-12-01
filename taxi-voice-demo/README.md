# AI booking line demo

A working demo of an AI phone assistant for a Leeds private hire operator. You talk to it in the browser as if you were ringing the booking line. It finds the address, quotes a fare, reads the booking back, books it, and the job appears on a live dispatch board next to the call. A savings calculator for the pitch is included at `/calculator.html`.

The booking system behind it is a **mock**: fictional customers and drivers, a made-up tariff, and approximate Leeds locations. The AI part is real: it uses Claude through the Anthropic API.

## Run it

You need [Node.js](https://nodejs.org) 22 or newer and an Anthropic API key from [console.anthropic.com](https://console.anthropic.com).

```bash
cd taxi-voice-demo
npm install
cp .env.example .env      # then paste your key into ANTHROPIC_API_KEY
npm start
```

Open **http://localhost:3000** in **Chrome or Edge** (they have the speech recognition the demo uses) and allow the microphone.

Settings in `.env`:

| Setting | What it does |
|---|---|
| `OPERATOR_NAME` | The name the assistant answers with, e.g. "Leeds Cars". |
| `VOICE_AGENT_MODEL` | `claude-opus-5-5` (default, best impression) or `claude-haiku-5-5` (the cheap model the pitch costs assume). |
| `VOICE_AGENT_EFFORT` | `low` (default) keeps replies quick. |

## Running the demo in a meeting

1. Pick who is calling. Each caller shows a different part of the system:
   - **Sarah Whitaker**, a regular. Caller ID brings up her saved home and work addresses, so "from home to work" just works.
   - **Dev Patel**, who has a car on the way. The assistant opens with "Are you calling about your car to Leeds Railway Station?" Try "where's my taxi?" or "cancel it".
   - **New caller**, an unknown number. Try "3 Station Road": there are two in Leeds (Horsforth and Crossgates), and the assistant asks which one.
2. Press **Start call** and talk. The assistant listens again automatically after each reply.
3. Point at the right-hand side as you go. The booking lands on the dispatch board, "What the AI did" shows each step, and the meter shows what that call cost.
4. Show the safety rails. Say "my driver was rude" and it passes you to a person with a one-line summary. Say "I left my phone in a cab" and it logs lost property.
5. If the microphone plays up, use the **Things to try** buttons or type instead.

## What it handles

- Bookings now or later, with read-back and a clear yes before anything is booked
- Local names: "Jimmy's", "the LGI", "LBA", "the Original Oak", "Headingley Stadium", "Elland Road" and more
- Fare quotes and arrival times from the fare engine only, never made up
- "Where's my car?", cancellations (only for bookings made from the same number), lost property
- Handing over to a person for complaints, emergencies, accounts, vulnerable passengers, or when it can't understand the caller

## Costs while demoing

Each turn sends a few thousand tokens. On `claude-opus-5-5`, a 2-minute demo call costs a few pence. On `claude-haiku-5-5` it is a fraction of a penny. The meter in the app shows the estimate live.

## How it fits together

```
Browser (speech in/out, phone panel, dispatch board)
   │  POST /api/calls, /api/calls/:id/turn (streamed replies)
   ▼
src/server.ts  ──►  src/agent.ts  (Claude, tools, guardrails)
                        │
                        ├─ src/gazetteer.ts  (Leeds address finder)
                        └─ src/dispatch.ts   (mock bookings, fares, drivers)
```

For a real deployment, `dispatch.ts` is replaced by the operator's dispatch API, `gazetteer.ts` by a proper address database, and the browser's speech by a phone line (for example Twilio) with production speech-to-text and text-to-speech.

## Checks

```bash
npm test        # the booking tools and guardrails (no API key needed)
npm run check   # TypeScript
```

# AI booking line

An AI phone assistant for a Leeds private hire operator. It answers the booking line, takes bookings, quotes fares, tells callers where their car is, cancels bookings, logs lost property, and puts callers through to a person when it should.

| Part | What it does |
|---|---|
| **Phone line** | Real calls through Twilio. Speech in and out, interruptions, "press 0 for a person", confirmation texts. |
| **Assistant** | Claude, working through a fixed set of actions. It reads every booking back and waits for a yes. It only quotes fares the dispatch system returned. |
| **Addresses** | Leeds landmarks, pubs and local names ("Jimmy's", "the LGI"), plus any UK postcode with a house number. |
| **Dispatch connection** | A pluggable adapter. A built-in mock for demos, and an HTTP template for a real system ([docs/DISPATCH-API.md](docs/DISPATCH-API.md)). |
| **Handover to people** | Complaints, emergencies, accounts, repeated misunderstandings and system faults go to the human line with a one-line summary. If the AI fails, the caller is transferred, not dropped. |
| **Dashboard** | Calls, transcripts, results, cost per call, an on/off switch, and a bookings export. Password protected. |
| **Records** | Bookings, call results and transcripts in a database, deleted automatically after the retention periods you set. |

Going live with a real phone number: **[docs/GO-LIVE.md](docs/GO-LIVE.md)**.

## Try it on your computer

You need [Node.js](https://nodejs.org) 22.13 or newer and an Anthropic API key from [console.anthropic.com](https://console.anthropic.com).

```bash
cd taxi-voice-demo
npm install
cp .env.example .env      # then paste your key into ANTHROPIC_API_KEY
npm start
```

Open **http://localhost:3000** in **Chrome or Edge** and allow the microphone. This is the test console: you talk to the same assistant that answers the phone, without needing a phone line.

- **Test console** (`/`): make a call, watch bookings land on the live board, see each step the AI took and what the call cost.
- **Calls and reports** (`/admin`): results, transcripts, the AI on/off switch, bookings export.
- **Savings calculator** (`/calculator.html`): the pitch calculator.

With the mock dispatch system there are three test callers:

- **Sarah Whitaker**, a regular. "From home to work" works straight from her caller ID.
- **Dev Patel**, who has a car on the way. The assistant opens with "Are you calling about your car to Leeds Railway Station?"
- **New caller**. Try "3 Station Road": there are two in Leeds, and the assistant asks which one.

## Settings

Everything is set in `.env`. The file `.env.example` lists every setting with a comment. The main ones:

| Setting | What it does |
|---|---|
| `ANTHROPIC_API_KEY` | Lets the assistant think. |
| `OPERATOR_NAME` | The name it answers with. |
| `VOICE_AGENT_MODEL` | `claude-opus-5-5` (default) or `claude-haiku-5-5` (cheaper, usually quicker to reply). |
| `PUBLIC_URL`, `TWILIO_AUTH_TOKEN` | Turn the phone line on. |
| `ADMIN_PASSWORD` | Dashboard password. Required once `PUBLIC_URL` is set. |
| `HUMAN_TRANSFER_NUMBER` | Where calls go when the AI hands over, is switched off, or fails. |
| `DISPATCH_ADAPTER` | `mock`, or `http` for a real dispatch system. |

## How it fits together

```
Caller ──► Twilio number ──► POST /twilio/voice      "what do I do with this call?"
                              ◄── connect to /twilio/relay, greet the caller
           Twilio speech ◄──► /twilio/relay           caller's words in, assistant's words out
                              POST /twilio/handoff    "session over": hang up, or dial the human line

src/twilio.ts    the phone line
src/agent.ts     the assistant: instructions, actions, guardrails
src/gazetteer.ts address finder
src/dispatch/    mock.ts (pretend dispatch), http.ts (template for a real one)
src/store.ts     bookings, calls, transcripts, reports, retention
src/server.ts    web server, dashboard, test console
public/          the pages
```

## Checks

```bash
npm test        # 32 checks, no API key or phone line needed
npm run check   # TypeScript
```

The tests include a simulated phone call: the test plays the part of Twilio and a script plays the part of Claude.

## What is and is not proven

- **Tested here:** every action and guardrail, the phone-line logic against a simulated Twilio, the dashboard in a browser, production startup.
- **Not yet tested against the real services:** a live Twilio call and a live Claude conversation. Do both before showing anyone. The Twilio parts follow Twilio's ConversationRelay documentation, but the first real call may still need small fixes.
- **Not real yet:** the dispatch connection. The mock makes up drivers and fares. See [docs/DISPATCH-API.md](docs/DISPATCH-API.md).

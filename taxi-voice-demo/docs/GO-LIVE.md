# Going live

How to put the booking line on a real phone number, and what to check before real customers reach it.

## 1. What you need

| Thing | Where | Notes |
|---|---|---|
| Anthropic API key | console.anthropic.com | Pay as you go. |
| Twilio account | twilio.com | Upgrade from the free trial, or callers hear a trial message. |
| A UK phone number on Twilio | Twilio console | UK numbers need a "regulatory bundle": business name, address and proof. Approval can take a few days, so start this first. |
| Somewhere to run the server | Any host that runs a Docker container with a permanent disk | A `Dockerfile` and a starting `fly.toml` (Fly.io, London) are included. |
| The human line number | The operator | Where calls go when the AI hands over or fails. |

## 2. Put the server online

The server is one container with one disk for its database. **Run exactly one copy.** Calls in progress and the database live on that one machine.

Using Fly.io as the example (from the `taxi-voice-demo` folder):

```bash
fly launch --no-deploy            # choose a name; keep the included fly.toml
fly volumes create booking_data --region lhr --size 1
fly secrets set ANTHROPIC_API_KEY=... ADMIN_PASSWORD=... TWILIO_ACCOUNT_SID=... TWILIO_AUTH_TOKEN=... \
  PUBLIC_URL=https://YOUR-APP.fly.dev HUMAN_TRANSFER_NUMBER=+44... TWILIO_SMS_FROM=+44... OPERATOR_NAME="..."
fly deploy
```

Then open `https://YOUR-APP.fly.dev/admin` (user name `admin`, your password). The status chips at the top show what is connected and what is missing.

`PUBLIC_URL` must be exactly the address Twilio will call, starting with `https://`. If it is wrong, every call is rejected and the log says "bad signature".

## 3. Connect the Twilio number

In the Twilio console:

1. **Accept the AI features addendum.** ConversationRelay will not work until it is accepted. At the time of writing it is under Voice → Settings → General.
2. **Point the number at the server.** Phone Numbers → Active numbers → your number → Voice configuration:
   - "A call comes in": Webhook, `https://YOUR-APP.fly.dev/twilio/voice`, HTTP POST.
   - "Primary handler fails": a TwiML Bin containing `<Response><Dial>+44 the human line</Dial></Response>`. This is the safety net if the server is down.
3. **For confirmation texts**, the number in `TWILIO_SMS_FROM` must be able to send SMS.

Optional voice settings in `.env`: `TTS_PROVIDER`, `TTS_VOICE`, `STT_PROVIDER`, `STT_MODEL`. Leave them empty to use Twilio's defaults, then try British voices and pick one. An invalid combination stops calls connecting, so change one thing at a time and ring the number after each change.

## 4. Test before anyone else rings it

Ring the number yourself and work through this list. Read each transcript afterwards in the dashboard.

- [ ] It answers, greets you, and you can interrupt it mid-sentence.
- [ ] Book a taxi from a landmark ("the LGI") and from a house number plus postcode.
- [ ] It reads the booking back and only books after you say yes.
- [ ] The booking appears on the dashboard, and the text arrives.
- [ ] "Where's my taxi?" from the same phone gives the right booking.
- [ ] Cancel the booking.
- [ ] Press 0: you reach the human line.
- [ ] Say you want to complain: you reach the human line.
- [ ] Say nothing: it asks if you are there, then ends the call.
- [ ] Ring from a withheld number: it asks for a contact number.
- [ ] Switch "AI answering" off on the dashboard and ring: you go straight to the human line.
- [ ] Stop the server and ring: Twilio's fallback sends you to the human line.
- [ ] Try it with background noise, on speakerphone, and with a few different accents.
- [ ] Time the pauses. If replies feel slow, set `VOICE_AGENT_MODEL=claude-haiku-5-5` and compare.

## 5. Send real calls to it gradually

Do not replace the main number on day one. The operator keeps their number and forwards a slice of calls to the Twilio number:

1. **Out of hours or overflow only.** Forward on busy or no answer from the existing phone system. Callers who would have waited or rung off get the AI.
2. **Watch the dashboard daily.** "Handled by the AI" and "passed to a person" are the numbers that matter. Read the transcripts of every call that was passed on or hung up.
3. **Widen it** once the transcripts look right.

The dashboard's off switch sends every call to the human line immediately. Use it the moment something looks wrong.

## 6. Connect the real dispatch system

Until this is done, bookings only exist in this system. See [DISPATCH-API.md](DISPATCH-API.md). For a pilot before integration, one workable stopgap is for a controller to watch the dashboard and key AI bookings into dispatch by hand. That only suits low volumes.

## 7. Data protection and licensing

This system handles names, phone numbers, addresses and what people say on the phone. Before real callers use it, the operator (as data controller) and you (as their processor) need:

- **A data processing agreement** between you and the operator.
- **A data protection impact assessment.** New technology handling voice data at scale calls for one.
- **Callers told at the start.** The greeting says it is an automated assistant and gives the `PRIVACY_NOTICE` line. Agree the wording with the operator and add it to their privacy policy.
- **A list of the companies that process the data:** Twilio (calls, speech, texts), Anthropic (the conversation text), your host (the database), and the postcode lookup service (postcodes only). Check each one's terms and where they process data.
- **Retention.** Transcripts are deleted after `TRANSCRIPT_RETENTION_DAYS` (default 30). Bookings are deleted after `BOOKING_RETENTION_DAYS` (default 400). Set these to match the operator's licence conditions and policy.
- **Booking records for the council.** Private hire operators must keep a record of every booking. The dashboard exports AI bookings as a spreadsheet file. Check the exact fields and retention against the operator's Leeds City Council licence conditions.
- **Insurance.** Professional indemnity and cyber cover for you.

Two security points to tell the operator:

- **Caller ID can be faked.** The assistant treats the calling number as the caller's identity for "where's my taxi" and cancellations, as human call handlers generally do. It reveals the driver's first name, car and registration to that number. Anything more sensitive goes to a person.
- **The dashboard password protects customer data.** Use a long one and share it with as few people as possible.

## 8. Known limits

- **Not yet proven on a live call.** The phone-line code is tested against a simulation of Twilio, not Twilio itself. Budget time for fixes after the first real calls.
- **Addresses.** Landmarks and main streets are a starter list of about 40. Everything else needs a postcode and house number. For street-level search across Leeds, connect a licensed address database (Royal Mail PAF or OS Places) in `src/gazetteer.ts`.
- **One server.** No automatic failover between servers. Twilio's fallback to the human line covers outages.
- **English only.**
- **No audio recording.** Only the text transcript is kept. If the operator wants audio, that is a Twilio setting and a separate data protection decision.
- **Payments.** It never takes card details by phone.

## 9. Running costs

Rough figures per minute of call: Twilio ConversationRelay about $0.07, the UK phone line about $0.01, and the AI model from a fraction of a penny (Haiku) to one or two pence (Opus). The dashboard shows an estimated cost for every call using `VOICE_USD_PER_MINUTE`. Check current prices with Twilio and Anthropic before quoting.

# Going live

How to put the order line on a real phone number for one firm, and what to check before their customers reach it.

## 1. What you need

| Thing | Where | Notes |
|---|---|---|
| The firm's business profile | [BUSINESS-PROFILE.md](BUSINESS-PROFILE.md) | Their sizes, prices, area and hours. Agree it with the owner in writing: the assistant quotes exactly what is in the file. |
| Anthropic API key | console.anthropic.com | Pay as you go. |
| Twilio account | twilio.com | Upgrade from the free trial, or callers hear a trial message. |
| A phone number on Twilio | Twilio console | UK numbers need a "regulatory bundle" (business name, address and proof), which can take a few days. US local numbers are usually instant, but sending texts from one needs A2P 10DLC registration, which can take a week or more. Start both early. |
| Somewhere to run the server | Any host that runs a Docker container with a permanent disk | A `Dockerfile` and a starting `fly.toml` are included. |
| The firm's own number | The owner | Where calls go when the AI hands over or fails: the office line or the owner's mobile. |

Run one server per firm. Each has its own profile, phone number, database and dashboard password.

## 2. Put the server online

The server is one container with one disk for its database. **Run exactly one copy.**

Using Fly.io as the example (from the `waste-voice-agent` folder):

```bash
fly launch --no-deploy            # choose a name; keep the included fly.toml
fly volumes create order_data --region lhr --size 1
fly secrets set ANTHROPIC_API_KEY=... ADMIN_PASSWORD=... TWILIO_ACCOUNT_SID=... TWILIO_AUTH_TOKEN=... \
  PUBLIC_URL=https://YOUR-APP.fly.dev HUMAN_TRANSFER_NUMBER=+44... TWILIO_SMS_FROM=+44... OWNER_ALERT_NUMBER=+44... \
  BUSINESS_PROFILE=profiles/your-firm.json SEED_DEMO_DATA=false
fly deploy
```

Then open `https://YOUR-APP.fly.dev/admin` (user name `admin`, your password). The chips at the top show what is connected and what is missing.

`PUBLIC_URL` must be exactly the address Twilio will call, starting with `https://`. If it is wrong, every call is rejected and the log says "bad signature".

## 3. Connect the Twilio number

In the Twilio console:

1. **Accept the AI features addendum.** ConversationRelay will not work until it is accepted. At the time of writing it is under Voice → Settings → General.
2. **Point the number at the server.** Phone Numbers → Active numbers → your number → Voice configuration:
   - "A call comes in": Webhook, `https://YOUR-APP.fly.dev/twilio/voice`, HTTP POST.
   - "Primary handler fails": a TwiML Bin containing `<Response><Dial>+44 the firm's own number</Dial></Response>`. This is the safety net if the server is down.
3. **For texts**, the number in `TWILIO_SMS_FROM` must be able to send SMS.

Optional voice settings in `.env`: `TTS_PROVIDER`, `TTS_VOICE`, `STT_PROVIDER`, `STT_MODEL`. Leave them empty to use Twilio's defaults, then try voices and pick one with the owner. An invalid combination stops calls connecting, so change one thing at a time and ring the number after each change.

## 4. Test before any customer rings it

Ring the number yourself and work through this list, once in office hours and once out of hours. Read each transcript afterwards in the dashboard.

- [ ] It answers, greets you, and you can interrupt it mid-sentence.
- [ ] Ask for a price with only a rough idea of the job. It recommends a size and asks for the postcode.
- [ ] The price matches the firm's price list, in three postcodes: central, surcharge zone, outside the area.
- [ ] Book one. It reads the order back and only books after you say yes.
- [ ] The order is on the dashboard, the confirmation text arrives, and the owner's alert text arrives.
- [ ] Ask for a container on the road. The permit rule in the profile is applied.
- [ ] Ask to put something prohibited in. It says no.
- [ ] Mark the order Delivered on the dashboard, ring back from the same phone and ask for a collection.
- [ ] Ring from a different phone about that order. It asks for the reference and postcode.
- [ ] Ask for a discount. It takes a message.
- [ ] Complain. In hours you reach the firm's number; out of hours it takes a message.
- [ ] Press 0.
- [ ] Say nothing: it asks if you are there, then ends the call.
- [ ] Ring from a withheld number: it asks for a contact number.
- [ ] Switch "AI answering" off on the dashboard and ring: you go straight to the firm's number.
- [ ] Stop the server and ring: Twilio's fallback sends you to the firm's number.
- [ ] Try it from a van with the engine running, on speakerphone, and with a few different accents.
- [ ] Time the pauses. If replies feel slow, set `VOICE_AGENT_MODEL=claude-haiku-5-5` and compare.

## 5. Send real calls to it gradually

The firm keeps its number. Their phone provider forwards calls to the Twilio number:

1. **Missed calls first.** Forward on busy or no answer. Callers who would have got voicemail, or rung a competitor, get the AI. Nothing changes for calls the firm answers. This is also the easiest thing to sell: it only handles calls they were losing.
2. **Then evenings and weekends.** Forward everything outside office hours.
3. **Then everything**, if the owner wants the phone to stop ringing in the cab.

Read the transcripts every day for the first two weeks. "Given a price, did not book" on the dashboard is a list of people worth ringing back.

The dashboard's off switch sends every call to the firm's number immediately. Show the owner where it is.

## 6. Keep the diary true

The assistant only knows what is in its order book. For its answers to stay right:

- Staff press **Delivered**, **Collected** or **Done** on the dashboard as jobs happen.
- Orders the firm takes itself (walk-ins, its own website, calls it answers) are **not** in the order book. Until they are, the assistant can offer a day that is really full, and cannot help those customers with a collection except by taking a message. Set `daily_job_capacity` to the share of the day you are happy for the AI to fill, and plan a proper link to the firm's job software if they have one.

## 7. Data protection and the rules of the trade

This system handles names, phone numbers, addresses and what people say on the phone. Before real callers use it:

- **A written agreement** between you and the firm covering what you process for them.
- **Callers told at the start.** The greeting says it is an automated assistant and gives the `PRIVACY_NOTICE` line. Agree the wording with the owner.
- **A list of the companies that process the data:** Twilio (calls, speech, texts), Anthropic (the conversation text), your host (the database), and anything the order feed sends to.
- **Retention.** Transcripts are deleted after `TRANSCRIPT_RETENTION_DAYS` (default 30). Finished orders after `ORDER_RETENTION_DAYS` (default 800).
- **UK:** you and the firm fall under UK GDPR, so add a data processing agreement and, for voice at this scale, a data protection impact assessment. The firm must hold a waste carrier registration and give waste transfer notes: the assistant does not issue paperwork, it takes a message if asked.
- **US:** call-recording and automated-call rules vary by state, and texts to customers fall under the TCPA. The assistant only texts a customer about an order they just placed on that call. Check the wording and the state rules with the firm's adviser.
- **Insurance.** Professional indemnity and cyber cover for you.

Two things to tell the owner:

- **Caller ID can be faked.** The assistant treats the calling number as the caller's identity, as office staff generally do. From another number it asks for the order reference and postcode. It can book a collection or cancel an undelivered order on that basis; anything about money goes to a person.
- **The assistant can be wrong about size.** It recommends from what the caller describes. The profile's wording ("holds about 60 bin bags") is what it relies on, so make it accurate.

## 8. Known limits

- **Not yet proven on a live call.** The phone-line code is tested against a simulation of Twilio, not Twilio itself. Budget time for fixes after the first real calls.
- **Addresses are taken as spoken.** The postcode or zip is checked against the service area; the street and house number are not looked up. The read-back is the check. Wrong addresses will happen occasionally, as they do with people.
- **One time slot per job** (morning, afternoon, any time). No live lorry tracking.
- **No payments.** It never takes card details.
- **One server, no automatic failover.** Twilio's fallback to the firm's number covers outages.
- **English only.**
- **No audio recording.** Only the text transcript is kept.

## 9. Running costs

Rough figures per minute of call: Twilio ConversationRelay about $0.07, the phone line about $0.01, and the AI model from a fraction of a cent (Haiku) to one or two cents (Opus). A typical booking call is three to four minutes. Texts cost a few cents each. The dashboard shows an estimated cost for every call using `VOICE_USD_PER_MINUTE`. Check current prices with Twilio and Anthropic before quoting.

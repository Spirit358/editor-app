# Setting up a business

Everything the assistant knows about a firm is in one file. To set up a new firm:

1. Copy the nearest example in `profiles/` and give it the firm's name, for example `profiles/smith-skips.json`.
2. Edit it (the sections are below).
3. Set `BUSINESS_PROFILE=profiles/smith-skips.json` in `.env` and restart.

If the file has a mistake, the server will not start and tells you which line to fix, for example `containers.0.price: expected number`.

Sit down with the owner for half an hour with their price list. These are the questions the file answers.

## The sections

| Section | What to put |
|---|---|
| `business_name`, `trade`, `base` | How the assistant introduces the firm. |
| `country`, `currency`, `timezone`, `voice_language` | `GB`/`GBP`/`Europe/London`/`en-GB`, or `US`/`USD`/a US time zone/`en-US`. |
| `words` | The firm's own vocabulary: skip or dumpster, postcode or zip code, 999 or 911, and the note that goes with every price ("Prices include VAT."). |
| `service_area` | A description to say aloud, the postcode or zip prefixes covered, and `zones` with a delivery surcharge. |
| `office_hours` | When a person can take a call. Outside these hours the assistant takes messages. |
| `delivery_days`, `closed_dates`, `same_day_cutoff` | Which days lorries run, bank holidays, and the latest time for same-day delivery (`null` for never). |
| `daily_job_capacity` | How many deliveries, collections and clearances fit in a day. The assistant stops offering a day once it is full. |
| `containers` | Each size: name, what it holds, what it suits, price, days included, whether it can take heavy waste, whether it can go on the road. |
| `extra_day_price` | The charge per day after the included days. |
| `road_permit` | `we_arrange` (with price and waiting time), `customer_arranges`, or `not_allowed`. |
| `chargeable_items` | Items with a fixed extra charge. |
| `prohibited_items`, `prohibited_advice` | What the firm will not take, and what to tell callers who have it. |
| `clearance` | Load sizes and prices for the "we load it" service, or `"enabled": false`. |
| `payment_methods` | How customers can pay. The assistant never takes card details. |
| `other_services` | Work the firm does that only the office can price, such as grab hire or roll-on roll-off. For each: what it is, and what to ask the caller. The assistant asks those questions and leaves a quote request for the office. |
| `demo_notice` | Leave out for a live line. For a sales demonstration, a sentence spoken at the start of every call saying it is a demonstration. `npm run demo-profile` fills it in. |
| `facts` | Anything else the assistant may tell callers: loading rules, access needs, licences. One fact per line. |
| `speech_hints` | Local place names and trade words, to help the phone line hear them correctly. |
| `demo` | Made-up callers for the test console. Ignored when `SEED_DEMO_DATA=false`. |

### Postcode and zip prefixes

- **UK:** `"LS"` covers every LS postcode. `"BD1"` covers BD1 only, not BD10 or BD11: list each district you want.
- **US:** a prefix covers every zip that starts with it. `"750"` covers 75001 to 75099.

A postcode in a zone gets that zone's surcharge. A postcode not in `postcode_prefixes` is refused.

## After editing

Open the test console and ask for a price in a few postcodes: one in the middle, one in a surcharge zone, one just outside. Open "Price list" on the right to check what the assistant says against the file. Then try the awkward calls: heavy waste in the biggest size, a skip on the road for tomorrow, something from the prohibited list.

## Getting orders into the firm's own systems

Three ways, which can be used together:

1. **The dashboard** (`/admin`). Jobs by day, containers on site, call-backs. Staff press Delivered, Collected or Done as jobs happen, which keeps the diary and the assistant's answers right.
2. **A text to the owner.** Set `OWNER_ALERT_NUMBER`. One text per order, collection, cancellation and call-back request.
3. **A feed.** Set `ORDER_WEBHOOK_URL` to a web address that accepts JSON. Zapier and Make both provide one ("Webhooks: catch hook") and can then add a row to a Google Sheet, create a job in most job-management software, or send an email.

Each feed message looks like this:

```json
{
  "event": "order.created",
  "at": "2026-12-03T09:14:02.000Z",
  "business": "Tidy Yard Skips",
  "order": {
    "ref": "TY-1043", "kind": "hire", "status": "booked",
    "customer_name": "Alex Green", "phone": "+447700900999",
    "address": "7 Oak Road, Roundhay, Leeds", "postcode": "LS8 2HH",
    "item_id": "6yd", "item_name": "6-yard builders skip",
    "on_road": false, "heavy_waste": false, "waste": "Kitchen units", "notes": "",
    "date": "2026-12-08", "slot": "am", "hire_days": 14, "collection_date": null,
    "lines": [{ "label": "6-yard builders skip", "amount": 270 }], "total": 270, "extra_charge": 0,
    "payment": "card_on_delivery", "source": "ai"
  }
}
```

Events: `order.created`, `order.collection_booked`, `order.cancelled`, `order.updated` (staff changed it on the dashboard) and `message.created`. If `ORDER_WEBHOOK_SECRET` is set, each message carries an `x-signature` header: `sha256=` followed by the HMAC-SHA256 of the message body with that secret. A failed delivery is retried once; after that it is only in the server log, so treat the dashboard as the record.

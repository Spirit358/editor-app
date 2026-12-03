# First 100 firms to contact

`top-100-prospects.csv` is a ranked list of 100 UK skip hire and rubbish clearance firms, each with a contact email, the reasons it ranks where it does, and a message ready to send. Open it in Excel or Google Sheets.

Nothing has been sent. The top 20 best-checked firms also exist as drafts in Gmail (the column "Gmail draft made" says which).

## How the list was ranked

The ranking follows the four tests Alex Hormozi uses to pick a market in *$100M Offers*: the buyer has a painful problem, can afford to fix it, is easy to reach, and the market is not shrinking. All of these firms are in the same market, so the fourth test does not separate them. The other three became a score out of 100.

| Part of the score | Points | What earns points |
|---|---|---|
| Pain | 40 | No way to order on the website. No opening hours after about 5:30pm or on Sunday. Household customers (they ring in the evening). |
| Can pay | 20 | Years trading. Several service lines. Large skip sizes. |
| Easy to reach | 30 | An email on their own website. A phone number. Closer to Leeds. |
| Quick to set up | 10 | Prices and sizes already on their website. |

The weights are a judgement, not a measurement. Nobody has yet measured which of these firms buy. Treat the order as "ring these first", and expect your own results to change it.

Where the facts came from: Companies House (limited companies only) and each firm's own public website, read once by a script on 2 to 3 December 2026. 194 websites were read. The 100 here are the highest scorers that publish an email address.

## What the websites showed

Out of 194 skip firm websites:

- 31% show opening hours that end by about 5:30pm with nothing on Sunday. Another 54% show no hours at all.
- About 29% offer only an enquiry form and 11% no way to order except the phone.
- 38% publish prices.
- Beyond skips: rubbish clearance 57%, commercial waste 41%, aggregates 32%, roll-on roll-off 31%, wait and load 26%, grab hire 14%.
- 23% show a WhatsApp number.

The assistant was changed to match: it now offers the services a firm sells but cannot price on the phone (wait and load, roll-on roll-off, grab hire, aggregates, trade waste), asks the questions the office would ask, and leaves a quote request. Before, it could only say "the office will ring you". WhatsApp ordering is not built.

## The three offers being tested

You asked to try all three and see which works. The column "Offer test group" splits the list evenly by rank.

| Group | Firms | The offer | What you must be able to deliver |
|---|---|---|---|
| A | 34 | Free for 14 days, then any month with fewer than 5 extra orders is free | A recording of the assistant taking an order, then a live line |
| B | 33 | Free for 14 days, no card, no contract | The same |
| C | 33 | "I'll ring your line at three times this week and send you what a customer hears" | Three phone calls and a short note. Needs nothing built. |

Group C can go out as soon as your sign-off is ready. Groups A and B promise a recording, so make one first (see "Showing a firm its own line" below).

How to judge: fill in "Sent on", "Reply?" and "Outcome" as you go. After two weeks, count replies that lead to a conversation in each group. With about 33 firms per group, a gap of one or two replies is luck, not a result. Look for one group clearly ahead (for example 6 replies against 1), then send that offer to the next batch.

## Before you send anything

1. **Fill in the sign-off.** Every message ends with `[YOUR NAME]`, `[YOUR COMPANY LTD]` and `[YOUR PHONE]`. Once the company exists, also add its registered number and registered office address: UK company law expects those on business emails. Check the exact wording with your accountant or on gov.uk.
2. **Check the opening line is true.** Where a message says "your website shows the office open until 5pm", the hours the script read are in "Check before sending". Look at the firm's website and confirm. The script reads text patterns and can be wrong.
3. **Check it is the right firm.** 52 rows say "Website matched on name and town only". For those, open the website and confirm it belongs to the company named in the "Company" column before sending.
4. **Named people.** 3 rows are flagged "Email may be a named person". Data protection rules apply to a named person's address, so prefer the firm's general address or its contact form.
5. **Keep the last line.** "Reply no and I won't email again" is your opt-out. If someone says no, mark the row and never contact them again.
6. **Send by hand, a few a day.** Ten to twenty a day from one mailbox is plenty. A hundred near-identical emails in an hour is how a mailbox gets marked as spam.

The rules in short: you may email a limited company about your service without prior consent, as long as you say who you are and offer a way to opt out. Sole traders and ordinary partnerships are treated as individuals and need consent first, which is why this list holds limited companies only. Before making any sales phone calls, screen the numbers against the TPS and CTPS registers.

## Follow-ups

Most replies to cold messages come from a follow-up, not the first one. Send at most two, as replies to your own first email, then stop.

**Day 3**

> Hi, a quick follow-up on my note below. If it is easier, I can ring your line one evening this week and send you what a customer hears. It takes me two minutes and costs you nothing. Shall I?

**Day 7**

> Hi, last note from me. If answering calls after hours is not a problem for you, no need to reply and I won't write again. If it is, reply "yes" and I'll send over a short recording.

## Other ways to reach them

- **Phone.** The "Phone" column is the number on the firm's website. Ring mid-morning or mid-afternoon, when skip offices are quietest. Opening line: "I'm ringing about the calls that come in after your office shuts. Who looks after the phones there?" Screen against TPS and CTPS first.
- **Ring after hours yourself.** For any firm, ringing its line at 7pm tells you in one minute whether the message's main claim is true. If it rings out, say so in your email: "I rang at 7:10pm on Tuesday and got voicemail" is far stronger than anything on this sheet.
- **Contact forms and WhatsApp.** If an email bounces or goes unanswered, the firm's website form or WhatsApp number does the same job. Paste the same message.

## Showing a firm its own line

When a firm replies, make a demonstration that answers in its name:

```
npm run demo-profile -- 7
BUSINESS_PROFILE=profiles/demo/morley-skips.json npm start
```

The number is the firm's rank on the sheet (part of its name also works). This copies the example profile and changes the name, the postcode area, the skip sizes and the services to match what the firm's website shows. Every call then opens with "This is a demonstration built for (firm). The prices are examples, and nothing booked on this call is real."

The prices and opening hours are still the examples. Put the firm's real ones in the file first: see `docs/BUSINESS-PROFILE.md`. The files are saved in `profiles/demo/`, which is kept out of the shared code because they name real firms.

To make the "two-minute recording", run the demonstration with your own Anthropic key, open the test console, play a caller ordering a skip, and record your screen with sound. The system has not yet been run against the real phone network or the real AI service; `docs/GO-LIVE.md` lists what the 14-day trial needs.

## What is not certain

- Scores and reasons come from automated reading of websites. Hours, "orders online" and services can be wrong for any one firm.
- "Years trading" is the age of the company on Companies House, which can be younger than the business.
- The registered postcode is often an accountant's office, not the yard.
- The Hormozi material was read from summaries and transcripts of his books and talks, not checked against the books line by line.

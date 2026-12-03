# UK prospect lists

Built on 3 December 2026 from two public registers.

| File | What is in it |
|---|---|
| `uk-waste-companies.csv` | 8,316 active UK limited companies that collect waste: every company registered under the "collection of non-hazardous waste" business code (38110), plus companies with "skip", "grab hire" or "rubbish" in their name. |
| `west-yorkshire-waste-companies.csv` | The 278 of those with an LS, BD, WF, HD or HX postcode. |

Both open in Excel or Google Sheets. Rows are sorted with the best fits first.

## Columns

- **Type (from name)**: a guess from the company name only. "Name gives no clue" means the company is coded as waste collection but its name does not say what it does.
- **Fit**: 1 Best (skip hire, grab hire, rubbish clearance), 2 Good (waste and recycling, septic and drainage, toilet hire), 3 Check first.
- **Licensed waste carrier (England)**: "Yes" means the company number appears on the Environment Agency's register as an upper-tier carrier, so it is allowed to carry other people's waste. This is the best sign the company is really trading. Companies in Scotland, Wales and Northern Ireland are on other registers and show "Not found".
- **Years since set up**: many companies on the list were formed in the last two years. Older ones are the safer calls.

## What is missing

- **Phone numbers and websites.** Neither register holds them. Look each firm up before calling.
- **Sole traders and partnerships.** Many small skip and clearance firms are not limited companies. In England they are on the Environment Agency register, which anyone can search by name or postcode: <https://environment.data.gov.uk/public-register/view/search-waste-carriers-brokers>
- **Trading addresses.** The address is the registered office, which is sometimes the firm's accountant.

## Before contacting anyone

- Phone numbers must be checked against the TPS and CTPS "do not call" lists before a sales call.
- Limited companies can be emailed without prior consent, with an easy way to opt out. Sole traders and ordinary partnerships count as individuals and need consent first.

## Sources

- Companies House advanced search (company data).
- Contains Environment Agency information © Environment Agency and/or database right. The waste carrier register is published under the Environment Agency Conditional Licence. Check its terms before reusing register data commercially beyond this licence flag.

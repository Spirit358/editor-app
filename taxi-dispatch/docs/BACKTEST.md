# Backtest: which dispatch rule works best

This file is written by `npm run backtest`. Last run: 2026-12-05.

## The answer

**Chosen blend** scored best overall.

The chosen blend is: every 20 seconds, pair all waiting jobs with all free cars for the least total driving, with 0.1 minutes of head start per minute a driver has waited; offer jobs to cars due to drop off within 3 minutes; release pre-booked jobs just in time for the nearest car.

Against simply sending the nearest car, on the same days:

- **Ordinary weekday:** 1 more job completed a day (about £62 more in fares), and pre-booked cars on time 4.9 points more often.
- **Busy Saturday:** 9 more jobs completed a day (about £144 more in fares), and pre-booked cars on time 3.5 points more often.
- **Weekday, short of drivers:** 28 more jobs completed a day (about £314 more in fares), and pre-booked cars on time 9.8 points more often.

Taking each day on its own, the chosen blend scored better than nearest-car on 15 of the 15 days.

| Rule | Overall score (100 = nearest car, lower is better) |
|---|---|
| Chosen blend | 86.3 |
| Nearest, fairness bonus | 97.3 |
| Batch matching | 99 |
| Nearest car | 100 |
| Area queue | 106 |
| Zone queue | 111.9 |

## What each rule is best at

No rule wins everything. Averaged over the kinds of day:

| Measure | Best rule | Chosen blend | Nearest car |
|---|---|---|---|
| Jobs completed | Chosen blend (94.5%) | 94.5% | 93.9% |
| Pre-booked on time | Chosen blend (93.1%) | 93.1% | 87.0% |
| Picked up within 10 minutes | Chosen blend (85.5%) | 85.5% | 85.1% |
| Slow wait (9 in 10 under) | Chosen blend (9.4 min) | 9.4 min | 9.6 min |
| Empty miles per job | Batch matching (1.37) | 1.38 | 1.42 |
| Driver takings per hour | Chosen blend (£15.52) | £15.52 | £15.37 |
| Worst-off tenth of drivers, per hour | Area queue (£10.82) | £8.71 | £7.75 |
| Work shared evenly (lower is more even) | Area queue (0.20) | 0.24 | 0.27 |

## What was tested

Five dispatch rules that real systems use, plus one blend of their best parts:

- **Nearest car:** send the car that can get there soonest; only offer jobs to empty cars; release pre-booked jobs 10 minutes ahead.
- **Zone queue:** send the longest-waiting car in the pickup's zone; only offer jobs to empty cars; release pre-booked jobs 10 minutes ahead.
- **Area queue:** send the longest-waiting car within 6 minutes of the pickup; only offer jobs to empty cars; release pre-booked jobs 10 minutes ahead.
- **Nearest, fairness bonus:** send the soonest car, with 0.1 minutes of head start per minute a driver has waited; only offer jobs to empty cars; release pre-booked jobs 10 minutes ahead.
- **Batch matching:** every 30 seconds, pair all waiting jobs with all free cars for the least total driving; only offer jobs to empty cars; release pre-booked jobs 10 minutes ahead.
- **Chosen blend:** every 20 seconds, pair all waiting jobs with all free cars for the least total driving, with 0.1 minutes of head start per minute a driver has waited; offer jobs to cars due to drop off within 3 minutes; release pre-booked jobs just in time for the nearest car.

Each rule was played through the same 15 days (5 versions of each kind of day). Only the rule changed.

The score compares five measures with "Nearest car" and weights them: jobs lost 35%, pre-booked jobs late 15%, the slow end of waiting times 15%, empty miles 15%, and how unevenly work is shared between drivers 20%. The weights are a judgement: change `WEIGHTS` in `src/backtest.ts` if your firm cares more about one of them.

## Results by kind of day

### Ordinary weekday

1800 jobs, 180 drivers.

| Rule | Score | Jobs completed | Jobs lost | Typical wait | Slow wait (9 in 10 under) | Pre-booked on time | Empty miles per job | Driver £/hour | Worst-off tenth £/hour |
|---|---|---|---|---|---|---|---|---|---|
| Nearest car | 100 | 95.28% | 85 | 4.02 min | 9.46 min | 89.88% | 1.32 | £13.68 | £6.40 |
| Zone queue | 114.7 | 94.14% | 106 | 4.74 min | 10.28 min | 87.14% | 1.58 | £13.51 | £8.49 |
| Area queue | 106.1 | 94.58% | 98 | 4.96 min | 10.12 min | 88.32% | 1.59 | £13.58 | £9.46 |
| Nearest, fairness bonus | 97 | 95.28% | 85 | 4.06 min | 9.36 min | 89.64% | 1.34 | £13.69 | £7.40 |
| Batch matching | 104.6 | 94.76% | 94 | 4.18 min | 9.22 min | 89.52% | 1.31 | £13.59 | £6.38 |
| Chosen blend | 89.1 | 95.36% | 84 | 4.12 min | 9.22 min | 94.78% | 1.33 | £13.72 | £7.01 |

### Busy Saturday

2600 jobs, 230 drivers.

| Rule | Score | Jobs completed | Jobs lost | Typical wait | Slow wait (9 in 10 under) | Pre-booked on time | Empty miles per job | Driver £/hour | Worst-off tenth £/hour |
|---|---|---|---|---|---|---|---|---|---|
| Nearest car | 100 | 96.76% | 84 | 3.94 min | 8.96 min | 93.32% | 1.33 | £16.56 | £8.45 |
| Zone queue | 116.6 | 95.84% | 108 | 4.66 min | 9.54 min | 91.36% | 1.57 | £16.39 | £10.19 |
| Area queue | 110.8 | 96.02% | 103 | 4.94 min | 9.3 min | 91.78% | 1.6 | £16.43 | £11.53 |
| Nearest, fairness bonus | 96.5 | 96.74% | 85 | 3.96 min | 8.82 min | 93.24% | 1.32 | £16.59 | £10.08 |
| Batch matching | 103.4 | 96.52% | 90 | 4.14 min | 8.94 min | 93.22% | 1.32 | £16.53 | £8.38 |
| Chosen blend | 85 | 97.08% | 75 | 4.06 min | 8.7 min | 96.86% | 1.3 | £16.68 | £9.53 |

### Weekday, short of drivers

1800 jobs, 145 drivers.

| Rule | Score | Jobs completed | Jobs lost | Typical wait | Slow wait (9 in 10 under) | Pre-booked on time | Empty miles per job | Driver £/hour | Worst-off tenth £/hour |
|---|---|---|---|---|---|---|---|---|---|
| Nearest car | 100 | 89.56% | 188 | 4.36 min | 10.28 min | 77.92% | 1.62 | £15.88 | £8.39 |
| Zone queue | 104.5 | 88.54% | 206 | 4.9 min | 10.9 min | 75.74% | 1.83 | £15.73 | £10.59 |
| Area queue | 101.2 | 88.76% | 202 | 5.06 min | 10.9 min | 76.26% | 1.84 | £15.74 | £11.46 |
| Nearest, fairness bonus | 98.4 | 89% | 198 | 4.36 min | 10.52 min | 78.16% | 1.66 | £15.78 | £9.55 |
| Batch matching | 88.9 | 91.12% | 160 | 4.54 min | 10.34 min | 82.26% | 1.47 | £16.15 | £8.89 |
| Chosen blend | 84.7 | 91.16% | 160 | 4.4 min | 10.38 min | 87.74% | 1.51 | £16.17 | £9.58 |

A job is "lost" when the passenger gives up waiting. "Pre-booked on time" means the car was there no more than 3 minutes after the booked time. "Worst-off tenth" is the average takings of the ten percent of drivers who earned least per hour.

## The search

180 blends were tried on 6 practice days (different days from the ones scored above, so the winner is not marked on its own homework). The best ten:

| Blend | Score on practice days |
|---|---|
| batch 20s + bonus 0.1 (chain 3, release just in time) | 82.9 |
| batch 30s + bonus 0.2 (chain 3, release just in time) | 83.1 |
| batch 20s + bonus 0.2 (chain 5, release just in time) | 83.4 |
| batch 10s + bonus 0.05 (chain 5, release just in time) | 83.5 |
| batch 10s + bonus 0.1 (chain 5, release just in time) | 83.5 |
| batch 20s + bonus 0.1 (chain 5, release just in time) | 83.7 |
| batch 10s + bonus 0.2 (chain 5, release 15 min) | 83.8 |
| batch 10s + bonus 0.1 (chain 0, release just in time) | 84.1 |
| batch 30s + bonus 0.1 (chain 5, release just in time) | 84.1 |
| batch 10s + bonus 0.2 (chain 5, release just in time) | 84.3 |

The best ten are within 1.4 points of each other, and all of them are batch matching: the kind of rule matters more than its exact settings.

The worst three, for contrast:

| Blend | Score on practice days |
|---|---|
| zone queue (chain 3, release 10 min) | 107.8 |
| zone queue (chain 0, release 10 min) | 109.5 |
| zone queue (chain 5, release 10 min) | 110.8 |

## How far to trust this

The days are invented. Bookings follow a plausible Leeds pattern (commuters, daytime, nights out, airport runs), not any firm's real records. Journey times come from straight-line distance and typical speeds, not real roads. Drivers turn down far-away pickups more often than near ones, and passengers give up after roughly 10 to 40 minutes; both are assumptions.

So the ranking of the rules is more trustworthy than the exact numbers. The honest next step is to run this on a real firm's bookings: `npm run backtest -- --replay bookings.csv --drivers 150`. The file needs these columns: `requested_at, pickup_at, pickup_lat, pickup_lng, dropoff_lat, dropoff_lng` (times as HH:MM, one working day from 06:00 to 06:00), and optionally `vehicle`.

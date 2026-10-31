# Rider Payout — Slab Pricing

## Model

- Riders: 2–4 part-time, own motorcycle and fuel
- Payout cycle: weekly bank transfer
- Owner edits the three values in Admin → Settings → Rider payout

## Per-delivery payout

| Distance | Rider earns |
|---|---|
| ≤ 2 km | ₹30 |
| > 2 km and ≤ 3.5 km | ₹40 |
| > 3.5 km | ₹X/km × total km, rounded up |

Defaults: ₹30 / ₹40 / ₹12 per km. The per-km rate is validated so a 3.51 km
trip never pays less than a 3.5 km trip.

## What does not exist

- No ₹2/km dead miles.
- No ₹100/₹200 nightly bonus.
- No batch discount: a two-stop batch pays both stops' slab payouts.

## Customer delivery fee

Unchanged and separate from rider payout: see `DELIVERY_FEE_SLABS` and
`calculateDeliveryFee` in `src/lib/pricing.ts`.

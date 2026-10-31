# Credit System — ₹2.50 per order

Feature spec for the overage ("credit") system. Nothing else.

## What it is

Every plan includes a monthly order allowance. Orders beyond it are **not blocked** — they are billed as credits at a flat rate:

**₹2.50 per extra order.**

## Where it applies

| Plan | Included | Extra orders |
|---|---|---|
| Starter ₹999 | 250/mo | ₹2.50 each |
| Growth ₹2,999 | 1,000/mo | ₹2.50 each |
| Pro ₹6,999 | Unlimited (fair use 10,000/mo) | none |
| Enterprise | Custom | Custom |

## Rules

1. Never block, throttle, or disable ordering when the included count is crossed.
2. Credits are billed in arrears — next month's invoice, based on actual extra orders. No prepaid credit packs.
3. Rate is always ₹2.50/order — no slabs, no tiers, no caps on Starter/Growth.
4. Pro above 10,000 orders/mo → contact for enterprise terms (fair-use line only).
5. The restaurant can upgrade mid-month; upgrade takes effect immediately, credits stop accruing from that point.

## Why ₹2.50

- Keeps the plan ladder honest: staying on a lower plan + credits stops being the cheaper option past ~1,000 (Starter) and ~2,600 (Growth) orders — the system self-promotes upgrades instead of letting users game credits forever (₹1.50 failed this test).
- Still profitable at the margin (variable cost ≈ ₹0.50/order), so heavy credit users never become losses.

## Customer-facing copy

- *"Extra orders at just ₹2.50 each — you are never blocked, ever."*
- Never: "overage charges", "credit purchase", "you must upgrade".

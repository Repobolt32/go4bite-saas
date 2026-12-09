# SYNC-02 — `orders.paid_at` migration and writers

**Status:** done  
**Blocked by:** 01  
**Wave:** 1  
**Source:** `20261206000002_orders_paid_at.sql`, plus `951e8f8:src/app/actions/orderActions.ts`, `webhookHandlers.ts`, `reconcile-payments/route.ts`

## Goal

Give every order a server-written payment-capture timestamp so the cancellation/release anchor is `paid_at` for online orders and `created_at` for COD.

## Work

- Port `20261206000002_orders_paid_at.sql` as `20261209000001_orders_paid_at.sql` (additive; `ADD COLUMN IF NOT EXISTS paid_at TIMESTAMPTZ`).
- Set `paid_at` on every online `pending → paid` transition:
  - order payment verification action;
  - Razorpay capture webhook;
  - reconciliation cron.
- Never set `paid_at` for COD. Never accept it from the client.
- Select `paid_at` wherever an order's cancel stage, release window, or owner bell is computed.
- Regenerate `src/types/database.types.ts`.

## Acceptance

- A verified online payment has `paid_at` equal to the server capture time.
- A COD order has `paid_at = null`.
- A delayed webhook sets `paid_at` to the capture time, not the webhook time.
- Unit tests cover verification, webhook, and reconciliation writers.
- `npm run db:types` diff contains only `paid_at`.

## Out of scope

- Release-window logic (SYNC-03/04). Auto-cancel SQL (slice-01 ticket 07).
- Any change to `src/lib/razorpay.ts`, credentials, or webhook signature verification. If a writer change requires those files, stop and request approval.

## Comments

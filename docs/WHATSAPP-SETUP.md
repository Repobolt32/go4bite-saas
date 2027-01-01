# WhatsApp Confirmation & Signed Tracking Link Setup Guide

**Phase 3 — Operational Manual & Integration Guide**

This guide covers Meta WhatsApp Cloud API setup, template approval, environment configuration, daily cron operations, and dark-launch verification.

---

## 1. Overview

Phase 3 introduces automated, out-of-band WhatsApp order confirmations and cross-device tracking:
- **Zero Checkout Coupling:** Order creation and payment confirmation insert rows into `public.whatsapp_outbox` via database triggers. Network or Meta API failures can **never** fail or delay customer checkout.
- **Explicit Consent:** A non-mandatory opt-in checkbox at checkout records timestamped consent (`whatsapp_opt_in = true`, `whatsapp_opt_in_at = now()`). Unconsenting orders produce no outbox rows.
- **Read-Only Capability Links:** Customers receive a 30-day cryptographically signed tracking link (`/t/{jwt}`). The link opens in any browser context without requiring a customer session or cookies, revealing live order progress and delivery codes while disallowing mutations (cancel, help, ratings).
- **Dark Shipping:** The code ships safely with `WHATSAPP_ENABLED=false` until Meta template approval is finalized.

---

## 2. Meta Cloud API Configuration

### Step 2.1: Create Meta App & Phone Number ID
1. Log in to [Meta for Developers](https://developers.facebook.com/).
2. Create an App with type **Business** and select **WhatsApp**.
3. Under **WhatsApp → API Setup**, note:
   - **Phone Number ID** (e.g. `104857692837465`)
   - **WhatsApp Business Account ID (WABA ID)**
4. In **Business Settings → System Users**, create a System User with Admin access:
   - Generate a **Permanent System User Access Token** with permissions:
     - `whatsapp_business_messaging`
     - `whatsapp_business_management`
   - Store this token securely as `WHATSAPP_ACCESS_TOKEN`. **Never log or share this token.**

### Step 2.2: Register the Approved WhatsApp Template
In **WhatsApp Manager → Message Templates**, create a **Utility** template with the following specifications:

- **Template Name:** `order_confirmation` (or your chosen identifier matching `WHATSAPP_TEMPLATE_NAME`)
- **Category:** Utility
- **Language:** English (`en` or matching `WHATSAPP_TEMPLATE_LANG`)
- **Body Text (Exact Contract):**
  ```text
  Hi {{1}}, your order {{2}} is confirmed. Items: {{3}}. Total: {{4}}. Track live here: {{5}}. Thank you!
  ```
- **Positional Body Parameters:**
  - `{{1}}`: Customer first name (fallback: `there`)
  - `{{2}}`: Order reference (`friendly_id`, e.g. `F-102`, fallback: last 6 alphanumeric characters of UUID)
  - `{{3}}`: Item summary (`Item x Qty`, joined by commas, capped at 200 chars)
  - `{{4}}`: Total formatted in INR (e.g. `₹450`)
  - `{{5}}`: Absolute signed tracking link (e.g. `https://your-domain.com/t/...`)

### Sample Values for Meta Review
When Meta prompts for sample variable values during template creation, provide:
- `{{1}}`: `Rahul`
- `{{2}}`: `F-101`
- `{{3}}`: `Veg Burger x 2, French Fries x 1`
- `{{4}}`: `₹340`
- `{{5}}`: `https://example.com/t/sample-tracking-token`

> [!IMPORTANT]
> - **Webhooks are NOT required:** This integration performs outbound one-way notifications only (order confirmations via Cloud API). You do **not** need to configure webhook endpoints, verify tokens, or subscribe to message events in Meta App dashboard.
> - **Ending with Static Text:** The template body ends with static text (`Thank you!`). This prevents common Meta template review rejections caused by ending variable parameters.

---

## 3. Environment Variables Reference

Add the following variables to your deployment environment (e.g. Vercel Project Settings):

| Variable | Required | Default | Description |
|---|---|---|---|
| `WHATSAPP_ENABLED` | Yes | `false` | Set to `true` once your Meta template is approved. |
| `WHATSAPP_PHONE_NUMBER_ID` | When enabled | — | Meta Cloud API Phone Number ID. |
| `WHATSAPP_ACCESS_TOKEN` | When enabled | — | Meta System-User permanent bearer token. |
| `WHATSAPP_TEMPLATE_NAME` | When enabled | `order_confirmation` | Name of the approved utility template. |
| `WHATSAPP_TEMPLATE_LANG` | When enabled | `en` | Language code of the approved template. |
| `WHATSAPP_CUSTOMER_UNAVAILABLE_TEMPLATE_NAME` | For urgent alert | — | Meta Utility template for the #214 customer-unavailable restaurant alert (body `{{1}}` first name, `{{2}}` order ref). Allow lead time for template approval. |
| `WHATSAPP_CUSTOMER_UNAVAILABLE_TEMPLATE_LANG` | No | `en` | Language for the urgent alert template. |
| `WHATSAPP_GRAPH_VERSION` | No | `v23.0` | Meta Graph API version. |
| `WHATSAPP_API_BASE_URL` | No | `https://graph.facebook.com` | Base URL for Graph API calls. |
| `NEXT_PUBLIC_RESTO_APP_URL` | Yes | `NEXT_PUBLIC_ALLOWED_ORIGINS` | Absolute public domain for generating `/t/{token}` links. |
| `NEXT_PUBLIC_RESTO_COUNTRY_CODE`| No | `+91` | Default country code for phone normalization. |
| `JWT_TRACKING_SECRET` | No | HKDF-derived | Dedicated secret for tracking JWTs. Rotating invalidates issued tracking links. |

---

## 4. Scheduling & Cron Delivery

Confirmation messages are processed through two complimentary layers:
1. **Immediate Non-blocking Kick:** When an order is created (COD) or marked paid (online), a server-side `after()` hook triggers a 1-message worker sweep immediately following the HTTP response.
2. **Cron Safety Net:** A scheduled route `/api/cron/whatsapp-outbox` runs periodically:
   - On **Vercel Hobby**: Configured in `vercel.json` at `0 4 * * *` (daily safety sweep).
   - On **Vercel Pro**: Can be tuned to `*/2 * * * *` (every 2 minutes) if faster retries of transient failures are required.
   - Protected by `CRON_SECRET` authorization header and heartbeats recorded to `public.cron_heartbeats`.


### Urgent customer-unavailable alert (#214)

Starting the 7-minute customer-unavailable wait enqueues one outbox row with
`event_type = 'customer_unavailable_alert'` and triggers an immediate
non-blocking dispatch kick via `after()` (daily cron remains the fallback). It
does not need a tracking URL. Dispatch is tenant-aware: it requires an active
tenant, customer WhatsApp consent (`whatsapp_opt_in`; withdrawn consent skips),
and an alert template. A tenant may override the env default through
`restaurant_settings_v2.customer_unavailable_alert_template_name` /
`customer_unavailable_alert_template_lang`. If no alert template is configured
the row fails visibly naming
`WHATSAPP_CUSTOMER_UNAVAILABLE_TEMPLATE_NAME`; transport/template config
missing fails closed without claiming. The rider panel and tracker show
`sent` / `queued` / `not sent` truthfully and never claim the restaurant read
the alert.

---

## 5. Testing & Verification

### Dry-Run Local Test (Dark Shipping Verification)
1. Verify `WHATSAPP_ENABLED=false` in `.env`.
2. Place a COD order with the opt-in checkbox checked.
3. Check the database:
   ```sql
   SELECT id, order_id, status, attempts FROM public.whatsapp_outbox;
   ```
   Confirm row status is `pending`.
4. Trigger the cron route locally:
   ```bash
   curl -H "Authorization: Bearer <CRON_SECRET>" http://localhost:3000/api/cron/whatsapp-outbox
   ```
   Output: `{"skipped":"not_configured"}`. The outbox row remains safely queued and untouched.

### Live Production Verification
1. Set `WHATSAPP_ENABLED=true` and provide valid Meta credentials.
2. Place a test order using your own phone number.
3. Observe WhatsApp delivery within seconds via the post-response kick.
4. Tap the tracking link on another device or private window to verify cross-device tracking.

---

## 6. Verified Order Recovery (WhatsApp OTP)

Phase S3 adds "find my orders" recovery. A customer enters their phone number on the track
page, receives a one-time code by WhatsApp, and gets a short-lived phone-verified session that
lists only that tenant's recent orders. The feature ships dark (`RECOVERY_OTP_ENABLED=false`)
and is WhatsApp-only by decision: when WhatsApp delivery is unavailable it fails closed, with
no alternate channel.

### 6.1 Meta Authentication template

Create the recovery template in **WhatsApp Manager → Message Templates**. It is a separate
template from the Utility order-confirmation template in section 2.

- **Category:** Authentication. The code is delivered by an Authentication template, not the
  Utility template.
- **Language:** the code matching `WHATSAPP_OTP_TEMPLATE_LANG` (default `en`).
- **Code parameter:** the body must carry the numeric code as body parameter `{{1}}`. The app
  sends a six-digit code there.
- **Copy-code button:** add the Authentication template's copy-code button. The app supplies
  the same code to button index `0` (`sub_type: "url"` in the Cloud API payload), so keep the
  button at index 0.
- **Expiry:** keep the template's code expiry in step with `RECOVERY_OTP_TTL_SECONDS` (default
  **300 seconds / five minutes**). A template expiry shorter than the app TTL makes codes the
  app still accepts look expired to the customer.
- **Approval is required:** enable recovery only after Meta approves the template.
  `WHATSAPP_OTP_TEMPLATE_NAME` is required; the send path fails closed (generic error, no
  request made) when it is unset, and never falls back to `WHATSAPP_TEMPLATE_NAME`.
- Delivery reuses `WHATSAPP_PHONE_NUMBER_ID` and `WHATSAPP_ACCESS_TOKEN` from section 2.

### 6.2 Environment variables

All recovery variables are **server-only** — never give them a `NEXT_PUBLIC_` prefix. They are
read at request time, so changing one needs a redeploy but not a rebuild of client assets.

| Variable | Default | Notes |
|---|---|---|
| `RECOVERY_OTP_ENABLED` | `false` | Master flag. Only the exact string `true` enables recovery. |
| `RECOVERY_OTP_SECRET` | — | Required when enabled. Dedicated HMAC key, 32+ characters, unique per deployment. No fallback to any other secret. |
| `RECOVERY_OTP_TTL_SECONDS` | `300` | Code lifetime (five minutes). Match the template expiry. |
| `RECOVERY_OTP_MAX_ATTEMPTS` | `3` | Failed verification attempts before the code locks. |
| `RECOVERY_OTP_RESEND_COOLDOWN_SECONDS` | `60` | Client resend cooldown on the recovery form. |
| `RECOVERY_SESSION_TTL_SECONDS` | `1800` | Lifetime of the phone-verified customer session. |
| `RECOVERY_PHONE_COUNTRY_CODE` | `91` | Calling code (no `+`) used to normalize input and build E.164 numbers. |
| `RECOVERY_LOOKBACK_ORDERS` | `20` | Maximum number of recent orders returned after verification. |
| `RECOVERY_LOOKBACK_DAYS` | `30` | Only orders created within this many days are returned. |
| `WHATSAPP_OTP_TEMPLATE_NAME` | — | Required when enabled. Name of the approved Authentication template. |
| `WHATSAPP_OTP_TEMPLATE_LANG` | `en` | Language code of the approved Authentication template. |

`.env.example` carries the same list with the same defaults.

### 6.3 Secret and billing requirements

- The OTP secret must be at least 32 characters, deployment-unique, and dedicated to recovery.
  Generate it with `openssl rand -base64 32`.
- **Never reuse `JWT_SECRET`, `PICKUP_OTP_SECRET`, `DELIVERY_CODE_SECRET`, or any other
  signing secret.** Recovery hashes OTPs with this key alone and has no fallback; reusing a
  shared secret couples recovery to unrelated rotation.
- Rotating the secret invalidates outstanding codes (their stored hashes no longer match).
- Meta bills **each delivered Authentication message**. Every request that passes the database
  rate limits sends one message, so the resend cooldown, rate limits, and TTL also bound cost.

### 6.4 Global limits and the one-pending-code trade-off

Rate limits and pending-code uniqueness are intentionally deployment-wide, not per tenant:

- 3 codes per phone per 15 minutes, across every tenant.
- 10 codes per IP per hour, across every tenant.
- At most **one live (unconsumed) code per phone** across all tenants.

Trade-off: a customer who requests a code at tenant A and then requests one at tenant B
invalidates A's pending code. The B code works only at B — OTP rows and the verification RPCs
are tenant-bound — so a customer returning to A must request a fresh code there. This is the
price of refusing to let one phone accumulate a live code at every tenant.

### 6.5 Failure behavior

- **Flag off:** both recovery actions return "Recovery is unavailable" without touching the
  database or WhatsApp.
- **No WhatsApp number / undeliverable:** the send fails closed with a generic message. There
  is no alternate channel; a customer who cannot receive WhatsApp cannot use recovery.
- **Unknown phone:** the same generic response is returned, so recovery never reveals whether
  a number has orders.
- **Cross-tenant:** a code issued at one storefront cannot mint a session or list orders for
  another. Verification and order lookup are scoped to the request-path tenant.

### 6.6 Rollout and rollback

Enabling recovery requires all three of:

1. an approved Meta Authentication template (`WHATSAPP_OTP_TEMPLATE_NAME`);
2. a deployment-unique `RECOVERY_OTP_SECRET` of 32+ characters;
3. a real-phone staging pass — send, receive, verify, and list orders — against a throwaway
   deployment.

Rollback is a flag flip: set `RECOVERY_OTP_ENABLED=false` and redeploy. No database reversal is
needed. The additive `recovery_otps` table and RPCs can stay in place, outstanding codes expire
at their TTL, and existing phone-verified sessions end at `RECOVERY_SESSION_TTL_SECONDS`. The
feature is off by default in `.env.example`.

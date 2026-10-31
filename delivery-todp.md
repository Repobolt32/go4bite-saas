# Ship checklist — go4bite → reusable template for 10–15 restaurants

Goal: take the current code (built for one restaurant) and make it a template you can copy for every new restaurant, with their name, their money, and an on/off switch you control.

---

## 1. One code, any restaurant name (biggest job)

Right now the restaurant's name and city are written directly in the code. Every new restaurant would need manual edits in many files. Fix: put all of it in one settings file, and make every page read from it.

- [ ] Create one settings file (for example `config/restaurant.ts`) that holds: restaurant name, tagline, phone, location, logo, delivery fees. Read everything from environment variables with sensible defaults.
- [ ] `src/app/layout.tsx:11-13` — page title and description say "Go4bite / Gayaji / 70+ years". Make them come from the settings file.
- [ ] `src/components/Hero.tsx:70` — "Serving Gaya for 70+ Years". Make it come from the settings file.
- [ ] `src/components/Header.tsx:15-16` — logo text "Good/rest". Make it come from the settings file.
- [ ] `src/components/CheckoutForm.tsx:386`, `src/components/OrderTracker.tsx:732` — stray "Go4bite" text. Same fix.
- [ ] `electron/main.js:45,49,102,112` — window title and website address are fixed. Make the address and title come from settings.
- [ ] `capacitor.config.json` — app id `com.go4bite.rider` and website address are fixed. Make them per-restaurant.
- [ ] `next.config.ts:8-17,101-107` — old website address, home-network addresses, and tunnel addresses are baked in. Clean them; keep only what each restaurant needs.
- [ ] `public/hero-*.png` (11 images) — photos of one restaurant. Replace per restaurant.
- [ ] `android/app/src/main/res/values/strings.xml` — app name says "Go4bite Rider". Rename per restaurant.
- [ ] After all above: run `npm run lint && npm run build && npm run test`. All must pass.

## 2. On/off switch per restaurant (you control who is active)

Right now there is no way to lock a restaurant that stops paying. You need a simple expiry switch.

- [ ] Add a small table in each restaurant's database: who the restaurant is, when their plan ends, whether they are active.
- [ ] When the plan ends: block the owner login, show customers a simple "offline, call us on WhatsApp" page. Never delete their data.
- [ ] Give 3 extra days where customers can still order but the owner panel stays locked.
- [ ] If your own check breaks, let restaurants keep running (never kill lunch rush because of your outage).
- [ ] For the first 10 restaurants, flipping the switch by hand is fine. Automate later.
- [ ] Test once: lock a test restaurant, confirm it locks, then unlock and confirm it works again.

## 3. Test-mode safety (small, do it once)

The test login shortcut is safe today but easy to misconfigure across many copies.

- [ ] `src/proxy.ts:17` — test mode skips the admin password. Add one more rule so it can never run in production (fail the build if test mode is on in production, or only allow it on your own computer's address).
- [ ] `playwright.config.ts:66-67` — test password and test secret have built-in defaults. Remove the defaults so tests fail loudly instead of silently using a known password.
- [ ] `src/lib/supabaseAdmin.ts:4-5` — missing keys silently become the word "placeholder". Make it crash with a clear error message instead.
- [ ] Never set test mode on in any restaurant's hosting settings (add this to your setup checklist).

## 4. Online payments: hide the button when keys are missing

Cash on delivery already works (confirmed: `CheckoutForm.tsx:472`, orders go straight to confirmed). The gap is only the online-payment button.

[ ] Keep the rule: launch every restaurant with cash on delivery on day one. Turn on online payments only after a 1-rupee test payment lands in the restaurant's own account.

## 5. Throw away the junk (cleanup, no code logic changes)

- [ ] Delete from the repo: `password.md`, `issue.md`, `BUG-KILL-REPORT.md`, `security-*.md`, all `*-log.txt` / `*-out.txt` / `*-err.txt` files, `scripts/test_password.js`.
- [ ] Move `app-debug.apk`, `app-debug-apk/`, `app-debug-apk-latest/` out of the repo (they are big and per-phone, not per-restaurant).
- [ ] `.env.example` — add the missing keys: `SUPABASE_ACCESS_TOKEN`, `CONTEXT7_API_KEY`, `TAVILY_API_KEY`.
- [ ] Docs mention the old website address (`go4bite.vercel.app`) and home-network addresses — update them when each restaurant gets its own address.

## 6. Already done — do not touch

- [x] Leaked database key removed from `scripts/check_riders.js`, history scrubbed, repo is private, old key is dead (verified 2026-09-08).
- [x] Password checking, login speed limits, login cookies, 24-hour sessions — all good.
- [x] Database permissions locked down (30 setup files, including the lockdown migration).
- [x] Cash-on-delivery order flow, cancel windows, refunds — all good.
- [x] Live order tracking, rider app broadcast, earnings — all good.
- [x] Every restaurant uses separate hosting + separate database (no shared data) — correct for the first 10–15.

## 7. Before restaurant #2 goes live (final checks)

- [ ] Fresh copy of the template deploys twice in a row with no manual fixes.
- [ ] Cash-on-delivery test order works on the new copy.
- [ ] 1-rupee online test works (when the owner shared payment keys) — money lands in their account.
- [ ] Lock and unlock tested once on the new copy.
- [ ] Your tracker sheet has: page link, owner link, expiry date, payment status, owner phone, online-payments pending yes/no.

---

Related: `onboarding-0-to-1.md` (how you onboard each restaurant), `to-do.md` (brand and marketing jobs), `report.md` (what the product is).

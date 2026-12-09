---
status: accepted
---

# Self-serve onboarding with optional assistance

A restaurant can onboard itself: sign up, create the tenant, set the slug, delivery rate, and initial settings, and start on the Free plan. The platform guides a tenant that calls for help but does not require an operator to provision every tenant. The tenant can change its settings later.

**Consequences:** the signup path needs its own guardrails — verified email and phone, one Free tenant per business phone, rate limits, a 30-day draft purge, and a slug lock after activation. A tenant that cannot configure Razorpay can still launch on COD.

_Rejected:_ operator-only provisioning for every tenant, because it does not scale past the pilot and the user explicitly rejected running scripts or database work per restaurant. This supersedes the operator-only line in `.scratch/multi-tenant-saas/spec.md` §1.7.

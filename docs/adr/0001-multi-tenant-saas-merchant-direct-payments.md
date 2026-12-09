---
status: accepted
---

# Multi-tenant SaaS with merchant-direct payments

go4bite is one codebase, one deployment, and one shared database serving many restaurants at `/<slug>`; each restaurant is the merchant of record and customers pay that restaurant's own Razorpay account. The platform never holds order money and earns only the SaaS subscription. Customers are per-restaurant identities, and riders are global accounts with per-restaurant memberships.

**Consequences:** a restaurant without configured Razorpay credentials cannot accept online payments; the platform cannot fund refunds or settle restaurants; tenant isolation is enforced by the `tenantDb` gatekeeper plus static checks and A-vs-B tests, not by RLS alone. The detailed tenancy decisions live in `.scratch/multi-tenant-saas/spec.md` §1.

_Rejected:_ an aggregator model with platform-held funds and split settlement (the Zomato/Swiggy model), because it makes the platform a money transmitter and changes the product from infrastructure to marketplace.

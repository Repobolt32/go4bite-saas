# 02: Tenant-scoped checkout and per-tenant customer identity

**What to build:** A storefront at one tenant prices and creates orders only from that tenant's menu, settings, tax, and location. The path tenant is the only tenant source; a missing path tenant fails closed instead of falling back to the deployment tenant. The same phone at two tenants is two customers.

**Spec:** [../spec.md](../spec.md)

**Blocked by:** 01 (tenant-owned order graph)

**Status:** ready-for-agent

- [ ] Same phone at A and B produces two orders and two customer records with no cross-read.
- [ ] Forging a tenant or slug in the request body or query does not change the tenant.
- [ ] The path tenant is the only tenant source; the deployment-tenant bridge applies only to apex requests, and a slug-routed checkout with no resolvable tenant fails closed.
- [ ] Pricing reads menu items, offers, `restaurant_settings_v2`, the tax profile, and restaurant coordinates scoped to the order tenant.
- [ ] A menu item from B cannot be ordered at A; it is rejected, not priced.
- [ ] COD orders are created `confirmed`; online orders are created `created` and become `confirmed` with a server-written `paid_at` only after verified capture.
- [ ] Cancel preview, phone order list, order tracking, and owner order reads show only the order's tenant; B's order id is not found under A.
- [ ] The same idempotency key at A and B creates independent orders; a replay within a tenant returns that tenant's order.
- [ ] Delivery-fee slab values remain deployment-global in this feature, and that limitation is recorded.

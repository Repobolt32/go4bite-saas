# 01: Tenant-owned order graph

**What to build:** Every order, item, payment, and customer record belongs to exactly one tenant, and order creation refuses to proceed without a server-validated tenant. Child rows inherit the parent order's tenant. The same phone at two tenants can be two customers, and the same idempotency key at two tenants creates one order at each.

**Spec:** [../spec.md](../spec.md)

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

- [ ] Order creation without a resolved tenant is refused.
- [ ] A payload tenant that disagrees with the request tenant is refused.
- [ ] The order-creation RPC takes the server tenant, inserts every child row under it, and never trusts a payload tenant.
- [ ] Every order write supplies the existing order tenant; a null order tenant is treated as a bug, and schema-level NOT NULL stays S6.
- [ ] Order items, payments, and customers carry the parent order's tenant through an indexed foreign key, and child reads are scoped through the parent order or tenant.
- [ ] The global customer-phone unique is replaced by `(restaurant_id, phone)`, and the order-insert customer upsert uses the order's tenant.
- [ ] The global idempotency unique is replaced by `(restaurant_id, idempotency_key)`, and the replay lookup and app-side pre-check are tenant-scoped.
- [ ] The tenant gatekeeper cannot read or write tenant B's order, item, payment, or customer rows from tenant A; RLS and NOT NULL enforcement stay in S6.
- [ ] The same idempotency key at two tenants creates one order each; a replay within a tenant returns that tenant's order.
- [ ] The same phone at two tenants can exist as two customer records.
- [ ] The order tables join the tenant gatekeeper and the order-creation RPC joins its tenant RPC allow-list.
- [ ] Backfill uses only unambiguous parent relationships; the schema change is additive and restaurant-neutral with no drops or destructive data changes, and the generated types match the schema.
- [ ] The static gate is not enabled for order tables yet; ticket 09 does that.

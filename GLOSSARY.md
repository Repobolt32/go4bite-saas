# go4bite

go4bite is multi-tenant SaaS for restaurants. Each restaurant runs its own storefront and owner dashboard on one platform, customers pay the restaurant directly, and the platform earns a subscription rather than a share of order money.

## Language

### Tenancy and roles

**Platform**:
The go4bite operator that runs the shared software and subscription billing.
_Avoid_: marketplace, aggregator

**Tenant**:
One restaurant business on the platform, addressed by its slug at `/<slug>`.
_Avoid_: store, outlet (use tenant when the SaaS boundary matters)

**Owner**:
The restaurant's administrator and merchant of record; sets the menu, delivery rate, cancellation fee, and accepts or rejects orders.
_Avoid_: merchant, vendor, restaurant admin

**Customer**:
A person ordering from one tenant; customer identity is per tenant, so the same phone at two tenants is two customers.
_Avoid_: user, buyer, account

**Rider**:
A delivery person with one global account and a membership per tenant; the rider works for one tenant at a time.
_Avoid_: delivery boy, driver, partner

**Platform admin**:
The go4bite operator who can force-cancel an order for emergency support; every action is audited.
_Avoid_: super admin, support

**Subscription**:
The platform's only revenue from a tenant: a recurring SaaS plan priced by monthly order volume, separate from order payments.
_Avoid_: commission, take rate, order fee

**Plan**:
The tenant's subscription tier, defined by an order-volume band (Free, Starter, Growth, Pro, Talk).
_Avoid_: package, tier

### Billing

**Plan period**:
The one-month period from a payment date to the same date the next month, in which a tenant's delivered, non-refunded orders are counted against its plan. An upgrade starts a new period at payment; a renewal extends the current expiry.
_Avoid_: billing month, billing cycle

**Grace period**:
The three days after a plan expires during which the tenant can still take orders and the owner can log in to renew.
_Avoid_: trial, buffer

**Locked**:
The state after grace in which the storefront stops accepting orders and the owner cannot log in; the login page shows the renewal links.
_Avoid_: suspended, disabled

**Usage meter**:
The count of a tenant's delivered, non-refunded orders in the plan period, compared against the plan's order cap.
_Avoid_: quota, counter

### Order lifecycle

**Order**:
A customer's purchase from one tenant; it moves through created, confirmed, preparing, ready, out_for_delivery, delivered, or cancelled.

**Bell**:
The moment a confirmed order is released to the owner after the release window; the owner's only accept-or-reject decision point.
_Avoid_: notification, alert

**Release window**:
The 30-second period after payment capture for online orders, or order creation for COD, when the owner cannot accept. The customer can still cancel with a full refund until Accept.
_Avoid_: grace period, free-cancel timer

**Accept**:
The owner's action that moves a confirmed order to preparing; the commitment point after which the owner cannot cancel.
_Avoid_: confirm, start cooking

**Reject**:
The owner's action at the bell that cancels a confirmed order before acceptance; the customer gets a full refund.
_Avoid_: decline, deny

**Prep deadline**:
The time by which the kitchen must make an accepted order ready.
_Avoid_: ETA, ready time

**Stale order**:
An unassigned order past its prep deadline plus grace, or past the absolute creation cutoff; eligible for auto-cancel.
_Avoid_: expired order, late order

**Dispatch**:
The moment the rider verifies the pickup code at the restaurant and the order moves to out_for_delivery; rider pay starts here.
_Avoid_: pickup, handover

**Pickup code**:
The short-lived code the rider verifies at the restaurant to dispatch an order.
_Avoid_: OTP, pickup OTP

**Delivery code**:
The code the customer gives the rider at handover to prove delivery.
_Avoid_: OTP, delivery OTP

**Unable-to-Fulfil**:
The owner's post-accept declaration that the kitchen cannot fulfil an order; it is an owner-caused cancellation with a full refund, the owner bearing the gateway and rider costs.
_Avoid_: owner cancel, abort

### Cancellation and refunds

**Cancellation stage**:
The four-stage classification of a cancellation: 0 before Accept, 1 after Accept with no rider, 2 with a rider assigned but not dispatched, 3 after dispatch.

**Cancellation fee**:
The owner-set flat or percentage amount retained by the owner when a customer cancels after Accept; it covers the owner's food risk. It is the only amount deducted from the customer's refund, and is treated as GST-inclusive in v1.
_Avoid_: penalty, charge

**Gateway fee**:
The payment processor's original transaction fee, including GST; it is not reversed on refund and is absorbed by the merchant, never passed to the customer (ADR-0012).
_Avoid_: MDR, processing fee

**Refund**:
The amount returned to the customer from the tenant's own payment account; the platform never funds it.
_Avoid_: payout, credit

**Return obligation**:
The rider's duty to return cancelled food to the restaurant after a stage-3 cancellation; it is enforced by a penalty and debt lock, not by return-leg pay.

**Auto-cancel**:
A scheduled cancellation of an order the owner did not process, an abandoned unpaid order, or a stale unassigned order; it is a full refund, never charges the customer a cancellation fee or gateway fee, and the owner bears the gateway fee.
_Avoid_: auto-reject (use auto-cancel for the outcome, auto-reject for the owner's window)

**Auto-reject window**:
The 5-minute period after the bell during which the owner must accept or reject a confirmed order before it is auto-cancelled.
_Avoid_: timeout, expiry

### Delivery and rider pay

**Delivery fee**:
The amount the customer pays for delivery; it equals the rider's pay and is calculated per started kilometre at the owner's rate, with a ₹20 minimum under 2 km.
_Avoid_: delivery charge, shipping

**Rider pay**:
The delivery fee earned by the rider for an order; paid once on delivery or on a stage-3 cancellation, with no return-leg pay.
_Avoid_: earning, commission, trip fee

**COD**:
Cash on delivery; the order is confirmed at creation, has no gateway fee, cannot be charged a cancellation fee in v1, can be disabled by the owner, and has no per-phone strike count. One COD-unreachable cancel makes that phone prepaid-only at that tenant.
_Avoid_: cash order

**Prepaid-only**:
The state of a customer phone at a tenant after a customer-caused COD unreachable; future orders from that phone must be paid online. The owner can reset it.
_Avoid_: COD ban, blacklist

**Delivery pin**:
The exact location the customer drops at checkout; the rider's only delivery obligation, and the place where an unreachable report must be made.
_Avoid_: address, location

**Customer-unreachable**:
The state in which the rider cannot contact or hand over to the customer at the delivery pin after calling and waiting; the rider reports it, the system cancels it as customer-caused when the protocol is followed. In a batch, the rider moves to the other stop after the first call and calls again before returning the food.
_Avoid_: no-show, failed delivery

**Leave-at-door**:
A prepaid delivery completed without handover when the tenant enables it, proven by timestamp, GPS, and an optional photo.
_Avoid_: drop-off, no-contact delivery

**Settlement**:
The periodic payout of rider pay for delivered and stage-3 cancelled orders, minus penalties.
_Avoid_: payout run, payroll

### Batching

**Batch**:
Two orders combined by the owner onto one rider; each stop is paid its own delivery fee and the batch must not delay the later stop beyond the promise plus ten minutes.
_Avoid_: trip, route, multi-order

**Batch dissolution**:
The removal of one order from a batch; before dispatch it restores the survivor's solo pay and ETA, and after dispatch it changes nothing.
_Avoid_: split, unbatch

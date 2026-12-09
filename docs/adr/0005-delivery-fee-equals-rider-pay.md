---
status: accepted
---

# Delivery fee equals rider pay, with a ₹20 floor under 2 km

The owner sets a per-started-kilometre delivery rate in the admin settings. The customer's delivery fee is the rider's pay: `ceil(distance_km) × rate`, with a minimum of ₹20 when the distance is under 2 km. The platform takes no cut of the delivery fee, and free-delivery offers are disabled in v1. The owner sets the rate knowing that the rider's return leg after a stage-3 cancellation is unpaid.

**Consequences:** a discounted or free delivery fee would break the stage-3 refund math, because the customer's refund would deduct ₹0 while the rider still earns the per-kilometre fee; the owner would fund the difference. The owner must price the rate to cover the rider's round trip if the owner wants the rider whole.

_Rejected:_ the repo's banded payout (₹30/₹40/per-km) and free-delivery offers because they decouple the customer's delivery fee from the rider's pay.

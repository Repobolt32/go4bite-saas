---
status: amended
---

# Batch customer-unreachable

**Amended by ADR-0012:** the merchant absorbs the gateway fee; it is not deducted from the customer's refund.

When a batched stop is unreachable, the other stop's promise wins over waiting at the first pin. The rider calls the stop-1 customer; if there is no answer, the rider taps “can't reach” and continues to stop 2 without waiting for the owner. The owner is notified remotely: leave-at-door (prepaid only) is available only while the rider is still at the pin, and an owner cancel makes the rider return the food after stop 2. If the owner is silent, the rider calls stop 1 again after delivering stop 2; an answer means deliver, and no answer means return the food and cancel as customer-caused. The rider is paid the failed stop's delivery fee once, plus the survivor's fee on delivery; there is no return-leg pay. The return timer starts after stop 2 is delivered.

**Consequences:** the failed stop's food rides with the rider until after stop 2, and the owner's leave-at-door choice lapses when the rider leaves the pin. The refund follows ADR-0009: total minus cancellation fee, delivery fee, and gateway fee for prepaid; COD has no refund, the owner bears the food and rider cost, and the phone becomes prepaid-only. This is the batch exception to the single-delivery five-minute owner window in ADR-0009; the second call after stop 2 is the retry, and the owner's silence defaults to return plus customer-caused cancel when that call fails.

_Rejected:_ waiting at stop 1 for the owner's five-minute decision (breaks stop 2's promise), cancelling immediately without the second call (loses the retry), and returning the food to the restaurant before stop 2 (adds a detour and delays the survivor).

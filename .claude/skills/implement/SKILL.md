---
name: implement
description: "Implement a piece of work based on a spec or set of tickets."

---

Implement the work described by the user in the spec or tickets.

If the user passes a ticket reference, fetch it from the issue tracker and state its title before starting. If the reference is ambiguous, ask.

Call the Skill tool with "tdd" where possible, at pre-agreed seams.

Run typechecking regularly, single test files regularly, and the full test suite once at the end.

Once done, classify the work before reviewing. Simple, mechanical changes (copy, wiring, cache prefixes, small UI) need only the proof gate and a self-read of the diff — no independent review. Money, tenancy, auth, concurrency, shared interfaces, or cross-module changes warrant a review. For multi-ticket work, review by dependency cluster and run one final review over the whole slice; do not run a full review after every ticket. Call the Skill tool with "code-review" only when the work clears that bar.

Commit your work to the current branch.

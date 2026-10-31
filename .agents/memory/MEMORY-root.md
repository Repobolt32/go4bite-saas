# 🧠 go4bite Project Memory Index

## 🗺️ Project Atlas (Responsibility Map)
- [actions](file:///e:/desktop/go4bite/go4bite-code/src/app/actions/) -> **Source of Truth** for mutations, auth, and backend logic. Must follow strict `{ success, data?, error? }` return format.
- [app](file:///e:/desktop/go4bite/go4bite-code/src/app/) -> App Router pages & API webhooks (e.g., Razorpay webhook route).
- [components](file:///e:/desktop/go4bite/go4bite-code/src/components/) -> Pure React components. Banned from direct DB mutations; must invoke Server Actions instead.
- [lib](file:///e:/desktop/go4bite/go4bite-code/src/lib/) -> Infrastructure integration adapters (Supabase clients, Razorpay wrapper, pricing models).
- [types](file:///e:/desktop/go4bite/go4bite-code/src/types/) -> Shared interfaces & DB types.
- [supabase/migrations](file:///e:/desktop/go4bite/go4bite-code/supabase/migrations/) -> Canonical database schema. Do not make destructive migrations.
- [.planning](file:///e:/desktop/go4bite/go4bite-code/.planning/) -> Design specifications & historical notes (read-only reference).

## 🔗 Critical Entry Points & Routing
- **Auth Guard Middleware:** [middleware.ts](file:///e:/desktop/go4bite/go4bite-code/src/middleware.ts)
- **Supabase Client Instances:** [supabase.ts](file:///e:/desktop/go4bite/go4bite-code/src/lib/supabase.ts) & [supabaseAdmin.ts](file:///e:/desktop/go4bite/go4bite-code/src/lib/supabaseAdmin.ts)
- **Razorpay Hook Router:** [route.ts](file:///e:/desktop/go4bite/go4bite-code/src/app/api/webhooks/razorpay/route.ts)
- **Cart State State-Machine:** [useCart.ts](file:///e:/desktop/go4bite/go4bite-code/src/hooks/useCart.ts)

## 💡 Repository Constraints & Gotchas
- **Database Pooling:** Do not write standard database pool initializations. Serverless limits cause immediate timeouts. Always import the Supabase adapters from `src/lib/supabase.ts`.
- **Razorpay Webhooks:** Always verify webhook payloads using raw body buffers rather than JSON-parsed strings to prevent HMAC validation mismatches.
- **Styling Architecture:** go4bite uses Tailwind CSS v4. Config tokens are declared inside `src/app/globals.css` using CSS `@theme` directives, NOT in `tailwind.config.js`.

## 🏁 Handover Checkpoint
- **Active Branch:** `main`
- **Last Completed Task:** Initialized root-level `MEMORY.md` to establish Project Atlas.
- **Immediate Next Step:** Awaiting new feature requirements from the user.

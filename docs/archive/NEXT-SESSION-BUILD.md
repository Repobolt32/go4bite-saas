# Next Session — Build & Test: Rider APK + POS Electron — HISTORICAL

> **Pre-SaaS snapshot (2026-10-10).** This session plan predates the multi-tenant
> conversion. See `AGENTS.md` and `docs/plans/2026-10-30-multi-tenant-saas-REPORT.md`
> for current work.

Status as of 2026-10-10 (inspection only; Electron build was interrupted mid-run, Android SDK absent).

## Current state (verified)

- **Electron**: `release/` stale (installer 8:37 AM — predates the 1:34 PM merge). `electron/.next/standalone/server.js` stale (8:21 AM). Last build attempt interrupted: `.next` was rebuilt at 2:12 PM but the standalone copy + electron-builder steps never ran.
- **Android**: NO SDK installed (no `ANDROID_HOME`, no `local.properties`, no SDK dirs). JDK 17 Temurin present. AGP 8.2.1 / Gradle wrapper 8.7 (8.7 not in `~/.gradle` cache — first run downloads it). compileSdk/targetSdk 34, minSdk 22.
- **Signing**: `android/app/build.gradle` has no release signingConfig → use `assembleDebug` (debug-signed, installable). `android/release.keystore` exists but is unused locally.
- **`out/` dir missing** (needed by `cap sync`; create empty).
- **`%APPDATA%\Resto Dashboard\env.json` missing** → packaged POS has no Supabase/secret env for its embedded server (SEC-7 flow).
- **Uncommitted**: `src/app/layout.tsx`, `todo.md` (will be baked into builds — intended).
- **Branch `new`**: 17 commits ahead of origin/new (unpushed). Deployment `go4bite.vercel.app` is dead (`DEPLOYMENT_NOT_FOUND`).
- **Wi-Fi IPv4**: 192.168.29.229 → rider APK + POS env target `http://192.168.29.229:3000`. Phone must be on the same network.
- **DB** (xflxiilggdxwikndxnwq): E2E test menu (6 "E2E *" items) — usable for testing.

## Chosen approach

One server for everything: `npm run dev` on :3000 (LAN-exposed) serves browser + phone + packaged POS.

- Rider APK points at `http://192.168.29.229:3000/rider/login` (cleartext OK — root config has `cleartext: true`).
- Packaged POS env.json sets `ELECTRON_SERVER_URL=http://192.168.29.229:3000` → connects to the same server, skips spawning its own (avoids port-3000 clash).
- Alternative quick check: `npm run electron:dev` (unpackaged, dev server).

## Tasks

### 1. Android SDK setup (~10–20 min)
1. Download: `https://dl.google.com/android/repository/commandlinetools-win-11076708_latest.zip` (reachability verified HTTP 200).
2. Extract so the path is `%LOCALAPPDATA%\Android\Sdk\cmdline-tools\latest\bin\sdkmanager.bat` (the zip's `cmdline-tools` folder must be renamed to `latest`).
3. Install packages + licenses:
   - `& "$env:LOCALAPPDATA\Android\Sdk\cmdline-tools\latest\bin\sdkmanager.bat" --sdk_root="$env:LOCALAPPDATA\Android\Sdk" "platform-tools" "platforms;android-34" "build-tools;34.0.0"`
   - `... --licenses` (accept all)
4. Write `android/local.properties`: `sdk.dir=C:\\Users\\iamku\\AppData\\Local\\Android\\Sdk`

### 2. Rider APK build (~5–10 min + Gradle 8.7 download)
1. `New-Item -ItemType Directory out` (if missing).
2. `$env:CAPACITOR_SERVER_URL="http://192.168.29.229:3000/rider/login"; npm run cap:sync`
   - Verify `android/app/src/main/assets/capacitor.config.json` now shows the LAN URL (also removes the stale go4bite URL).
3. `cd android; .\gradlew.bat assembleDebug`
4. Artifact: `android/app/build/outputs/apk/debug/app-debug.apk` (expect ~3–4 MB).
5. Install: copy to phone, or `%LOCALAPPDATA%\Android\Sdk\platform-tools\adb.exe install -r <apk>` (USB debugging).

### 3. Electron POS build (~15–20 min — do NOT interrupt)
1. `npm run electron:build` (standalone build → copy → electron-builder NSIS).
2. Verify freshness: `electron/.next/standalone/server.js` + `release/Resto Dashboard Setup 0.1.0.exe` timestamps ≈ now.
3. Verify SEC-7: no `.env` anywhere under `release/`.

### 4. POS runtime config (1 min)
Create `%APPDATA%\Resto Dashboard\env.json` with all keys from repo `.env` + `ELECTRON_SERVER_URL=http://192.168.29.229:3000`.
Test via `release/win-unpacked/Resto Dashboard.exe` (no install needed) or run the installer.

### 5. Smoke test flow
1. Terminal: `npm run dev` — keep it open. From the phone browser first hit `http://192.168.29.229:3000/rider/login` (validates LAN + Windows Firewall — allow Node if prompted).
2. PC browser: place COD order (menu → checkout).
3. POS exe: bell rings → accept → order appears in owner dashboard.
4. Rider (phone browser or APK): login → accept/assign → start ride → mark delivered.
5. Check tracker + owner dashboard state.

## Gotchas

- Start the dev server in your own terminal; background processes from agent sessions get killed.
- LAN IP may change (DHCP) — APK + env.json bake it; if it changes, redo tasks 2.2 and 4.
- POS exe (with LAN URL in env.json) does NOT spawn its own server — `npm run dev` must be running.
- Old go4bite app had package `com.go4bite.rider`; new APK is `com.resto.rider` — no install conflict.
- Optional: push branch `new` (17 commits) for backup/CI.

## Optional / later

- Load `supabase/seed.sql` for a generic (non-E2E) menu.
- Redeploy to Vercel (env var list in `docs/DEPLOY-CHECKLIST.md`) → rider APK then works without the PC.
- CI APK route exists (`build-apk.yml`, `workflow_dispatch`) but bakes the `localhost:3000` URL — needs a workflow edit (pass `CAPACITOR_SERVER_URL`) to be useful.

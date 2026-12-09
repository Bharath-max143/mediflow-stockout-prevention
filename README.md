# MediFlow AI — Autonomous Agentic Medicine Supply Intelligence Platform

**Tagline:** *Predict. Prevent. Protect.*

MediFlow AI is a full-stack autonomous decision-support platform built for **The Last-Mile Healthcare Crisis: Preventing Essential Medicine Stockouts Before They Happen**. It combines deterministic forecasting, FEFO expiry intelligence, safety-constrained stock redistribution, post-redistribution procurement planning, and a real **Google Gemini (`@google/genai`)** multi-agent orchestration engine with human-in-the-loop approval and an isolated Digital Twin simulator.

> **Simulation Notice:** All healthcare facilities (10 simulated Hyderabad network sites), 30 essential medicines, batch inventories, transport routes, purchase orders, and financial outcomes are simulated for decision-support evaluation. MediFlow AI is strictly a logistics/supply-chain platform and refuses clinical diagnosis or prescribing queries.

---

## Five Core Problem Statement Pillars

1. **Predictive Stockout Intelligence** — Walk-forward backtesting across Weighted Moving Average (WMA), Simple Exponential Smoothing (SES), and Holt Linear Trend selects the lowest-error model per facility-medicine pair, projects 30-day FEFO stock balances, computes criticality-weighted dynamic safety stock, and classifies risk (`Critical`, `High`, `Medium`, `Low`).
2. **Medicine Expiry Intelligence** — Sequential First-Expired, First-Out (FEFO) batch consumption tracking prevents double-counting across batches, isolates expired stock (`0` transferable surplus), and identifies near-expiry transferable surplus.
3. **Smart Resource Redistribution** — Minimum-cost FEFO transfer optimizer prioritizes expiring surplus over fresh stock while enforcing unskippable deterministic safety guardrails (batch identity, shelf life after transit, cold-chain `2–8°C` route & facility capability, donor safety-stock & 14-day buffer protection, and duplicate-allocation prevention).
4. **Intelligent Procurement Planning** — Calculates net procurement gaps *after* accounting for usable stock, confirmed purchase orders, approved transfers, and planned redistributions without double-counting, recommending exact order dates and lead-time-aware arrival dates.
5. **AI Decision Intelligence** — Multi-agent architecture powered by `@google/genai` with a dynamic **Supervisor Agent** whose validated structured execution plan selects and delegates to specialized agents across **22 executable tools**, backed by a live **AI Decision Assistant**, **Medicine Digital Twin**, and clearly labelled **Algorithm-Only Fallback Mode** whenever `GEMINI_API_KEY` is unavailable.

---

## Quick Start (Local Installation)

### Prerequisites
- **Node.js 20+** (verified on `Node.js v22.23.5`)
- **npm 10+**

### 1. Install Dependencies (Reproducible Lockfile)
```bash
npm ci
```
*(A synchronized `package-lock.json` is committed and verified via `npm ci` in GitHub Actions CI and clean-checkout builds.)*

### 2. Configure Environment Variables
Copy `.env.example` to `.env` (never commit `.env` — it is excluded in `.gitignore` and enforced by `npm run secret-scan`):

```bash
cp .env.example .env
```

| Variable | Required | Default | Purpose |
| :--- | :---: | :--- | :--- |
| `GEMINI_API_KEY` | Optional | *(none)* | Server-side Google Gemini API key. If omitted or quota-exhausted, the platform runs transparently in **Algorithm-Only Fallback Mode**. |
| `GEMINI_MODEL` | Optional | `gemini-3.5-flash` | Primary Gemini model verified via a live dual smoke test (structured JSON output + function calling) before marking AI connected. |
| `GEMINI_FALLBACK_MODEL` | Optional | `gemini-3.5-flash-lite` | Secondary verified Gemini model probed automatically (along with the ordered fallback chain) if `GEMINI_MODEL` returns `429 RESOURCE_EXHAUSTED`, `404 NOT_FOUND`, `503 UNAVAILABLE`, or timeout. Exhausted daily quotas fail fast with 0 retries. |
| `ADMIN_SETUP_SECRET` | For first-run setup | *(none)* | Mandatory server-side secret (`>= 12 chars`) protecting `/api/auth/bootstrap-admin` so unauthenticated public visitors can never claim administrator privileges. |
| `SESSION_SECRET` | Recommended in prod | Ephemeral random | HMAC-SHA256 signing key for operator Bearer tokens (ephemeral 256-bit key generated per boot if unset). |
| `ADMIN_PASSCODE` | Optional | *(none)* | Optional server-side override login credential for username `admin` in headless/container deployments. |
| `PORT` | Optional | `3000` | Server port. |

### 3. Run in Development or Production Mode
```bash
# Development server (Express API + Vite middleware on http://localhost:3000)
npm run dev

# Production build (Vite client SPA + esbuild server bundle dist/server.mjs) & start
npm run build
npm start
```

---

## Evaluator Access (Published App & Local Setup)

MediFlow AI **never ships hardcoded administrator passwords** and **never allows client-side auth bypass or role self-assignment**. Hackathon judges and evaluators can test every core workflow immediately on the published deployment or locally:

### Option A — Instant Published Evaluator Sandbox (Recommended for Hackathon Judges)
1. Open MediFlow AI and click **Operator Sign In** in the top header (or trigger any protected action such as **Run AI Crisis Analysis** or **Approve**).
2. Click the **"Try Demo — Evaluator Access"** button inside the login dialog—no administrator password is required.
3. The backend (`POST /api/auth/demo-session`) mints a signed, time-limited (2h) Bearer token with the restricted server-assigned role **`demo_evaluator`** and provisions a **completely isolated in-memory sandbox store** for that session:
   - **Allowed inside your isolated sandbox:** Run autonomous multi-agent AI analysis, query the AI Decision Assistant, approve/modify/dispatch/complete simulated stock transfers, approve/reject procurement proposals, reset Crisis Prevention Mode, adjust simulated inventory, and run Digital Twin stress simulations.
   - **Strictly preserved safeguards:** Every simulated approval still enforces `X-Human-Approval-Confirmed: true` and deterministic Safety Validation guardrails; Gemini endpoints enforce per-session, per-IP demo anti-rotation, and global rate limits; your changes never affect other evaluators or the primary dataset.
   - **Strictly blocked (`HTTP 403`):** Administrator-only user management (`/api/auth/users`), first-run bootstrap (`/api/auth/bootstrap-admin`), and primary dataset reset (`/api/data/reset`). Signing out immediately revokes the token and disposes the sandbox.

### Option B — Automated Local Demo Seeder (Local Multi-Role Evaluation)
```bash
npm run seed:demo-users
```
This script generates random, high-entropy per-run demo passwords locally, hashes them with `crypto.scrypt` + unique salts into the gitignored `data/mediflow-users.json` store, and prints the one-time local credentials (`admin`, `approver`, `analyst`) to your terminal only.

### Option C — Protected First-Run Admin Bootstrap via UI
1. Set `ADMIN_SETUP_SECRET` in `.env` (minimum 12 characters) and restart the server.
2. Click **Operator Sign In** in the MediFlow AI top header → switch to **Initialize Admin** → enter the `ADMIN_SETUP_SECRET` along with your chosen administrator username and strong password.
3. Once the first admin is registered, `/api/auth/bootstrap-admin` permanently locks (`HTTP 409`). Use **Dataset & Audit Log → Admin Operator Management** to provision `approver` and `analyst` accounts.

### Demo Walkthrough (5-Pillar Crisis Prevention Scenario)
1. **Observe the Built-in Crisis:** On **Command Center** or **Forecasting**, inspect **Shamshabad Community Health Center (`FAC-08`) — Insulin Glargine (`MED-01`)**: `20` usable units at `5/day` → predicted stockout on **Day 4** (`25`-unit 14-day shortage before Day-10 confirmed PO of `60` units).
2. **Inspect FEFO Expiry Surplus:** Open **Expiry Intelligence** to verify **Banjara Hills Specialty Center (`FAC-09`)** holds a `50`-unit Insulin Glargine batch expiring in **15 days** with safe transferable surplus.
3. **Run the Multi-Agent Workflow:** Sign in (`analyst`, `approver`, or `admin`), open **Agent Control**, click **Verify Model Capabilities** (runs dual structured-output + function-calling probe), and click **Run Full Agentic Analysis**. Inspect the Supervisor's structured execution plan and tool call trace.
4. **Human-in-the-Loop Approval:** Signed in as `approver` or `admin`, open **Redistribution**, review the safety-validated **25-unit transfer** (`FAC-09 → FAC-08`), and execute **Approve (Reserve Stock)** → **Dispatch (`In Transit`)** → **Complete Delivery**. Confirm `FAC-08` 14-day shortage drops to **0** while donor safety stock remains protected.
5. **Procurement & Digital Twin:** Approve a post-redistribution procurement proposal in **Procurement**, then stress-test a `+40%` demand surge + `4`-day supplier delay in **Digital Twin** without altering live inventory.

---

## Architecture & Documentation

- **[`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md)** — Modular backend architecture (`server/engines/*`, `server/ai/*`, `server/storage/*`, `server/middleware/*`, `server/routes/*`, `server/security/*`, `server/tools.ts`, `server/geminiAgents.ts`, `server/store.ts`, `server/app.ts`), versioned WeakMap caching, isolated demo sandboxes, and lazy-loaded frontend code splitting.
- **[`docs/PROBLEM_ALIGNMENT.md`](docs/PROBLEM_ALIGNMENT.md)** — Explicit traceability matrix linking all five mandatory problem statement requirements to code modules, endpoints, UI views, and automated E2E tests.
- **[`docs/API.md`](docs/API.md)** — Complete REST API reference with RBAC role matrix, Zod validation rules, confirmation header requirements, and rate limits.
- **[`docs/TEST_REPORT.md`](docs/TEST_REPORT.md)** — Genuine executed verification, V8 coverage (`96.02%` lines), AST complexity audit, benchmark, and `axe-core` accessibility report.

---

## Hack2skill Evaluation Criteria Mapping

| Evaluation Parameter | Key Engineering Improvements Implemented |
| :--- | :--- |
| **1. Security** | Replaced insecure `/api/auth/operator-session` (`404`) with `crypto.scrypt` salted password login, constant-time verification, server-assigned RBAC (`admin`, `approver`, `analyst`, `demo_evaluator`), HMAC-SHA256 Bearer tokens held strictly in JS memory with revocation, `ADMIN_SETUP_SECRET`-protected first-run bootstrap, `X-Human-Approval-Confirmed` guard on approvals, strict Zod validation (`400`) on all API bodies, layered sliding-window rate limiters (`429` + `Retry-After`) on auth/AI/mutation routes, CSV formula-injection sanitization, and automated `npm run secret-scan`. |
| **2. Code Quality** | Enabled strict TypeScript (`strict: true`, `noUnusedLocals: true`, `noUnusedParameters: true`, `0` errors), ESLint 10 + React Hooks linting (`0` errors, `0` warnings), decomposed `server/geminiAgents.ts` (`1,348 → 288` lines), `server/store.ts` (`1,082 → 819` lines), `server/tools.ts` (`TOOL_HANDLERS` map), and `server/routes/*` with **0 circular dependencies**, **0 `!` non-null assertions**, **-90% type assertions**, **-46.5% max cyclomatic complexity**, and GitHub Actions CI (`.github/workflows/ci.yml`). |
| **3. Efficiency** | WeakMap dataset-versioned cache with automatic invalidation on every store mutation, O(1) `Map` lookups across inventory/CSV/tool layers, route-level `React.lazy` + Rolldown vendor splitting reducing main entry JS by **94.7%** (`1,143.54 kB → 60.68 kB`, zero build warnings), and a non-dropping deferred auto-analysis trigger queue. |
| **4. Testing** | Vitest + Supertest + `jsdom` + `axe-core` suite (**10 files, 67 tests, 0 failed**) achieving **96.02% line / 94.17% statement / 98.50% function / 81.94% branch coverage** across all tracked backend modules (including **99.12% lines** on `server/engines/*` and **100% lines** on `proposalRoutes.ts`, `aiRoutes.ts`, and `capabilityProbe.ts`). |
| **5. Accessibility** | Preserved existing visual design while implementing WCAG 2.1 AA skip link, semantic landmarks (`<header>`, `<nav>`, `<main>`), `aria-current="page"`, Escape-key modal close, `focus-visible` outlines, explicit `<label htmlFor>` / `aria-label` associations, `aria-live="polite"` notifications, and verified **0 critical/serious `axe-core` violations**. |
| **6. Problem Statement Alignment** | Complete end-to-end delivery of all 5 pillars (Predictive Stockout, FEFO Expiry, Smart Redistribution, Intelligent Procurement, and Agentic Decision Intelligence) verified on a realistic 10-facility, 30-medicine simulated Hyderabad healthcare network with live Digital Twin impact quantification. |

---

## Genuine Verified Test & Benchmark Results

All checks below were executed directly against this codebase (full details in [`docs/TEST_REPORT.md`](docs/TEST_REPORT.md)):

```bash
npm ci                  # PASSED — synchronized package-lock.json, 0 high/critical vulnerabilities
npm run secret-scan     # PASSED — 0 hardcoded credentials or unignored sensitive files
npm run lint            # PASSED — tsc --noEmit (strict: true), 0 errors
npm run lint:eslint     # PASSED — eslint ., 0 errors, 0 warnings
npm run test:coverage   # PASSED — 10/10 files, 67/67 tests passed (96.02% backend line coverage)
npm run benchmark       # PASSED — WeakMap versioned engine cache benchmark
npm run build           # PASSED — Vite 8 SPA (60.68 kB entry, 0 warnings) + dist/server.mjs (275.2 kB)
```

- **Critical Business Logic Coverage (`server/engines/*`):** `97.11%` Statements | `100.00%` Functions | `99.12%` Lines
- **Route Modules (`server/routes/*`):** `95.35%` Statements | `96.47%` Functions | `97.17%` Lines (`proposalRoutes.ts` & `aiRoutes.ts` at `100%` Lines)
- **Storage & Demo Sandbox Layer (`server/storage/*`):** `97.14%` Statements | `100.00%` Functions | `97.53%` Lines
- **AI Orchestration & Capability Probe (`server/ai/*` + `server/geminiAgents.ts`):** `93.21%–97.84%` Statements | `93.99%–97.84%` Lines
- **Security Layer (`server/security/*`):** `92.03%` Statements | `100.00%` Functions | `95.19%` Lines
- **Overall Tracked Backend:** `94.17%` Statements | `81.94%` Branches | `98.50%` Functions | `96.02%` Lines

### Live Gemini Verification & Known Architectural Notes
- **Live Remote Gemini API Execution:** Configured with primary **`gemini-3.5-flash`** and fallback **`gemini-3.5-flash-lite`** across an ordered verified failover chain. When `GEMINI_API_KEY` is absent or upstream quotas are exhausted, the server honestly reports `connected: false` and operates in functional **Algorithm-Only Fallback Mode**.
- **Cloud Run & Ephemeral Storage Behavior:** Production server (`dist/server.mjs`) binds to `0.0.0.0:$PORT`, enables `trust proxy` (`1`) for accurate per-client IP rate limiting behind Cloud Run load balancers, serves `GET /api/health`, returns JSON `404` for unknown `/api/*` routes, sets immutable cache headers on hashed `/assets/*`, and handles `SIGTERM`/`SIGINT` gracefully. **Storage limitation:** Evaluator demo sandboxes are intentionally in-memory (2h TTL, LRU max 50, cleared on logout or container restart) and primary simulated state persists to local JSON files under `data/` (ephemeral across Cloud Run cold starts/redeployments; multi-instance production deployments should attach a managed database and shared session/rate-limit store).
- **Intentionally Public Synthetic Read/Sandbox Routes:** Read-only simulated dashboard routes (`/api/overview`, `/api/forecasts`, `/api/expiry`, `/api/inventory/batches`, `/api/crisis-scenario`, `/api/ai/status`, `/api/health`) and the isolated Digital Twin sandbox (`/api/digital-twin/simulate`) are intentionally public for synthetic demo inspection with sliding-window rate limiting and `X-MediFlow-Data-Scope` headers, whereas bulk CSV export (`/api/data/export-csv`), cache telemetry (`/api/metrics/cache`), AI routes, approvals, and mutations require authenticated RBAC tokens (see [`docs/API.md`](docs/API.md)).

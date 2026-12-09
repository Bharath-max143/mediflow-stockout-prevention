# MediFlow AI — Architecture & Agentic Design

## 1. System Overview

MediFlow AI is a full-stack autonomous medicine supply intelligence platform built with **React 19 + TypeScript + Tailwind CSS v4** on the frontend and **Express + TypeScript + `@google/genai`** on the backend. Every healthcare facility, medicine batch, historical consumption series, purchase order, transport route, and simulated intervention outcome models a 10-facility, 30-medicine Hyderabad district healthcare network (100% synthetic data).

```text
+------------------------------------------------------------------------------+
|  React 19 Frontend (Vite 8 + Tailwind CSS v4 + Recharts + WCAG 2.1 AA UI)    |
|  - Eager Command Center + Lazy-Loaded Secondary Modules (React.lazy/Suspense)|
|  - Dedicated OperatorAuthModal ("Try Demo — Evaluator Access" + Operator)    |
|  - In-Memory Bearer Auth Token (never stored in localStorage/sessionStorage) |
+------------------------------------+-----------------------------------------+
                                     | REST JSON + Bearer Token + Confirmation Header
+------------------------------------v-----------------------------------------+
|  Express API Layer (server/app.ts + server/routes/* + server/middleware/*)   |
|  - authRoutes, analyticsRoutes, inventoryRoutes, proposalRoutes, aiRoutes    |
|  - Scrypt + HMAC-SHA256 Auth, RBAC (admin/approver/analyst/demo_evaluator),  |
|    Layered Sliding-Window Rate Limiters, Strict Zod Request Validation       |
+------------------------------------+-----------------------------------------+
          |                          |                          |
          v                          v                          v
+--------------------+    +---------------------+    +-------------------------+
| Multi-Agent Layer  |    | Deterministic Core  |    | Storage & Sandboxes     |
| server/geminiAgents|    | server/engines/*    |    | server/store.ts         |
| + server/ai/*      |    | - Backtested WMA/   |    | + server/storage/*      |
| - geminiClient.ts  |    |   SES/Holt Forecast |    | - sessionRegistry.ts    |
| - capabilityProbe  |    | - Strict FEFO       |    |   (AsyncLocalStorage,   |
| - workflowPhases   |    |   Expiry Engine     |    |    LRU + 2h TTL)        |
| - assistant.ts     |    | - Redistribution &  |    | - csvCodec.ts (RFC-4180 |
| - 22 Tools (Map)   |    |   Procurement Opt   |    |   + Formula Sanitizer)  |
| - Fallback Mode    |    | - Safety Guardrails |    | - Transactional Locks & |
|                    |    | - Versioned Cache   |    |   Deferred Auto-Queue   |
+--------------------+    +---------------------+    +-------------------------+
```

## 2. Modular Backend Decomposition

| Module | Responsibility |
| --- | --- |
| `server/app.ts` | Thin Express composition root configuring `trust proxy`, security headers, JSON parsing, request-scoped demo sandbox routing, route modules, and JSON `404` / centralized error handlers. |
| `server/middleware/authMiddleware.ts` | Bearer token extraction, RBAC middleware (`requireAuth`), mandatory `X-Human-Approval-Confirmed: true` guard, typed `getRequestOperator()`, and `parseBody()` / `sendActionResult()` helpers. |
| `server/routes/authRoutes.ts` | First-run `ADMIN_SETUP_SECRET`-protected bootstrap, scrypt login, isolated evaluator demo sessions (`POST /api/auth/demo-session`), token revocation & sandbox disposal logout, and admin-only operator management. |
| `server/routes/analyticsRoutes.ts` | Network overview KPIs, forecasts, FEFO expiry lists, isolated Digital Twin simulation, Crisis Prevention baseline vs. intervention telemetry, and authenticated cache telemetry. |
| `server/routes/inventoryRoutes.ts` | Risk thresholds, filtered batch inspection (O(1) `Map` lookups), reservation-safe batch adjustments, PO delay simulation, authenticated CSV import/export, crisis scenario reset, and admin-only dataset reset. |
| `server/routes/proposalRoutes.ts` | Human-in-the-loop transfer lifecycle (`modify`, `approve`, `dispatch`, `complete`, `reject`, `cancel`) and procurement approval/rejection routes. |
| `server/routes/aiRoutes.ts` | Gemini status reporting, live capability smoke test, model catalog discovery, multi-agent workflow trigger/stop, and AI Decision Assistant chat. |
| `server/security/auth.ts` | Salted `crypto.scrypt` password hashing, constant-time comparisons, Zod-validated user & token schemas, server-assigned RBAC (`admin`, `approver`, `analyst`, `demo_evaluator`), and HMAC-SHA256 Bearer tokens with `jti` revocation. |
| `server/security/schemas.ts` | Strict Zod validation schemas rejecting `NaN`, non-finite numbers, negative quantities, malformed IDs, and unexpected fields (including client-supplied roles). |
| `server/security/rateLimiter.ts` | Sliding-window rate limiters for auth, demo creation, reads, simulations, exports, mutations, and layered AI limits (per-session, per-IP demo anti-rotation, and global Gemini quota) with `Retry-After` and `X-RateLimit-*` headers. |
| `server/ai/geminiClient.ts` | Configurable `GEMINI_MODEL` / `GEMINI_FALLBACK_MODEL` resolution, ordered verified failover chain, daily-quota fail-fast (0 retries + cooldown) vs. bounded transient retry backoff, and request timeout guards. |
| `server/ai/capabilityProbe.ts` | Dual live capability verification (structured JSON schema output + `mediflow_smoke_probe` function-calling round-trip) and live `ai.models.list()` model catalog filtering. |
| `server/ai/workflowPhases.ts` | Cohesive execution modules for all 7 workflow phases (Supervisor inspection loop + Zod-validated structured plan, Demand Forecasting, Expiry Intelligence, Redistribution, mandatory Safety Validation with bounded replan, Procurement, and Decision Intelligence synthesis). |
| `server/ai/assistant.ts` | Multi-turn AI Decision Assistant with prompt-injection fencing, clinical non-diagnosis guardrail, bounded tool-calling rounds, automatic model failover, and deterministic supply-chain fallback. |
| `server/geminiAgents.ts` | Thin session-scoped workflow coordinator delegating to `server/ai/*` and maintaining full backward-compatible public exports. |
| `server/tools.ts` | All 22 executable tool declarations and handler-map dispatch (`TOOL_HANDLERS`) with O(1) facility/medicine lookups and compact token budgets. Human approval/execution endpoints are intentionally excluded. |
| `server/storage/sessionRegistry.ts` | Generic `AsyncLocalStorage` demo sandbox registry with transparent `Proxy` dispatch, LRU eviction (`MAX_CONCURRENT_DEMO_SESSIONS = 50`), and 2-hour idle TTL pruning. |
| `server/storage/csvCodec.ts` | RFC-4180 CSV parser, CSV export with formula-injection sanitization, and validated batch import using O(1) `Map`/`Set` lookups. |
| `server/store.ts` | Atomic JSON persistence with persisted-dataset validation, transactional reservation locking, duplicate approval/completion idempotency, crisis scenario reset, and non-dropping deferred auto-analysis queue. |
| `server/engines/*` | Deterministic core (`cache.ts`, `forecasting.ts`, `expiry.ts`, `validation.ts`, `redistribution.ts`, `simulation.ts`) with WeakMap dataset-versioned memoization invalidated on every mutation. |

## 3. Frontend Architecture & Code Splitting

- **Shell & Entry (`src/App.tsx`):** Eagerly loads `CommandCenter` and `OperatorAuthModal` for fast initial paint (`60.68 kB` / `13.66 kB` gzip main app chunk).
- **Route-Level Lazy Loading:** All 10 secondary workspace views (`AgentControlView`, `CrisisPreventionView`, `ForecastingView`, `ExpiryView`, `RedistributionView`, `ProcurementView`, `FacilityNetworkView`, `DigitalTwinView`, `DecisionAssistantView`, `DataAuditView`) load on demand via `React.lazy` + `<Suspense>` (`8.0–24.5 kB` per chunk).
- **Vendor Chunk Separation (`vite.config.ts`):** Separates cacheable `vendor-react`, `vendor-charts`, and `vendor-icons` bundles via Rolldown `codeSplitting.groups`, keeping every production chunk below `500 kB` with zero build warnings.
- **Shared Frontend Utilities (`src/lib/uiHelpers.ts`, `src/shared/errors.ts`):** Centralizes `TabId`, chart tooltip themes, semantic risk label classes, display formatters, and typed error extraction.

## 4. Dynamic Supervisor Delegation & Safety Invariants

1. **Observe & Plan:** The Supervisor Agent inspects live network conditions via read-only tools and produces a Zod-validated `SupervisorExecutionPlan` specifying `selectedAgents`, `priorityFacilityIds`, `priorityMedicineIds`, `runProcurementAfterRedistribution`, and `skipReasons`.
2. **Dynamic Selection:** Only agents selected in `selectedAgents` execute; omitted agents remain `idle` with explicit skip rationale recorded in the workflow audit trail.
3. **Unskippable Safety Guardrail:** Whenever redistribution or procurement proposals are generated, the deterministic **Safety & Validation Agent** executes unconditionally regardless of LLM output.
4. **Human-in-the-Loop Execution:** No agent or tool has access to approve, dispatch, complete, or modify simulated inventory. All mutations require a verified `admin`, `approver`, or sandboxed `demo_evaluator` Bearer token plus explicit `X-Human-Approval-Confirmed: true`.

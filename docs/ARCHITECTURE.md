# MediFlow AI — Architecture & Agentic Design

## 1. System Overview

MediFlow AI is a full-stack autonomous medicine supply intelligence platform built with **React 19 + TypeScript + Tailwind CSS v4** on the frontend and **Express + TypeScript + `@google/genai`** on the backend. Every healthcare facility, medicine batch, historical consumption series, purchase order, transport route, and simulated intervention outcome models a 10-facility, 30-medicine Hyderabad district healthcare network (100% synthetic data).

```text
+------------------------------------------------------------------------------+
|  React 19 Frontend (Vite + Tailwind CSS v4 + Recharts + WCAG 2.1 AA UI)      |
|  - Command Center, Agent Control, Crisis Prevention, Forecasting, Expiry,    |
|    Redistribution, Procurement, Facility Network, Digital Twin, Assistant    |
|  - In-Memory Bearer Auth Token (never stored in localStorage/sessionStorage) |
+------------------------------------+-----------------------------------------+
                                     | REST JSON + Bearer Token + Confirmation Header
+------------------------------------v-----------------------------------------+
|  Express API Layer (server/app.ts + server.ts)                               |
|  - Security Middleware: Scrypt + HMAC-SHA256 Auth, RBAC (admin/approver/     |
|    analyst), Sliding-Window Rate Limiter, Strict Zod Request Validation      |
+------------------------------------+-----------------------------------------+
          |                          |                          |
          v                          v                          v
+--------------------+    +---------------------+    +-------------------------+
| Multi-Agent Layer  |    | Deterministic Core  |    | Persistent State Store  |
| server/geminiAgents|    | server/engines/*    |    | server/store.ts         |
| - 7-Agent Loop     |    | - Backtested WMA/   |    | - Transactional Stock   |
| - Dynamic Plan     |    |   SES/Holt Forecast |    |   Reservation & Locks   |
| - 22 Tools         |    | - Strict FEFO       |    | - Idempotency Guards    |
| - Dual Smoke Test  |    |   Expiry Engine     |    | - Non-Dropping Deferred |
| - Fallback Mode    |    | - Redistribution &  |    |   Auto-Analysis Queue   |
|                    |    |   Procurement Opt   |    | - Versioned Cache       |
|                    |    | - Safety Guardrails |    |   Invalidation          |
+--------------------+    +---------------------+    +-------------------------+
```

## 2. Modular Backend Decomposition

| Module | Responsibility |
| --- | --- |
| `server/security/auth.ts` | Salted `crypto.scrypt` password hashing, constant-time comparisons, mandatory `ADMIN_SETUP_SECRET` first-run admin bootstrap, `ADMIN_PASSCODE` override, server-assigned RBAC (`admin`, `approver`, `analyst`), HMAC-SHA256 Bearer tokens with `jti` revocation. |
| `server/security/schemas.ts` | Strict Zod validation schemas rejecting `NaN`, non-finite numbers, negative quantities, malformed IDs, and unexpected fields (including client-supplied roles). |
| `server/security/rateLimiter.ts` | Sliding-window rate limiters for auth (`25/15m`), AI & assistant routes (`20/5m`), and mutation endpoints (`60/5m`) with `Retry-After` and `X-RateLimit-*` headers. |
| `server/engines/cache.ts` | WeakMap dataset-versioned memoization cache automatically invalidated on every state mutation (`invalidateDatasetCache`). |
| `server/engines/forecasting.ts` | Walk-forward backtesting across WMA, SES, and Holt Linear Trend, dynamic criticality-weighted safety stock, and 30-day FEFO-aware inventory trajectories. |
| `server/engines/expiry.ts` | Sequential FEFO consumption simulation across batches without double-counting; quarantines already-expired stock. |
| `server/engines/validation.ts` | Unoverridable deterministic safety guardrails (expired stock block, cold-chain 2–8°C route & facility validation, donor safety-stock floor, usable batch ceiling, duplicate reservation block). |
| `server/engines/redistribution.ts` | Multi-objective constrained redistribution optimizer (honoring Supervisor priority facilities/medicines) and post-redistribution procurement calculator accounting for incoming POs. |
| `server/engines/simulation.ts` | Baseline vs. intervention impact comparison and isolated deep-cloned Digital Twin stress-test runner. |
| `server/tools.ts` | All 22 executable tool declarations and validated, token-compact executors for Gemini function calling. Human approval/execution endpoints are intentionally excluded. |
| `server/geminiAgents.ts` | Configurable `GEMINI_MODEL` client, dual capability smoke test (structured JSON + function calling round-trip), dynamic Supervisor execution plan delegation, bounded replanning, and clearly labelled Algorithm-Only Fallback Mode. |
| `server/store.ts` | Atomic JSON persistence, reservation locking, duplicate approval/completion idempotency, sanitized CSV import/export, and non-dropping deferred auto-analysis trigger queue. |

## 3. Dynamic Supervisor Delegation & Safety Invariants

1. **Observe & Plan**: The Supervisor Agent inspects live network conditions and produces a Zod-validated `SupervisorExecutionPlan` specifying `selectedAgents`, `priorityFacilityIds`, `priorityMedicineIds`, `runProcurementAfterRedistribution`, and `skipReasons`.
2. **Dynamic Selection**: Only agents selected in `selectedAgents` execute; omitted agents remain `idle` with explicit skip rationale recorded in the workflow audit trail.
3. **Unskippable Safety Guardrail**: Whenever redistribution or procurement proposals are generated, the deterministic **Safety & Validation Agent** executes unconditionally regardless of LLM output.
4. **Human-in-the-Loop Execution**: No agent or tool has access to approve, dispatch, complete, or modify simulated inventory. All mutations require a verified `admin` or `approver` Bearer token plus explicit `X-Human-Approval-Confirmed: true`.

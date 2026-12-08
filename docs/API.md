# MediFlow AI — REST API Reference & Access Boundary Matrix

All mutation and approval endpoints enforce server-verified RBAC (`Authorization: Bearer <token>`) and require `X-Human-Approval-Confirmed: true`. All request bodies are strictly validated with Zod (returning `400` on invalid types, `NaN`, negative quantities, or unexpected fields).

## Intentionally Public Synthetic Demo Endpoints vs. Protected Routes

MediFlow AI serves **100% synthetic simulated Hyderabad healthcare network data** (zero real patient PHI or live hospital inventory). To let evaluators inspect the 5-pillar supply dashboard immediately on load without weakening security on privileged actions, read-only synthetic dashboard endpoints and the isolated Digital Twin sandbox remain public **with sliding-window rate limiting** (`X-RateLimit-Limit`, `X-RateLimit-Remaining`, `Retry-After`) and explicit response classification (`X-MediFlow-Data-Scope`).

All **bulk exports (`GET /api/data/export-csv`)**, **operational cache telemetry (`GET /api/metrics/cache`)**, **AI execution / Gemini API endpoints**, **approvals**, **inventory mutations**, and **admin account management** require authenticated RBAC tokens.

> **Production Hardening Note:** In a real hospital deployment handling real facility inventory, attach `requireAuth(['admin', 'approver', 'analyst'])` to the read-only routes below as well.

---

## Authentication & RBAC

| Method | Endpoint | Access & Rate Limit | Description |
| --- | --- | --- | --- |
| `GET` | `/api/auth/status` | Public · `readRateLimiter` (180/5m) | Returns non-sensitive bootstrap state (`hasAdminAccount`, `bootstrapSecretConfigured`, `envAdminPasscodeConfigured`, `userCount`). |
| `POST` | `/api/auth/bootstrap-admin` | `ADMIN_SETUP_SECRET` · `authRateLimiter` (25/15m) | One-time first-run administrator initialization. Returns `503` if `ADMIN_SETUP_SECRET` is unset, `403` on wrong secret, `409` if admin already exists. |
| `POST` | `/api/auth/login` | Public · `authRateLimiter` (25/15m) | Authenticates operator credentials via `crypto.scrypt` or `ADMIN_PASSCODE` override. Returns signed HMAC-SHA256 Bearer token and server-assigned role. |
| `POST` | `/api/auth/logout` | Any signed-in role | Revokes active token `jti` immediately. |
| `GET` | `/api/auth/me` | Any signed-in role | Returns active authenticated session claims. |
| `GET` | `/api/auth/users` | `admin` | Lists provisioned operators (public metadata only; hashes/salts never exposed). |
| `POST` | `/api/auth/users` | `admin` · `mutationRateLimiter` (60/5m) | Creates a new `admin`, `approver`, or `analyst` operator account. |

## Supply Intelligence, Telemetry & Isolated Sandbox

| Method | Endpoint | Access & Rate Limit | Data Scope | Description |
| --- | --- | --- | --- | --- |
| `GET` | `/api/overview` | Public · `readRateLimiter` (180/5m) | `synthetic-demo-read-only` | Live network KPIs, facility health, expiry buckets, 30d/14d trends, proposals, POs, and audit log. |
| `GET` | `/api/forecasts` | Public · `readRateLimiter` (180/5m) | `synthetic-demo-read-only` | Backtested WMA/SES/Holt forecasts and 30-day projections (`facilityId`, `medicineId`, `includeProposed`). |
| `GET` | `/api/expiry` | Public · `readRateLimiter` (180/5m) | `synthetic-demo-read-only` | Strict FEFO batch expiry & wastage analysis (`maxDays`, `facilityId`, `medicineId`). |
| `GET` | `/api/inventory/batches` | Public · `readRateLimiter` (180/5m) | `synthetic-demo-read-only` | Live simulated batch inventory table. |
| `GET` | `/api/crisis-scenario` | Public · `readRateLimiter` (180/5m) | `synthetic-demo-read-only` | Dedicated Shamshabad CHC / Banjara Hills Insulin Glargine crisis prevention telemetry. |
| `POST` | `/api/digital-twin/simulate` | Public (Zod validated) · `simulationRateLimiter` (30/5m) | `synthetic-demo-sandbox` | Runs isolated Digital Twin stress simulation on a deep clone without mutating live inventory. Rate-limited to prevent CPU exhaustion. |
| `GET` | `/api/metrics/cache` | **`admin`, `approver`, `analyst`** · `readRateLimiter` (180/5m) | Authenticated telemetry | Reports versioned engine cache hit/miss/invalidation statistics. |
| `GET` | `/api/data/export-csv` | **`admin`, `approver`, `analyst`** · `exportRateLimiter` (20/5m) | Authenticated export | Downloads simulated inventory batches as CSV and records an audit ledger entry. |

## AI Workflows & Decision Assistant (Authenticated + Rate-Limited)

| Method | Endpoint | Access & Rate Limit | Description |
| --- | --- | --- | --- |
| `GET` | `/api/ai/status` | Public · `readRateLimiter` (180/5m) | Current Gemini capability verification state, active run, and workflow history. |
| `GET` | `/api/ai/models` | `admin`, `approver`, `analyst` · `aiRateLimiter` (20/5m) | Queries available non-deprecated Gemini models from the configured API key alongside active failover chain diagnostics. |
| `POST` | `/api/ai/test-connection` | `admin`, `approver`, `analyst` · `aiRateLimiter` (20/5m) | Executes live dual smoke test: structured JSON schema check AND `mediflow_smoke_probe` function-calling round-trip with automatic failover. |
| `POST` | `/api/agents/run` | `admin`, `approver`, `analyst` · `aiRateLimiter` (20/5m) | Launches 7-agent autonomous workflow governed by validated Supervisor execution plan. |
| `POST` | `/api/agents/stop` | `admin`, `approver`, `analyst` · `aiRateLimiter` (20/5m) | Stops an active workflow run cleanly. |
| `POST` | `/api/assistant/chat` | `admin`, `approver`, `analyst` · `aiRateLimiter` (20/5m) | Conversational AI Decision Assistant backed by real read/simulation tools with clinical-advice refusal. |

## Human-in-the-Loop Approvals & State Mutations

All endpoints below require `Authorization: Bearer <token>`, `X-Human-Approval-Confirmed: true`, and `mutationRateLimiter` (60/5m):

| Method | Endpoint | Required Role | Description |
| --- | --- | --- | --- |
| `POST` | `/api/proposals/transfer/:id/modify` | `admin`, `approver` | Modifies proposed transfer quantity and re-runs Safety Validation. |
| `POST` | `/api/proposals/transfer/:id/approve` | `admin`, `approver` | Approves transfer and reserves donor batch stock atomically. |
| `POST` | `/api/proposals/transfer/:id/dispatch` | `admin`, `approver` | Marks approved transfer as `In Transit`. |
| `POST` | `/api/proposals/transfer/:id/complete` | `admin`, `approver` | Idempotently deducts donor stock, releases reservation, and credits recipient batch. |
| `POST` | `/api/proposals/transfer/:id/reject` | `admin`, `approver` | Rejects proposal and releases any reserved stock. |
| `POST` | `/api/proposals/transfer/:id/cancel` | `admin`, `approver` | Cancels approved/in-transit transfer and releases reserved stock. |
| `POST` | `/api/proposals/procurement/:id/approve` | `admin`, `approver` | Approves procurement proposal and creates confirmed purchase order. |
| `POST` | `/api/proposals/procurement/:id/reject` | `admin`, `approver` | Rejects procurement proposal. |
| `PATCH` | `/api/inventory/batches/:id` | `admin`, `approver` | Adjusts batch quantity (cannot drop below reserved stock) and queues auto-analysis. |
| `POST` | `/api/purchase-orders/:id/delay` | `admin`, `approver` | Delays confirmed PO delivery date and queues auto-analysis. |
| `PUT` | `/api/settings/thresholds` | `admin`, `approver` | Updates stockout risk classification day thresholds. |
| `POST` | `/api/data/import-csv` | `admin`, `approver` | Sanitizes, validates, and imports inventory CSV rows. |
| `POST` | `/api/crisis-scenario/reset` | `admin`, `approver` | Restores original simulated Shamshabad (20 pens) & Banjara Hills (150 pens) insulin batches and Day-10 PO (60 pens) for clean scenario replay. |
| `POST` | `/api/data/reset` | `admin` | Resets simulated Hyderabad dataset to reproducible baseline seed. |

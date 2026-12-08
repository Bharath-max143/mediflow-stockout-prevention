# MediFlow AI — REST API Reference & Access Boundary Matrix

All mutation and approval endpoints enforce server-verified RBAC (`Authorization: Bearer <token>`) and require `X-Human-Approval-Confirmed: true`. All request bodies are strictly validated with Zod (returning `400` on invalid types, `NaN`, negative quantities, or unexpected fields).

## Intentionally Public Synthetic Demo Endpoints vs. Protected Routes

MediFlow AI serves **100% synthetic simulated Hyderabad healthcare network data** (zero real patient PHI or live hospital inventory). To let evaluators inspect the 5-pillar supply dashboard immediately on load without weakening security on privileged actions, read-only synthetic dashboard endpoints and the isolated Digital Twin sandbox remain public **with sliding-window rate limiting** (`X-RateLimit-Limit`, `X-RateLimit-Remaining`, `Retry-After`) and explicit response classification (`X-MediFlow-Data-Scope`).

All **bulk exports (`GET /api/data/export-csv`)**, **operational cache telemetry (`GET /api/metrics/cache`)**, **AI execution / Gemini API endpoints**, **approvals**, **inventory mutations**, and **admin account management** require authenticated RBAC tokens.

> **Production & Cloud Run Notes:** Express configures `trust proxy` (`1`) so client IPs resolve cleanly from `X-Forwarded-For` behind Cloud Run's load balancer, serves `GET /api/health` for liveness/readiness probes, and returns JSON `404` on unknown `/api/*` paths. In a real hospital deployment handling live facility inventory, attach `requireAuth(['admin', 'approver', 'analyst'])` to the read-only routes below and replace the local JSON / in-memory store with a managed database.

---

## Health & Readiness

| Method | Endpoint | Access & Rate Limit | Description |
| --- | --- | --- | --- |
| `GET` | `/api/health` | Public (unthrottled probe) | Cloud Run liveness/readiness probe returning `{ status: 'ok', service, uptimeSec, activeDemoSessions, storageMode }`. Never exposes secrets or credentials. |

## Authentication & RBAC

| Method | Endpoint | Access & Rate Limit | Description |
| --- | --- | --- | --- |
| `GET` | `/api/auth/status` | Public · `readRateLimiter` (180/5m) | Returns non-sensitive bootstrap state (`hasAdminAccount`, `bootstrapSecretConfigured`, `envAdminPasscodeConfigured`, `userCount`). |
| `POST` | `/api/auth/bootstrap-admin` | `ADMIN_SETUP_SECRET` · `authRateLimiter` (25/15m) | One-time first-run administrator initialization. Returns `503` if `ADMIN_SETUP_SECRET` is unset, `403` on wrong secret, `409` if admin already exists. |
| `POST` | `/api/auth/login` | Public · `authRateLimiter` (25/15m) | Authenticates operator credentials via `crypto.scrypt` or `ADMIN_PASSCODE` override. Returns signed HMAC-SHA256 Bearer token and server-assigned role. |
| `POST` | `/api/auth/demo-session` | Public · `authRateLimiter` (25/15m) + `demoSessionCreateRateLimiter` (15/15m) | Issues a signed 2-hour Bearer token with restricted server-assigned role `demo_evaluator` backed by an isolated in-memory sandbox store (`X-MediFlow-Session-Scope: isolated-demo-sandbox`). Strict Zod schema rejects client-supplied roles. |
| `POST` | `/api/auth/logout` | Any signed-in role | Revokes active token `jti` immediately and disposes isolated demo sandbox state if `demo_evaluator`. |
| `GET` | `/api/auth/me` | Any signed-in role | Returns active authenticated session claims. |
| `GET` | `/api/auth/users` | `admin` | Lists provisioned operators (public metadata only; hashes/salts never exposed). Strictly denies `demo_evaluator` (`403`). |
| `POST` | `/api/auth/users` | `admin` · `mutationRateLimiter` (60/5m) | Creates a new `admin`, `approver`, or `analyst` operator account. Strictly denies `demo_evaluator` (`403`). |

## Supply Intelligence, Telemetry & Isolated Sandbox

| Method | Endpoint | Access & Rate Limit | Data Scope | Description |
| --- | --- | --- | --- | --- |
| `GET` | `/api/overview` | Public · `readRateLimiter` (180/5m) | `synthetic-demo-read-only` | Live network KPIs, facility health, expiry buckets, 30d/14d trends, proposals, POs, and audit log. |
| `GET` | `/api/forecasts` | Public · `readRateLimiter` (180/5m) | `synthetic-demo-read-only` | Backtested WMA/SES/Holt forecasts and 30-day projections (`facilityId`, `medicineId`, `includeProposed`). |
| `GET` | `/api/expiry` | Public · `readRateLimiter` (180/5m) | `synthetic-demo-read-only` | Strict FEFO batch expiry & wastage analysis (`maxDays`, `facilityId`, `medicineId`). |
| `GET` | `/api/inventory/batches` | Public · `readRateLimiter` (180/5m) | `synthetic-demo-read-only` | Live simulated batch inventory table. |
| `GET` | `/api/crisis-scenario` | Public · `readRateLimiter` (180/5m) | `synthetic-demo-read-only` | Dedicated Shamshabad CHC / Banjara Hills Insulin Glargine crisis prevention telemetry. |
| `POST` | `/api/digital-twin/simulate` | Public (Zod validated) · `simulationRateLimiter` (30/5m) | `synthetic-demo-sandbox` | Runs isolated Digital Twin stress simulation on a deep clone without mutating live inventory. Rate-limited to prevent CPU exhaustion. |
| `GET` | `/api/metrics/cache` | **`admin`, `approver`, `analyst`, `demo_evaluator`** · `readRateLimiter` (180/5m) | Authenticated telemetry | Reports versioned engine cache hit/miss/invalidation statistics. |
| `GET` | `/api/data/export-csv` | **`admin`, `approver`, `analyst`, `demo_evaluator`** · `exportRateLimiter` (20/5m) | Authenticated export | Downloads simulated inventory batches as CSV (scoped to caller's isolated sandbox when `demo_evaluator`) and records an audit ledger entry. |

## AI Workflows & Decision Assistant (Authenticated + Session & Global Rate-Limited)

All Gemini endpoints below enforce layered sliding-window rate limits (configurable via environment variables): per-session (`20/5m` default for both `demo_evaluator` and regular operators via `DEMO_AI_SESSION_RATE_LIMIT`), per-IP demo anti-rotation (`40/5m` default via `DEMO_AI_IP_RATE_LIMIT`), and global Gemini API quota protection (`120/5m` default via `GEMINI_GLOBAL_RATE_LIMIT_MAX`). `POST /api/assistant/chat` accepts up to 1,500 characters per question and up to 12,000 characters per conversation history turn (with frontend compaction and backend prompt budgeting).

| Method | Endpoint | Access & Rate Limit | Description |
| --- | --- | --- | --- |
| `GET` | `/api/ai/status` | Public · `readRateLimiter` (180/5m) | Current Gemini capability verification state, active run, and workflow history (isolated per session for `demo_evaluator`). |
| `GET` | `/api/ai/models` | `admin`, `approver`, `analyst`, `demo_evaluator` · `aiLayeredRateLimiter` | Queries available non-deprecated Gemini models from the configured API key alongside active failover chain diagnostics. |
| `POST` | `/api/ai/test-connection` | `admin`, `approver`, `analyst`, `demo_evaluator` · `aiLayeredRateLimiter` | Executes live dual smoke test: structured JSON schema check AND `mediflow_smoke_probe` function-calling round-trip with automatic failover. |
| `POST` | `/api/agents/run` | `admin`, `approver`, `analyst`, `demo_evaluator` · `aiLayeredRateLimiter` | Launches 7-agent autonomous workflow governed by validated Supervisor execution plan (strictly isolated per demo session). |
| `POST` | `/api/agents/stop` | `admin`, `approver`, `analyst`, `demo_evaluator` · `aiRateLimiter` | Stops an active workflow run cleanly for the caller's session. |
| `POST` | `/api/assistant/chat` | `admin`, `approver`, `analyst`, `demo_evaluator` · `aiLayeredRateLimiter` | Conversational AI Decision Assistant backed by real read/simulation tools with clinical-advice refusal. |

## Human-in-the-Loop Approvals & State Mutations

All endpoints below require `Authorization: Bearer <token>`, `X-Human-Approval-Confirmed: true`, and `mutationRateLimiter` (60/5m). Actions performed by `demo_evaluator` execute strictly inside that evaluator's isolated in-memory sandbox and never mutate primary or other sessions:

| Method | Endpoint | Required Role | Description |
| --- | --- | --- | --- |
| `POST` | `/api/proposals/transfer/:id/modify` | `admin`, `approver`, `demo_evaluator` (sandbox) | Modifies proposed transfer quantity and re-runs Safety Validation. |
| `POST` | `/api/proposals/transfer/:id/approve` | `admin`, `approver`, `demo_evaluator` (sandbox) | Approves transfer and reserves donor batch stock atomically. |
| `POST` | `/api/proposals/transfer/:id/dispatch` | `admin`, `approver`, `demo_evaluator` (sandbox) | Marks approved transfer as `In Transit`. |
| `POST` | `/api/proposals/transfer/:id/complete` | `admin`, `approver`, `demo_evaluator` (sandbox) | Idempotently deducts donor stock, releases reservation, and credits recipient batch. |
| `POST` | `/api/proposals/transfer/:id/reject` | `admin`, `approver`, `demo_evaluator` (sandbox) | Rejects proposal and releases any reserved stock. |
| `POST` | `/api/proposals/transfer/:id/cancel` | `admin`, `approver`, `demo_evaluator` (sandbox) | Cancels approved/in-transit transfer and releases reserved stock. |
| `POST` | `/api/proposals/procurement/:id/approve` | `admin`, `approver`, `demo_evaluator` (sandbox) | Approves procurement proposal and creates confirmed purchase order. |
| `POST` | `/api/proposals/procurement/:id/reject` | `admin`, `approver`, `demo_evaluator` (sandbox) | Rejects procurement proposal. |
| `PATCH` | `/api/inventory/batches/:id` | `admin`, `approver`, `demo_evaluator` (sandbox) | Adjusts batch quantity (cannot drop below reserved stock) and queues auto-analysis. |
| `POST` | `/api/purchase-orders/:id/delay` | `admin`, `approver`, `demo_evaluator` (sandbox) | Delays confirmed PO delivery date and queues auto-analysis. |
| `PUT` | `/api/settings/thresholds` | `admin`, `approver`, `demo_evaluator` (sandbox) | Updates stockout risk classification day thresholds. |
| `POST` | `/api/data/import-csv` | `admin`, `approver`, `demo_evaluator` (sandbox) | Sanitizes, validates, and imports inventory CSV rows. |
| `POST` | `/api/crisis-scenario/reset` | `admin`, `approver`, `demo_evaluator` (sandbox) | Restores original simulated Shamshabad (20 pens) & Banjara Hills (150 pens) insulin batches and Day-10 PO (60 pens) for clean scenario replay. |
| `POST` | `/api/data/reset` | `admin` only (`demo_evaluator` denied `403`) | Resets primary simulated Hyderabad dataset to reproducible baseline seed. |

# Hack2skill Problem Statement & Evaluation Alignment

## Problem Statement

**The Last-Mile Healthcare Crisis: Preventing Essential Medicine Stockouts Before They Happen.**

MediFlow AI prevents shortages proactively across a simulated 10-facility, 30-medicine Hyderabad healthcare network by satisfying all five mandatory functional pillars and all six Hack2skill AI Code Evaluation criteria.

---

## Five Mandatory Problem Statement Pillars

| # | Requirement | Implemented Capabilities | Automated E2E Coverage |
| --- | --- | --- | --- |
| 1 | **Predictive Stockout Intelligence** | Walk-forward backtested time-series forecasting (WMA, SES, Holt Linear), dynamic safety stock (`z * sigma * sqrt(L)`), 30-day FEFO-aware inventory projection, incoming confirmed PO modeling, configurable risk thresholds, and supplier delay propagation. | `tests/engines.test.ts`, `tests/e2e-five-pillars.test.ts` (Pillar 1) |
| 2 | **Medicine Expiry Intelligence** | Strict sequential FEFO consumption across batches (zero double-counting), expiry risk buckets (`Expired`, `0-7d`, `8-15d`, `16-30d`, `31-60d`, `>60d`), wastage unit & INR valuation, transferable surplus calculation, and automatic quarantine of expired stock. | `tests/engines.test.ts`, `tests/e2e-five-pillars.test.ts` (Pillar 2) |
| 3 | **Smart Resource Redistribution** | Constraint-aware multi-objective optimizer prioritizing shortage prevention, expiring-batch rescue, cold-chain 2–8°C compliance, donor safety-stock preservation, and transit cost. Full human-approved `Proposed → Approved (Reserved) → InTransit → Completed` transactional lifecycle. | `tests/engines.test.ts`, `tests/security-and-store.test.ts`, `tests/e2e-five-pillars.test.ts` (Pillar 3) |
| 4 | **Intelligent Procurement Planning** | Post-redistribution net gap calculation that subtracts usable stock, confirmed incoming POs, and feasible redistribution transfers before sizing supplemental orders with supplier lead-time order/arrival dates. | `tests/engines.test.ts`, `tests/e2e-five-pillars.test.ts` (Pillar 4) |
| 5 | **AI Decision Intelligence** | 7-agent Gemini workflow with dynamic Supervisor execution plan delegation, 22 real backend tools, dual structured-output + function-calling verification, AI Decision Assistant with clinical-advice guardrails, isolated Digital Twin stress testing, and Algorithm-Only Fallback Mode. | `tests/tools-and-agents.test.ts`, `tests/e2e-five-pillars.test.ts` (Pillar 5) |

---

## Six Hack2skill Evaluation Parameters

1. **Code Quality**: Strict TypeScript (`strict: true`), ESLint 9 flat config + React Hooks rules, Prettier formatting, modular `server/engines/*` + `server/security/*` + `server/app.ts` decomposition, production frontend + esbuild server bundle (`npm run build && npm start`), and GitHub Actions CI.
2. **Security**: Salted `crypto.scrypt` password authentication, mandatory `ADMIN_SETUP_SECRET` protecting first-run admin bootstrap, server-assigned RBAC (`admin`, `approver`, `analyst`), HMAC-SHA256 Bearer tokens held in JS memory with revocation, login + rate limiting on all AI/assistant/workflow routes, strict Zod request validation, CSV formula sanitization, and automated secret scanning.
3. **Efficiency**: WeakMap dataset-versioned engine memoization with automatic mutation invalidation, compact token-efficient Gemini tool outputs, non-dropping deferred auto-analysis queue, and reproducible performance benchmarks (`npm run benchmark`).
4. **Testing**: Automated Vitest unit, security, store-transaction, 22-tool, dynamic Supervisor, 5-pillar HTTP E2E, and `axe-core` accessibility test suites with V8 coverage reporting.
5. **Accessibility**: WCAG 2.1 AA enhancements preserving the existing design — skip-to-content link, semantic landmarks (`aside`, `nav`, `header`, `main`), `aria-current="page"`, Escape-key modal close, `focus-visible` outlines, explicit `<label htmlFor>` / `aria-label` associations, `aria-live="polite"` notifications, and accessible chart descriptions verified via `axe-core`.
6. **Problem Statement Alignment**: Complete preventive workflow validated end-to-end on the Crisis Prevention scenario (Shamshabad CHC Insulin Glargine Day-4 stockout prevented by transferring 25 units from Banjara Hills Hospital's 15-day expiring cold-chain batch).

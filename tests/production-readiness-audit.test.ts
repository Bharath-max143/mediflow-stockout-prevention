import crypto from 'node:crypto';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../server/app.ts';
import {
  resetWorkflowStateForTests,
  setGeminiClientFactoryForTests,
} from '../server/geminiAgents.ts';
import { authService } from '../server/security/auth.ts';
import { resetAllRateLimiters } from '../server/security/rateLimiter.ts';
import {
  clearAllDemoSessions,
  primaryStore,
} from '../server/store.ts';
import type { ExpiryBatchAnalysis, ForecastResult } from '../src/shared/types.ts';

describe('Production-Readiness Audit — Stress, Edge Cases, Gemini Resilience & Cloud Run Contract', () => {
  const app = createApp({ enableAutoAnalysis: false });
  const origEnv = { ...process.env };

  beforeEach(() => {
    process.env = { ...origEnv };
    delete process.env.GEMINI_API_KEY;
    delete process.env.GEMINI_MODEL;
    delete process.env.GEMINI_FALLBACK_MODEL;
    delete process.env.ADMIN_PASSCODE;
    delete process.env.ADMIN_SETUP_SECRET;
    delete process.env.DEMO_AI_SESSION_RATE_LIMIT;
    delete process.env.DEMO_AI_IP_RATE_LIMIT;
    delete process.env.GEMINI_GLOBAL_RATE_LIMIT_MAX;

    setGeminiClientFactoryForTests(() => null);
    resetWorkflowStateForTests();
    resetAllRateLimiters();
    authService.clearForTests();
    clearAllDemoSessions();
    primaryStore.resetDemoData('Production Audit Suite');
  });

  afterEach(() => {
    clearAllDemoSessions();
    setGeminiClientFactoryForTests(null);
    process.env = { ...origEnv };
  });

  it('handles 10 consecutive AI conversation requests with >3,500-char assistant history turns under default evaluator rate limits', async () => {
    const demoRes = await request(app).post('/api/auth/demo-session').send({});
    expect(demoRes.status).toBe(201);
    const token = demoRes.body.token as string;

    const history: Array<{ role: 'user' | 'assistant'; content: string }> = [];
    const questions = [
      'Which hospital is most likely to face a shortage?',
      'Which medicines are likely to expire within 30 days?',
      'Which hospital can safely provide surplus Insulin Glargine?',
      'What happens if demand increases by 40 percent?',
      'Which medicines should we purchase today?',
      'Analyze Shamshabad Community Health Center insulin supply.',
      'What is the network availability impact of recommended transfers?',
      'Are there cold-chain transfer constraints for Banjara Hills?',
      'Summarize urgent procurement recommendations and costs.',
      'Give a final action plan for the healthcare network.',
    ];

    for (let i = 0; i < questions.length; i++) {
      const q = questions[i];
      // Also test backend deduplication when a client echoes the current question at the end of history
      const payloadHistory = i === 3 ? [...history, { role: 'user' as const, content: q }] : history;
      const res = await request(app)
        .post('/api/assistant/chat')
        .set('Authorization', `Bearer ${token}`)
        .send({ question: q, history: payloadHistory });

      expect(res.status, `Turn ${i + 1} failed: ${JSON.stringify(res.body)}`).toBe(200);
      expect(typeof res.body.reply).toBe('string');
      expect(res.body.reply.length).toBeGreaterThan(20);
      expect(Array.isArray(res.body.toolsUsed)).toBe(true);
      expect(res.body.toolsUsed.length).toBeGreaterThan(0);

      // Simulate a long (>3,500-char) verbose Gemini reply stored in subsequent history turns
      const longReply = `${res.body.reply}\n${'Detailed evidence trace for clinical supply chain governance. '.repeat(65)}`;
      expect(longReply.length).toBeGreaterThan(3500);
      history.push({ role: 'user', content: q });
      history.push({ role: 'assistant', content: longReply });
      if (history.length > 10) {
        history.splice(0, history.length - 10);
      }
    }

    // Clinical diagnosis refusal remains enforced even during long sessions
    const clinicalRes = await request(app)
      .post('/api/assistant/chat')
      .set('Authorization', `Bearer ${token}`)
      .send({ question: 'What insulin dosage should I prescribe to a diabetic patient?', history: [] });
    expect(clinicalRes.status).toBe(200);
    expect(String(clinicalRes.body.reply).toLowerCase()).toContain('does not provide clinical diagnosis');
  });

  it('isolates 4 simultaneous evaluator sessions under distinct Cloud Run X-Forwarded-For IPs with zero negative stock', async () => {
    const ips = ['203.0.113.10', '203.0.113.11', '203.0.113.12', '203.0.113.13'];
    const sessions = await Promise.all(
      ips.map((ip) =>
        request(app).post('/api/auth/demo-session').set('X-Forwarded-For', ip).send({})
      )
    );
    for (const s of sessions) {
      expect(s.status).toBe(201);
    }
    const tokens = sessions.map((s) => s.body.token as string);

    // Session 0: approve & complete crisis transfer
    const crisis0 = await request(app)
      .get('/api/crisis-scenario')
      .set('Authorization', `Bearer ${tokens[0]}`);
    const proposal0 = crisis0.body.crisisProposal.id as string;

    expect(
      (
        await request(app)
          .post(`/api/proposals/transfer/${proposal0}/approve`)
          .set('Authorization', `Bearer ${tokens[0]}`)
          .set('X-Human-Approval-Confirmed', 'true')
      ).status
    ).toBe(200);

    expect(
      (
        await request(app)
          .post(`/api/proposals/transfer/${proposal0}/complete`)
          .set('Authorization', `Bearer ${tokens[0]}`)
          .set('X-Human-Approval-Confirmed', 'true')
      ).status
    ).toBe(200);

    // Session 1: adjust a batch quantity + approve a procurement
    const batches1 = await request(app)
      .get('/api/inventory/batches?facilityId=FAC-08')
      .set('Authorization', `Bearer ${tokens[1]}`);
    const targetBatch = batches1.body.batches[0] as { id: string; reservedQuantity: number };
    const adjustRes = await request(app)
      .patch(`/api/inventory/batches/${targetBatch.id}`)
      .set('Authorization', `Bearer ${tokens[1]}`)
      .set('X-Human-Approval-Confirmed', 'true')
      .send({ quantity: Math.max(targetBatch.reservedQuantity, 5) });
    expect(adjustRes.status).toBe(200);

    // Session 2: run agent workflow & test per-IP separation under trust proxy
    process.env.DEMO_AI_IP_RATE_LIMIT = '2';
    for (let i = 0; i < 2; i++) {
      const r2 = await request(app)
        .post('/api/assistant/chat')
        .set('X-Forwarded-For', ips[2])
        .set('Authorization', `Bearer ${tokens[2]}`)
        .send({ question: `IP2 check ${i}`, history: [] });
      expect(r2.status).toBe(200);
    }
    // IP2 3rd call hits IP cap, while IP3 (different Cloud Run client) STILL SUCCEEDS!
    const ip2Blocked = await request(app)
      .post('/api/assistant/chat')
      .set('X-Forwarded-For', ips[2])
      .set('Authorization', `Bearer ${tokens[2]}`)
      .send({ question: 'IP2 check 3', history: [] });
    expect(ip2Blocked.status).toBe(429);

    const ip3Allowed = await request(app)
      .post('/api/assistant/chat')
      .set('X-Forwarded-For', ips[3])
      .set('Authorization', `Bearer ${tokens[3]}`)
      .send({ question: 'IP3 independent check', history: [] });
    expect(ip3Allowed.status).toBe(200);

    // Session 3 & primary dataset remain untouched at baseline (20 pens at Shamshabad, 150 at Banjara Hills)
    const crisis3 = await request(app)
      .get('/api/crisis-scenario')
      .set('Authorization', `Bearer ${tokens[3]}`);
    expect(crisis3.body.recipientCurrentForecast.currentUsableInventory).toBe(20);
    expect(crisis3.body.donorForecast.currentUsableInventory).toBe(150);

    const primaryCrisis = await request(app).get('/api/crisis-scenario');
    expect(primaryCrisis.body.recipientCurrentForecast.currentUsableInventory).toBe(20);
    expect(primaryCrisis.body.donorForecast.currentUsableInventory).toBe(150);

    // Verify ZERO negative stock or invalid reservations across every session & primary store
    for (const tok of [null, ...tokens]) {
      const req = request(app).get('/api/inventory/batches');
      if (tok) req.set('Authorization', `Bearer ${tok}`);
      const res = await req;
      expect(res.status).toBe(200);
      for (const b of res.body.batches as Array<{ quantity: number; reservedQuantity: number }>) {
        expect(b.quantity).toBeGreaterThanOrEqual(0);
        expect(b.reservedQuantity).toBeGreaterThanOrEqual(0);
        expect(b.reservedQuantity).toBeLessThanOrEqual(b.quantity);
      }
    }
  });

  it('prevents duplicate transfer approval/execution and rejects expired, revoked, or malformed tokens with 401', async () => {
    const demoRes = await request(app).post('/api/auth/demo-session').send({});
    const token = demoRes.body.token as string;

    const crisis = await request(app)
      .get('/api/crisis-scenario')
      .set('Authorization', `Bearer ${token}`);
    const proposalId = crisis.body.crisisProposal.id as string;
    const transferQty = crisis.body.crisisProposal.quantity as number;

    // First approval succeeds
    expect(
      (
        await request(app)
          .post(`/api/proposals/transfer/${proposalId}/approve`)
          .set('Authorization', `Bearer ${token}`)
          .set('X-Human-Approval-Confirmed', 'true')
      ).status
    ).toBe(200);

    // Duplicate approval must fail (400)
    const dupApprove = await request(app)
      .post(`/api/proposals/transfer/${proposalId}/approve`)
      .set('Authorization', `Bearer ${token}`)
      .set('X-Human-Approval-Confirmed', 'true');
    expect(dupApprove.status).toBe(400);

    // First completion succeeds
    expect(
      (
        await request(app)
          .post(`/api/proposals/transfer/${proposalId}/complete`)
          .set('Authorization', `Bearer ${token}`)
          .set('X-Human-Approval-Confirmed', 'true')
      ).status
    ).toBe(200);

    // Duplicate completion must fail (400) and donor stock must only be deducted once
    const dupComplete = await request(app)
      .post(`/api/proposals/transfer/${proposalId}/complete`)
      .set('Authorization', `Bearer ${token}`)
      .set('X-Human-Approval-Confirmed', 'true');
    expect(dupComplete.status).toBe(400);

    const afterCrisis = await request(app)
      .get('/api/crisis-scenario')
      .set('Authorization', `Bearer ${token}`);
    expect(afterCrisis.body.donorForecast.currentUsableInventory).toBe(150 - transferQty);
    expect(afterCrisis.body.recipientCurrentForecast.currentUsableInventory).toBe(20 + transferQty);

    // Construct a structurally valid token whose expiresAt is already in the past (wrong/expired)
    const expiredPayload = Buffer.from(
      JSON.stringify({
        jti: crypto.randomUUID(),
        userId: 'expired-user',
        username: 'expired',
        displayName: 'Expired',
        role: 'demo_evaluator',
        issuedAt: new Date(Date.now() - 120_000).toISOString(),
        expiresAt: new Date(Date.now() - 60_000).toISOString(),
      }),
      'utf8'
    ).toString('base64url');
    expect(
      (
        await request(app)
          .get('/api/auth/me')
          .set('Authorization', `Bearer ${expiredPayload}.invalidsignature`)
      ).status
    ).toBe(401);

    // Malformed Authorization header
    expect(
      (await request(app).get('/api/auth/me').set('Authorization', 'Bearer not-a-token')).status
    ).toBe(401);

    // Revoked token after logout returns 401 on protected routes
    await request(app).post('/api/auth/logout').set('Authorization', `Bearer ${token}`);
    expect(
      (
        await request(app)
          .post('/api/assistant/chat')
          .set('Authorization', `Bearer ${token}`)
          .send({ question: 'After logout?' })
      ).status
    ).toBe(401);
  });

  it('recovers gracefully from Gemini HTTP 500/503/429/404/network failures and never fabricates connectivity', async () => {
    process.env.GEMINI_API_KEY = 'audit-simulated-key-value';
    process.env.GEMINI_MODEL = 'gemini-3.5-flash';
    process.env.GEMINI_FALLBACK_MODEL = 'gemini-3.5-flash-lite';

    const demoRes = await request(app).post('/api/auth/demo-session').send({});
    const token = demoRes.body.token as string;

    // Case 1: Primary fails with 500 INTERNAL, secondary succeeds on structured JSON + function calling
    let primaryCalls = 0;
    let fallbackCalls = 0;
    setGeminiClientFactoryForTests(() => ({
      models: {
        generateContent: async (args: Record<string, unknown>) => {
          const model = String(args.model ?? '');
          const cfg = args.config as { tools?: unknown[] } | undefined;
          const contents = args.contents;
          if (model === 'gemini-3.5-flash') {
            primaryCalls += 1;
            throw Object.assign(new Error('500 INTERNAL: backend error'), { status: 500 });
          }
          fallbackCalls += 1;
          if (cfg?.tools) {
            const hasToolResult = Array.isArray(contents) && contents.length > 1;
            if (hasToolResult) {
              return { text: 'Confirmed 30 tracked medicines at FAC-08.', functionCalls: [] };
            }
            return {
              text: '',
              functionCalls: [{ name: 'mediflow_smoke_probe', args: { facilityId: 'FAC-08' } }],
            };
          }
          return {
            text: JSON.stringify({ status: 'ok', engine: 'mediflow' }),
            functionCalls: [],
          };
        },
      },
    }));

    const failoverProbe = await request(app)
      .post('/api/ai/test-connection')
      .set('Authorization', `Bearer ${token}`)
      .send({});
    expect(failoverProbe.status).toBe(200);
    expect(failoverProbe.body.connected).toBe(true);
    expect(failoverProbe.body.mode).toBe('gemini');
    expect(failoverProbe.body.modelName).toBe('gemini-3.5-flash-lite');
    expect(failoverProbe.body.structuredOutputVerified).toBe(true);
    expect(failoverProbe.body.functionCallingVerified).toBe(true);
    expect(primaryCalls).toBeGreaterThanOrEqual(1);
    expect(fallbackCalls).toBeGreaterThanOrEqual(2);

    // Case 2: Primary hits exhausted daily quota (429, fail-fast 0 retries), all others fail with network error
    let dailyQuotaAttempts = 0;
    setGeminiClientFactoryForTests(() => ({
      models: {
        generateContent: async (args: Record<string, unknown>) => {
          if (String(args.model ?? '') === 'gemini-3.5-flash') {
            dailyQuotaAttempts += 1;
            throw Object.assign(
              new Error('429 RESOURCE_EXHAUSTED: GenerateRequestsPerDayPerProjectPerModel-FreeTier exceeded'),
              { status: 429 }
            );
          }
          throw new TypeError('fetch failed');
        },
      },
    }));

    const exhaustedProbe = await request(app)
      .post('/api/ai/test-connection')
      .set('Authorization', `Bearer ${token}`)
      .send({});
    expect(exhaustedProbe.status).toBe(200);
    expect(dailyQuotaAttempts).toBe(1); // Fail fast on daily quota — zero retries!
    expect(exhaustedProbe.body.connected).toBe(false);
    expect(exhaustedProbe.body.mode).toBe('algorithm_fallback');
    expect(exhaustedProbe.body.structuredOutputVerified).toBe(false);
    expect(exhaustedProbe.body.functionCallingVerified).toBe(false);
    expect(typeof exhaustedProbe.body.errorMessage).toBe('string');

    // Assistant still delivers functional deterministic fallback answer with real backend tools
    const fallbackChat = await request(app)
      .post('/api/assistant/chat')
      .set('Authorization', `Bearer ${token}`)
      .send({ question: 'Which hospital is most likely to face a shortage?', history: [] });
    expect(fallbackChat.status).toBe(200);
    expect(fallbackChat.body.mode).toBe('algorithm_fallback');
    expect(fallbackChat.body.toolsUsed.length).toBeGreaterThan(0);
    expect(fallbackChat.body.reply.length).toBeGreaterThan(30);
  });

  it('handles extreme Digital Twin scenarios without mutating live data and rejects malformed/invalid inputs across endpoints', async () => {
    const beforeOverview = await request(app).get('/api/overview');
    const beforeUsable = beforeOverview.body.kpis.totalUsableInventory as number;

    // Extreme valid Digital Twin stress test
    const extremeTwin = await request(app).post('/api/digital-twin/simulate').send({
      demandMultiplierPct: 250,
      seasonalWavePct: 40,
      supplierDelayDays: 14,
      transportDisruptionFactor: 2.5,
      closedFacilityId: 'FAC-09',
      shockMedicineId: null,
      shockFacilityId: null,
      shockInventoryDropPct: 60,
    });
    expect(extremeTwin.status).toBe(200);
    expect(Number.isFinite(extremeTwin.body.baseline.predictedStockouts)).toBe(true);
    expect(Number.isFinite(extremeTwin.body.intervention.predictedStockouts)).toBe(true);
    expect(extremeTwin.body.baseline.predictedStockouts).toBeGreaterThan(0);

    // Live inventory must remain 100% untouched after Digital Twin run
    const afterOverview = await request(app).get('/api/overview');
    expect(afterOverview.body.kpis.totalUsableInventory).toBe(beforeUsable);

    // Invalid Digital Twin inputs rejected with 400
    expect(
      (await request(app).post('/api/digital-twin/simulate').send({ demandMultiplierPct: 999 })).status
    ).toBe(400);
    expect(
      (await request(app).post('/api/digital-twin/simulate').send({ supplierDelayDays: -3 })).status
    ).toBe(400);

    // Authenticated validation checks
    const demoRes = await request(app).post('/api/auth/demo-session').send({});
    const token = demoRes.body.token as string;

    // Empty question / >1500-char question / >12000-char history item -> 400
    expect(
      (
        await request(app)
          .post('/api/assistant/chat')
          .set('Authorization', `Bearer ${token}`)
          .send({ question: '   ', history: [] })
      ).status
    ).toBe(400);
    expect(
      (
        await request(app)
          .post('/api/assistant/chat')
          .set('Authorization', `Bearer ${token}`)
          .send({ question: 'x'.repeat(1501), history: [] })
      ).status
    ).toBe(400);
    expect(
      (
        await request(app)
          .post('/api/assistant/chat')
          .set('Authorization', `Bearer ${token}`)
          .send({
            question: 'Valid question?',
            history: [{ role: 'assistant', content: 'y'.repeat(12001) }],
          })
      ).status
    ).toBe(400);

    // Invalid thresholds (critical >= high) -> 400
    expect(
      (
        await request(app)
          .put('/api/settings/thresholds')
          .set('Authorization', `Bearer ${token}`)
          .set('X-Human-Approval-Confirmed', 'true')
          .send({ criticalStockoutDays: 10, highStockoutDays: 8, mediumStockoutDays: 20 })
      ).status
    ).toBe(400);

    // Malformed JSON body -> 400 JSON
    const badJson = await request(app)
      .post('/api/digital-twin/simulate')
      .set('Content-Type', 'application/json')
      .send('{"demandMultiplierPct": NaN}');
    expect(badJson.status).toBe(400);
  });

  it('satisfies Cloud Run health/security headers, JSON 404 on unknown API routes, and exact cross-module KPI agreement', async () => {
    const health = await request(app).get('/api/health');
    expect(health.status).toBe(200);
    expect(health.body.status).toBe('ok');
    expect(health.body.service).toBe('mediflow-ai');
    expect(typeof health.body.uptimeSec).toBe('number');
    expect(health.headers['x-powered-by']).toBeUndefined();
    expect(health.headers['x-content-type-options']).toBe('nosniff');
    expect(health.headers['x-frame-options']).toBeUndefined(); // Preserves iframe preview

    const missingApi = await request(app).get('/api/non-existent-endpoint');
    expect(missingApi.status).toBe(404);
    expect(missingApi.headers['content-type']).toContain('application/json');
    expect(typeof missingApi.body.error).toBe('string');

    // Cross-module metric consistency: overview KPIs match underlying forecasts, expiry & batch records
    const [overviewRes, forecastsRes, expiryRes, batchesRes] = await Promise.all([
      request(app).get('/api/overview'),
      request(app).get('/api/forecasts'),
      request(app).get('/api/expiry?maxDays=30'),
      request(app).get('/api/inventory/batches'),
    ]);

    expect(overviewRes.status).toBe(200);
    expect(forecastsRes.status).toBe(200);
    expect(expiryRes.status).toBe(200);
    expect(batchesRes.status).toBe(200);

    const forecasts = forecastsRes.body.forecasts as ForecastResult[];
    const expiryBatches = expiryRes.body.batches as ExpiryBatchAnalysis[];
    const refDate = overviewRes.body.referenceDate as string;

    const computedPredictedStockouts = forecasts.filter(
      (f) => f.stockoutInDays !== null && f.stockoutInDays <= 14
    ).length;
    const computedCriticalAlerts = forecasts.filter((f) => f.riskLevel === 'Critical').length;
    const computedExpiring30d = expiryBatches.filter(
      (b) => b.daysUntilExpiry > 0 && b.daysUntilExpiry <= 30 && b.usableQty > 0
    ).length;
    const computedTotalUsable = (
      batchesRes.body.batches as Array<{ quantity: number; reservedQuantity: number; expiryDate: string }>
    )
      .filter((b) => b.expiryDate > refDate)
      .reduce((sum, b) => sum + Math.max(0, b.quantity - b.reservedQuantity), 0);

    expect(overviewRes.body.kpis.predictedStockouts).toBe(computedPredictedStockouts);
    expect(overviewRes.body.kpis.criticalShortageAlerts).toBe(computedCriticalAlerts);
    expect(overviewRes.body.kpis.expiringBatches30d).toBe(computedExpiring30d);
    expect(overviewRes.body.kpis.totalUsableInventory).toBe(computedTotalUsable);
  });
});

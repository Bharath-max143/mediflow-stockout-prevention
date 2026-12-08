import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../server/app.ts';
import { resetWorkflowStateForTests, setGeminiClientFactoryForTests } from '../server/geminiAgents.ts';
import { CRISIS_SCENARIO_IDS } from '../server/seedData.ts';
import { authService } from '../server/security/auth.ts';
import { resetAllRateLimiters } from '../server/security/rateLimiter.ts';
import { store } from '../server/store.ts';

describe('End-to-End API & All 5 Mandatory Problem Statement Pillars', () => {
  const app = createApp({ enableAutoAnalysis: false });
  const originalSetupSecret = process.env.ADMIN_SETUP_SECRET;
  let adminToken = '';
  let approverToken = '';
  let analystToken = '';

  beforeEach(async () => {
    resetAllRateLimiters();
    resetWorkflowStateForTests();
    setGeminiClientFactoryForTests(() => null);
    authService.clearForTests();
    store.resetDemoData('E2E Setup');

    process.env.ADMIN_SETUP_SECRET = 'e2e-mandatory-bootstrap-secret-2026';

    // Bootstrap admin with verified server setup secret
    const bootRes = await request(app).post('/api/auth/bootstrap-admin').send({
      username: 'e2eadmin',
      displayName: 'Dr. Meera Nair',
      password: 'AdminPassword!123',
      setupSecret: 'e2e-mandatory-bootstrap-secret-2026',
    });
    expect(bootRes.status).toBe(201);
    adminToken = bootRes.body.token;

    // Admin provisions approver and analyst with server-assigned RBAC roles
    const apprCreate = await request(app)
      .post('/api/auth/users')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        username: 'e2eapprover',
        displayName: 'Dr. Arjun Rao',
        password: 'ApproverPassword!123',
        role: 'approver',
      });
    expect(apprCreate.status).toBe(201);

    const anlyCreate = await request(app)
      .post('/api/auth/users')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        username: 'e2eanalyst',
        displayName: 'Priya Sharma',
        password: 'AnalystPassword!123',
        role: 'analyst',
      });
    expect(anlyCreate.status).toBe(201);

    const apprLogin = await request(app).post('/api/auth/login').send({
      username: 'e2eapprover',
      password: 'ApproverPassword!123',
    });
    expect(apprLogin.status).toBe(200);
    approverToken = apprLogin.body.token;

    const anlyLogin = await request(app).post('/api/auth/login').send({
      username: 'e2eanalyst',
      password: 'AnalystPassword!123',
    });
    expect(anlyLogin.status).toBe(200);
    analystToken = anlyLogin.body.token;
  });

  afterEach(() => {
    setGeminiClientFactoryForTests(null);
    if (originalSetupSecret !== undefined) process.env.ADMIN_SETUP_SECRET = originalSetupSecret;
    else delete process.env.ADMIN_SETUP_SECRET;
  });

  it('Pillar 1 (Predictive Stockout Intelligence): serves live overview, FAC-08 Day-4 forecast, threshold updates, and PO delay impact', async () => {
    const ov = await request(app).get('/api/overview');
    expect(ov.status).toBe(200);
    expect(ov.body.kpis.facilitiesMonitored).toBe(10);
    expect(ov.body.kpis.medicinesTracked).toBe(30);
    expect(ov.body.kpis.predictedStockouts).toBeGreaterThan(0);

    const fc = await request(app).get(
      `/api/forecasts?facilityId=${CRISIS_SCENARIO_IDS.recipientFacilityId}&medicineId=${CRISIS_SCENARIO_IDS.medicineId}`
    );
    expect(fc.status).toBe(200);
    expect(fc.body.detail.stockoutInDays).toBe(4);
    expect(fc.body.detail.shortage14d).toBe(25);
    expect(fc.body.detail.riskLevel).toBe('Critical');

    // Update risk thresholds as approver
    const threshRes = await request(app)
      .put('/api/settings/thresholds')
      .set('Authorization', `Bearer ${approverToken}`)
      .set('X-Human-Approval-Confirmed', 'true')
      .send({ criticalStockoutDays: 6, highStockoutDays: 14, mediumStockoutDays: 25 });
    expect(threshRes.status).toBe(200);
    expect(threshRes.body.riskThresholds.criticalStockoutDays).toBe(6);

    // Delay confirmed PO and verify status changes to Delayed
    const po = ov.body.purchaseOrders[0];
    const delayRes = await request(app)
      .post(`/api/purchase-orders/${po.id}/delay`)
      .set('Authorization', `Bearer ${approverToken}`)
      .set('X-Human-Approval-Confirmed', 'true')
      .send({ delayDays: 4 });
    expect(delayRes.status).toBe(200);
    expect(delayRes.body.po.status).toBe('Delayed');
  });

  it('Pillar 2 (Medicine Expiry Intelligence): detects FEFO expiring batches and quarantines already-expired stock', async () => {
    const exp = await request(app).get('/api/expiry?maxDays=30');
    expect(exp.status).toBe(200);
    const batches = exp.body.batches as Array<{
      batchId: string;
      daysUntilExpiry: number;
      transferableSurplusQty: number;
      bucket: string;
    }>;
    const crisisExp = batches.find((b) => b.batchId === CRISIS_SCENARIO_IDS.expiringBatchId);
    expect(crisisExp).toBeDefined();
    expect(crisisExp!.daysUntilExpiry).toBe(15);
    expect(crisisExp!.transferableSurplusQty).toBeGreaterThanOrEqual(25);

    const expiredOnly = batches.filter((b) => b.bucket === 'Expired');
    expect(expiredOnly.length).toBeGreaterThan(0);
    expect(expiredOnly.every((b) => b.transferableSurplusQty === 0)).toBe(true);
  });

  it('Pillar 3 (Smart Resource Redistribution): completes human-in-the-loop approve -> dispatch -> complete lifecycle and prevents stockout', async () => {
    const crisis = await request(app).get('/api/crisis-scenario');
    expect(crisis.status).toBe(200);
    const proposal = crisis.body.crisisProposal;
    expect(proposal).not.toBeNull();
    expect(proposal.quantity).toBe(25);

    // Approve
    const appRes = await request(app)
      .post(`/api/proposals/transfer/${proposal.id}/approve`)
      .set('Authorization', `Bearer ${approverToken}`)
      .set('X-Human-Approval-Confirmed', 'true')
      .send({});
    expect(appRes.status).toBe(200);
    expect(appRes.body.proposal.status).toBe('Approved');

    // Duplicate approve blocked
    const dupApp = await request(app)
      .post(`/api/proposals/transfer/${proposal.id}/approve`)
      .set('Authorization', `Bearer ${approverToken}`)
      .set('X-Human-Approval-Confirmed', 'true')
      .send({});
    expect(dupApp.status).toBe(400);

    // Dispatch
    const dispRes = await request(app)
      .post(`/api/proposals/transfer/${proposal.id}/dispatch`)
      .set('Authorization', `Bearer ${approverToken}`)
      .set('X-Human-Approval-Confirmed', 'true')
      .send({});
    expect(dispRes.status).toBe(200);
    expect(dispRes.body.proposal.status).toBe('In Transit');

    // Complete
    const compRes = await request(app)
      .post(`/api/proposals/transfer/${proposal.id}/complete`)
      .set('Authorization', `Bearer ${approverToken}`)
      .set('X-Human-Approval-Confirmed', 'true')
      .send({});
    expect(compRes.status).toBe(200);
    expect(compRes.body.proposal.status).toBe('Completed');

    // Duplicate complete blocked (idempotent)
    const dupComp = await request(app)
      .post(`/api/proposals/transfer/${proposal.id}/complete`)
      .set('Authorization', `Bearer ${approverToken}`)
      .set('X-Human-Approval-Confirmed', 'true')
      .send({});
    expect(dupComp.status).toBe(400);

    // Confirm FAC-08 Insulin Glargine 14-day unmet shortage is eliminated (30d remaining gap = 150 - 105 = 45u)
    const afterFc = await request(app).get(
      `/api/forecasts?facilityId=${CRISIS_SCENARIO_IDS.recipientFacilityId}&medicineId=${CRISIS_SCENARIO_IDS.medicineId}`
    );
    expect(afterFc.body.detail.shortage14d).toBe(0);
    expect(afterFc.body.detail.shortage30d).toBe(45);
    expect(afterFc.body.detail.riskLevel).not.toBe('Critical');
  });

  it('Pillar 4 (Intelligent Procurement Planning): approves post-redistribution procurement and registers confirmed PO', async () => {
    const ov = await request(app).get('/api/overview');
    const proc = ov.body.procurementProposals[0];
    expect(proc).toBeDefined();

    const appRes = await request(app)
      .post(`/api/proposals/procurement/${proc.id}/approve`)
      .set('Authorization', `Bearer ${approverToken}`)
      .set('X-Human-Approval-Confirmed', 'true')
      .send({});
    expect(appRes.status).toBe(200);
    expect(appRes.body.proposal.status).toBe('Ordered');
    expect(appRes.body.purchaseOrder.quantity).toBe(proc.recommendedQuantity);

    // Duplicate procurement approval rejected
    const dupRes = await request(app)
      .post(`/api/proposals/procurement/${proc.id}/approve`)
      .set('Authorization', `Bearer ${approverToken}`)
      .set('X-Human-Approval-Confirmed', 'true')
      .send({});
    expect(dupRes.status).toBe(400);
  });

  it('Pillar 5 (AI Decision Intelligence): runs authenticated multi-agent workflow, assistant queries, and Digital Twin simulation', async () => {
    const runRes = await request(app)
      .post('/api/agents/run')
      .set('Authorization', `Bearer ${analystToken}`)
      .send({
        scopeFacilityId: CRISIS_SCENARIO_IDS.recipientFacilityId,
        scopeMedicineId: CRISIS_SCENARIO_IDS.medicineId,
      });
    expect(runRes.status).toBe(200);
    expect(runRes.body.started).toBe(true);
    expect(runRes.body.run.supervisorPlan).toBeDefined();

    const chatRes = await request(app)
      .post('/api/assistant/chat')
      .set('Authorization', `Bearer ${analystToken}`)
      .send({ question: 'Which medicines are likely to expire within 30 days?', history: [] });
    expect(chatRes.status).toBe(200);
    expect(chatRes.body.toolsUsed.length).toBeGreaterThanOrEqual(1);
    expect(chatRes.body.reply).toContain('FEFO');

    const twinRes = await request(app).post('/api/digital-twin/simulate').send({
      demandMultiplierPct: 140,
      seasonalWavePct: 10,
      supplierDelayDays: 4,
      transportDisruptionFactor: 1.25,
      closedFacilityId: null,
      shockMedicineId: null,
      shockFacilityId: null,
      shockInventoryDropPct: 10,
    });
    expect(twinRes.status).toBe(200);
    expect(twinRes.body.impact.isSimulated).toBe(true);
  });

  it('enforces RBAC, mandatory confirmation header, Zod validation (400), protected CSV export/telemetry, and rate limiting (429)', async () => {
    // Unauthenticated AI, export, telemetry & approval endpoints -> 401
    expect((await request(app).post('/api/agents/run').send({})).status).toBe(401);
    expect((await request(app).post('/api/assistant/chat').send({ question: 'hi' })).status).toBe(401);
    expect((await request(app).post('/api/ai/test-connection').send({})).status).toBe(401);
    expect((await request(app).post('/api/data/reset').send({})).status).toBe(401);
    expect((await request(app).get('/api/data/export-csv')).status).toBe(401);
    expect((await request(app).get('/api/metrics/cache')).status).toBe(401);

    // Authenticated analyst can export CSV and read cache metrics with rate-limit headers
    const csvRes = await request(app)
      .get('/api/data/export-csv')
      .set('Authorization', `Bearer ${analystToken}`);
    expect(csvRes.status).toBe(200);
    expect(csvRes.headers['content-type']).toContain('text/csv');
    expect(csvRes.headers['x-ratelimit-limit']).toBe('20');

    const cacheRes = await request(app)
      .get('/api/metrics/cache')
      .set('Authorization', `Bearer ${analystToken}`);
    expect(cacheRes.status).toBe(200);
    expect(typeof cacheRes.body.hits).toBe('number');

    // Public synthetic demo read routes emit rate-limit and data-scope classification headers
    const pubOv = await request(app).get('/api/overview');
    expect(pubOv.status).toBe(200);
    expect(pubOv.headers['x-ratelimit-limit']).toBe('180');
    expect(pubOv.headers['x-mediflow-data-scope']).toBe('synthetic-demo-read-only');

    // Removed insecure operator-session endpoint -> 404
    expect((await request(app).post('/api/auth/operator-session').send({ role: 'admin' })).status).toBe(404);

    // Client attempting to pass self-assigned role in login payload -> 400 strict schema rejection
    const selfAssign = await request(app).post('/api/auth/login').send({
      username: 'e2eanalyst',
      password: 'AnalystPassword!123',
      role: 'admin',
    });
    expect(selfAssign.status).toBe(400);

    // Analyst cannot approve transfers or reset dataset -> 403
    const ov = await request(app).get('/api/overview');
    const propId = ov.body.transferProposals[0].id;
    const analystApprove = await request(app)
      .post(`/api/proposals/transfer/${propId}/approve`)
      .set('Authorization', `Bearer ${analystToken}`)
      .set('X-Human-Approval-Confirmed', 'true')
      .send({});
    expect(analystApprove.status).toBe(403);

    // Approver without X-Human-Approval-Confirmed header -> 403
    const missingHeader = await request(app)
      .post(`/api/proposals/transfer/${propId}/approve`)
      .set('Authorization', `Bearer ${approverToken}`)
      .send({});
    expect(missingHeader.status).toBe(403);

    // Approver cannot reset dataset (admin-only) -> 403
    const apprReset = await request(app)
      .post('/api/data/reset')
      .set('Authorization', `Bearer ${approverToken}`)
      .set('X-Human-Approval-Confirmed', 'true')
      .send({});
    expect(apprReset.status).toBe(403);

    // Invalid inputs -> 400 (negative qty, string instead of number, invalid thresholds)
    const negQty = await request(app)
      .patch('/api/inventory/batches/BATCH-1')
      .set('Authorization', `Bearer ${approverToken}`)
      .set('X-Human-Approval-Confirmed', 'true')
      .send({ quantity: -50 });
    expect(negQty.status).toBe(400);

    const badThreshold = await request(app)
      .put('/api/settings/thresholds')
      .set('Authorization', `Bearer ${approverToken}`)
      .set('X-Human-Approval-Confirmed', 'true')
      .send({ criticalStockoutDays: 20, highStockoutDays: 10, mediumStockoutDays: 5 });
    expect(badThreshold.status).toBe(400);

    const badTwin = await request(app).post('/api/digital-twin/simulate').send({
      demandMultiplierPct: 9999,
    });
    expect(badTwin.status).toBe(400);

    // Rate limiting on AI routes -> 20 allowed, 21st returns 429 with Retry-After header
    resetAllRateLimiters();
    for (let i = 0; i < 20; i++) {
      const r = await request(app)
        .post('/api/assistant/chat')
        .set('Authorization', `Bearer ${analystToken}`)
        .send({ question: 'Which hospital is most likely to face a shortage?', history: [] });
      expect(r.status).toBe(200);
    }
    const limited = await request(app)
      .post('/api/assistant/chat')
      .set('Authorization', `Bearer ${analystToken}`)
      .send({ question: 'One too many', history: [] });
    expect(limited.status).toBe(429);
    expect(limited.headers['retry-after']).toBeDefined();
  });
});

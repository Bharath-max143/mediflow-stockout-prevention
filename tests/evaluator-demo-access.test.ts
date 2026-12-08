import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../server/app.ts';
import { resetWorkflowStateForTests, setGeminiClientFactoryForTests } from '../server/geminiAgents.ts';
import { authService } from '../server/security/auth.ts';
import { resetAllRateLimiters } from '../server/security/rateLimiter.ts';
import { clearAllDemoSessions, getActiveDemoSessionCount, primaryStore } from '../server/store.ts';

describe('Evaluator Demo Access — Security, RBAC, Sandbox Isolation & Layered Gemini Rate Limits', () => {
  const app = createApp({ enableAutoAnalysis: false });
  const origEnv = { ...process.env };

  beforeEach(() => {
    process.env = { ...origEnv };
    delete process.env.GEMINI_API_KEY;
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
    primaryStore.resetDemoData('Test Suite');
  });

  afterEach(() => {
    clearAllDemoSessions();
    setGeminiClientFactoryForTests(null);
    process.env = { ...origEnv };
  });

  it('issues backend-authenticated demo_evaluator token without admin credentials, blocks role escalation & admin routes, and enforces human confirmation + safety checks', async () => {
    // 1. Rejects privilege escalation fields in POST /api/auth/demo-session (strict Zod)
    const escalateRole = await request(app)
      .post('/api/auth/demo-session')
      .send({ role: 'admin' });
    expect(escalateRole.status).toBe(400);

    const escalateFlags = await request(app)
      .post('/api/auth/demo-session')
      .send({ isAdmin: true, demoSessionId: 'DEMO-0000000000000000' });
    expect(escalateFlags.status).toBe(400);

    // 2. Valid demo session creation requires NO password or admin credentials
    const demoRes = await request(app)
      .post('/api/auth/demo-session')
      .send({});
    expect(demoRes.status).toBe(201);
    expect(demoRes.headers['x-mediflow-session-scope']).toBe('isolated-demo-sandbox');
    expect(demoRes.body.token).toBeTypeOf('string');
    expect(demoRes.body.session.role).toBe('demo_evaluator');
    expect(demoRes.body.session.isDemo).toBe(true);
    expect(demoRes.body.session.demoSessionId).toMatch(/^DEMO-[A-F0-9]{16}$/);
    expect(demoRes.body.permissions.isolatedSandbox).toBe(true);
    expect(demoRes.body.permissions.canManageUsers).toBe(false);
    expect(demoRes.body.permissions.canResetPrimaryDataset).toBe(false);

    // Ensure no sensitive credential fields leak in payload
    const rawBody = JSON.stringify(demoRes.body);
    expect(rawBody).not.toContain('ADMIN_PASSCODE');
    expect(rawBody).not.toContain('ADMIN_SETUP_SECRET');
    expect(rawBody).not.toContain('GEMINI_API_KEY');

    const demoToken = demoRes.body.token as string;

    // 3. Tampering with demo token payload to claim "admin" must be rejected with 401
    const [, sig] = demoToken.split('.');
    const forgedPayload = Buffer.from(
      JSON.stringify({ ...demoRes.body.session, role: 'admin', isDemo: false }),
      'utf8'
    ).toString('base64url');
    const forgedMe = await request(app)
      .get('/api/auth/me')
      .set('Authorization', `Bearer ${forgedPayload}.${sig}`);
    expect(forgedMe.status).toBe(401);

    // 4. Demo evaluator is strictly DENIED (403) on all admin-only routes
    const listUsersRes = await request(app)
      .get('/api/auth/users')
      .set('Authorization', `Bearer ${demoToken}`);
    expect(listUsersRes.status).toBe(403);

    const createUserRes = await request(app)
      .post('/api/auth/users')
      .set('Authorization', `Bearer ${demoToken}`)
      .send({
        username: 'rogueadmin',
        displayName: 'Rogue Admin',
        password: 'Password!234',
        role: 'admin',
      });
    expect(createUserRes.status).toBe(403);

    const resetPrimaryRes = await request(app)
      .post('/api/data/reset')
      .set('Authorization', `Bearer ${demoToken}`)
      .set('X-Human-Approval-Confirmed', 'true');
    expect(resetPrimaryRes.status).toBe(403);

    // 5. Unauthenticated visitors remain blocked (401) from protected endpoints
    expect((await request(app).post('/api/agents/run').send({})).status).toBe(401);
    expect((await request(app).post('/api/assistant/chat').send({ question: 'Status?' })).status).toBe(401);

    // 6. Demo evaluator must still supply X-Human-Approval-Confirmed header on simulated approvals
    const scenario = await request(app)
      .get('/api/crisis-scenario')
      .set('Authorization', `Bearer ${demoToken}`);
    const proposalId = scenario.body.crisisProposal.id as string;

    const missingConfirm = await request(app)
      .post(`/api/proposals/transfer/${proposalId}/approve`)
      .set('Authorization', `Bearer ${demoToken}`);
    expect(missingConfirm.status).toBe(403);

    // 7. Safety Validation guardrails remain enforced for demo evaluators (reject unsafe over-transfer)
    const unsafeModify = await request(app)
      .post(`/api/proposals/transfer/${proposalId}/modify`)
      .set('Authorization', `Bearer ${demoToken}`)
      .set('X-Human-Approval-Confirmed', 'true')
      .send({ quantity: 5000 });
    expect(unsafeModify.status).toBe(400);
    expect(String(unsafeModify.body.error)).toContain('Safety Validation');
  });

  it('isolates inventory, approvals, procurement, AI runs, and Digital Twin per demo session without mutating primary or other demo sessions', async () => {
    const demoA = await request(app).post('/api/auth/demo-session').send({ evaluatorName: 'Judge Alpha' });
    const demoB = await request(app).post('/api/auth/demo-session').send({ evaluatorName: 'Judge Beta' });
    expect(demoA.status).toBe(201);
    expect(demoB.status).toBe(201);

    const tokenA = demoA.body.token as string;
    const tokenB = demoB.body.token as string;
    expect(getActiveDemoSessionCount()).toBe(2);

    // Demo A runs scoped AI crisis analysis
    const runRes = await request(app)
      .post('/api/agents/run')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({
        scopeFacilityId: 'FAC-08',
        scopeMedicineId: 'MED-01',
        objective: 'Judge Alpha crisis analysis test',
      });
    expect(runRes.status).toBe(200);
    expect(runRes.body.started).toBe(true);

    // Wait briefly for deterministic fallback workflow to complete inside Demo A
    for (let i = 0; i < 30; i++) {
      const st = await request(app).get('/api/ai/status').set('Authorization', `Bearer ${tokenA}`);
      if (st.body.activeRun?.status !== 'running') break;
      await new Promise((r) => setTimeout(r, 40));
    }

    // Demo A approves, dispatches, and completes the 25-pen simulated insulin transfer
    const crisisA0 = await request(app).get('/api/crisis-scenario').set('Authorization', `Bearer ${tokenA}`);
    const tpId = crisisA0.body.crisisProposal.id as string;
    expect(crisisA0.body.recipientCurrentForecast.currentUsableInventory).toBe(20);

    expect(
      (
        await request(app)
          .post(`/api/proposals/transfer/${tpId}/approve`)
          .set('Authorization', `Bearer ${tokenA}`)
          .set('X-Human-Approval-Confirmed', 'true')
      ).status
    ).toBe(200);

    expect(
      (
        await request(app)
          .post(`/api/proposals/transfer/${tpId}/dispatch`)
          .set('Authorization', `Bearer ${tokenA}`)
          .set('X-Human-Approval-Confirmed', 'true')
      ).status
    ).toBe(200);

    expect(
      (
        await request(app)
          .post(`/api/proposals/transfer/${tpId}/complete`)
          .set('Authorization', `Bearer ${tokenA}`)
          .set('X-Human-Approval-Confirmed', 'true')
      ).status
    ).toBe(200);

    // Demo A approves a simulated procurement proposal
    const overviewA = await request(app).get('/api/overview').set('Authorization', `Bearer ${tokenA}`);
    const procProposal = overviewA.body.procurementProposals.find((p: { status: string }) => p.status === 'Proposed');
    expect(procProposal).toBeDefined();

    const procApproveA = await request(app)
      .post(`/api/proposals/procurement/${procProposal.id}/approve`)
      .set('Authorization', `Bearer ${tokenA}`)
      .set('X-Human-Approval-Confirmed', 'true');
    expect(procApproveA.status).toBe(200);
    const createdPoId = procApproveA.body.purchaseOrder.id as string;

    // Demo A runs Digital Twin simulation and AI Decision Assistant
    const twinA = await request(app)
      .post('/api/digital-twin/simulate')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ demandMultiplierPct: 125, supplierDelayDays: 3 });
    expect(twinA.status).toBe(200);
    expect(twinA.body.baseline).toBeDefined();
    expect(twinA.body.intervention).toBeDefined();

    const chatA = await request(app)
      .post('/api/assistant/chat')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ question: 'Which facility faces an insulin shortage?', history: [] });
    expect(chatA.status).toBe(200);
    expect(chatA.body.reply.length).toBeGreaterThan(20);

    // Verify Demo A sees its own mutated inventory (45 pens at Shamshabad, 125 at Banjara Hills, PO created)
    const crisisAAfter = await request(app).get('/api/crisis-scenario').set('Authorization', `Bearer ${tokenA}`);
    expect(crisisAAfter.body.recipientCurrentForecast.currentUsableInventory).toBe(45);
    expect(crisisAAfter.body.donorForecast.currentUsableInventory).toBe(125);
    expect(crisisAAfter.body.crisisProposal.status).toBe('Completed');

    const overviewAAfter = await request(app).get('/api/overview').set('Authorization', `Bearer ${tokenA}`);
    expect(overviewAAfter.body.purchaseOrders.some((po: { id: string }) => po.id === createdPoId)).toBe(true);

    // Verify Demo B is 100% ISOLATED (still 20 pens, 150 donor pens, Proposed transfer, no PO from Demo A, no workflow history from Demo A)
    const crisisB = await request(app).get('/api/crisis-scenario').set('Authorization', `Bearer ${tokenB}`);
    expect(crisisB.body.recipientCurrentForecast.currentUsableInventory).toBe(20);
    expect(crisisB.body.donorForecast.currentUsableInventory).toBe(150);
    expect(crisisB.body.crisisProposal.status).toBe('Proposed');

    const overviewB = await request(app).get('/api/overview').set('Authorization', `Bearer ${tokenB}`);
    expect(overviewB.body.purchaseOrders.some((po: { id: string }) => po.id === createdPoId)).toBe(false);

    const aiStatusB = await request(app).get('/api/ai/status').set('Authorization', `Bearer ${tokenB}`);
    expect(aiStatusB.body.history.length).toBe(0);

    // Verify primary dataset is 100% UNTOUCHED
    const crisisPrimary = await request(app).get('/api/crisis-scenario');
    expect(crisisPrimary.body.recipientCurrentForecast.currentUsableInventory).toBe(20);
    expect(crisisPrimary.body.donorForecast.currentUsableInventory).toBe(150);
    expect(crisisPrimary.body.crisisProposal.status).toBe('Proposed');

    const primaryOverview = await request(app).get('/api/overview');
    expect(primaryOverview.body.purchaseOrders.some((po: { id: string }) => po.id === createdPoId)).toBe(false);

    // Verify logout revokes Demo A token and disposes its isolated sandbox
    const logoutA = await request(app)
      .post('/api/auth/logout')
      .set('Authorization', `Bearer ${tokenA}`);
    expect(logoutA.status).toBe(200);
    expect(getActiveDemoSessionCount()).toBe(1);

    const afterLogout = await request(app)
      .get('/api/auth/me')
      .set('Authorization', `Bearer ${tokenA}`);
    expect(afterLogout.status).toBe(401);
  });

  it('protects Gemini API usage with per-session demo limits, per-IP anti-rotation limits, and global quota rate limits', async () => {
    process.env.DEMO_AI_SESSION_RATE_LIMIT = '2';
    process.env.DEMO_AI_IP_RATE_LIMIT = '3';
    process.env.GEMINI_GLOBAL_RATE_LIMIT_MAX = '4';

    const s1 = await request(app).post('/api/auth/demo-session').send({});
    const s2 = await request(app).post('/api/auth/demo-session').send({});
    const t1 = s1.body.token as string;
    const t2 = s2.body.token as string;

    // 1. Per-session limit (2): 3rd AI call on session 1 returns 429
    expect(
      (
        await request(app)
          .post('/api/assistant/chat')
          .set('Authorization', `Bearer ${t1}`)
          .send({ question: 'Check stockouts 1', history: [] })
      ).status
    ).toBe(200);
    expect(
      (
        await request(app)
          .post('/api/assistant/chat')
          .set('Authorization', `Bearer ${t1}`)
          .send({ question: 'Check stockouts 2', history: [] })
      ).status
    ).toBe(200);

    const sessionLimited = await request(app)
      .post('/api/assistant/chat')
      .set('Authorization', `Bearer ${t1}`)
      .send({ question: 'Check stockouts 3', history: [] });
    expect(sessionLimited.status).toBe(429);
    expect(sessionLimited.headers['retry-after']).toBeDefined();

    // 2. Per-IP anti-rotation limit (3): Session 2 gets 1 call (total 3 from this IP), 2nd call hits IP cap (429)
    expect(
      (
        await request(app)
          .post('/api/assistant/chat')
          .set('Authorization', `Bearer ${t2}`)
          .send({ question: 'Check stockouts s2-1', history: [] })
      ).status
    ).toBe(200);

    const ipLimited = await request(app)
      .post('/api/assistant/chat')
      .set('Authorization', `Bearer ${t2}`)
      .send({ question: 'Check stockouts s2-2', history: [] });
    expect(ipLimited.status).toBe(429);
    expect(String(ipLimited.body.error)).toContain('per-IP');

    // 3. Global Gemini rate limit (4): Even a regular admin operator hits the global cap on the 5th overall AI call
    process.env.ADMIN_PASSCODE = 'GlobalLimitAdmin!99';
    const adminLogin = await request(app)
      .post('/api/auth/login')
      .send({ username: 'admin', password: 'GlobalLimitAdmin!99' });
    const adminToken = adminLogin.body.token as string;

    // 4th overall AI call succeeds
    expect(
      (
        await request(app)
          .post('/api/assistant/chat')
          .set('Authorization', `Bearer ${adminToken}`)
          .send({ question: 'Admin check 4', history: [] })
      ).status
    ).toBe(200);

    // 5th overall AI call triggers global Gemini protection (429)
    const globalLimited = await request(app)
      .post('/api/assistant/chat')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ question: 'Admin check 5', history: [] });
    expect(globalLimited.status).toBe(429);
    expect(String(globalLimited.body.error)).toContain('global');
  });
});

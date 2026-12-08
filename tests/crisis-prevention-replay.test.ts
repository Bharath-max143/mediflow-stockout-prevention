import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../server/app.ts';
import { resetWorkflowStateForTests, setGeminiClientFactoryForTests } from '../server/geminiAgents.ts';
import { CRISIS_SCENARIO_IDS } from '../server/seedData.ts';
import { authService } from '../server/security/auth.ts';
import { resetAllRateLimiters } from '../server/security/rateLimiter.ts';
import { store } from '../server/store.ts';

describe('Crisis Prevention Mode — Scenario Reset, Repeated Analysis, Replay & Metric Consistency', () => {
  const app = createApp({ enableAutoAnalysis: false });
  const originalSetupSecret = process.env.ADMIN_SETUP_SECRET;
  let adminToken = '';
  let approverToken = '';
  let analystToken = '';

  const waitForWorkflowCompletion = async () => {
    for (let i = 0; i < 40; i++) {
      const st = await request(app).get('/api/ai/status');
      if (!st.body.activeRun || st.body.activeRun.status !== 'running') {
        return st.body.activeRun;
      }
      await new Promise((r) => setTimeout(r, 30));
    }
    return null;
  };

  beforeEach(async () => {
    resetAllRateLimiters();
    resetWorkflowStateForTests();
    setGeminiClientFactoryForTests(() => null);
    authService.clearForTests();
    store.resetDemoData('Crisis Replay Test Setup');

    process.env.ADMIN_SETUP_SECRET = 'crisis-replay-test-secret-2026';

    const boot = await request(app).post('/api/auth/bootstrap-admin').send({
      username: 'crisisadmin',
      displayName: 'Dr. Meera Nair',
      password: 'AdminPassword!123',
      setupSecret: 'crisis-replay-test-secret-2026',
    });
    expect(boot.status).toBe(201);
    adminToken = boot.body.token;

    await request(app)
      .post('/api/auth/users')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        username: 'crisisapprover',
        displayName: 'Dr. Arjun Rao',
        password: 'ApproverPassword!123',
        role: 'approver',
      });
    await request(app)
      .post('/api/auth/users')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        username: 'crisisanalyst',
        displayName: 'Priya Sharma',
        password: 'AnalystPassword!123',
        role: 'analyst',
      });

    approverToken = (
      await request(app)
        .post('/api/auth/login')
        .send({ username: 'crisisapprover', password: 'ApproverPassword!123' })
    ).body.token;

    analystToken = (
      await request(app)
        .post('/api/auth/login')
        .send({ username: 'crisisanalyst', password: 'AnalystPassword!123' })
    ).body.token;
  });

  afterEach(() => {
    setGeminiClientFactoryForTests(null);
    resetWorkflowStateForTests();
    if (originalSetupSecret !== undefined) process.env.ADMIN_SETUP_SECRET = originalSetupSecret;
    else delete process.env.ADMIN_SETUP_SECRET;
  });

  it('enforces RBAC and confirmation header on POST /api/crisis-scenario/reset and restores exact original insulin batches & PO', async () => {
    const { recipientFacilityId, donorFacilityId, medicineId, expiringBatchId } = CRISIS_SCENARIO_IDS;

    // 1. Unauthorized & wrong-role reset attempts MUST be rejected
    const unauth = await request(app)
      .post('/api/crisis-scenario/reset')
      .set('X-Human-Approval-Confirmed', 'true');
    expect(unauth.status).toBe(401);

    const analystForbidden = await request(app)
      .post('/api/crisis-scenario/reset')
      .set('Authorization', `Bearer ${analystToken}`)
      .set('X-Human-Approval-Confirmed', 'true');
    expect(analystForbidden.status).toBe(403);

    const missingConfirm = await request(app)
      .post('/api/crisis-scenario/reset')
      .set('Authorization', `Bearer ${approverToken}`);
    expect(missingConfirm.status).toBe(403);

    // 2. Execute the initial transfer to mutate Shamshabad (20 -> 45) & Banjara Hills (150 -> 125)
    const initial = await request(app).get('/api/crisis-scenario');
    expect(initial.body.crisisProposal).toBeTruthy();
    const initialId = initial.body.crisisProposal.id;

    expect(
      (
        await request(app)
          .post(`/api/proposals/transfer/${initialId}/approve`)
          .set('Authorization', `Bearer ${approverToken}`)
          .set('X-Human-Approval-Confirmed', 'true')
      ).status
    ).toBe(200);

    expect(
      (
        await request(app)
          .post(`/api/proposals/transfer/${initialId}/complete`)
          .set('Authorization', `Bearer ${approverToken}`)
          .set('X-Human-Approval-Confirmed', 'true')
      ).status
    ).toBe(200);

    // Also delay the PO to verify reset restores original PO status & arrival date
    const poBeforeReset = initial.body.pendingPO;
    expect(poBeforeReset).toBeTruthy();
    expect(
      (
        await request(app)
          .post(`/api/purchase-orders/${poBeforeReset.id}/delay`)
          .set('Authorization', `Bearer ${approverToken}`)
          .set('X-Human-Approval-Confirmed', 'true')
          .send({ delayDays: 4 })
      ).status
    ).toBe(200);

    const mutated = await request(app).get('/api/crisis-scenario');
    expect(mutated.body.recipientCurrentForecast.currentUsableInventory).toBe(45);
    expect(mutated.body.donorForecast.currentUsableInventory).toBe(125);
    expect(mutated.body.pendingPO.status).toBe('Delayed');

    // 3. Reset Demo Scenario as Approver -> restores exact original simulated insulin state
    const resetRes = await request(app)
      .post('/api/crisis-scenario/reset')
      .set('Authorization', `Bearer ${approverToken}`)
      .set('X-Human-Approval-Confirmed', 'true');
    expect(resetRes.status).toBe(200);
    expect(resetRes.body.ok).toBe(true);
    expect(resetRes.body.recipientInventory).toBe(20);
    expect(resetRes.body.donorInventory).toBe(150);

    const afterReset = await request(app).get('/api/crisis-scenario');
    expect(afterReset.body.recipientCurrentForecast.currentUsableInventory).toBe(20);
    expect(afterReset.body.donorForecast.currentUsableInventory).toBe(150);
    expect(afterReset.body.expiringBatch.batchId).toBe(expiringBatchId);
    expect(afterReset.body.expiringBatch.usableQty).toBe(50);
    expect(afterReset.body.pendingPO.quantity).toBe(60);
    expect(afterReset.body.pendingPO.status).toBe('Confirmed');
    expect(afterReset.body.pendingPO.delayDays).toBe(0);
    // Proposal cleared so full workflow replays from scratch (no hardcoded intervention)
    expect(afterReset.body.crisisProposal).toBeNull();
    expect(afterReset.body.metrics.hasIntervention).toBe(false);
    expect(afterReset.body.metrics.baselineUnmetDemandDays14).toBe(5);
    expect(afterReset.body.metrics.interventionUnmetDemandDays14).toBe(5);
    expect(afterReset.body.metrics.baselineZeroEndingInventoryDays14).toBe(6);
    expect(afterReset.body.metrics.baselineShortage14d).toBe(25);
    expect(afterReset.body.metrics.interventionShortage14d).toBe(25);

    // Verify original batch structure directly in inventory endpoint
    const batchesRes = await request(app).get(
      `/api/inventory/batches?facilityId=${donorFacilityId}&medicineId=${medicineId}`
    );
    expect(batchesRes.body.batches).toHaveLength(2);
    const totalDonor = batchesRes.body.batches.reduce((s: number, b: { quantity: number }) => s + b.quantity, 0);
    expect(totalDonor).toBe(150);

    const recipBatchesRes = await request(app).get(
      `/api/inventory/batches?facilityId=${recipientFacilityId}&medicineId=${medicineId}`
    );
    expect(recipBatchesRes.body.batches).toHaveLength(1);
    expect(recipBatchesRes.body.batches[0].quantity).toBe(20);
  });

  it('runs fresh repeated AI Crisis Analysis without duplicating transfers and preserves distinct baseline vs intervention trajectories after completion', async () => {
    const { recipientFacilityId, donorFacilityId, medicineId } = CRISIS_SCENARIO_IDS;

    // Start from a clean reset scenario
    const resetRes = await request(app)
      .post('/api/crisis-scenario/reset')
      .set('Authorization', `Bearer ${approverToken}`)
      .set('X-Human-Approval-Confirmed', 'true');
    expect(resetRes.status).toBe(200);

    // Run 1: fresh AI Crisis Analysis
    const run1Res = await request(app)
      .post('/api/agents/run')
      .set('Authorization', `Bearer ${analystToken}`)
      .send({
        scopeFacilityId: recipientFacilityId,
        scopeMedicineId: medicineId,
        triggerType: 'Crisis Prevention Mode Analysis #1',
      });
    expect(run1Res.status).toBe(200);
    expect(run1Res.body.started).toBe(true);
    const done1 = await waitForWorkflowCompletion();
    expect(done1.status).toBe('completed');

    const afterRun1 = await request(app).get('/api/crisis-scenario');
    expect(afterRun1.body.crisisProposal).toBeTruthy();
    expect(afterRun1.body.crisisProposal.status).toBe('Proposed');
    expect(afterRun1.body.crisisProposal.quantity).toBe(25);
    expect(afterRun1.body.crisisProposal.validation.valid).toBe(true);
    expect(afterRun1.body.metrics.hasIntervention).toBe(true);
    // Explicitly distinguish unmet patient demand (5d -> 0d) from zero ending inventory (6d -> 1d on Day 9)
    expect(afterRun1.body.metrics.baselineUnmetDemandDays14).toBe(5);
    expect(afterRun1.body.metrics.interventionUnmetDemandDays14).toBe(0);
    expect(afterRun1.body.metrics.baselineZeroEndingInventoryDays14).toBe(6);
    expect(afterRun1.body.metrics.interventionZeroEndingInventoryDays14).toBe(1);
    expect(afterRun1.body.metrics.baselineShortage14d).toBe(25);
    expect(afterRun1.body.metrics.interventionShortage14d).toBe(0);

    // Run 2: repeated AI Crisis Analysis BEFORE approval -> MUST NOT create duplicate transfers
    const run2Res = await request(app)
      .post('/api/agents/run')
      .set('Authorization', `Bearer ${analystToken}`)
      .send({
        scopeFacilityId: recipientFacilityId,
        scopeMedicineId: medicineId,
        triggerType: 'Crisis Prevention Mode Analysis #2',
      });
    expect(run2Res.status).toBe(200);
    await waitForWorkflowCompletion();

    const dsAfterRun2 = store.getDataset();
    const crisisTransfersRun2 = dsAfterRun2.transferProposals.filter(
      (tp) => tp.destinationFacilityId === recipientFacilityId && tp.medicineId === medicineId
    );
    expect(crisisTransfersRun2).toHaveLength(1);
    const proposalId = crisisTransfersRun2[0].id;

    // Analyst cannot approve transfer (403)
    const analystApprove = await request(app)
      .post(`/api/proposals/transfer/${proposalId}/approve`)
      .set('Authorization', `Bearer ${analystToken}`)
      .set('X-Human-Approval-Confirmed', 'true');
    expect(analystApprove.status).toBe(403);

    // Approver approves & reserves stock
    const approveRes = await request(app)
      .post(`/api/proposals/transfer/${proposalId}/approve`)
      .set('Authorization', `Bearer ${approverToken}`)
      .set('X-Human-Approval-Confirmed', 'true');
    expect(approveRes.status).toBe(200);
    expect(approveRes.body.proposal.status).toBe('Approved');

    // Duplicate approval MUST fail (400)
    const dupApprove = await request(app)
      .post(`/api/proposals/transfer/${proposalId}/approve`)
      .set('Authorization', `Bearer ${approverToken}`)
      .set('X-Human-Approval-Confirmed', 'true');
    expect(dupApprove.status).toBe(400);

    // Run 3: repeated analysis WHILE Approved -> MUST NOT duplicate or overwrite approved transfer
    await request(app)
      .post('/api/agents/run')
      .set('Authorization', `Bearer ${analystToken}`)
      .send({
        scopeFacilityId: recipientFacilityId,
        scopeMedicineId: medicineId,
        triggerType: 'Crisis Prevention Mode Analysis #3 (While Approved)',
      });
    await waitForWorkflowCompletion();

    const transfersWhileApproved = store
      .getDataset()
      .transferProposals.filter(
        (tp) => tp.destinationFacilityId === recipientFacilityId && tp.medicineId === medicineId
      );
    expect(transfersWhileApproved).toHaveLength(1);
    expect(transfersWhileApproved[0].status).toBe('Approved');

    // Approver executes simulated transfer atomically
    const completeRes = await request(app)
      .post(`/api/proposals/transfer/${proposalId}/complete`)
      .set('Authorization', `Bearer ${approverToken}`)
      .set('X-Human-Approval-Confirmed', 'true');
    expect(completeRes.status).toBe(200);
    expect(completeRes.body.proposal.status).toBe('Completed');

    // Duplicate completion MUST fail (400 idempotency guard)
    const dupComplete = await request(app)
      .post(`/api/proposals/transfer/${proposalId}/complete`)
      .set('Authorization', `Bearer ${approverToken}`)
      .set('X-Human-Approval-Confirmed', 'true');
    expect(dupComplete.status).toBe(400);

    // Run 4: repeated analysis AFTER completion -> 0 duplicate transfers, inventory unchanged
    await request(app)
      .post('/api/agents/run')
      .set('Authorization', `Bearer ${analystToken}`)
      .send({
        scopeFacilityId: recipientFacilityId,
        scopeMedicineId: medicineId,
        triggerType: 'Crisis Prevention Mode Analysis #4 (Post-Completion)',
      });
    await waitForWorkflowCompletion();

    const transfersAfterCompletion = store
      .getDataset()
      .transferProposals.filter(
        (tp) => tp.destinationFacilityId === recipientFacilityId && tp.medicineId === medicineId
      );
    expect(transfersAfterCompletion).toHaveLength(1);
    expect(transfersAfterCompletion[0].status).toBe('Completed');

    // CRITICAL: Before-and-after graph MUST stay separated even after transfer completion!
    const afterComplete = await request(app).get('/api/crisis-scenario');
    expect(afterComplete.body.recipientBaselineForecast.currentUsableInventory).toBe(20);
    expect(afterComplete.body.recipientCurrentForecast.currentUsableInventory).toBe(45);
    expect(afterComplete.body.donorBaselineForecast.currentUsableInventory).toBe(150);
    expect(afterComplete.body.donorForecast.currentUsableInventory).toBe(125);

    // Day-by-day trajectory separation check: Day 5 baseline is 0 (5u unmet) vs intervention is 20 (0u unmet)
    const baseDay5 = afterComplete.body.recipientBaselineForecast.dailyProjections[4];
    const ivDay5 = afterComplete.body.recipientCurrentForecast.dailyProjections[4];
    expect(baseDay5.day).toBe(5);
    expect(baseDay5.projectedInventory).toBe(0);
    expect(baseDay5.unmetDemand).toBe(5);
    expect(ivDay5.day).toBe(5);
    expect(ivDay5.projectedInventory).toBe(20);
    expect(ivDay5.unmetDemand).toBe(0);

    // Day 9 distinction check: intervention ends at 0 inventory with 0 unmet patient demand
    const ivDay9 = afterComplete.body.recipientCurrentForecast.dailyProjections[8];
    expect(ivDay9.day).toBe(9);
    expect(ivDay9.projectedInventory).toBe(0);
    expect(ivDay9.unmetDemand).toBe(0);

    // Consistent metrics post-completion
    expect(afterComplete.body.metrics.baselineUnmetDemandDays14).toBe(5);
    expect(afterComplete.body.metrics.interventionUnmetDemandDays14).toBe(0);
    expect(afterComplete.body.metrics.baselineZeroEndingInventoryDays14).toBe(6);
    expect(afterComplete.body.metrics.interventionZeroEndingInventoryDays14).toBe(1);
    expect(afterComplete.body.metrics.baselineShortage14d).toBe(25);
    expect(afterComplete.body.metrics.interventionShortage14d).toBe(0);

    // Confirm audit log recorded the full sequence including reset, approval, and completion
    const auditActions = store.getDataset().auditLog.map((a) => a.action);
    expect(auditActions).toContain('CRISIS_SCENARIO_RESET');
    expect(auditActions).toContain('TRANSFER_APPROVED_STOCK_RESERVED');
    expect(auditActions).toContain('TRANSFER_COMPLETED_ATOMIC');
    expect(donorFacilityId).toBe('FAC-09');
  });
});

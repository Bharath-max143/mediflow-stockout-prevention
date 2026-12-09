import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../server/app.ts';
import {
  chatWithDecisionAssistant,
  listAvailableGeminiModels,
  requestStopWorkflow,
  resetWorkflowStateForTests,
  runAutonomousWorkflow,
  setGeminiClientFactoryForTests,
  testGeminiConnection,
  type MinimalGenAIClient,
} from '../server/geminiAgents.ts';
import { authService } from '../server/security/auth.ts';
import { resetAllRateLimiters } from '../server/security/rateLimiter.ts';
import {
  createSessionStoreRegistry,
  type SessionScopedStoreLike,
} from '../server/storage/sessionRegistry.ts';
import { clearAllDemoSessions, store } from '../server/store.ts';

describe('Backend Coverage, Lifecycle Governance, AI Resilience & Concurrency', () => {
  const app = createApp();
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mediflow-resilience-'));
  const origEnv = { ...process.env };
  const setupSecret = 'ResilienceBootstrapSecret!2026';

  let adminToken = '';
  let analystToken = '';

  beforeAll(async () => {
    process.env.ADMIN_SETUP_SECRET = setupSecret;
    process.env.MEDIFLOW_SESSION_SECRET = 'ResilienceSessionSecretKey2026!!';
    authService.clearForTests();
    resetAllRateLimiters();

    const boot = await request(app)
      .post('/api/auth/bootstrap-admin')
      .set('X-Forwarded-For', '10.90.0.1')
      .send({
        username: 'resilience_admin',
        displayName: 'Dr. Kavita Rao',
        password: 'AdminPassword!2026',
        setupSecret,
      });
    expect(boot.status).toBe(201);
    adminToken = boot.body.token;

    const createAnalyst = await request(app)
      .post('/api/auth/users')
      .set('Authorization', `Bearer ${adminToken}`)
      .set('X-Forwarded-For', '10.90.0.1')
      .send({
        username: 'resilience_analyst',
        displayName: 'Suresh Analyst',
        password: 'AnalystPassword!2026',
        role: 'analyst',
      });
    expect(createAnalyst.status).toBe(201);

    const loginAnalyst = await request(app)
      .post('/api/auth/login')
      .set('X-Forwarded-For', '10.90.0.2')
      .send({
        username: 'resilience_analyst',
        password: 'AnalystPassword!2026',
      });
    expect(loginAnalyst.status).toBe(200);
    analystToken = loginAnalyst.body.token;
  });

  beforeEach(() => {
    setGeminiClientFactoryForTests(null);
    resetWorkflowStateForTests();
    clearAllDemoSessions();
    resetAllRateLimiters();
    store.resetDemoData('Test Harness');
  });

  afterAll(() => {
    setGeminiClientFactoryForTests(null);
    resetWorkflowStateForTests();
    clearAllDemoSessions();
    process.env = { ...origEnv };
    authService.clearForTests();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  describe('Transfer & Procurement Proposal Governance Lifecycles', () => {
    it('supports modify, reject, cancel (releasing reserved stock), and enforces invalid state transition guards', async () => {
      const ds = store.getDataset();
      const firstProposal = ds.transferProposals.find((p) => p.status === 'Proposed');
      expect(firstProposal).toBeDefined();
      const proposalId = firstProposal!.id;
      const originalQty = firstProposal!.quantity;

      // 1. Modify with malformed negative quantity -> 400
      const badMod = await request(app)
        .post(`/api/proposals/transfer/${proposalId}/modify`)
        .set('Authorization', `Bearer ${adminToken}`)
        .set('X-Human-Approval-Confirmed', 'true')
        .send({ quantity: -10 });
      expect(badMod.status).toBe(400);

      // 2. Modify with excessive quantity exceeding donor safety reserve -> 400
      const unsafeMod = await request(app)
        .post(`/api/proposals/transfer/${proposalId}/modify`)
        .set('Authorization', `Bearer ${adminToken}`)
        .set('X-Human-Approval-Confirmed', 'true')
        .send({ quantity: 99999 });
      expect(unsafeMod.status).toBe(400);

      // 3. Valid quantity modification
      const adjustedQty = Math.max(5, Math.floor(originalQty / 2));
      const goodMod = await request(app)
        .post(`/api/proposals/transfer/${proposalId}/modify`)
        .set('Authorization', `Bearer ${adminToken}`)
        .set('X-Human-Approval-Confirmed', 'true')
        .send({ quantity: adjustedQty });
      expect(goodMod.status).toBe(200);
      expect(goodMod.body.proposal.quantity).toBe(adjustedQty);

      // 4. Invalid transition: dispatching a Proposed transfer before approval -> 400
      const prematureDispatch = await request(app)
        .post(`/api/proposals/transfer/${proposalId}/dispatch`)
        .set('Authorization', `Bearer ${adminToken}`)
        .set('X-Human-Approval-Confirmed', 'true')
        .send({});
      expect(prematureDispatch.status).toBe(400);

      // 5. Invalid transition: completing a Proposed transfer -> 400
      const prematureComplete = await request(app)
        .post(`/api/proposals/transfer/${proposalId}/complete`)
        .set('Authorization', `Bearer ${adminToken}`)
        .set('X-Human-Approval-Confirmed', 'true')
        .send({});
      expect(prematureComplete.status).toBe(400);

      // 6. Approve -> verify donor reservation -> Cancel -> verify reservation released to 0
      const donorBatchId = firstProposal!.batchId;
      const beforeReserved =
        store.getDataset().batches.find((b) => b.id === donorBatchId)?.reservedQuantity ?? 0;

      const approved = await request(app)
        .post(`/api/proposals/transfer/${proposalId}/approve`)
        .set('Authorization', `Bearer ${adminToken}`)
        .set('X-Human-Approval-Confirmed', 'true')
        .send({});
      expect(approved.status).toBe(200);
      expect(approved.body.proposal.status).toBe('Approved');

      const duringReserved =
        store.getDataset().batches.find((b) => b.id === donorBatchId)?.reservedQuantity ?? 0;
      expect(duringReserved).toBe(beforeReserved + adjustedQty);

      // Invalid cancel payload (overly long reason) -> 400
      const badCancel = await request(app)
        .post(`/api/proposals/transfer/${proposalId}/cancel`)
        .set('Authorization', `Bearer ${adminToken}`)
        .set('X-Human-Approval-Confirmed', 'true')
        .send({ reason: 'x'.repeat(600) });
      expect(badCancel.status).toBe(400);

      // Valid cancel releases reserved stock
      const cancelled = await request(app)
        .post(`/api/proposals/transfer/${proposalId}/cancel`)
        .set('Authorization', `Bearer ${adminToken}`)
        .set('X-Human-Approval-Confirmed', 'true')
        .send({ reason: 'Route re-evaluated by district pharmacist' });
      expect(cancelled.status).toBe(200);
      expect(cancelled.body.proposal.status).toBe('Cancelled');

      const afterCancelReserved =
        store.getDataset().batches.find((b) => b.id === donorBatchId)?.reservedQuantity ?? 0;
      expect(afterCancelReserved).toBe(beforeReserved);

      // 7. Reject another Proposed transfer + verify invalid reason rejection
      const secondProposal = store.getDataset().transferProposals.find((p) => p.status === 'Proposed');
      expect(secondProposal).toBeDefined();

      const badReject = await request(app)
        .post(`/api/proposals/transfer/${secondProposal!.id}/reject`)
        .set('Authorization', `Bearer ${adminToken}`)
        .set('X-Human-Approval-Confirmed', 'true')
        .send({ reason: 'r'.repeat(600) });
      expect(badReject.status).toBe(400);

      const rejected = await request(app)
        .post(`/api/proposals/transfer/${secondProposal!.id}/reject`)
        .set('Authorization', `Bearer ${adminToken}`)
        .set('X-Human-Approval-Confirmed', 'true')
        .send({ reason: 'Alternative supplier shipment confirmed' });
      expect(rejected.status).toBe(200);
      expect(rejected.body.proposal.status).toBe('Rejected');

      // Modifying a Rejected transfer must fail
      const modRejected = await request(app)
        .post(`/api/proposals/transfer/${secondProposal!.id}/modify`)
        .set('Authorization', `Bearer ${adminToken}`)
        .set('X-Human-Approval-Confirmed', 'true')
        .send({ quantity: 10 });
      expect(modRejected.status).toBe(400);

      // 8. Procurement rejection & duplicate rejection rejection
      const proc = store.getDataset().procurementProposals.find((p) => p.status === 'Proposed');
      expect(proc).toBeDefined();

      const procRejected = await request(app)
        .post(`/api/proposals/procurement/${proc!.id}/reject`)
        .set('Authorization', `Bearer ${adminToken}`)
        .set('X-Human-Approval-Confirmed', 'true')
        .send({});
      expect(procRejected.status).toBe(200);
      expect(procRejected.body.proposal.status).toBe('Rejected');

      const procDoubleReject = await request(app)
        .post(`/api/proposals/procurement/${proc!.id}/reject`)
        .set('Authorization', `Bearer ${adminToken}`)
        .set('X-Human-Approval-Confirmed', 'true')
        .send({});
      expect(procDoubleReject.status).toBe(400);
    });

    it('maintains transactional consistency when concurrent approvals target the same transfer proposal', async () => {
      const proposal = store.getDataset().transferProposals.find((p) => p.status === 'Proposed');
      expect(proposal).toBeDefined();

      const results = await Promise.all([
        request(app)
          .post(`/api/proposals/transfer/${proposal!.id}/approve`)
          .set('Authorization', `Bearer ${adminToken}`)
          .set('X-Human-Approval-Confirmed', 'true')
          .send({}),
        request(app)
          .post(`/api/proposals/transfer/${proposal!.id}/approve`)
          .set('Authorization', `Bearer ${adminToken}`)
          .set('X-Human-Approval-Confirmed', 'true')
          .send({}),
        request(app)
          .post(`/api/proposals/transfer/${proposal!.id}/approve`)
          .set('Authorization', `Bearer ${adminToken}`)
          .set('X-Human-Approval-Confirmed', 'true')
          .send({}),
      ]);

      const successes = results.filter((r) => r.status === 200);
      const conflicts = results.filter((r) => r.status === 400);
      expect(successes.length).toBe(1);
      expect(conflicts.length).toBe(2);

      // Verify zero negative quantities or double-reserved stock
      for (const b of store.getDataset().batches) {
        expect(b.quantity).toBeGreaterThanOrEqual(0);
        expect(b.reservedQuantity).toBeGreaterThanOrEqual(0);
        expect(b.reservedQuantity).toBeLessThanOrEqual(b.quantity);
      }
    });
  });

  describe('Inventory, CSV Codec, Auth Management & Admin Reset Routes', () => {
    it('filters /api/inventory/batches, enforces batch reservation floors, validates PO delays, and supports admin dataset reset', async () => {
      const filtered = await request(app).get('/api/inventory/batches?facilityId=FAC-08&medicineId=MED-01');
      expect(filtered.status).toBe(200);
      expect(filtered.body.batches.length).toBeGreaterThan(0);
      expect(
        filtered.body.batches.every(
          (b: { facilityId: string; medicineId: string }) =>
            b.facilityId === 'FAC-08' && b.medicineId === 'MED-01'
        )
      ).toBe(true);

      // Reserve stock via an approved transfer, then try lowering batch quantity below reservedQuantity
      const proposal = store.getDataset().transferProposals.find((p) => p.status === 'Proposed');
      expect(proposal).toBeDefined();
      await request(app)
        .post(`/api/proposals/transfer/${proposal!.id}/approve`)
        .set('Authorization', `Bearer ${adminToken}`)
        .set('X-Human-Approval-Confirmed', 'true')
        .send({});

      const donorBatch = store.getDataset().batches.find((b) => b.id === proposal!.batchId);
      expect(donorBatch).toBeDefined();
      expect(donorBatch!.reservedQuantity).toBeGreaterThan(0);

      const belowReserved = await request(app)
        .patch(`/api/inventory/batches/${donorBatch!.id}`)
        .set('Authorization', `Bearer ${adminToken}`)
        .set('X-Human-Approval-Confirmed', 'true')
        .send({ quantity: Math.max(0, donorBatch!.reservedQuantity - 1) });
      expect(belowReserved.status).toBe(400);

      // Invalid PO delay values & unknown PO ID
      const badDelay = await request(app)
        .post('/api/purchase-orders/PO-UNKNOWN/delay')
        .set('Authorization', `Bearer ${adminToken}`)
        .set('X-Human-Approval-Confirmed', 'true')
        .send({ delayDays: 999 });
      expect(badDelay.status).toBe(400);

      const missingPo = await request(app)
        .post('/api/purchase-orders/PO-UNKNOWN/delay')
        .set('Authorization', `Bearer ${adminToken}`)
        .set('X-Human-Approval-Confirmed', 'true')
        .send({ delayDays: 3 });
      expect(missingPo.status).toBe(400);

      // Analyst cannot reset primary dataset (403); admin can (200)
      const analystReset = await request(app)
        .post('/api/data/reset')
        .set('Authorization', `Bearer ${analystToken}`)
        .set('X-Human-Approval-Confirmed', 'true')
        .send({});
      expect(analystReset.status).toBe(403);

      const adminReset = await request(app)
        .post('/api/data/reset')
        .set('Authorization', `Bearer ${adminToken}`)
        .set('X-Human-Approval-Confirmed', 'true')
        .send({});
      expect(adminReset.status).toBe(200);
      expect(adminReset.body.ok).toBe(true);
    });

    it('imports valid CSV batches, updates existing batches while preserving reservations, and rejects malformed rows', async () => {
      const existingBatch = store.getDataset().batches[0];
      const validCsv = [
        'facility_id,medicine_id,batch_number,quantity,manufacturing_date,expiry_date',
        `${existingBatch.facilityId},${existingBatch.medicineId},"${existingBatch.batchNumber}",${existingBatch.quantity + 25},2025-10-01,2026-12-31`,
        'FAC-08,MED-01,"=BATCH-NEW-01",45,2026-01-10,2026-11-30',
      ].join('\n');

      const imported = await request(app)
        .post('/api/data/import-csv')
        .set('Authorization', `Bearer ${adminToken}`)
        .set('X-Human-Approval-Confirmed', 'true')
        .send({ csv: validCsv });
      expect(imported.status).toBe(200);
      expect(imported.body.ok).toBe(true);
      expect(imported.body.updatedCount).toBe(1);
      expect(imported.body.importedCount).toBe(1);

      // Verify formula-injection sanitization on CSV export
      const exported = await request(app)
        .get('/api/data/export-csv')
        .set('Authorization', `Bearer ${adminToken}`);
      expect(exported.status).toBe(200);
      expect(exported.text).not.toContain('"=BATCH-NEW-01"');

      // Malformed CSV missing columns & invalid rows -> 400
      const malformedHeader = await request(app)
        .post('/api/data/import-csv')
        .set('Authorization', `Bearer ${adminToken}`)
        .set('X-Human-Approval-Confirmed', 'true')
        .send({ csv: 'facility_id,medicine_id\nFAC-08,MED-01' });
      expect(malformedHeader.status).toBe(400);

      const invalidRows = await request(app)
        .post('/api/data/import-csv')
        .set('Authorization', `Bearer ${adminToken}`)
        .set('X-Human-Approval-Confirmed', 'true')
        .send({
          csv: [
            'facility_id,medicine_id,batch_number,quantity,manufacturing_date,expiry_date',
            'FAC-999,MED-01,B1,10,2026-01-01,2026-12-01',
            'FAC-08,MED-999,B2,10,2026-01-01,2026-12-01',
            'FAC-08,MED-01,B3,-5,2026-01-01,2026-12-01',
            'FAC-08,MED-01,B4,10,not-a-date,also-bad',
          ].join('\n'),
        });
      expect(invalidRows.status).toBe(400);
      expect(invalidRows.body.errors.length).toBeGreaterThanOrEqual(4);
    });

    it('handles /api/auth/me, /api/auth/users RBAC, duplicate user conflicts, and non-demo logout revocation', async () => {
      const me = await request(app).get('/api/auth/me').set('Authorization', `Bearer ${adminToken}`);
      expect(me.status).toBe(200);
      expect(me.body.session.username).toBe('resilience_admin');

      const usersAdmin = await request(app)
        .get('/api/auth/users')
        .set('Authorization', `Bearer ${adminToken}`);
      expect(usersAdmin.status).toBe(200);
      expect(usersAdmin.body.users.length).toBeGreaterThanOrEqual(2);

      const usersAnalyst = await request(app)
        .get('/api/auth/users')
        .set('Authorization', `Bearer ${analystToken}`);
      expect(usersAnalyst.status).toBe(403);

      // Duplicate username -> 409
      const dupUser = await request(app)
        .post('/api/auth/users')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          username: 'resilience_analyst',
          displayName: 'Duplicate Analyst',
          password: 'ValidPassword!2026',
          role: 'analyst',
        });
      expect(dupUser.status).toBe(409);

      // Create disposable operator, sign in, sign out, and confirm token is revoked
      const created = await request(app)
        .post('/api/auth/users')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          username: 'temp_approver',
          displayName: 'Temp Approver',
          password: 'TempPassword!2026',
          role: 'approver',
        });
      expect(created.status).toBe(201);

      const login = await request(app)
        .post('/api/auth/login')
        .set('X-Forwarded-For', '10.90.0.5')
        .send({ username: 'temp_approver', password: 'TempPassword!2026' });
      expect(login.status).toBe(200);

      const logout = await request(app)
        .post('/api/auth/logout')
        .set('Authorization', `Bearer ${login.body.token}`);
      expect(logout.status).toBe(200);

      const afterLogout = await request(app)
        .get('/api/auth/me')
        .set('Authorization', `Bearer ${login.body.token}`);
      expect(afterLogout.status).toBe(401);
    });
  });

  describe('Gemini Model Discovery, Capability Probes, Assistant Failover & Workflow Control', () => {
    it('discovers and filters live Gemini models and handles list errors cleanly via /api/ai/models', async () => {
      // Case 1: no API key / null client
      setGeminiClientFactoryForTests(() => null);
      const noKey = await request(app)
        .get('/api/ai/models')
        .set('Authorization', `Bearer ${adminToken}`);
      expect(noKey.status).toBe(200);
      expect(noKey.body.apiKeyConfigured).toBe(false);
      expect(noKey.body.models).toEqual([]);

      // Case 2: mock client without list()
      setGeminiClientFactoryForTests(() => ({
        models: { generateContent: vi.fn() },
      }));
      const noList = await listAvailableGeminiModels();
      expect(noList.apiKeyConfigured).toBe(true);
      expect(noList.errorMessage).toContain('not supported');

      // Case 3: mock client with list() filtering out legacy/embedding/non-generateContent models
      const mockModels = [
        { name: 'models/gemini-2.5-flash', displayName: 'Gemini 2.5 Flash', supportedActions: ['generateContent'] },
        { name: 'models/gemini-1.5-pro', displayName: 'Legacy 1.5', supportedActions: ['generateContent'] },
        { name: 'models/gemini-embedding-001', displayName: 'Embedding', supportedActions: ['embedContent'] },
        { name: 'models/gemini-2.5-pro-tts', displayName: 'TTS', supportedActions: ['generateContent'] },
        { name: 'models/gemini-3-flash-preview', displayName: 'Gemini 3 Flash', supportedActions: ['generateContent'] },
      ];
      setGeminiClientFactoryForTests(() => ({
        models: {
          generateContent: vi.fn(),
          list: async () => ({
            async *[Symbol.asyncIterator]() {
              for (const m of mockModels) yield m;
            },
          }),
        },
      }));
      const discovered = await request(app)
        .get('/api/ai/models')
        .set('Authorization', `Bearer ${adminToken}`);
      expect(discovered.status).toBe(200);
      expect(discovered.body.models.map((m: { id: string }) => m.id)).toEqual([
        'gemini-2.5-flash',
        'gemini-3-flash-preview',
      ]);

      // Case 4: list() throws error -> graceful errorMessage
      setGeminiClientFactoryForTests(() => ({
        models: {
          generateContent: vi.fn(),
          list: async () => {
            throw new Error('HTTP 503 list endpoint temporarily unavailable');
          },
        },
      }));
      const failedList = await listAvailableGeminiModels();
      expect(failedList.models).toEqual([]);
      expect(failedList.errorMessage).toContain('503');
    });

    it('validates structured output and function-calling failure modes in testGeminiConnection and failover recovery', async () => {
      // 1. Structured output bad payload fails primary (non-failover -> stops immediately)
      setGeminiClientFactoryForTests(() => ({
        models: {
          generateContent: vi.fn().mockResolvedValue({ text: '{"status":"bad","engine":"x"}' }),
        },
      }));
      const badStruct = await testGeminiConnection();
      expect(badStruct.connected).toBe(false);
      expect(badStruct.errorMessage).toContain('unexpected schema');

      // 2. Model does not invoke mediflow_smoke_probe
      let callIndex = 0;
      setGeminiClientFactoryForTests(() => ({
        models: {
          generateContent: vi.fn().mockImplementation(async () => {
            callIndex += 1;
            if (callIndex === 1) return { text: '{"status":"ok","engine":"mediflow"}' };
            return { text: 'No tool called', functionCalls: [] };
          }),
        },
      }));
      const noTool = await testGeminiConnection();
      expect(noTool.connected).toBe(false);
      expect(noTool.errorMessage).toContain('did not invoke declared function');

      // 3. Model returns empty confirmation after functionResponse
      let r2Index = 0;
      setGeminiClientFactoryForTests(() => ({
        models: {
          generateContent: vi.fn().mockImplementation(async () => {
            r2Index += 1;
            if (r2Index === 1) return { text: '{"status":"ok","engine":"mediflow"}' };
            if (r2Index === 2) {
              return {
                functionCalls: [{ id: 'fc-1', name: 'mediflow_smoke_probe', args: { facilityId: 'FAC-08' } }],
              };
            }
            return { text: '   ' };
          }),
        },
      }));
      const emptyR2 = await testGeminiConnection();
      expect(emptyR2.connected).toBe(false);
      expect(emptyR2.errorMessage).toContain('empty confirmation');

      // 4. Primary returns 404 model not found -> failover succeeds on secondary model
      const callsByModel = new Map<string, number>();
      setGeminiClientFactoryForTests(() => ({
        models: {
          generateContent: vi.fn().mockImplementation(async ({ model }: { model: string }) => {
            const count = (callsByModel.get(model) ?? 0) + 1;
            callsByModel.set(model, count);
            if (callsByModel.size === 1) {
              throw new Error('404 NOT_FOUND: model unavailable');
            }
            if (count === 1) return { text: '{"status":"ok","engine":"mediflow"}' };
            if (count === 2) {
              return {
                functionCalls: [{ id: 'fc-2', name: 'mediflow_smoke_probe', args: { facilityId: 'FAC-08' } }],
              };
            }
            return { text: 'Confirmed FAC-08 simulated batch count.' };
          }),
        },
      }));
      const failoverOk = await testGeminiConnection();
      expect(failoverOk.connected).toBe(true);
      expect(failoverOk.mode).toBe('gemini');
      expect(failoverOk.structuredOutputVerified).toBe(true);
      expect(failoverOk.functionCallingVerified).toBe(true);
      expect(failoverOk.errorMessage).toContain('Fallback model');
    });

    it('exercises multi-round Gemini assistant tool calls, model failover, tool-round exhaustion, and all 5 deterministic fallback branches', async () => {
      // 1. Primary fails with 404 -> secondary runs tool round + final synthesis with history truncation/dedup
      const seenModels: string[] = [];
      let secondaryRound = 0;
      setGeminiClientFactoryForTests(() => ({
        models: {
          generateContent: vi.fn().mockImplementation(async ({ model }: { model: string }) => {
            if (!seenModels.includes(model)) seenModels.push(model);
            if (seenModels.length === 1) {
              throw new Error('404 NOT_FOUND: model not available');
            }
            secondaryRound += 1;
            if (secondaryRound === 1) {
              return {
                functionCalls: [{ id: 'call-1', name: 'predict_stockout', args: { limit: 3 } }],
                candidates: [
                  {
                    content: {
                      role: 'model',
                      parts: [{ functionCall: { id: 'call-1', name: 'predict_stockout', args: { limit: 3 } } }],
                    },
                  },
                ],
              };
            }
            return { text: 'Shamshabad Rural Clinic (Sim) faces a simulated insulin stockout in 4 days.' };
          }),
        },
      }));

      const geminiReply = await chatWithDecisionAssistant('Which facilities face stockouts?', [
        { role: 'user', content: 'Earlier question' },
        { role: 'assistant', content: 'A'.repeat(2500) },
        { role: 'user', content: 'Which facilities face stockouts?' },
      ]);
      expect(geminiReply.mode).toBe('gemini');
      expect(geminiReply.toolsUsed.length).toBe(1);
      expect(geminiReply.toolsUsed[0].toolName).toBe('predict_stockout');
      expect(geminiReply.errorNotice).toContain('answered via fallback model');

      // 2. Exceeding MAX_ASSISTANT_TOOL_ROUNDS triggers deterministic fallback
      setGeminiClientFactoryForTests(() => ({
        models: {
          generateContent: vi.fn().mockResolvedValue({
            functionCalls: [{ id: 'loop', name: 'get_network_overview', args: {} }],
            candidates: [
              {
                content: {
                  role: 'model',
                  parts: [{ functionCall: { id: 'loop', name: 'get_network_overview', args: {} } }],
                },
              },
            ],
          }),
        },
      }));
      const loopFallback = await chatWithDecisionAssistant('Give me a network stockout summary');
      expect(loopFallback.mode).toBe('algorithm_fallback');
      expect(loopFallback.errorNotice).toContain('exceeded');

      // 3. All 5 deterministic fallback query intents (no API key)
      setGeminiClientFactoryForTests(() => null);
      const demandSpike = await chatWithDecisionAssistant('What if demand increases by 35%?');
      expect(demandSpike.mode).toBe('algorithm_fallback');
      expect(demandSpike.toolsUsed.some((t) => t.toolName === 'simulate_demand_spike')).toBe(true);

      const expiryRisk = await chatWithDecisionAssistant('Which batches are expiring and causing wastage?');
      expect(expiryRisk.toolsUsed.some((t) => t.toolName === 'estimate_expiry_wastage')).toBe(true);

      const procurementPlan = await chatWithDecisionAssistant('What should we purchase or procure next?');
      expect(procurementPlan.toolsUsed.some((t) => t.toolName === 'calculate_procurement_quantity')).toBe(true);

      const redistributionPlan = await chatWithDecisionAssistant('Which surplus donor can redistribute stock?');
      expect(redistributionPlan.toolsUsed.some((t) => t.toolName === 'optimize_redistribution')).toBe(true);

      const overviewFallback = await chatWithDecisionAssistant('Summarize current network risks');
      expect(overviewFallback.toolsUsed.some((t) => t.toolName === 'predict_stockout')).toBe(true);
    });

    it('executes Supervisor inspection tool loop, invalid-JSON plan recovery, Decision Intelligence synthesis, and mid-run stop', async () => {
      // Mock Gemini client:
      // Call 1 (Supervisor inspection): emits tool call `get_network_overview`
      // Call 2 (Supervisor inspection round 2): returns text summary
      // Call 3 (Supervisor structured plan): returns malformed JSON -> gracefully reverts to deterministic plan
      // Call 4 (Decision Intelligence): returns valid structured executive summary
      let callNo = 0;
      const mockClient: MinimalGenAIClient = {
        models: {
          generateContent: vi.fn().mockImplementation(async () => {
            callNo += 1;
            if (callNo === 1) {
              return {
                functionCalls: [{ id: 'sup-1', name: 'get_network_overview', args: {} }],
                candidates: [
                  {
                    content: {
                      role: 'model',
                      parts: [{ functionCall: { id: 'sup-1', name: 'get_network_overview', args: {} } }],
                    },
                  },
                ],
              };
            }
            if (callNo === 2) {
              return { text: 'Network overview inspected; proceeding to structured execution plan.' };
            }
            if (callNo === 3) {
              return { text: '{not-valid-json' };
            }
            return {
              text: JSON.stringify({
                executiveSummary: 'Simulated Gemini executive synthesis verified across all 7 agents.',
                evidenceHighlights: ['FAC-08 Insulin Glargine Day-4 risk covered by FAC-04 surplus'],
              }),
            };
          }),
        },
      };

      setGeminiClientFactoryForTests(() => mockClient);
      const run = await runAutonomousWorkflow({
        scopeFacilityId: 'FAC-08',
        scopeMedicineId: 'MED-01',
        triggerType: 'Resilience Test Workflow',
      });
      expect(run.status).toBe('completed');
      expect(run.mode).toBe('gemini');
      expect(run.executiveSummary).toContain('Simulated Gemini executive synthesis');
      expect(run.events.some((e) => e.toolName === 'get_network_overview')).toBe(true);
      expect(run.events.some((e) => e.message.includes('reverted to deterministic execution plan'))).toBe(true);

      // Stop when idle returns stopped=false
      const stopIdle = await request(app)
        .post('/api/agents/stop')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({});
      expect(stopIdle.status).toBe(200);
      expect(stopIdle.body.stopped).toBe(false);

      // Slow Gemini call so we can test alreadyRunning=true and /api/agents/stop mid-run
      const releaseRef: { fn: (() => void) | null } = { fn: null };
      let slowCallCount = 0;
      setGeminiClientFactoryForTests(() => ({
        models: {
          generateContent: vi.fn().mockImplementation(() => {
            slowCallCount += 1;
            if (slowCallCount === 1) {
              return new Promise((resolve) => {
                releaseRef.fn = () => resolve({ text: 'Done after wait' });
              });
            }
            return Promise.resolve({ text: '{}' });
          }),
        },
      }));

      const runPromise = runAutonomousWorkflow({ triggerType: 'Abort Test' });
      // Give the workflow a tick to enter the slow Gemini call
      await new Promise((r) => setTimeout(r, 25));

      const dupStart = await request(app)
        .post('/api/agents/run')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({});
      expect(dupStart.status).toBe(200);
      expect(dupStart.body.alreadyRunning).toBe(true);

      const stopRes = await request(app)
        .post('/api/agents/stop')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({});
      expect(stopRes.status).toBe(200);
      expect(stopRes.body.stopped).toBe(true);

      // Unblock the pending promise so runAutonomousWorkflow exits cleanly
      releaseRef.fn?.();
      const stoppedRun = await runPromise;
      expect(stoppedRun.status).toBe('stopped');
      expect(requestStopWorkflow()).toBe(false);
    });

    it('handles missing API key probe, auth failure paths, escaped CSV quotes, and Decision Intelligence failover', async () => {
      // 1. testGeminiConnection when GEMINI_API_KEY is absent -> honest algorithm_fallback
      setGeminiClientFactoryForTests(() => null);
      const noKeyStatus = await testGeminiConnection();
      expect(noKeyStatus.connected).toBe(false);
      expect(noKeyStatus.mode).toBe('algorithm_fallback');
      expect(noKeyStatus.errorMessage).toContain('GEMINI_API_KEY');

      // 2. Invalid login credentials -> 401; duplicate bootstrap -> 409; invalid agents/run payload -> 400
      const badLogin = await request(app)
        .post('/api/auth/login')
        .set('X-Forwarded-For', '10.90.0.12')
        .send({ username: 'resilience_admin', password: 'WrongPassword!999' });
      expect(badLogin.status).toBe(401);

      const dupBoot = await request(app)
        .post('/api/auth/bootstrap-admin')
        .set('X-Forwarded-For', '10.90.0.12')
        .send({
          username: 'another_admin',
          displayName: 'Another Admin',
          password: 'AnotherPassword!2026',
          setupSecret,
        });
      expect(dupBoot.status).toBe(409);

      const badAgentPayload = await request(app)
        .post('/api/agents/run')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ objective: 'x'.repeat(2000) });
      expect(badAgentPayload.status).toBe(400);

      // 3. RFC-4180 escaped double-quotes inside CSV batch number
      const quotedCsv = [
        'facility_id,medicine_id,batch_number,quantity,manufacturing_date,expiry_date',
        'FAC-08,MED-01,"BATCH-""QUOTED""-01",30,2026-01-15,2026-12-15',
      ].join('\n');
      const quotedImport = await request(app)
        .post('/api/data/import-csv')
        .set('Authorization', `Bearer ${adminToken}`)
        .set('X-Human-Approval-Confirmed', 'true')
        .send({ csv: quotedCsv });
      expect(quotedImport.status).toBe(200);
      expect(quotedImport.body.importedCount).toBe(1);

      // 4. Decision Intelligence failover: Supervisor succeeds on primary, Decision Intelligence fails 404 on primary -> succeeds on fallback
      let phaseCalls = 0;
      setGeminiClientFactoryForTests(() => ({
        models: {
          generateContent: vi.fn().mockImplementation(async () => {
            phaseCalls += 1;
            if (phaseCalls === 1) return { text: 'Inspected network state.' };
            if (phaseCalls === 2) {
              return {
                text: JSON.stringify({
                  planRationale: 'Run targeted redistribution + procurement.',
                  selectedAgents: [
                    'demand_forecasting',
                    'expiry_intelligence',
                    'redistribution',
                    'safety_validation',
                    'procurement',
                    'decision_intelligence',
                  ],
                  priorityFacilityIds: ['FAC-08'],
                  priorityMedicineIds: ['MED-01'],
                  runProcurementAfterRedistribution: true,
                  skipReasons: [],
                }),
              };
            }
            if (phaseCalls === 3) {
              throw new Error('404 NOT_FOUND: primary model unavailable during synthesis');
            }
            return {
              text: JSON.stringify({
                executiveSummary: 'Failover Decision Intelligence synthesis completed cleanly.',
                evidenceHighlights: ['Recovered executive brief via fallback model'],
              }),
            };
          }),
        },
      }));
      const failoverRun = await runAutonomousWorkflow({
        scopeFacilityId: 'FAC-08',
        scopeMedicineId: 'MED-01',
        triggerType: 'Decision Failover Verification',
      });
      expect(failoverRun.status).toBe('completed');
      expect(failoverRun.mode).toBe('gemini');
      expect(failoverRun.executiveSummary).toContain('Failover Decision Intelligence');
    });
  });

  describe('Session Store Registry LRU Eviction, Idle TTL Pruning & Handler Forwarding', () => {
    it('enforces maxConcurrentDemoSessions LRU eviction, TTL expiration, disposal, and auto-analysis forwarding', () => {
      const createdSandboxes: Array<{ id: number; cleared: number; handler: ((r: string[]) => void) | null }> = [];
      let nextId = 1;

      const makeMockStore = (): SessionScopedStoreLike & { id: number; trigger: (r: string[]) => void } => {
        const rec = { id: nextId++, cleared: 0, handler: null as ((r: string[]) => void) | null };
        createdSandboxes.push(rec);
        return {
          id: rec.id,
          clearAutoAnalysisTimers() {
            rec.cleared += 1;
          },
          registerAutoAnalysisHandler(cb) {
            rec.handler = cb;
          },
          trigger(reasons: string[]) {
            rec.handler?.(reasons);
          },
        };
      };

      const primary = makeMockStore();
      const registry = createSessionStoreRegistry(primary, makeMockStore, {
        maxConcurrentDemoSessions: 2,
        demoSessionIdleTtlMs: 60_000,
      });

      const handledSessions: string[] = [];
      registry.store.registerAutoAnalysisHandler(() => {
        handledSessions.push(registry.getActiveSessionKey());
        return true;
      });

      expect(registry.getActiveSessionKey()).toBe('primary');

      // Create 2 demo sandboxes -> reaches capacity 2
      const s1 = registry.runWithDemoSession('demo-1', () => {
        expect(registry.getActiveSessionKey()).toBe('demo-1');
        const active = registry.getActiveStore();
        active.trigger(['low-stock']);
        return active.id;
      });
      const s2 = registry.runWithDemoSession('demo-2', () => registry.getActiveStore().id);
      expect(s1).not.toBe(s2);
      expect(registry.getActiveDemoSessionCount()).toBe(2);
      expect(handledSessions).toContain('demo-1');

      // Registering a new handler on primary propagates into existing demo sandboxes
      const propagated: string[] = [];
      registry.store.registerAutoAnalysisHandler(() => {
        propagated.push(registry.getActiveSessionKey());
        return true;
      });
      registry.runWithDemoSession('demo-2', () => registry.getActiveStore().trigger(['recheck']));
      expect(propagated).toContain('demo-2');

      // Adding a 3rd session evicts LRU session (demo-1)
      registry.runWithDemoSession('demo-3', () => registry.getActiveStore().id);
      expect(registry.getActiveDemoSessionCount()).toBe(2);
      expect(registry.disposeDemoSession('demo-1')).toBe(false);
      expect(registry.disposeDemoSession('demo-2')).toBe(true);
      expect(registry.getActiveDemoSessionCount()).toBe(1);

      registry.clearAllDemoSessions();
      expect(registry.getActiveDemoSessionCount()).toBe(0);

      // Verify TTL expiration pruning
      const expiringRegistry = createSessionStoreRegistry(primary, makeMockStore, {
        maxConcurrentDemoSessions: 5,
        demoSessionIdleTtlMs: -1,
      });
      expiringRegistry.getOrCreateDemoStore('expired-session');
      expect(expiringRegistry.getActiveDemoSessionCount()).toBe(0);
    });
  });
});

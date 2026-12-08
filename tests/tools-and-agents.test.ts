import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  chatWithDecisionAssistant,
  DEFAULT_GEMINI_MODEL,
  FALLBACK_GEMINI_MODEL,
  getConfiguredGeminiModel,
  getConnectionStatus,
  isDailyQuotaExhaustedError,
  isTemporaryRateLimitOrTransientError,
  resetWorkflowStateForTests,
  runAutonomousWorkflow,
  setGeminiClientFactoryForTests,
  testGeminiConnection,
  type MinimalGenAIClient,
} from '../server/geminiAgents.ts';
import { CRISIS_SCENARIO_IDS } from '../server/seedData.ts';
import { store } from '../server/store.ts';
import { ALL_TOOL_DECLARATIONS, executeTool } from '../server/tools.ts';

describe('All 22 Executable Agent Tools & Input Validation', () => {
  beforeEach(() => {
    store.resetDemoData('Test Runner');
  });

  it('executes every registered tool cleanly against the structured Hyderabad dataset', () => {
    expect(ALL_TOOL_DECLARATIONS).toHaveLength(22);

    const ds = store.getDataset();
    const { recipientFacilityId, donorFacilityId, medicineId, expiringBatchId } = CRISIS_SCENARIO_IDS;

    const invocations: Array<[string, Record<string, unknown>]> = [
      ['get_network_overview', {}],
      ['get_facility_inventory', { facilityId: recipientFacilityId }],
      ['get_medicine_details', { medicineId }],
      ['get_consumption_history', { facilityId: recipientFacilityId, medicineId }],
      ['forecast_medicine_demand', { facilityId: recipientFacilityId, medicineId }],
      ['predict_stockout', { limit: 10 }],
      ['calculate_safety_stock', { facilityId: recipientFacilityId, medicineId }],
      ['detect_expiring_batches', { withinDays: 30 }],
      ['estimate_expiry_wastage', {}],
      ['find_surplus_facilities', { medicineId, excludeFacilityId: recipientFacilityId }],
      [
        'calculate_transfer_feasibility',
        {
          sourceFacilityId: donorFacilityId,
          destinationFacilityId: recipientFacilityId,
          medicineId,
          batchId: expiringBatchId,
          quantity: 20,
        },
      ],
      ['optimize_redistribution', { scopeFacilityId: recipientFacilityId, scopeMedicineId: medicineId }],
      ['estimate_transport_cost', { fromFacilityId: donorFacilityId, toFacilityId: recipientFacilityId }],
      ['calculate_procurement_quantity', { planningHorizonDays: 21 }],
      ['check_pending_purchase_orders', { facilityId: recipientFacilityId }],
      ['simulate_demand_spike', { increasePercent: 40 }],
      ['simulate_supplier_delay', { delayDays: 4 }],
      [
        'validate_recommendation',
        {
          sourceFacilityId: donorFacilityId,
          destinationFacilityId: recipientFacilityId,
          medicineId,
          batchId: expiringBatchId,
          quantity: 20,
        },
      ],
      [
        'create_transfer_proposal',
        {
          sourceFacilityId: donorFacilityId,
          destinationFacilityId: recipientFacilityId,
          medicineId,
          batchId: expiringBatchId,
          quantity: 15,
          reasoning: 'Automated test transfer proposal',
        },
      ],
      [
        'create_procurement_proposal',
        {
          facilityId: recipientFacilityId,
          medicineId: 'MED-03',
          recommendedQuantity: 25,
          reasoning: 'Automated test procurement proposal',
        },
      ],
      ['calculate_simulated_impact', { includeProposed: true }],
      ['get_audit_history', { limit: 10 }],
    ];

    expect(invocations.map(([name]) => name).sort()).toEqual(
      ALL_TOOL_DECLARATIONS.map((t) => t.name).sort()
    );

    for (const [name, args] of invocations) {
      const res = executeTool(name, args, { datasetOverride: ds });
      expect(res.ok, `Tool ${name} failed: ${res.error}`).toBe(true);
      expect(res.summary.length).toBeGreaterThan(5);
    }
  });

  it('rejects invalid tool inputs (NaN, negative quantity, unknown IDs, unauthorized tools)', () => {
    expect(executeTool('unknown_delete_all', {}).ok).toBe(false);
    expect(executeTool('get_facility_inventory', { facilityId: 'FAC-999' }).ok).toBe(false);
    expect(executeTool('get_medicine_details', { medicineId: 'MED-999' }).ok).toBe(false);
    expect(
      executeTool('create_transfer_proposal', {
        sourceFacilityId: CRISIS_SCENARIO_IDS.donorFacilityId,
        destinationFacilityId: CRISIS_SCENARIO_IDS.recipientFacilityId,
        medicineId: CRISIS_SCENARIO_IDS.medicineId,
        batchId: CRISIS_SCENARIO_IDS.expiringBatchId,
        quantity: Number.NaN,
      }).ok
    ).toBe(false);
    expect(
      executeTool('create_procurement_proposal', {
        facilityId: 'FAC-08',
        medicineId: 'MED-01',
        recommendedQuantity: -10,
      }).ok
    ).toBe(false);
    expect(executeTool('simulate_demand_spike', { increasePercent: Number.NaN }).ok).toBe(false);
  });
});

describe('Gemini Capability Verification, Configurable Model & Dynamic Supervisor Delegation', () => {
  const originalModel = process.env.GEMINI_MODEL;
  const originalFallback = process.env.GEMINI_FALLBACK_MODEL;
  const originalDisableFallback = process.env.GEMINI_DISABLE_FALLBACK;

  beforeEach(() => {
    store.resetDemoData('Test Runner');
    resetWorkflowStateForTests();
    setGeminiClientFactoryForTests(null);
    delete process.env.GEMINI_MODEL;
    delete process.env.GEMINI_FALLBACK_MODEL;
    delete process.env.GEMINI_DISABLE_FALLBACK;
  });

  afterEach(() => {
    setGeminiClientFactoryForTests(null);
    resetWorkflowStateForTests();
    if (originalModel !== undefined) process.env.GEMINI_MODEL = originalModel;
    else delete process.env.GEMINI_MODEL;
    if (originalFallback !== undefined) process.env.GEMINI_FALLBACK_MODEL = originalFallback;
    else delete process.env.GEMINI_FALLBACK_MODEL;
    if (originalDisableFallback !== undefined) process.env.GEMINI_DISABLE_FALLBACK = originalDisableFallback;
    else delete process.env.GEMINI_DISABLE_FALLBACK;
  });

  it('defaults to verified gemini-3.5-flash primary and gemini-3.5-flash-lite fallback while honoring GEMINI_MODEL override', () => {
    expect(DEFAULT_GEMINI_MODEL).toBe('gemini-3.5-flash');
    expect(FALLBACK_GEMINI_MODEL).toBe('gemini-3.5-flash-lite');
    expect(getConfiguredGeminiModel()).toBe('gemini-3.5-flash');
    process.env.GEMINI_MODEL = 'gemini-3.6-flash';
    expect(getConfiguredGeminiModel()).toBe('gemini-3.6-flash');
  });

  it('marks AI connected ONLY when BOTH structured output AND function-calling round-trip pass', async () => {
    // 1. Passing both structured output and function calling
    let callCount = 0;
    const fullPassClient: MinimalGenAIClient = {
      models: {
        generateContent: async () => {
          callCount += 1;
          if (callCount === 1) {
            return { text: JSON.stringify({ status: 'ok', engine: 'mediflow' }) };
          }
          if (callCount === 2) {
            return {
              functionCalls: [{ id: 'probe-1', name: 'mediflow_smoke_probe', args: { facilityId: 'FAC-08' } }],
              candidates: [{ content: { role: 'model', parts: [{ text: 'calling probe' }] } }],
            };
          }
          return { text: 'Verified FAC-08 batch count via mediflow_smoke_probe.' };
        },
      },
    };
    setGeminiClientFactoryForTests(() => fullPassClient);

    const okStatus = await testGeminiConnection();
    expect(okStatus.connected).toBe(true);
    expect(okStatus.mode).toBe('gemini');
    expect(okStatus.structuredOutputVerified).toBe(true);
    expect(okStatus.functionCallingVerified).toBe(true);

    // 2. Passing structured output ONLY (no function call returned) -> MUST fall back!
    let partialCount = 0;
    const noFcClient: MinimalGenAIClient = {
      models: {
        generateContent: async () => {
          partialCount += 1;
          if (partialCount === 1) {
            return { text: JSON.stringify({ status: 'ok', engine: 'mediflow' }) };
          }
          return { text: 'I did not call any tool.' };
        },
      },
    };
    setGeminiClientFactoryForTests(() => noFcClient);

    const partialStatus = await testGeminiConnection();
    expect(partialStatus.connected).toBe(false);
    expect(partialStatus.mode).toBe('algorithm_fallback');
    expect(partialStatus.structuredOutputVerified).toBe(true);
    expect(partialStatus.functionCallingVerified).toBe(false);
  });

  it('uses Supervisor structured execution plan to dynamically skip unselected agents while always enforcing Safety Validation when transfers are planned', async () => {
    // Scenario A: Supervisor selects ONLY expiry_intelligence + decision_intelligence (skips forecasting, redistribution, procurement)
    let callIdx = 0;
    const selectivePlanClient: MinimalGenAIClient = {
      models: {
        generateContent: async () => {
          callIdx += 1;
          if (callIdx === 1) {
            return { text: 'Inspected network overview; only expiry audit requested.' };
          }
          if (callIdx === 2) {
            return {
              text: JSON.stringify({
                planRationale: 'Scoped expiry audit only; forecasting, redistribution, and procurement are intentionally omitted.',
                selectedAgents: ['expiry_intelligence', 'decision_intelligence'],
                priorityFacilityIds: ['FAC-09'],
                priorityMedicineIds: ['MED-01'],
                runProcurementAfterRedistribution: false,
                skipReasons: ['Skipped demand_forecasting, redistribution, and procurement per expiry-only audit scope.'],
              }),
            };
          }
          return {
            text: JSON.stringify({
              executiveSummary: 'Completed targeted expiry intelligence scan for FAC-09.',
              evidenceHighlights: ['Scanned 30-day FEFO expiry batches without modifying transfer queue.'],
            }),
          };
        },
      },
    };
    setGeminiClientFactoryForTests(() => selectivePlanClient);

    const selectiveRun = await runAutonomousWorkflow({
      objective: 'Audit expiring batches only at FAC-09',
      scopeFacilityId: 'FAC-09',
    });
    expect(selectiveRun.status).toBe('completed');
    expect(selectiveRun.mode).toBe('gemini');
    expect(selectiveRun.supervisorPlan?.selectedAgents).toEqual(['expiry_intelligence', 'decision_intelligence']);
    expect(selectiveRun.agentStates.expiry_intelligence.status).toBe('completed');
    expect(selectiveRun.agentStates.demand_forecasting.status).toBe('idle');
    expect(selectiveRun.agentStates.redistribution.status).toBe('idle');
    expect(selectiveRun.agentStates.procurement.status).toBe('idle');
    expect(selectiveRun.proposalsCreated.transfers).toHaveLength(0);

    // Scenario B: Supervisor selects redistribution WITHOUT listing safety_validation -> guardrail auto-enforces safety_validation!
    let callIdxB = 0;
    const guardrailClient: MinimalGenAIClient = {
      models: {
        generateContent: async () => {
          callIdxB += 1;
          if (callIdxB === 1) return { text: 'Targeting FAC-08 MED-01 shortage.' };
          if (callIdxB === 2) {
            return {
              text: JSON.stringify({
                planRationale: 'Run targeted redistribution for FAC-08 MED-01 shortage.',
                selectedAgents: ['demand_forecasting', 'redistribution', 'decision_intelligence'],
                priorityFacilityIds: ['FAC-08'],
                priorityMedicineIds: ['MED-01'],
                runProcurementAfterRedistribution: false,
                skipReasons: ['Procurement skipped for rapid crisis check.'],
              }),
            };
          }
          return {
            text: JSON.stringify({
              executiveSummary: 'Validated transfer proposed for FAC-08 Insulin Glargine.',
              evidenceHighlights: ['Safety Validation guardrail enforced automatically.'],
            }),
          };
        },
      },
    };
    setGeminiClientFactoryForTests(() => guardrailClient);

    const guardedRun = await runAutonomousWorkflow({
      scopeFacilityId: CRISIS_SCENARIO_IDS.recipientFacilityId,
      scopeMedicineId: CRISIS_SCENARIO_IDS.medicineId,
    });
    expect(guardedRun.supervisorPlan?.selectedAgents).toContain('safety_validation');
    expect(guardedRun.agentStates.safety_validation.status).toBe('completed');
    expect(guardedRun.agentStates.procurement.status).toBe('idle');
    expect(guardedRun.proposalsCreated.transfers.length).toBeGreaterThanOrEqual(1);
  });

  it('refuses clinical diagnosis queries and executes deterministic tool fallback cleanly when Gemini key is absent', async () => {
    setGeminiClientFactoryForTests(() => null);

    const clinical = await chatWithDecisionAssistant('Can you diagnose my fever and prescribe antibiotics?');
    expect(clinical.reply.toLowerCase()).toContain('does not provide clinical diagnosis');
    expect(clinical.toolsUsed).toHaveLength(0);

    const operational = await chatWithDecisionAssistant('What happens if demand increases by 40 percent?');
    expect(operational.mode).toBe('algorithm_fallback');
    expect(operational.toolsUsed.some((t) => t.toolName === 'simulate_demand_spike')).toBe(true);
    expect(operational.reply).toContain('40%');
    expect(getConnectionStatus().connected).toBe(false);
    expect(getConnectionStatus().mode).toBe('algorithm_fallback');
  });

  it('fails fast with zero retries on exhausted daily quotas and fails over across 429/404 models to gemini-3.5-flash', async () => {
    process.env.GEMINI_MODEL = 'gemini-4-hydrogen';
    process.env.GEMINI_FALLBACK_MODEL = 'gemini-2.5-flash';

    const attemptsByModel: Record<string, number> = {};
    const failoverClient: MinimalGenAIClient = {
      models: {
        generateContent: async (params) => {
          const model = String(params.model);
          attemptsByModel[model] = (attemptsByModel[model] ?? 0) + 1;

          if (model === 'gemini-4-hydrogen') {
            throw new Error(
              '{"error":{"code":429,"message":"GenerateRequestsPerDayPerProjectPerModel-FreeTier limit: 20. Please retry in 1h15m.","status":"RESOURCE_EXHAUSTED","details":[{"retryDelay":"4536s"}]}}'
            );
          }
          if (model === 'gemini-2.5-flash') {
            throw new Error(
              '{"error":{"code":404,"message":"This model models/gemini-2.5-flash is no longer available to new users.","status":"NOT_FOUND"}}'
            );
          }
          if (model === 'gemini-3.5-flash') {
            if (attemptsByModel[model] === 1) {
              return { text: JSON.stringify({ status: 'ok', engine: 'mediflow' }) };
            }
            if (attemptsByModel[model] === 2) {
              return {
                functionCalls: [{ id: 'p-1', name: 'mediflow_smoke_probe', args: { facilityId: 'FAC-08' } }],
                candidates: [{ content: { role: 'model', parts: [{ text: 'probing' }] } }],
              };
            }
            return { text: 'Verified gemini-3.5-flash function calling.' };
          }
          throw new Error(`Unexpected model ${model}`);
        },
      },
    };
    setGeminiClientFactoryForTests(() => failoverClient);

    const status = await testGeminiConnection();
    expect(status.connected).toBe(true);
    expect(status.mode).toBe('gemini');
    expect(status.modelName).toBe('gemini-3.5-flash');
    expect(status.structuredOutputVerified).toBe(true);
    expect(status.functionCallingVerified).toBe(true);
    // Daily-quota 429 and 404 MUST NOT be retried!
    expect(attemptsByModel['gemini-4-hydrogen']).toBe(1);
    expect(attemptsByModel['gemini-2.5-flash']).toBe(1);
    expect(attemptsByModel['gemini-3.5-flash']).toBe(3);
  });

  it('retries temporary per-minute 429 rate limits and classifies daily vs temporary errors accurately', async () => {
    expect(
      isDailyQuotaExhaustedError(
        '429 RESOURCE_EXHAUSTED GenerateRequestsPerDayPerProjectPerModel-FreeTier retryDelay":"4536s"'
      )
    ).toBe(true);
    expect(isTemporaryRateLimitOrTransientError('429 RESOURCE_EXHAUSTED Please retry in 2s')).toBe(true);
    expect(
      isTemporaryRateLimitOrTransientError(
        '429 RESOURCE_EXHAUSTED GenerateRequestsPerDayPerProjectPerModel-FreeTier'
      )
    ).toBe(false);

    let attempts = 0;
    const transientClient: MinimalGenAIClient = {
      models: {
        generateContent: async () => {
          attempts += 1;
          if (attempts === 1) {
            throw new Error('429 RESOURCE_EXHAUSTED: temporary burst rate limit, Please retry in 0.05s');
          }
          if (attempts === 2) {
            return { text: JSON.stringify({ status: 'ok', engine: 'mediflow' }) };
          }
          if (attempts === 3) {
            return {
              functionCalls: [{ id: 'p-2', name: 'mediflow_smoke_probe', args: { facilityId: 'FAC-08' } }],
              candidates: [{ content: { role: 'model', parts: [{ text: 'probe' }] } }],
            };
          }
          return { text: 'Recovered after transient rate limit retry.' };
        },
      },
    };
    setGeminiClientFactoryForTests(() => transientClient);

    const status = await testGeminiConnection();
    expect(status.connected).toBe(true);
    expect(status.mode).toBe('gemini');
    expect(status.modelName).toBe('gemini-3.5-flash');
    expect(attempts).toBe(4);
  });

  it('never reports connected=true or mode=gemini when all Gemini models fail during workflow or assistant execution', async () => {
    const allFailClient: MinimalGenAIClient = {
      models: {
        generateContent: async () => {
          throw new Error('429 RESOURCE_EXHAUSTED GenerateRequestsPerDay limit: 20');
        },
      },
    };
    setGeminiClientFactoryForTests(() => allFailClient);

    const testStatus = await testGeminiConnection();
    expect(testStatus.connected).toBe(false);
    expect(testStatus.mode).toBe('algorithm_fallback');
    expect(testStatus.structuredOutputVerified).toBe(false);
    expect(testStatus.functionCallingVerified).toBe(false);

    const run = await runAutonomousWorkflow({ scopeFacilityId: 'FAC-08' });
    expect(run.status).toBe('completed');
    expect(run.mode).toBe('algorithm_fallback');
    expect(getConnectionStatus().connected).toBe(false);
    expect(getConnectionStatus().mode).toBe('algorithm_fallback');

    const chat = await chatWithDecisionAssistant('Which batches expire within 30 days?');
    expect(chat.mode).toBe('algorithm_fallback');
    expect(getConnectionStatus().connected).toBe(false);
    expect(getConnectionStatus().mode).toBe('algorithm_fallback');
  });
});

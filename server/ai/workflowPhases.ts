import { Type, type Content, type FunctionDeclaration } from '@google/genai';
import { z } from 'zod';
import { getErrorMessage } from '../../src/shared/errors.ts';
import type {
  AgentExecutionEvent,
  AgentId,
  AgentNodeState,
  AgentWorkflowRun,
  NetworkDataset,
  ProcurementProposal,
  SupervisorExecutionPlan,
  TransferProposal,
} from '../../src/shared/types.ts';
import {
  analyzeExpiryBatches,
  calculateImpactMetrics,
  calculateProcurementPlan,
  forecastAllPairs,
  optimizeRedistributionPlan,
  validateTransferProposal,
} from '../engines.ts';
import { SupervisorExecutionPlanSchema } from '../security/schemas.ts';
import { store } from '../store.ts';
import { ALL_TOOL_DECLARATIONS, executeTool, type ToolExecutionResult } from '../tools.ts';
import {
  callGeminiWithRetry,
  connectionState,
  getThinkingConfig,
  isModelFailoverError,
  markModelCooldown,
  setActiveVerifiedModel,
  summarizeModelFailureReason,
  type MinimalGenAIClient,
} from './geminiClient.ts';

export interface RunWorkflowOptions {
  objective?: string;
  triggerType?: string;
  scopeFacilityId?: string;
  scopeMedicineId?: string;
  crisisDemoMode?: boolean;
}

export interface WorkflowRuntimeContext {
  run: AgentWorkflowRun;
  options: RunWorkflowOptions;
  objective: string;
  candidateModels: string[];
  primaryModel: string;
  activeModel: string;
  ai: MinimalGenAIClient | null;
  geminiAvailable: boolean;
  checkAbort: () => void;
}

const MAX_SUPERVISOR_TOOL_ROUNDS = 4;
const EXPIRY_LOOKAHEAD_DAYS = 30;
const REPLAN_QUANTITY_FACTOR = 0.6;
const MIN_REPLAN_QUANTITY = 5;
const MAX_SAVED_PROCUREMENTS = 12;

const SUPERVISOR_INSPECTION_TOOLS = new Set<string>([
  'get_facility_inventory',
  'get_medicine_details',
  'predict_stockout',
  'detect_expiring_batches',
  'find_surplus_facilities',
  'check_pending_purchase_orders',
]);

const DecisionBriefResponseSchema = z.object({
  executiveSummary: z.string().optional(),
  evidenceHighlights: z.array(z.string()).optional(),
  rejectedAlternativesSummary: z.array(z.string()).optional(),
});

function toRecord(value: unknown): Record<string, unknown> {
  if (typeof value === 'object' && value !== null && !Array.isArray(value)) {
    return Object.fromEntries(Object.entries(value));
  }
  return {};
}

export function createInitialAgentStates(): Record<AgentId, AgentNodeState> {
  const base = (): AgentNodeState => ({
    status: 'idle',
    lastAction: 'Standby',
    toolCallsCount: 0,
    durationMs: 0,
  });
  return {
    supervisor: base(),
    demand_forecasting: base(),
    expiry_intelligence: base(),
    redistribution: base(),
    procurement: base(),
    safety_validation: base(),
    decision_intelligence: base(),
  };
}

export function recordEvent(
  run: AgentWorkflowRun,
  ev: Omit<AgentExecutionEvent, 'id' | 'timestamp'>
): void {
  const full: AgentExecutionEvent = {
    id: `EVT-${run.events.length + 1}-${Date.now().toString(36)}`,
    timestamp: new Date().toISOString(),
    ...ev,
  };
  run.events.push(full);

  const node = run.agentStates[ev.agentId];
  if (node) {
    node.lastAction = ev.message;
    node.durationMs += ev.durationMs;
    if (ev.toolName) node.toolCallsCount += 1;
    if (ev.status === 'running' || ev.status === 'replanning') node.status = 'active';
    else if (ev.status === 'failed') node.status = 'failed';
    else node.status = 'completed';
  }
}

export function buildWorkflowObjective(options: RunWorkflowOptions): string {
  if (options.objective) return options.objective;
  if (options.scopeFacilityId && options.scopeMedicineId) {
    return `Predict stockout risk, evaluate expiry surplus, and generate validated intervention plan for ${options.scopeFacilityId} / ${options.scopeMedicineId}.`;
  }
  if (options.scopeFacilityId) {
    return `Audit facility ${options.scopeFacilityId} inventory, predict shortages, and recommend safe redistribution or procurement.`;
  }
  if (options.scopeMedicineId) {
    return `Analyze network-wide availability and expiry risk for medicine ${options.scopeMedicineId}.`;
  }
  return 'Observe entire simulated Hyderabad district medicine network, prevent predicted stockouts, rescue expiring batches, and produce validated proposals for human approval.';
}

export function buildDeterministicSupervisorPlan(options: RunWorkflowOptions): SupervisorExecutionPlan {
  const ds = store.getDataset();
  const objLower = (options.objective ?? '').toLowerCase();
  const forecasts = forecastAllPairs(ds).filter((f) => {
    if (options.scopeFacilityId && f.facilityId !== options.scopeFacilityId) return false;
    if (options.scopeMedicineId && f.medicineId !== options.scopeMedicineId) return false;
    return f.shortage14d > 0 || f.riskLevel === 'Critical' || f.riskLevel === 'High';
  });
  const expiring = analyzeExpiryBatches(ds, {
    facilityId: options.scopeFacilityId,
    medicineId: options.scopeMedicineId,
    maxDays: EXPIRY_LOOKAHEAD_DAYS,
  });

  const selectedAgents: SupervisorExecutionPlan['selectedAgents'] = [];
  const skipReasons: string[] = [];

  const expiryAuditOnly =
    objLower.includes('expiry only') ||
    objLower.includes('expiry-only') ||
    objLower.includes('audit expiry only');

  if (!expiryAuditOnly) {
    selectedAgents.push('demand_forecasting');
  } else {
    skipReasons.push('Skipped Demand Forecasting: Supervisor objective explicitly scoped to expiry audit only.');
  }

  if (expiring.length > 0 || objLower.includes('expir') || forecasts.length > 0) {
    selectedAgents.push('expiry_intelligence');
  } else {
    skipReasons.push('Skipped Expiry Intelligence: No batches expiring within 30 days in scope.');
  }

  if (!expiryAuditOnly && forecasts.length > 0) {
    selectedAgents.push('redistribution', 'safety_validation', 'procurement');
  } else if (expiryAuditOnly) {
    skipReasons.push('Skipped Redistribution & Procurement: Objective requested expiry inspection without transfer planning.');
  } else {
    skipReasons.push('Skipped Redistribution & Procurement: Zero predicted 14-day shortages or High/Critical risks in scope.');
  }

  selectedAgents.push('decision_intelligence');

  return {
    planRationale: `Deterministic Supervisor Plan targeting ${forecasts.length} at-risk stockout pair(s) and ${expiring.length} expiring batch(es) in scope.`,
    selectedAgents,
    priorityFacilityIds: [...new Set(forecasts.slice(0, 5).map((f) => f.facilityId))],
    priorityMedicineIds: [...new Set(forecasts.slice(0, 6).map((f) => f.medicineId))],
    runProcurementAfterRedistribution: selectedAgents.includes('procurement'),
    skipReasons,
  };
}

function markGeminiModelActive(
  ctx: WorkflowRuntimeContext,
  modelName: string,
  startedAtMs?: number,
  errorMessage?: string | null
): void {
  ctx.activeModel = modelName;
  setActiveVerifiedModel(modelName, ctx.primaryModel);
  ctx.run.modelName = modelName;
  ctx.run.mode = 'gemini';
  connectionState.modelName = modelName;
  connectionState.connected = true;
  connectionState.mode = 'gemini';
  connectionState.lastSuccessfulRequestAt = new Date().toISOString();
  if (typeof startedAtMs === 'number') {
    connectionState.lastLatencyMs = Date.now() - startedAtMs;
  }
  if (errorMessage !== undefined) {
    connectionState.errorMessage = errorMessage;
  }
}

async function runSupervisorInspectionLoop(
  ctx: WorkflowRuntimeContext,
  ai: MinimalGenAIClient,
  candidateModel: string,
  supervisorTools: FunctionDeclaration[],
  obsOverview: ToolExecutionResult,
  supStart: number,
  failoverNotice: string | null
): Promise<string> {
  const contents: Content[] = [
    {
      role: 'user',
      parts: [
        {
          text: `Objective: ${ctx.objective}
Scope Facility: ${ctx.options.scopeFacilityId ?? 'ALL'}
Scope Medicine: ${ctx.options.scopeMedicineId ?? 'ALL'}
Current Network Snapshot: ${JSON.stringify(obsOverview.data)}

Step 1: Optionally call inspection tools to verify highest-priority shortage or expiry risks (max 3 tool calls).
Step 2: Summarize the key findings concisely so we can lock the structured delegation plan.`,
        },
      ],
    },
  ];

  let investigationNotes = '';
  let invokedTool = false;

  for (let round = 1; round <= MAX_SUPERVISOR_TOOL_ROUNDS; round++) {
    ctx.checkAbort();
    const response = await callGeminiWithRetry(
      () =>
        ai.models.generateContent({
          model: candidateModel,
          contents,
          config: {
            systemInstruction:
              'You are the Supervisor Agent of MediFlow AI (simulated Hyderabad network). Use your tools only as needed to inspect exact shortage/expiry risks. Never invent numbers. Never approve or execute transfers directly.',
            tools: [{ functionDeclarations: supervisorTools }],
            thinkingConfig: getThinkingConfig(candidateModel),
          },
        }),
      `Supervisor Inspection Round ${round} (${candidateModel})`
    );

    markGeminiModelActive(ctx, candidateModel, supStart, failoverNotice);

    const calls = response.functionCalls;
    const modelContent = response.candidates?.[0]?.content;
    if (!calls || calls.length === 0 || !modelContent) {
      investigationNotes = (response.text ?? '').trim();
      break;
    }

    invokedTool = true;
    contents.push(modelContent);
    const responseParts = [];
    for (const fc of calls) {
      ctx.checkAbort();
      const toolArgs = toRecord(fc.args);
      const toolRes = executeTool(fc.name ?? '', toolArgs, { workflowRunId: ctx.run.id });
      recordEvent(ctx.run, {
        agentId: 'supervisor',
        phase: 'Select Tools',
        status: toolRes.ok ? 'completed' : 'failed',
        toolName: fc.name ?? 'unknown',
        inputSummary: JSON.stringify(toolArgs),
        outputSummary: toolRes.summary,
        message: `Supervisor dynamically invoked ${fc.name}: ${toolRes.summary}`,
        durationMs: toolRes.durationMs,
      });
      responseParts.push({
        functionResponse: {
          id: fc.id,
          name: fc.name ?? '',
          response: toolRes.ok ? { result: toolRes.data } : { error: toolRes.error },
        },
      });
    }
    contents.push({ role: 'user', parts: responseParts });
  }

  if (invokedTool) {
    connectionState.functionCallingVerified = true;
  }
  return investigationNotes;
}

async function generateStructuredSupervisorPlan(
  ctx: WorkflowRuntimeContext,
  ai: MinimalGenAIClient,
  candidateModel: string,
  obsOverview: ToolExecutionResult,
  investigationNotes: string,
  fallbackPlan: SupervisorExecutionPlan,
  supStart: number
): Promise<SupervisorExecutionPlan> {
  const planResponse = await callGeminiWithRetry(
    () =>
      ai.models.generateContent({
        model: candidateModel,
        contents: `Produce a strict JSON execution plan that controls which MediFlow specialized agents will execute for this objective.
Objective: ${ctx.objective}
Scope Facility: ${ctx.options.scopeFacilityId ?? 'ALL'}
Scope Medicine: ${ctx.options.scopeMedicineId ?? 'ALL'}
Observed Network: ${JSON.stringify(obsOverview.data)}
Inspection Notes: ${investigationNotes || 'Observed network overview directly.'}

Rules:
- Choose only the agents required in selectedAgents from: demand_forecasting, expiry_intelligence, redistribution, procurement, safety_validation, decision_intelligence.
- Always include decision_intelligence.
- Whenever redistribution or procurement is selected, safety_validation will be enforced automatically.
- Populate priorityFacilityIds and priorityMedicineIds with exact IDs (e.g., FAC-08, MED-01) from the observed network.
- Include concise skipReasons for any agent intentionally omitted.`,
        config: {
          responseMimeType: 'application/json',
          thinkingConfig: getThinkingConfig(candidateModel),
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              planRationale: { type: Type.STRING },
              selectedAgents: { type: Type.ARRAY, items: { type: Type.STRING } },
              priorityFacilityIds: { type: Type.ARRAY, items: { type: Type.STRING } },
              priorityMedicineIds: { type: Type.ARRAY, items: { type: Type.STRING } },
              runProcurementAfterRedistribution: { type: Type.BOOLEAN },
              skipReasons: { type: Type.ARRAY, items: { type: Type.STRING } },
            },
            required: [
              'planRationale',
              'selectedAgents',
              'priorityFacilityIds',
              'priorityMedicineIds',
              'runProcurementAfterRedistribution',
              'skipReasons',
            ],
          },
        },
      }),
    `Supervisor Structured Plan Generation (${candidateModel})`
  );

  let rawPlan: unknown;
  try {
    rawPlan = JSON.parse((planResponse.text ?? '{}').trim());
  } catch {
    rawPlan = {};
  }

  const validatedPlan = SupervisorExecutionPlanSchema.safeParse(rawPlan);
  if (!validatedPlan.success) {
    recordEvent(ctx.run, {
      agentId: 'supervisor',
      targetAgentId: 'demand_forecasting',
      phase: 'Plan',
      status: 'completed',
      message: `Supervisor JSON plan did not satisfy schema; reverted to deterministic execution plan [${fallbackPlan.selectedAgents.join(', ')}].`,
      durationMs: Date.now() - supStart,
    });
    return fallbackPlan;
  }

  const plan = validatedPlan.data;
  if (!plan.selectedAgents.includes('decision_intelligence')) {
    plan.selectedAgents.push('decision_intelligence');
  }
  const producesProposals =
    plan.selectedAgents.includes('redistribution') || plan.selectedAgents.includes('procurement');
  if (producesProposals && !plan.selectedAgents.includes('safety_validation')) {
    plan.selectedAgents.push('safety_validation');
  }

  connectionState.structuredOutputVerified = true;
  recordEvent(ctx.run, {
    agentId: 'supervisor',
    targetAgentId: plan.selectedAgents[0] ?? 'decision_intelligence',
    phase: 'Plan',
    status: 'completed',
    message: `Gemini Supervisor (${candidateModel}) locked validated execution plan delegating [${plan.selectedAgents.join(', ')}] (priority facilities: ${plan.priorityFacilityIds.join(', ') || 'network-wide'}).`,
    durationMs: Date.now() - supStart,
  });
  return plan;
}

export async function runSupervisorPlanningPhase(
  ctx: WorkflowRuntimeContext
): Promise<SupervisorExecutionPlan> {
  const { run, options, ai } = ctx;
  let supervisorPlan = buildDeterministicSupervisorPlan(options);

  run.agentStates.supervisor.status = 'active';
  const obsOverview = executeTool('get_network_overview', {}, { workflowRunId: run.id });
  recordEvent(run, {
    agentId: 'supervisor',
    phase: 'Observe',
    status: 'completed',
    toolName: 'get_network_overview',
    inputSummary: '{}',
    outputSummary: obsOverview.summary,
    message: `Supervisor observed live network conditions: ${obsOverview.summary}`,
    durationMs: obsOverview.durationMs,
  });
  ctx.checkAbort();

  if (!ai || !ctx.geminiAvailable) {
    run.mode = 'algorithm_fallback';
    run.fallbackReason =
      'GEMINI_API_KEY is not configured in server secrets. Running deterministic Algorithm-Only Fallback Mode.';
    connectionState.connected = false;
    connectionState.mode = 'algorithm_fallback';
    connectionState.errorMessage = run.fallbackReason;
    recordEvent(run, {
      agentId: 'supervisor',
      targetAgentId: supervisorPlan.selectedAgents[0] ?? 'demand_forecasting',
      phase: 'Plan',
      status: 'completed',
      message: `Algorithm-Only Fallback Mode active. Supervisor delegated [${supervisorPlan.selectedAgents.join(', ')}].`,
      durationMs: 8,
    });
    return supervisorPlan;
  }

  const supStart = Date.now();
  const supervisorTools: FunctionDeclaration[] = ALL_TOOL_DECLARATIONS.filter(
    (t) => typeof t.name === 'string' && SUPERVISOR_INSPECTION_TOOLS.has(t.name)
  );

  let phase1Succeeded = false;
  let lastErrorMsg = '';
  let failoverNotice: string | null = null;

  for (let mIdx = 0; mIdx < ctx.candidateModels.length; mIdx++) {
    const candidateModel = ctx.candidateModels[mIdx];
    try {
      const notes = await runSupervisorInspectionLoop(
        ctx,
        ai,
        candidateModel,
        supervisorTools,
        obsOverview,
        supStart,
        failoverNotice
      );
      supervisorPlan = await generateStructuredSupervisorPlan(
        ctx,
        ai,
        candidateModel,
        obsOverview,
        notes,
        supervisorPlan,
        supStart
      );
      phase1Succeeded = true;
      break;
    } catch (err: unknown) {
      if (err instanceof Error && err.message === 'WORKFLOW_STOPPED_BY_USER') throw err;
      const msg = getErrorMessage(err);
      lastErrorMsg = msg;
      markModelCooldown(candidateModel, msg);
      if (mIdx + 1 < ctx.candidateModels.length && isModelFailoverError(msg)) {
        const nextModel = ctx.candidateModels[mIdx + 1];
        failoverNotice = `Model "${candidateModel}" unavailable (${summarizeModelFailureReason(msg)}); switched to fallback model "${nextModel}".`;
        recordEvent(run, {
          agentId: 'supervisor',
          phase: 'Plan',
          status: 'completed',
          message: failoverNotice,
          durationMs: Date.now() - supStart,
        });
        continue;
      }
      break;
    }
  }

  if (!phase1Succeeded) {
    ctx.geminiAvailable = false;
    run.mode = 'algorithm_fallback';
    run.modelName = ctx.primaryModel;
    run.fallbackReason = `Gemini Supervisor unavailable (${lastErrorMsg}). Continued in Algorithm-Only Fallback Mode.`;
    connectionState.connected = false;
    connectionState.mode = 'algorithm_fallback';
    connectionState.modelName = ctx.primaryModel;
    connectionState.errorMessage = run.fallbackReason;
    recordEvent(run, {
      agentId: 'supervisor',
      targetAgentId: supervisorPlan.selectedAgents[0] ?? 'demand_forecasting',
      phase: 'Plan',
      status: 'completed',
      message: `Switched to Algorithm-Only Fallback Mode (${lastErrorMsg.slice(0, 120)}). Executing validated deterministic plan [${supervisorPlan.selectedAgents.join(', ')}].`,
      durationMs: Date.now() - supStart,
    });
  }

  return supervisorPlan;
}

export function runDemandForecastingPhase(
  ctx: WorkflowRuntimeContext,
  selectedSet: Set<AgentId>
): void {
  const { run, options } = ctx;
  if (!selectedSet.has('demand_forecasting')) {
    run.agentStates.demand_forecasting.status = 'idle';
    run.agentStates.demand_forecasting.lastAction = 'Skipped per Supervisor execution plan.';
    return;
  }

  run.agentStates.demand_forecasting.status = 'active';
  const fcArgs: Record<string, unknown> = {
    ...(options.scopeFacilityId ? { facilityId: options.scopeFacilityId } : {}),
    ...(options.scopeMedicineId ? { medicineId: options.scopeMedicineId } : {}),
    limit: 15,
  };
  const stockoutRes = executeTool('predict_stockout', fcArgs, { workflowRunId: run.id });
  recordEvent(run, {
    agentId: 'demand_forecasting',
    targetAgentId: selectedSet.has('expiry_intelligence') ? 'expiry_intelligence' : 'decision_intelligence',
    phase: 'Analyze',
    status: 'completed',
    toolName: 'predict_stockout',
    inputSummary: JSON.stringify(fcArgs),
    outputSummary: stockoutRes.summary,
    message: `Demand Forecasting Agent executed backtested WMA/SES/Holt models: ${stockoutRes.summary}`,
    durationMs: stockoutRes.durationMs,
  });

  if (options.scopeFacilityId && options.scopeMedicineId) {
    const detailFc = executeTool(
      'forecast_medicine_demand',
      { facilityId: options.scopeFacilityId, medicineId: options.scopeMedicineId },
      { workflowRunId: run.id }
    );
    recordEvent(run, {
      agentId: 'demand_forecasting',
      phase: 'Analyze',
      status: 'completed',
      toolName: 'forecast_medicine_demand',
      inputSummary: JSON.stringify({
        facilityId: options.scopeFacilityId,
        medicineId: options.scopeMedicineId,
      }),
      outputSummary: detailFc.summary,
      message: detailFc.summary,
      durationMs: detailFc.durationMs,
    });
  }
}

export function runExpiryIntelligencePhase(
  ctx: WorkflowRuntimeContext,
  selectedSet: Set<AgentId>
): void {
  const { run, options } = ctx;
  if (!selectedSet.has('expiry_intelligence')) {
    run.agentStates.expiry_intelligence.status = 'idle';
    run.agentStates.expiry_intelligence.lastAction = 'Skipped per Supervisor execution plan.';
    return;
  }

  run.agentStates.expiry_intelligence.status = 'active';
  const scope = {
    ...(options.scopeFacilityId ? { facilityId: options.scopeFacilityId } : {}),
    ...(options.scopeMedicineId ? { medicineId: options.scopeMedicineId } : {}),
  };
  const expRes = executeTool(
    'detect_expiring_batches',
    { withinDays: EXPIRY_LOOKAHEAD_DAYS, ...scope },
    { workflowRunId: run.id }
  );
  const wasteRes = executeTool('estimate_expiry_wastage', scope, { workflowRunId: run.id });
  recordEvent(run, {
    agentId: 'expiry_intelligence',
    targetAgentId: selectedSet.has('redistribution') ? 'redistribution' : 'decision_intelligence',
    phase: 'Analyze',
    status: 'completed',
    toolName: 'estimate_expiry_wastage',
    inputSummary: JSON.stringify({ withinDays: EXPIRY_LOOKAHEAD_DAYS }),
    outputSummary: `${expRes.summary} ${wasteRes.summary}`,
    message: 'Expiry Intelligence Agent completed FEFO batch scan and shared usable expiring surplus.',
    durationMs: expRes.durationMs + wasteRes.durationMs,
  });
}

export function runRedistributionPhase(
  ctx: WorkflowRuntimeContext,
  ds: NetworkDataset,
  supervisorPlan: SupervisorExecutionPlan,
  selectedSet: Set<AgentId>
): TransferProposal[] {
  const { run, options } = ctx;
  if (!selectedSet.has('redistribution')) {
    run.agentStates.redistribution.status = 'idle';
    run.agentStates.redistribution.lastAction = 'Skipped per Supervisor execution plan.';
    return [];
  }

  run.agentStates.redistribution.status = 'active';
  const optStart = Date.now();
  const candidates = optimizeRedistributionPlan(ds, {
    scopeFacilityId: options.scopeFacilityId,
    scopeMedicineId: options.scopeMedicineId,
    priorityFacilityIds: supervisorPlan.priorityFacilityIds,
    priorityMedicineIds: supervisorPlan.priorityMedicineIds,
    workflowRunId: run.id,
  });

  recordEvent(run, {
    agentId: 'redistribution',
    targetAgentId: 'safety_validation',
    phase: 'Execute',
    status: 'completed',
    toolName: 'optimize_redistribution',
    inputSummary: JSON.stringify({
      scopeFacilityId: options.scopeFacilityId ?? 'ALL',
      scopeMedicineId: options.scopeMedicineId ?? 'ALL',
      priorityFacilities: supervisorPlan.priorityFacilityIds,
    }),
    outputSummary: `${candidates.length} candidate transfers (${candidates.reduce((s, p) => s + p.quantity, 0)} units)`,
    message: `Redistribution Agent produced ${candidates.length} candidate transfer proposals guided by Supervisor priorities.`,
    durationMs: Math.max(1, Date.now() - optStart),
  });
  return candidates;
}

export function runSafetyValidationPhase(
  ctx: WorkflowRuntimeContext,
  ds: NetworkDataset,
  candidateTransfers: TransferProposal[],
  selectedSet: Set<AgentId>
): { validatedTransfers: TransferProposal[]; rejectedAlternatives: string[] } {
  const { run } = ctx;
  const validatedTransfers: TransferProposal[] = [];
  const rejectedAlternatives: string[] = [];

  if (!selectedSet.has('safety_validation') && candidateTransfers.length === 0) {
    run.agentStates.safety_validation.status = 'idle';
    run.agentStates.safety_validation.lastAction = 'No transfer proposals to validate in this plan.';
    return { validatedTransfers, rejectedAlternatives };
  }

  run.agentStates.safety_validation.status = 'active';

  for (const eb of analyzeExpiryBatches(ds, { maxDays: 0 }).slice(0, 2)) {
    rejectedAlternatives.push(
      `Blocked batch ${eb.batchNumber} (${eb.medicineName} at ${eb.facilityName}): already expired (${eb.daysUntilExpiry}d) — zero tolerance safety rule.`
    );
  }
  const nonColdFacilities = ds.facilities.filter((f) => !f.coldChainCapable);
  if (nonColdFacilities.length > 0) {
    rejectedAlternatives.push(
      `Excluded ${nonColdFacilities.map((f) => f.name).join(', ')} from ColdChain_2_8C transfers (lacks 2-8°C cold-chain infrastructure).`
    );
  }

  for (const cand of candidateTransfers) {
    const check = validateTransferProposal(ds, {
      sourceFacilityId: cand.sourceFacilityId,
      destinationFacilityId: cand.destinationFacilityId,
      medicineId: cand.medicineId,
      batchId: cand.batchId,
      quantity: cand.quantity,
    });

    if (check.valid) {
      const saved = store.upsertTransferProposal({ ...cand, validation: check, workflowRunId: run.id });
      validatedTransfers.push(saved);
      run.proposalsCreated.transfers.push(saved.id);
      continue;
    }

    run.replanCount += 1;
    recordEvent(run, {
      agentId: 'safety_validation',
      targetAgentId: 'supervisor',
      phase: 'Replan',
      status: 'replanning',
      toolName: 'validate_recommendation',
      inputSummary: `${cand.sourceFacilityId}->${cand.destinationFacilityId} qty=${cand.quantity}`,
      outputSummary: `Rejected: ${check.errors.join('; ')}`,
      message: `Safety Agent rejected transfer (${check.errors[0]}). Triggered bounded replan #${run.replanCount}.`,
      durationMs: 4,
    });
    rejectedAlternatives.push(
      `Rejected ${cand.quantity} units ${cand.medicineId} from ${cand.sourceFacilityId} to ${cand.destinationFacilityId}: ${check.errors.join(' ')}`
    );

    const reducedQty = Math.floor(cand.quantity * REPLAN_QUANTITY_FACTOR);
    if (reducedQty >= MIN_REPLAN_QUANTITY) {
      const recheck = validateTransferProposal(ds, {
        sourceFacilityId: cand.sourceFacilityId,
        destinationFacilityId: cand.destinationFacilityId,
        medicineId: cand.medicineId,
        batchId: cand.batchId,
        quantity: reducedQty,
      });
      if (recheck.valid) {
        const saved = store.upsertTransferProposal({
          ...cand,
          quantity: reducedQty,
          donorAfterQty: cand.donorBeforeQty - reducedQty,
          recipientProjectedAfterTransfer: cand.recipientBeforeQty + reducedQty,
          validation: recheck,
          workflowRunId: run.id,
        });
        validatedTransfers.push(saved);
        run.proposalsCreated.transfers.push(saved.id);
      }
    }
  }

  recordEvent(run, {
    agentId: 'safety_validation',
    targetAgentId: selectedSet.has('procurement') ? 'procurement' : 'decision_intelligence',
    phase: 'Validate',
    status: 'completed',
    toolName: 'validate_recommendation',
    inputSummary: `${candidateTransfers.length} proposals checked`,
    outputSummary: `${validatedTransfers.length} passed, ${run.replanCount} replans`,
    message: `Safety & Validation Agent deterministically verified ${validatedTransfers.length}/${candidateTransfers.length} transfer proposals (0 unvalidated actions permitted).`,
    durationMs: 10,
  });

  return { validatedTransfers, rejectedAlternatives };
}

export function runProcurementPhase(
  ctx: WorkflowRuntimeContext,
  ds: NetworkDataset,
  supervisorPlan: SupervisorExecutionPlan,
  selectedSet: Set<AgentId>,
  validatedTransfers: TransferProposal[]
): ProcurementProposal[] {
  const { run, options } = ctx;
  if (!selectedSet.has('procurement') || !supervisorPlan.runProcurementAfterRedistribution) {
    run.agentStates.procurement.status = 'idle';
    run.agentStates.procurement.lastAction = 'Skipped per Supervisor execution plan.';
    return [];
  }

  run.agentStates.procurement.status = 'active';
  const poCheck = executeTool(
    'check_pending_purchase_orders',
    {
      ...(options.scopeFacilityId ? { facilityId: options.scopeFacilityId } : {}),
      ...(options.scopeMedicineId ? { medicineId: options.scopeMedicineId } : {}),
    },
    { workflowRunId: run.id }
  );
  const procCandidates = calculateProcurementPlan(ds, validatedTransfers, {
    scopeFacilityId: options.scopeFacilityId,
    scopeMedicineId: options.scopeMedicineId,
    workflowRunId: run.id,
  });
  const savedProcurements = procCandidates.slice(0, MAX_SAVED_PROCUREMENTS).map((p) => {
    const saved = store.upsertProcurementProposal(p);
    run.proposalsCreated.procurements.push(saved.id);
    return saved;
  });

  recordEvent(run, {
    agentId: 'procurement',
    targetAgentId: 'decision_intelligence',
    phase: 'Execute',
    status: 'completed',
    toolName: 'calculate_procurement_quantity',
    inputSummary: JSON.stringify({ pendingPOsChecked: poCheck.summary }),
    outputSummary: `${savedProcurements.length} procurement proposals`,
    message: `Procurement Agent accounted for pending POs & validated redistribution, generating ${savedProcurements.length} supplemental purchase proposals.`,
    durationMs: poCheck.durationMs + 12,
  });

  return savedProcurements;
}

export async function runDecisionIntelligencePhase(
  ctx: WorkflowRuntimeContext,
  ds: NetworkDataset,
  supervisorPlan: SupervisorExecutionPlan,
  validatedTransfers: TransferProposal[],
  savedProcurements: ProcurementProposal[],
  rejectedAlternatives: string[]
): Promise<{ executiveSummary: string; evidenceHighlights: string[] }> {
  const { run, options, ai } = ctx;
  run.agentStates.decision_intelligence.status = 'active';
  const impact = calculateImpactMetrics(ds, { includeProposed: true });
  const decStart = Date.now();

  let executiveSummary = '';
  let evidenceHighlights: string[] = [];

  if (ai && ctx.geminiAvailable) {
    const topForecasts = forecastAllPairs(ds)
      .filter((f) => {
        if (options.scopeFacilityId && f.facilityId !== options.scopeFacilityId) return false;
        if (options.scopeMedicineId && f.medicineId !== options.scopeMedicineId) return false;
        return f.shortage14d > 0 || f.riskLevel === 'Critical' || f.riskLevel === 'High';
      })
      .slice(0, 6)
      .map((f) => ({
        facility: f.facilityName,
        medicine: f.medicineName,
        usable: f.currentUsableInventory,
        dailyDemand: f.expectedDailyDemand,
        stockoutInDays: f.stockoutInDays,
        shortage14d: f.shortage14d,
        method: f.methodUsed,
        mape: f.backtestMape,
      }));

    const topTransfers = validatedTransfers.slice(0, 6).map((t) => ({
      id: t.id,
      from: t.sourceFacilityId,
      to: t.destinationFacilityId,
      medicine: t.medicineId,
      batch: t.batchNumber,
      expiry: t.batchExpiryDate,
      qty: t.quantity,
      donorAfter: t.donorAfterQty,
      donorSafety: t.donorSafetyStock,
      expirySaved: t.expiryRiskUnitsSaved,
      costInr: t.estimatedTransportCostInr,
    }));

    const decCandidates = [ctx.activeModel, ...ctx.candidateModels.filter((m) => m !== ctx.activeModel)];
    let decSucceeded = false;
    let decLastError = '';

    for (let dIdx = 0; dIdx < decCandidates.length; dIdx++) {
      const decModel = decCandidates[dIdx];
      try {
        const decResponse = await callGeminiWithRetry(
          () =>
            ai.models.generateContent({
              model: decModel,
              contents: `Synthesize a concise, evidence-based executive decision brief strictly from these verified tool outputs. Do not invent any numbers or facilities.

Objective: ${ctx.objective}
Supervisor Plan: ${supervisorPlan.planRationale} (Executed Agents: ${supervisorPlan.selectedAgents.join(', ')})
Top Shortage Risks: ${JSON.stringify(topForecasts)}
Validated Transfer Proposals (${validatedTransfers.length} total): ${JSON.stringify(topTransfers)}
Procurement Proposals (${savedProcurements.length} total): ${JSON.stringify(
                savedProcurements.slice(0, 5).map((p) => ({
                  id: p.id,
                  facility: p.facilityId,
                  medicine: p.medicineId,
                  qty: p.recommendedQuantity,
                  coveredByRedistribution: p.coveredByRedistribution,
                  costInr: p.estimatedCostInr,
                }))
              )}
Rejected Alternatives: ${JSON.stringify(rejectedAlternatives)}
Simulated Impact: ${JSON.stringify(impact)}`,
              config: {
                systemInstruction:
                  'You are the Decision Intelligence Agent for MediFlow AI. Produce concise, factual, audit-ready explanations of why shortages are predicted, why donors were chosen, why alternatives were rejected, and expected simulated outcomes. Never provide clinical advice.',
                responseMimeType: 'application/json',
                thinkingConfig: getThinkingConfig(decModel),
                responseSchema: {
                  type: Type.OBJECT,
                  properties: {
                    executiveSummary: { type: Type.STRING },
                    evidenceHighlights: { type: Type.ARRAY, items: { type: Type.STRING } },
                    rejectedAlternativesSummary: { type: Type.ARRAY, items: { type: Type.STRING } },
                  },
                  required: ['executiveSummary', 'evidenceHighlights'],
                },
              },
            }),
          `Decision Intelligence Synthesis (${decModel})`
        );

        const parsed = DecisionBriefResponseSchema.safeParse(
          JSON.parse((decResponse.text ?? '{}').trim())
        );
        if (parsed.success) {
          executiveSummary = parsed.data.executiveSummary ?? '';
          evidenceHighlights = parsed.data.evidenceHighlights ?? [];
          if (parsed.data.rejectedAlternativesSummary?.length) {
            rejectedAlternatives.push(...parsed.data.rejectedAlternativesSummary);
          }
        }
        markGeminiModelActive(ctx, decModel);
        decSucceeded = true;
        break;
      } catch (err: unknown) {
        if (err instanceof Error && err.message === 'WORKFLOW_STOPPED_BY_USER') throw err;
        decLastError = getErrorMessage(err);
        markModelCooldown(decModel, decLastError);
        if (dIdx + 1 < decCandidates.length && isModelFailoverError(decLastError)) {
          continue;
        }
        break;
      }
    }

    if (!decSucceeded) {
      run.mode = 'algorithm_fallback';
      run.fallbackReason = `Decision Intelligence synthesis fell back to deterministic summary (${decLastError}).`;
      connectionState.connected = false;
      connectionState.mode = 'algorithm_fallback';
      connectionState.errorMessage = run.fallbackReason;
    }
  }

  if (!executiveSummary) {
    const totalTransferUnits = validatedTransfers.reduce((s, t) => s + t.quantity, 0);
    executiveSummary = `Autonomous analysis (${supervisorPlan.selectedAgents.join(', ')}) identified ${validatedTransfers.length} safety-validated transfer proposals (${totalTransferUnits} units) and ${savedProcurements.length} supplemental procurement proposals. In simulation, approving this plan prevents ${impact.stockoutEventsPrevented} stockout events, reduces ${impact.stockoutDaysReduced} stockout days, rescues ${impact.unitsSavedFromExpiry} expiring units, and delivers an estimated net saving of ₹${impact.netSimulatedSavingsInr.toLocaleString('en-IN')} after ₹${impact.transportCostInr.toLocaleString('en-IN')} transport cost. All proposals await authorized human approval.`;
  }

  if (evidenceHighlights.length === 0) {
    evidenceHighlights = [
      ...validatedTransfers.slice(0, 3).map((t) => t.evidence[0] ?? t.reasoning),
      `Simulated availability rises from ${impact.baselineAvailabilityPct}% to ${impact.interventionAvailabilityPct}% (+${impact.availabilityGainPct} pts).`,
    ];
  }

  recordEvent(run, {
    agentId: 'decision_intelligence',
    targetAgentId: 'supervisor',
    phase: 'Recommend',
    status: 'completed',
    toolName: 'calculate_simulated_impact',
    inputSummary: '{"includeProposed":true}',
    outputSummary: `${impact.stockoutEventsPrevented} stockouts prevented, ₹${impact.netSimulatedSavingsInr} net savings`,
    message: `Decision Intelligence Agent compiled evidence-based brief and submitted ${validatedTransfers.length + savedProcurements.length} proposals for human approval.`,
    durationMs: Date.now() - decStart,
  });

  return { executiveSummary, evidenceHighlights };
}

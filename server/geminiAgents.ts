import { getErrorMessage } from '../src/shared/errors.ts';
import type { AgentWorkflowRun, GeminiConnectionStatus } from '../src/shared/types.ts';
import { getActiveSessionKey, store } from './store.ts';
import {
  DEFAULT_GEMINI_MODEL,
  FALLBACK_GEMINI_MODEL,
  VERIFIED_FALLBACK_CHAIN,
  connectionState,
  getCandidateGeminiModels,
  getConfiguredGeminiModel,
  getFallbackModelCandidate,
  getGeminiClient,
  getPrimaryConfiguredGeminiModel,
  hasActiveGeminiClient,
  isApiKeyConfigured,
  isDailyQuotaExhaustedError,
  isModelFailoverError,
  isTemporaryRateLimitOrTransientError,
  parseRetryDelayMs,
  resetGeminiConnectionState,
  setGeminiClientFactoryForTests,
  type MinimalGenAIClient,
} from './ai/geminiClient.ts';
import {
  chatWithDecisionAssistant,
  type AssistantChatMessage,
  type AssistantChatResponse,
} from './ai/assistant.ts';
import {
  listAvailableGeminiModels,
  runGeminiConnectionProbe,
  type DiscoveredGeminiModel,
} from './ai/capabilityProbe.ts';
import {
  buildWorkflowObjective,
  createInitialAgentStates,
  runDecisionIntelligencePhase,
  runDemandForecastingPhase,
  runExpiryIntelligencePhase,
  runProcurementPhase,
  runRedistributionPhase,
  runSafetyValidationPhase,
  runSupervisorPlanningPhase,
  type RunWorkflowOptions,
  type WorkflowRuntimeContext,
} from './ai/workflowPhases.ts';

export {
  DEFAULT_GEMINI_MODEL,
  FALLBACK_GEMINI_MODEL,
  VERIFIED_FALLBACK_CHAIN,
  getPrimaryConfiguredGeminiModel,
  getConfiguredGeminiModel,
  getFallbackModelCandidate,
  getCandidateGeminiModels,
  parseRetryDelayMs,
  isDailyQuotaExhaustedError,
  isTemporaryRateLimitOrTransientError,
  isModelFailoverError,
  setGeminiClientFactoryForTests,
  isApiKeyConfigured,
  chatWithDecisionAssistant,
  listAvailableGeminiModels,
  type MinimalGenAIClient,
  type AssistantChatMessage,
  type AssistantChatResponse,
  type DiscoveredGeminiModel,
  type RunWorkflowOptions,
};

interface SessionWorkflowState {
  activeRun: AgentWorkflowRun | null;
  abortRequested: boolean;
}

const MAX_WORKFLOW_HISTORY = 25;
const sessionWorkflowStates = new Map<string, SessionWorkflowState>();

function getSessionWorkflowState(sessionKey = getActiveSessionKey()): SessionWorkflowState {
  let state = sessionWorkflowStates.get(sessionKey);
  if (!state) {
    state = { activeRun: null, abortRequested: false };
    sessionWorkflowStates.set(sessionKey, state);
  }
  return state;
}

export function disposeSessionWorkflowState(sessionKey: string): void {
  const state = sessionWorkflowStates.get(sessionKey);
  if (state) {
    state.abortRequested = true;
    sessionWorkflowStates.delete(sessionKey);
  }
}

export function resetWorkflowStateForTests(): void {
  sessionWorkflowStates.clear();
  resetGeminiConnectionState();
}

export function getConnectionStatus(): GeminiConnectionStatus {
  const keyReady = hasActiveGeminiClient();
  const isLiveGemini = Boolean(keyReady && connectionState.connected && connectionState.mode === 'gemini');
  const currentActiveRun = getSessionWorkflowState().activeRun;
  return {
    ...connectionState,
    connected: isLiveGemini,
    mode: isLiveGemini ? 'gemini' : 'algorithm_fallback',
    modelName: isLiveGemini ? connectionState.modelName : getConfiguredGeminiModel(),
    apiKeyConfigured: keyReady,
    activeWorkflowStatus:
      currentActiveRun?.status ??
      (getActiveSessionKey() === 'primary' ? connectionState.activeWorkflowStatus : 'idle'),
  };
}

export function getActiveWorkflowRun(): AgentWorkflowRun | null {
  return getSessionWorkflowState().activeRun;
}

export function requestStopWorkflow(): boolean {
  const state = getSessionWorkflowState();
  if (state.activeRun && state.activeRun.status === 'running') {
    state.abortRequested = true;
    state.activeRun.status = 'stopped';
    state.activeRun.completedAt = new Date().toISOString();
    state.activeRun.totalDurationMs = Date.now() - new Date(state.activeRun.startedAt).getTime();
    if (getActiveSessionKey() === 'primary') {
      connectionState.activeWorkflowStatus = 'stopped';
    }
    return true;
  }
  return false;
}

export async function testGeminiConnection(): Promise<GeminiConnectionStatus> {
  return runGeminiConnectionProbe(getConnectionStatus);
}

export async function runAutonomousWorkflow(
  options: RunWorkflowOptions = {}
): Promise<AgentWorkflowRun> {
  const sessionKey = getActiveSessionKey();
  const workflowState = getSessionWorkflowState(sessionKey);
  if (workflowState.activeRun && workflowState.activeRun.status === 'running') {
    return workflowState.activeRun;
  }

  workflowState.abortRequested = false;
  const startedAt = new Date().toISOString();
  const startMs = Date.now();
  const runId = `WF-${Date.now().toString(36).toUpperCase()}`;
  const candidateModels = getCandidateGeminiModels();
  const primaryModel = getPrimaryConfiguredGeminiModel();
  const initialModel = candidateModels[0] ?? primaryModel;
  const objective = buildWorkflowObjective(options);

  const run: AgentWorkflowRun = {
    id: runId,
    objective,
    triggerType: options.triggerType ?? 'Manual Autonomous Analysis',
    scopeFacilityId: options.scopeFacilityId,
    scopeMedicineId: options.scopeMedicineId,
    startedAt,
    totalDurationMs: 0,
    status: 'running',
    mode: 'algorithm_fallback',
    modelName: initialModel,
    agentStates: createInitialAgentStates(),
    events: [],
    replanCount: 0,
    proposalsCreated: { transfers: [], procurements: [] },
    executiveSummary: '',
    evidenceHighlights: [],
    rejectedAlternatives: [],
  };

  workflowState.activeRun = run;
  if (sessionKey === 'primary') {
    connectionState.activeWorkflowStatus = 'running';
  }

  const ai = getGeminiClient();
  const ctx: WorkflowRuntimeContext = {
    run,
    options,
    objective,
    candidateModels,
    primaryModel,
    activeModel: initialModel,
    ai,
    geminiAvailable: Boolean(ai),
    checkAbort: () => {
      if (workflowState.abortRequested) {
        throw new Error('WORKFLOW_STOPPED_BY_USER');
      }
    },
  };

  try {
    const supervisorPlan = await runSupervisorPlanningPhase(ctx);
    run.supervisorPlan = supervisorPlan;
    const selectedSet = new Set(supervisorPlan.selectedAgents);
    ctx.checkAbort();

    runDemandForecastingPhase(ctx, selectedSet);
    ctx.checkAbort();

    runExpiryIntelligencePhase(ctx, selectedSet);
    ctx.checkAbort();

    const ds = store.getDataset();
    const candidateTransfers = runRedistributionPhase(ctx, ds, supervisorPlan, selectedSet);
    ctx.checkAbort();

    const { validatedTransfers, rejectedAlternatives } = runSafetyValidationPhase(
      ctx,
      ds,
      candidateTransfers,
      selectedSet
    );
    ctx.checkAbort();

    const savedProcurements = runProcurementPhase(
      ctx,
      ds,
      supervisorPlan,
      selectedSet,
      validatedTransfers
    );
    ctx.checkAbort();

    const { executiveSummary, evidenceHighlights } = await runDecisionIntelligencePhase(
      ctx,
      ds,
      supervisorPlan,
      validatedTransfers,
      savedProcurements,
      rejectedAlternatives
    );

    run.executiveSummary = executiveSummary;
    run.evidenceHighlights = evidenceHighlights.slice(0, 6);
    run.rejectedAlternatives = [...new Set(rejectedAlternatives)].slice(0, 6);
    run.status = 'completed';
    run.completedAt = new Date().toISOString();
    run.totalDurationMs = Date.now() - startMs;
    run.agentStates.supervisor.status = 'completed';
    if (sessionKey === 'primary') {
      connectionState.activeWorkflowStatus = 'completed';
    }

    ds.workflowRuns.unshift(run);
    if (ds.workflowRuns.length > MAX_WORKFLOW_HISTORY) {
      ds.workflowRuns = ds.workflowRuns.slice(0, MAX_WORKFLOW_HISTORY);
    }
    store.addAudit(
      run.mode === 'gemini' ? `Supervisor Agent (${ctx.activeModel})` : 'Supervisor Agent (Algorithm Fallback)',
      'AUTONOMOUS_WORKFLOW_COMPLETED',
      'workflow',
      run.id,
      `Executed [${supervisorPlan.selectedAgents.join(', ')}] -> ${validatedTransfers.length} transfer and ${savedProcurements.length} procurement proposals in ${run.totalDurationMs}ms (${run.mode}).`
    );

    return run;
  } catch (err: unknown) {
    const isStopped = err instanceof Error && err.message === 'WORKFLOW_STOPPED_BY_USER';
    run.status = isStopped ? 'stopped' : 'failed';
    run.completedAt = new Date().toISOString();
    run.totalDurationMs = Date.now() - startMs;
    run.executiveSummary = isStopped
      ? 'Autonomous workflow was stopped by the operator before completion.'
      : `Workflow encountered an error: ${getErrorMessage(err)}`;
    if (sessionKey === 'primary') {
      connectionState.activeWorkflowStatus = run.status;
    }
    store.getDataset().workflowRuns.unshift(run);
    store.persist(false);
    return run;
  } finally {
    if (run.status !== 'stopped') {
      setTimeout(() => {
        store.flushDeferredAutoTriggers();
      }, 10);
    }
  }
}

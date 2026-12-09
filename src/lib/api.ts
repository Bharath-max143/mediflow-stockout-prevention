import type {
  AgentWorkflowRun,
  AuditEntry,
  DigitalTwinParams,
  DigitalTwinResult,
  ExpiryBatchAnalysis,
  Facility,
  ForecastResult,
  GeminiConnectionStatus,
  ImpactMetrics,
  Medicine,
  OperatorRole,
  ProcurementProposal,
  PurchaseOrder,
  RiskThresholds,
  Supplier,
  TransferProposal,
  TransportRoute,
} from '../shared/types';

export interface AuthSystemStatus {
  hasAdminAccount: boolean;
  bootstrapSecretConfigured: boolean;
  envAdminPasscodeConfigured: boolean;
  userCount: number;
}

export interface OperatorSessionInfo {
  userId: string;
  username: string;
  operatorName: string;
  role: OperatorRole;
  isDemo?: boolean;
  demoSessionId?: string;
}

export interface PublicOperatorUser {
  id: string;
  username: string;
  displayName: string;
  role: OperatorRole;
  createdAt: string;
}

// Human operator session token kept strictly in JS memory (never localStorage/sessionStorage)
let inMemoryOperatorToken: string | null = null;
let inMemoryOperatorInfo: OperatorSessionInfo | null = null;
let onUnauthorizedHandler: ((reason: string) => void) | null = null;

export function registerUnauthorizedHandler(handler: ((reason: string) => void) | null): void {
  onUnauthorizedHandler = handler;
}

export function getOperatorSession(): OperatorSessionInfo | null {
  return inMemoryOperatorInfo;
}

export function clearOperatorSession(): void {
  inMemoryOperatorToken = null;
  inMemoryOperatorInfo = null;
}

function extractApiError(payload: unknown, fallback: string): string {
  if (typeof payload === 'object' && payload !== null && 'error' in payload) {
    const err = payload.error;
    if (typeof err === 'string' && err.trim()) return err;
  }
  return fallback;
}

export async function fetchAuthStatus(): Promise<AuthSystemStatus> {
  return apiFetch<AuthSystemStatus>('/api/auth/status');
}

export async function loginOperator(username: string, password: string): Promise<OperatorSessionInfo> {
  const res = await fetch('/api/auth/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username, password }),
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || 'Operator sign-in failed');
  inMemoryOperatorToken = data.token;
  inMemoryOperatorInfo = {
    userId: data.session.userId,
    username: data.session.username,
    operatorName: data.session.operatorName,
    role: data.session.role,
  };
  return inMemoryOperatorInfo;
}

export async function bootstrapAdminAccount(params: {
  username: string;
  displayName: string;
  password: string;
  setupSecret: string;
}): Promise<OperatorSessionInfo> {
  const res = await fetch('/api/auth/bootstrap-admin', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(params),
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || 'Administrator setup failed');
  inMemoryOperatorToken = data.token;
  inMemoryOperatorInfo = {
    userId: data.session.userId,
    username: data.session.username,
    operatorName: data.session.operatorName,
    role: data.session.role,
  };
  return inMemoryOperatorInfo;
}

export async function startDemoEvaluatorSession(evaluatorName?: string): Promise<OperatorSessionInfo> {
  const payload = evaluatorName && evaluatorName.trim().length >= 2 ? { evaluatorName: evaluatorName.trim() } : {};
  const res = await fetch('/api/auth/demo-session', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || 'Failed to start evaluator demo session');
  inMemoryOperatorToken = data.token;
  inMemoryOperatorInfo = {
    userId: data.session.userId,
    username: data.session.username,
    operatorName: data.session.operatorName,
    role: data.session.role,
    isDemo: Boolean(data.session.isDemo),
    demoSessionId: data.session.demoSessionId,
  };
  return inMemoryOperatorInfo;
}

export async function logoutOperator(): Promise<void> {
  const token = inMemoryOperatorToken;
  clearOperatorSession();
  if (!token) return;
  try {
    await fetch('/api/auth/logout', {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` },
    });
  } catch {
    // Session already cleared locally
  }
}

async function apiFetch<T>(
  url: string,
  options: RequestInit & { requireAuth?: boolean; requireHumanConfirm?: boolean } = {}
): Promise<T> {
  const { requireAuth, requireHumanConfirm, ...fetchOpts } = options;
  const headers = new Headers(fetchOpts.headers ?? {});
  if (!headers.has('Content-Type') && fetchOpts.body && typeof fetchOpts.body === 'string') {
    headers.set('Content-Type', 'application/json');
  }
  if (inMemoryOperatorToken) {
    headers.set('Authorization', `Bearer ${inMemoryOperatorToken}`);
  } else if (requireAuth || requireHumanConfirm) {
    throw new Error('Operator sign-in required. Please sign in from the top bar to continue.');
  }
  if (requireHumanConfirm) {
    headers.set('X-Human-Approval-Confirmed', 'true');
  }

  const res = await fetch(url, { ...fetchOpts, headers });
  const text = await res.text();
  let json: unknown;
  try {
    json = text ? JSON.parse(text) : {};
  } catch {
    json = { error: text };
  }
  if (!res.ok) {
    const errMsg = extractApiError(json, `Request failed (${res.status})`);
    if (res.status === 401 && inMemoryOperatorToken) {
      clearOperatorSession();
      onUnauthorizedHandler?.(errMsg);
    }
    throw new Error(errMsg);
  }
  return json as T;
}

export interface FacilityHealth extends Facility {
  usableUnits: number;
  surplusUnits: number;
  expiring30d: number;
  critCount: number;
  highCount: number;
  medCount: number;
  lowCount: number;
  healthStatus: 'Critical' | 'High' | 'Medium' | 'Low';
}

export interface OverviewPayload {
  referenceDate: string;
  isSimulated: true;
  kpis: {
    facilitiesMonitored: number;
    medicinesTracked: number;
    totalUsableInventory: number;
    predictedStockouts: number;
    criticalShortageAlerts: number;
    expiringBatches30d: number;
    transferableSurplusUnits: number;
    pendingRecommendations: number;
    approvedTransfers: number;
    estimatedAvoidableWastageInr: number;
    routeCount: number;
  };
  impact: ImpactMetrics;
  connection: GeminiConnectionStatus;
  pendingAutoTriggers: string[];
  facilities: FacilityHealth[];
  medicines: Medicine[];
  suppliers: Supplier[];
  routes: TransportRoute[];
  riskThresholds: RiskThresholds;
  expiryBuckets: Array<{
    bucket: string;
    batches: number;
    usableUnits: number;
    wastageUnits: number;
    valueAtRiskInr: number;
  }>;
  historyTrend: Array<{
    label: string;
    historicalConsumption: number | null;
    forecastDemand: number | null;
  }>;
  topCriticalForecasts: ForecastResult[];
  transferProposals: TransferProposal[];
  procurementProposals: ProcurementProposal[];
  purchaseOrders: PurchaseOrder[];
  auditLog: AuditEntry[];
}

export const api = {
  getUsers: () => apiFetch<{ users: PublicOperatorUser[] }>('/api/auth/users', { requireAuth: true }),
  createUser: (payload: { username: string; displayName: string; password: string; role: OperatorRole }) =>
    apiFetch<{ user: PublicOperatorUser }>('/api/auth/users', {
      method: 'POST',
      body: JSON.stringify(payload),
      requireAuth: true,
    }),
  getOverview: () => apiFetch<OverviewPayload>('/api/overview'),
  getForecasts: (params?: { facilityId?: string; medicineId?: string; includeProposed?: boolean }) => {
    const q = new URLSearchParams();
    if (params?.facilityId) q.set('facilityId', params.facilityId);
    if (params?.medicineId) q.set('medicineId', params.medicineId);
    if (params?.includeProposed) q.set('includeProposed', 'true');
    return apiFetch<{
      forecasts?: ForecastResult[];
      detail?: ForecastResult;
      history90d?: number[];
      riskThresholds?: RiskThresholds;
    }>(`/api/forecasts?${q.toString()}`);
  },
  updateThresholds: (thresholds: Partial<RiskThresholds>) =>
    apiFetch<{ ok: boolean; riskThresholds: RiskThresholds }>('/api/settings/thresholds', {
      method: 'PUT',
      body: JSON.stringify(thresholds),
      requireAuth: true,
      requireHumanConfirm: true,
    }),
  getExpiry: (params?: { maxDays?: number; facilityId?: string; medicineId?: string }) => {
    const q = new URLSearchParams();
    if (params?.maxDays !== undefined) q.set('maxDays', String(params.maxDays));
    if (params?.facilityId) q.set('facilityId', params.facilityId);
    if (params?.medicineId) q.set('medicineId', params.medicineId);
    return apiFetch<{ batches: ExpiryBatchAnalysis[]; referenceDate: string }>(`/api/expiry?${q.toString()}`);
  },
  getBatches: (params?: { facilityId?: string; medicineId?: string }) => {
    const q = new URLSearchParams();
    if (params?.facilityId) q.set('facilityId', params.facilityId);
    if (params?.medicineId) q.set('medicineId', params.medicineId);
    return apiFetch<{
      batches: Array<{
        id: string;
        facilityId: string;
        facilityName: string;
        medicineId: string;
        medicineName: string;
        strength: string;
        formulation: string;
        unit: string;
        batchNumber: string;
        quantity: number;
        reservedQuantity: number;
        manufacturingDate: string;
        expiryDate: string;
        unitCostInr: number;
      }>;
    }>(`/api/inventory/batches?${q.toString()}`);
  },
  adjustBatch: (batchId: string, quantity: number) =>
    apiFetch<{ ok: boolean }>(`/api/inventory/batches/${encodeURIComponent(batchId)}`, {
      method: 'PATCH',
      body: JSON.stringify({ quantity }),
      requireAuth: true,
      requireHumanConfirm: true,
    }),
  delayPurchaseOrder: (poId: string, delayDays: number) =>
    apiFetch<{ ok: boolean }>(`/api/purchase-orders/${encodeURIComponent(poId)}/delay`, {
      method: 'POST',
      body: JSON.stringify({ delayDays }),
      requireAuth: true,
      requireHumanConfirm: true,
    }),
  modifyTransfer: (id: string, quantity: number) =>
    apiFetch<{ ok: boolean; proposal: TransferProposal }>(`/api/proposals/transfer/${encodeURIComponent(id)}/modify`, {
      method: 'POST',
      body: JSON.stringify({ quantity }),
      requireAuth: true,
      requireHumanConfirm: true,
    }),
  approveTransfer: (id: string) =>
    apiFetch<{ ok: boolean; proposal: TransferProposal }>(`/api/proposals/transfer/${encodeURIComponent(id)}/approve`, {
      method: 'POST',
      body: JSON.stringify({}),
      requireAuth: true,
      requireHumanConfirm: true,
    }),
  dispatchTransfer: (id: string) =>
    apiFetch<{ ok: boolean; proposal: TransferProposal }>(`/api/proposals/transfer/${encodeURIComponent(id)}/dispatch`, {
      method: 'POST',
      body: JSON.stringify({}),
      requireAuth: true,
      requireHumanConfirm: true,
    }),
  completeTransfer: (id: string) =>
    apiFetch<{ ok: boolean; proposal: TransferProposal }>(`/api/proposals/transfer/${encodeURIComponent(id)}/complete`, {
      method: 'POST',
      body: JSON.stringify({}),
      requireAuth: true,
      requireHumanConfirm: true,
    }),
  rejectTransfer: (id: string, reason?: string) =>
    apiFetch<{ ok: boolean; proposal: TransferProposal }>(`/api/proposals/transfer/${encodeURIComponent(id)}/reject`, {
      method: 'POST',
      body: JSON.stringify({ reason }),
      requireAuth: true,
      requireHumanConfirm: true,
    }),
  cancelTransfer: (id: string, reason?: string) =>
    apiFetch<{ ok: boolean; proposal: TransferProposal }>(`/api/proposals/transfer/${encodeURIComponent(id)}/cancel`, {
      method: 'POST',
      body: JSON.stringify({ reason }),
      requireAuth: true,
      requireHumanConfirm: true,
    }),
  approveProcurement: (id: string) =>
    apiFetch<{ ok: boolean; proposal: ProcurementProposal }>(
      `/api/proposals/procurement/${encodeURIComponent(id)}/approve`,
      {
        method: 'POST',
        body: JSON.stringify({}),
        requireAuth: true,
        requireHumanConfirm: true,
      }
    ),
  rejectProcurement: (id: string) =>
    apiFetch<{ ok: boolean; proposal: ProcurementProposal }>(
      `/api/proposals/procurement/${encodeURIComponent(id)}/reject`,
      {
        method: 'POST',
        body: JSON.stringify({}),
        requireAuth: true,
        requireHumanConfirm: true,
      }
    ),
  importCsv: (csv: string) =>
    apiFetch<{ ok: boolean; importedCount: number; updatedCount: number; errors: string[] }>('/api/data/import-csv', {
      method: 'POST',
      body: JSON.stringify({ csv }),
      requireAuth: true,
      requireHumanConfirm: true,
    }),
  resetDemoData: () =>
    apiFetch<{ ok: boolean; message: string }>('/api/data/reset', {
      method: 'POST',
      body: JSON.stringify({}),
      requireAuth: true,
      requireHumanConfirm: true,
    }),
  getAiStatus: () =>
    apiFetch<{
      connection: GeminiConnectionStatus;
      activeRun: AgentWorkflowRun | null;
      history: AgentWorkflowRun[];
    }>('/api/ai/status'),
  testAiConnection: () =>
    apiFetch<GeminiConnectionStatus>('/api/ai/test-connection', {
      method: 'POST',
      body: JSON.stringify({}),
      requireAuth: true,
    }),
  runAutonomousAgents: (payload?: {
    scopeFacilityId?: string;
    scopeMedicineId?: string;
    objective?: string;
    triggerType?: string;
  }) =>
    apiFetch<{ started: boolean; alreadyRunning?: boolean; run: AgentWorkflowRun }>('/api/agents/run', {
      method: 'POST',
      body: JSON.stringify(payload ?? {}),
      requireAuth: true,
    }),
  stopAutonomousAgents: () =>
    apiFetch<{ stopped: boolean; run: AgentWorkflowRun | null }>('/api/agents/stop', {
      method: 'POST',
      body: JSON.stringify({}),
      requireAuth: true,
    }),
  getCrisisScenario: () =>
    apiFetch<{
      ids: { recipientFacilityId: string; donorFacilityId: string; medicineId: string; expiringBatchId: string };
      recipientFacility: Facility;
      donorFacility: Facility;
      medicine: Medicine;
      route: TransportRoute;
      pendingPO: PurchaseOrder | null;
      expiringBatch: ExpiryBatchAnalysis | null;
      baselineExpiringBatch: ExpiryBatchAnalysis | null;
      donorExpiryBatches: ExpiryBatchAnalysis[];
      recipientBaselineForecast: ForecastResult;
      recipientCurrentForecast: ForecastResult;
      recipientWithProposedForecast: ForecastResult;
      donorBaselineForecast: ForecastResult;
      donorForecast: ForecastResult;
      crisisProposal: TransferProposal | null;
      crisisProcurement: ProcurementProposal | null;
      latestCrisisRun: AgentWorkflowRun | null;
      metrics: {
        hasIntervention: boolean;
        baselineUnmetDemandDays14: number;
        interventionUnmetDemandDays14: number;
        baselineZeroEndingInventoryDays14: number;
        interventionZeroEndingInventoryDays14: number;
        baselineShortage14d: number;
        interventionShortage14d: number;
        baselineStockoutInDays: number | null;
        interventionStockoutInDays: number | null;
      };
    }>('/api/crisis-scenario'),
  resetCrisisScenario: () =>
    apiFetch<{
      ok: boolean;
      message: string;
      recipientInventory: number;
      donorInventory: number;
    }>('/api/crisis-scenario/reset', {
      method: 'POST',
      body: JSON.stringify({}),
      requireAuth: true,
      requireHumanConfirm: true,
    }),
  simulateDigitalTwin: (params: DigitalTwinParams) =>
    apiFetch<DigitalTwinResult>('/api/digital-twin/simulate', {
      method: 'POST',
      body: JSON.stringify(params),
    }),
  chatAssistant: (question: string, history: Array<{ role: 'user' | 'assistant'; content: string }>) =>
    apiFetch<{
      reply: string;
      mode: 'gemini' | 'algorithm_fallback';
      modelName: string;
      latencyMs: number;
      toolsUsed: Array<{ toolName: string; inputSummary: string; outputSummary: string; durationMs: number }>;
      supportingEvidence: unknown[];
      errorNotice?: string;
    }>('/api/assistant/chat', {
      method: 'POST',
      body: JSON.stringify({ question, history }),
      requireAuth: true,
    }),
  exportInventoryCsv: async (): Promise<string> => {
    if (!inMemoryOperatorToken) {
      throw new Error('Operator sign-in required before exporting inventory CSV.');
    }
    const res = await fetch('/api/data/export-csv', {
      headers: {
        Authorization: `Bearer ${inMemoryOperatorToken}`,
      },
    });
    if (!res.ok) {
      const data = await res.json().catch(() => ({}));
      throw new Error(data.error || `CSV export failed (${res.status})`);
    }
    return res.text();
  },
};

export function formatInr(amount: number): string {
  return `₹${Math.round(amount).toLocaleString('en-IN')}`;
}

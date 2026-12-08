export type CriticalityLevel = 'Critical' | 'High' | 'Standard';
export type StorageRequirement = 'Ambient' | 'ColdChain_2_8C' | 'Controlled';
export type RiskLevel = 'Critical' | 'High' | 'Medium' | 'Low';
export type ExpiryBucket = 'Expired' | '0-7d' | '8-15d' | '16-30d' | '31-60d' | '>60d';

export type TransferStatus =
  | 'Proposed'
  | 'Approved'
  | 'In Transit'
  | 'Completed'
  | 'Rejected'
  | 'Cancelled';

export type ProcurementStatus = 'Proposed' | 'Approved' | 'Rejected' | 'Ordered';

export type PurchaseOrderStatus = 'Pending' | 'Confirmed' | 'Delayed' | 'Received' | 'Cancelled';

export type OperatorRole = 'admin' | 'approver' | 'analyst' | 'demo_evaluator';

export type AgentId =
  | 'supervisor'
  | 'demand_forecasting'
  | 'expiry_intelligence'
  | 'redistribution'
  | 'procurement'
  | 'safety_validation'
  | 'decision_intelligence';

export interface SupervisorExecutionPlan {
  planRationale: string;
  selectedAgents: Exclude<AgentId, 'supervisor'>[];
  priorityFacilityIds: string[];
  priorityMedicineIds: string[];
  runProcurementAfterRedistribution: boolean;
  skipReasons: string[];
}

export type WorkflowPhase =
  | 'Observe'
  | 'Analyze'
  | 'Plan'
  | 'Select Tools'
  | 'Execute'
  | 'Validate'
  | 'Replan'
  | 'Recommend';

export interface Facility {
  id: string;
  code: string;
  name: string;
  type: 'District Hospital' | 'Regional Medical Center' | 'Community Health Center' | 'Primary Care Hub' | 'Central Pharmacy' | 'Rural Clinic';
  zone: string;
  lat: number;
  lng: number;
  bedCapacity: number;
  coldChainCapable: boolean;
  storageCapacityUnits: number;
  contactOfficer: string;
  isSimulated: true;
}

export interface Supplier {
  id: string;
  name: string;
  city: string;
  reliabilityScore: number;
  baseLeadTimeDays: number;
  expeditedLeadTimeDays: number;
}

export interface Medicine {
  id: string;
  code: string;
  name: string;
  genericName: string;
  strength: string;
  formulation: string;
  category: string;
  criticality: CriticalityLevel;
  unit: string;
  unitCostInr: number;
  storageRequirement: StorageRequirement;
  minShelfLifeDaysOnTransfer: number;
  supplierId: string;
  leadTimeDays: number;
}

export interface InventoryBatch {
  id: string;
  facilityId: string;
  medicineId: string;
  batchNumber: string;
  quantity: number;
  reservedQuantity: number;
  manufacturingDate: string; // YYYY-MM-DD
  expiryDate: string; // YYYY-MM-DD
  unitCostInr: number;
  minSafetyStockOverride?: number;
}

export interface ConsumptionSeries {
  facilityId: string;
  medicineId: string;
  // 90 daily consumption numbers, index 0 = 90 days ago, index 89 = yesterday
  dailyValues: number[];
  minSafetyStock: number;
}

export interface PurchaseOrder {
  id: string;
  facilityId: string;
  medicineId: string;
  supplierId: string;
  quantity: number;
  orderDate: string;
  expectedArrivalDate: string;
  originalArrivalDate: string;
  delayDays: number;
  status: PurchaseOrderStatus;
  unitCostInr: number;
  totalCostInr: number;
  urgency: RiskLevel;
  createdBy: string;
  reasoning?: string;
}

export interface TransportRoute {
  fromFacilityId: string;
  toFacilityId: string;
  distanceKm: number;
  transitHours: number;
  transitDays: number;
  costInr: number;
  coldChainSupported: boolean;
}

export interface ValidationCheck {
  rule: string;
  passed: boolean;
  message: string;
}

export interface ValidationResult {
  valid: boolean;
  checks: ValidationCheck[];
  errors: string[];
  warnings: string[];
}

export interface TransferProposal {
  id: string;
  sourceFacilityId: string;
  destinationFacilityId: string;
  medicineId: string;
  batchId: string;
  batchNumber: string;
  batchExpiryDate: string;
  medicineStrength: string;
  medicineFormulation: string;
  quantity: number;
  transitHours: number;
  transitDays: number;
  estimatedTransportCostInr: number;
  donorBeforeQty: number;
  donorAfterQty: number;
  donorSafetyStock: number;
  recipientBeforeQty: number;
  recipientProjectedAfterTransfer: number;
  remainingShortageAfterTransfer: number;
  expiryRiskUnitsSaved: number;
  status: TransferStatus;
  validation: ValidationResult;
  evidence: string[];
  reasoning: string;
  createdAt: string;
  updatedAt: string;
  approvedBy?: string;
  approvedAt?: string;
  completedAt?: string;
  workflowRunId?: string;
  transactionApplied: boolean;
}

export interface ProcurementProposal {
  id: string;
  facilityId: string;
  medicineId: string;
  supplierId: string;
  recommendedQuantity: number;
  recommendedOrderDate: string;
  expectedArrivalDate: string;
  estimatedCostInr: number;
  urgency: RiskLevel;
  leadTimeDays: number;
  grossGapQuantity: number;
  coveredByRedistribution: number;
  netProcurementGap: number;
  status: ProcurementStatus;
  validation: ValidationResult;
  evidence: string[];
  reasoning: string;
  createdAt: string;
  updatedAt: string;
  approvedBy?: string;
  approvedAt?: string;
  workflowRunId?: string;
}

export interface RiskThresholds {
  criticalStockoutDays: number;
  highStockoutDays: number;
  mediumStockoutDays: number;
  criticalMedMultiplier: number;
}

export interface ForecastMethodError {
  method: 'WMA' | 'SES' | 'HoltLinear';
  mape: number;
  rmse: number;
}

export interface DailyProjectionPoint {
  day: number;
  date: string;
  projectedInventory: number;
  lowerBound: number;
  upperBound: number;
  expectedDemand: number;
  unmetDemand: number;
  incomingPO: number;
  incomingTransfer: number;
  outgoingTransfer: number;
  expiringOut: number;
}

export interface ForecastResult {
  facilityId: string;
  facilityName: string;
  medicineId: string;
  medicineName: string;
  criticality: CriticalityLevel;
  methodUsed: 'WMA' | 'SES' | 'HoltLinear';
  backtestMape: number;
  methodErrors: ForecastMethodError[];
  expectedDailyDemand: number;
  demandTrendPct: number;
  forecastUncertaintyStd: number;
  currentUsableInventory: number;
  reservedInventory: number;
  expiredInventory: number;
  incomingPOUnits: number;
  approvedTransferInUnits: number;
  approvedTransferOutUnits: number;
  safetyStock: number;
  daysOfInventoryRemaining: number;
  estimatedStockoutDate: string | null;
  stockoutInDays: number | null;
  unmetDemandDays14: number;
  zeroEndingInventoryDays14: number;
  shortage7d: number;
  shortage14d: number;
  shortage30d: number;
  leadTimeDays: number;
  leadTimeRisk: boolean;
  riskLevel: RiskLevel;
  dailyProjections: DailyProjectionPoint[];
}

export interface ExpiryBatchAnalysis {
  batchId: string;
  facilityId: string;
  facilityName: string;
  medicineId: string;
  medicineName: string;
  strength: string;
  formulation: string;
  batchNumber: string;
  expiryDate: string;
  daysUntilExpiry: number;
  bucket: ExpiryBucket;
  totalQty: number;
  reservedQty: number;
  usableQty: number;
  unitCostInr: number;
  estimatedConsumedBeforeExpiry: number;
  estimatedWastageQty: number;
  valueAtRiskInr: number;
  transferableSurplusQty: number;
  recommendedAction: string;
}

export interface AgentNodeState {
  status: 'idle' | 'active' | 'waiting' | 'completed' | 'failed';
  lastAction: string;
  toolCallsCount: number;
  durationMs: number;
}

export interface AgentExecutionEvent {
  id: string;
  timestamp: string;
  agentId: AgentId;
  targetAgentId?: AgentId;
  phase: WorkflowPhase;
  status: 'running' | 'completed' | 'failed' | 'replanning';
  toolName?: string;
  inputSummary?: string;
  outputSummary?: string;
  message: string;
  durationMs: number;
}

export interface AgentWorkflowRun {
  id: string;
  objective: string;
  triggerType: string;
  scopeFacilityId?: string;
  scopeMedicineId?: string;
  startedAt: string;
  completedAt?: string;
  totalDurationMs: number;
  status: 'running' | 'completed' | 'stopped' | 'failed';
  mode: 'gemini' | 'algorithm_fallback';
  modelName: string;
  fallbackReason?: string;
  supervisorPlan?: SupervisorExecutionPlan;
  agentStates: Record<AgentId, AgentNodeState>;
  events: AgentExecutionEvent[];
  replanCount: number;
  proposalsCreated: {
    transfers: string[];
    procurements: string[];
  };
  executiveSummary: string;
  evidenceHighlights: string[];
  rejectedAlternatives: string[];
}

export interface AuditEntry {
  id: string;
  timestamp: string;
  actor: string;
  action: string;
  entityType: 'inventory' | 'transfer' | 'procurement' | 'purchase_order' | 'workflow' | 'dataset' | 'auth';
  entityId: string;
  details: string;
}

export interface ImpactMetrics {
  baselineStockoutEvents: number;
  interventionStockoutEvents: number;
  stockoutEventsPrevented: number;
  baselineStockoutDays: number;
  interventionStockoutDays: number;
  stockoutDaysReduced: number;
  baselineExpiryWastageUnits: number;
  interventionExpiryWastageUnits: number;
  unitsSavedFromExpiry: number;
  avoidableWastageCostInr: number;
  transportCostInr: number;
  procurementCostReductionInr: number;
  netSimulatedSavingsInr: number;
  facilitiesSupported: number;
  baselineAvailabilityPct: number;
  interventionAvailabilityPct: number;
  availabilityGainPct: number;
  isSimulated: true;
}

export interface DigitalTwinParams {
  demandMultiplierPct: number; // e.g., 100 = baseline, 140 = +40% surge
  seasonalWavePct: number; // 0 to 40
  supplierDelayDays: number; // 0 to 14
  transportDisruptionFactor: number; // 1.0 to 3.0
  closedFacilityId: string | null;
  shockMedicineId: string | null;
  shockFacilityId: string | null;
  shockInventoryDropPct: number; // 0 to 80
}

export interface DigitalTwinResult {
  params: DigitalTwinParams;
  baseline: {
    predictedStockouts: number;
    criticalAlerts: number;
    totalShortageUnits14d: number;
    expiryWastageUnits: number;
    expiryWastageCostInr: number;
    availabilityPct: number;
    procurementNeededInr: number;
  };
  intervention: {
    predictedStockouts: number;
    criticalAlerts: number;
    totalShortageUnits14d: number;
    expiryWastageUnits: number;
    expiryWastageCostInr: number;
    availabilityPct: number;
    procurementNeededInr: number;
    recommendedTransfersCount: number;
    recommendedTransferUnits: number;
    estimatedTransportCostInr: number;
    recommendedProcurementsCount: number;
  };
  impact: ImpactMetrics;
  topAffectedItems: Array<{
    facilityId: string;
    facilityName: string;
    medicineId: string;
    medicineName: string;
    baselineStockoutDays: number | null;
    interventionStockoutDays: number | null;
    baselineShortage14d: number;
    interventionShortage14d: number;
    actionSummary: string;
  }>;
  proposedTransfers: TransferProposal[];
  proposedProcurements: ProcurementProposal[];
}

export interface GeminiConnectionStatus {
  connected: boolean;
  mode: 'gemini' | 'algorithm_fallback';
  modelName: string;
  apiKeyConfigured: boolean;
  structuredOutputVerified: boolean;
  functionCallingVerified: boolean;
  lastTestedAt: string | null;
  lastSuccessfulRequestAt: string | null;
  lastLatencyMs: number | null;
  errorMessage: string | null;
  activeWorkflowStatus: 'idle' | 'running' | 'completed' | 'stopped' | 'failed';
}

export interface NetworkDataset {
  referenceDate: string; // YYYY-MM-DD simulated "today"
  facilities: Facility[];
  suppliers: Supplier[];
  medicines: Medicine[];
  batches: InventoryBatch[];
  consumption: ConsumptionSeries[];
  purchaseOrders: PurchaseOrder[];
  routes: TransportRoute[];
  transferProposals: TransferProposal[];
  procurementProposals: ProcurementProposal[];
  riskThresholds: RiskThresholds;
  workflowRuns: AgentWorkflowRun[];
  auditLog: AuditEntry[];
}

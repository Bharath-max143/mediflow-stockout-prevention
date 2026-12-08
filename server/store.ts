import { AsyncLocalStorage } from 'node:async_hooks';
import fs from 'node:fs';
import path from 'node:path';
import type {
  AuditEntry,
  InventoryBatch,
  NetworkDataset,
  ProcurementProposal,
  PurchaseOrder,
  RiskThresholds,
  TransferProposal,
} from '../src/shared/types.ts';
import {
  analyzeExpiryBatches,
  calculateProcurementPlan,
  forecastAllPairs,
  forecastFacilityMedicine,
  getRoute,
  invalidateDatasetCache,
  optimizeRedistributionPlan,
  validateTransferProposal,
} from './engines.ts';
import { addDaysIso, CRISIS_SCENARIO_IDS, createSeedDataset } from './seedData.ts';

const DATA_DIR = path.resolve(process.cwd(), 'data');
const STATE_FILE = path.resolve(DATA_DIR, 'mediflow-state.json');

export function sanitizeText(input: unknown): string {
  if (typeof input !== 'string') return '';
  let out = '';
  for (let i = 0; i < input.length; i++) {
    const code = input.charCodeAt(i);
    const ch = input[i];
    if (code >= 0x20 && code !== 0x7f && ch !== '<' && ch !== '>') {
      out += ch;
    }
  }
  return out.replace(/^[=+\-@]+/, '').trim();
}

export class MediFlowStore {
  private dataset: NetworkDataset;
  private autoAnalysisTimer: NodeJS.Timeout | null = null;
  private pendingTriggerReasons: string[] = [];
  private deferredTriggerReasons: string[] = [];
  private onAutoTriggerCallback: ((reasons: string[]) => boolean | Promise<boolean>) | null = null;
  private txLock = false;
  private persistEnabled: boolean;

  constructor(options?: { persistEnabled?: boolean }) {
    this.persistEnabled = options?.persistEnabled ?? process.env.NODE_ENV !== 'test';
    this.dataset = this.loadOrSeed();
  }

  private loadOrSeed(): NetworkDataset {
    if (this.persistEnabled) {
      try {
        if (!STATE_FILE.startsWith(DATA_DIR + path.sep)) {
          throw new Error('Invalid state file path boundary');
        }
        if (fs.existsSync(STATE_FILE)) {
          const raw = fs.readFileSync(STATE_FILE, 'utf8');
          const parsed = JSON.parse(raw) as NetworkDataset;
          if (parsed && Array.isArray(parsed.facilities) && parsed.facilities.length === 10) {
            return parsed;
          }
        }
      } catch {
        // Fallback to fresh seeded dataset
      }
    }
    const seeded = createSeedDataset();
    this.seedInitialRecommendations(seeded);
    this.saveToDisk(seeded);
    return seeded;
  }

  private seedInitialRecommendations(ds: NetworkDataset): void {
    const transfers = optimizeRedistributionPlan(ds);
    const procurements = calculateProcurementPlan(ds, transfers);
    ds.transferProposals = transfers;
    ds.procurementProposals = procurements;
  }

  private saveToDisk(ds: NetworkDataset = this.dataset): void {
    if (!this.persistEnabled) return;
    try {
      if (!STATE_FILE.startsWith(DATA_DIR + path.sep)) return;
      if (!fs.existsSync(DATA_DIR)) {
        fs.mkdirSync(DATA_DIR, { recursive: true });
      }
      const tmp = `${STATE_FILE}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(ds), 'utf8');
      fs.renameSync(tmp, STATE_FILE);
    } catch {
      // Non-fatal in read-only ephemeral runtimes
    }
  }

  public getDataset(): NetworkDataset {
    return this.dataset;
  }

  public persist(invalidateCache = true): void {
    if (invalidateCache) {
      invalidateDatasetCache(this.dataset);
    }
    this.saveToDisk(this.dataset);
  }

  public registerAutoAnalysisHandler(cb: (reasons: string[]) => boolean | Promise<boolean>): void {
    this.onAutoTriggerCallback = cb;
  }

  /**
   * Non-dropping debounced automatic analysis queue.
   * If a workflow is already executing when the debounce fires, triggers are preserved in
   * deferredTriggerReasons and automatically flushed by flushDeferredAutoTriggers() upon completion.
   */
  public queueAutoAnalysis(reason: string, debounceMs = process.env.NODE_ENV === 'test' ? 25 : 4000): void {
    this.pendingTriggerReasons.push(reason);
    if (this.autoAnalysisTimer) {
      clearTimeout(this.autoAnalysisTimer);
    }
    this.autoAnalysisTimer = setTimeout(() => {
      const reasons = [...new Set(this.pendingTriggerReasons)];
      this.pendingTriggerReasons = [];
      this.autoAnalysisTimer = null;
      if (!this.onAutoTriggerCallback || reasons.length === 0) return;

      void Promise.resolve(this.onAutoTriggerCallback(reasons)).then((accepted) => {
        if (!accepted) {
          // Workflow busy — retain triggers so they are NEVER silently lost
          this.deferredTriggerReasons.push(...reasons);
        }
      });
    }, debounceMs);
  }

  public flushDeferredAutoTriggers(): string[] {
    if (this.deferredTriggerReasons.length === 0) return [];
    const reasons = [...new Set(this.deferredTriggerReasons)];
    this.deferredTriggerReasons = [];
    if (this.onAutoTriggerCallback) {
      void Promise.resolve(this.onAutoTriggerCallback(reasons)).then((accepted) => {
        if (!accepted) {
          this.deferredTriggerReasons.push(...reasons);
        }
      });
    }
    return reasons;
  }

  public getPendingAutoTriggers(): string[] {
    return [...new Set([...this.pendingTriggerReasons, ...this.deferredTriggerReasons])];
  }

  public clearAutoAnalysisTimers(): void {
    if (this.autoAnalysisTimer) {
      clearTimeout(this.autoAnalysisTimer);
      this.autoAnalysisTimer = null;
    }
    this.pendingTriggerReasons = [];
    this.deferredTriggerReasons = [];
  }

  public addAudit(
    actor: string,
    action: string,
    entityType: AuditEntry['entityType'],
    entityId: string,
    details: string,
    invalidateCache = false
  ): AuditEntry {
    const entry: AuditEntry = {
      id: `AUD-${Date.now().toString(36).toUpperCase()}-${Math.floor(Math.random() * 999)}`,
      timestamp: new Date().toISOString(),
      actor: sanitizeText(actor) || 'System',
      action,
      entityType,
      entityId,
      details: sanitizeText(details),
    };
    this.dataset.auditLog.unshift(entry);
    if (this.dataset.auditLog.length > 250) {
      this.dataset.auditLog = this.dataset.auditLog.slice(0, 250);
    }
    this.persist(invalidateCache);
    return entry;
  }

  public resetDemoData(actor = 'System Administrator'): NetworkDataset {
    this.clearAutoAnalysisTimers();
    const fresh = createSeedDataset();
    this.seedInitialRecommendations(fresh);
    fresh.auditLog.unshift({
      id: `AUD-RST-${Date.now().toString(36).toUpperCase()}`,
      timestamp: new Date().toISOString(),
      actor: sanitizeText(actor),
      action: 'DEMO_DATA_RESET',
      entityType: 'dataset',
      entityId: 'SEED-20261207',
      details: 'Reset simulated Hyderabad healthcare network to reproducible baseline dataset.',
    });
    this.dataset = fresh;
    this.persist(true);
    return this.dataset;
  }

  public resetCrisisScenario(actor = 'Authorized Operator'): {
    ok: true;
    message: string;
    recipientInventory: number;
    donorInventory: number;
  } {
    this.clearAutoAnalysisTimers();
    const { recipientFacilityId, donorFacilityId, medicineId } = CRISIS_SCENARIO_IDS;
    const fresh = createSeedDataset();

    // Restore original Shamshabad (FAC-08, 20 pens) & Banjara Hills (FAC-09, 50 + 100 = 150 pens) Insulin Glargine batches
    const freshCrisisBatches = fresh.batches.filter(
      (b) =>
        b.medicineId === medicineId &&
        (b.facilityId === recipientFacilityId || b.facilityId === donorFacilityId)
    );
    this.dataset.batches = this.dataset.batches.filter(
      (b) =>
        !(
          b.medicineId === medicineId &&
          (b.facilityId === recipientFacilityId || b.facilityId === donorFacilityId)
        )
    );
    this.dataset.batches.push(...freshCrisisBatches);

    // Restore original confirmed Day-10 PO (60 pens) for Shamshabad Insulin Glargine
    const freshCrisisPOs = fresh.purchaseOrders.filter(
      (po) => po.facilityId === recipientFacilityId && po.medicineId === medicineId
    );
    this.dataset.purchaseOrders = this.dataset.purchaseOrders.filter(
      (po) => !(po.facilityId === recipientFacilityId && po.medicineId === medicineId)
    );
    this.dataset.purchaseOrders.push(...freshCrisisPOs);

    // Restore original 90-day consumption & safety-stock specifications for both crisis facilities
    for (const facId of [recipientFacilityId, donorFacilityId]) {
      const freshSeries = fresh.consumption.find((c) => c.facilityId === facId && c.medicineId === medicineId);
      if (freshSeries) {
        const idx = this.dataset.consumption.findIndex(
          (c) => c.facilityId === facId && c.medicineId === medicineId
        );
        if (idx >= 0) this.dataset.consumption[idx] = freshSeries;
        else this.dataset.consumption.push(freshSeries);
      }
    }

    // Clear all prior crisis transfer & procurement proposals so the scenario can be replayed cleanly from step 1
    this.dataset.transferProposals = this.dataset.transferProposals.filter(
      (tp) => !(tp.destinationFacilityId === recipientFacilityId && tp.medicineId === medicineId)
    );
    this.dataset.procurementProposals = this.dataset.procurementProposals.filter(
      (pp) => !(pp.facilityId === recipientFacilityId && pp.medicineId === medicineId)
    );

    const recipientInventory = freshCrisisBatches
      .filter((b) => b.facilityId === recipientFacilityId)
      .reduce((sum, b) => sum + b.quantity, 0);
    const donorInventory = freshCrisisBatches
      .filter((b) => b.facilityId === donorFacilityId)
      .reduce((sum, b) => sum + b.quantity, 0);

    this.addAudit(
      actor,
      'CRISIS_SCENARIO_RESET',
      'dataset',
      `${recipientFacilityId}:${medicineId}`,
      `Reset Crisis Prevention Demo Scenario: restored ${recipientInventory} pens at ${recipientFacilityId}, ${donorInventory} pens (50 expiring + 100 standard) at ${donorFacilityId}, and original Day-10 PO (60 pens).`,
      true
    );

    return {
      ok: true,
      message: `Crisis scenario reset: ${recipientInventory} pens at Shamshabad Rural Clinic, ${donorInventory} pens at Banjara Hills Central Pharmacy, and original Day-10 PO restored.`,
      recipientInventory,
      donorInventory,
    };
  }

  public updateRiskThresholds(thresholds: RiskThresholds, operatorName: string): RiskThresholds {
    this.dataset.riskThresholds = { ...thresholds };
    this.addAudit(
      operatorName,
      'RISK_THRESHOLDS_UPDATED',
      'dataset',
      'THRESHOLDS',
      `Updated stockout risk thresholds: Critical <= ${thresholds.criticalStockoutDays}d, High <= ${thresholds.highStockoutDays}d, Medium <= ${thresholds.mediumStockoutDays}d.`,
      true
    );
    return this.dataset.riskThresholds;
  }

  public upsertTransferProposal(proposal: TransferProposal): TransferProposal {
    const idx = this.dataset.transferProposals.findIndex((p) => p.id === proposal.id);
    if (idx >= 0) {
      this.dataset.transferProposals[idx] = proposal;
    } else {
      // Prevent duplicate active transfers (Approved / In Transit) for the same route & batch
      const activeLocked = this.dataset.transferProposals.find(
        (p) =>
          (p.status === 'Approved' || p.status === 'In Transit') &&
          p.sourceFacilityId === proposal.sourceFacilityId &&
          p.destinationFacilityId === proposal.destinationFacilityId &&
          p.medicineId === proposal.medicineId &&
          p.batchId === proposal.batchId
      );
      if (activeLocked) {
        return activeLocked;
      }

      const existing = this.dataset.transferProposals.find(
        (p) =>
          p.status === 'Proposed' &&
          p.sourceFacilityId === proposal.sourceFacilityId &&
          p.destinationFacilityId === proposal.destinationFacilityId &&
          p.batchId === proposal.batchId
      );
      if (existing) {
        Object.assign(existing, {
          ...proposal,
          id: existing.id,
          updatedAt: new Date().toISOString(),
        });
        this.persist(true);
        return existing;
      }
      this.dataset.transferProposals.unshift(proposal);
    }
    this.persist(true);
    return proposal;
  }

  public upsertProcurementProposal(proposal: ProcurementProposal): ProcurementProposal {
    const existing = this.dataset.procurementProposals.find(
      (p) =>
        p.status === 'Proposed' &&
        p.facilityId === proposal.facilityId &&
        p.medicineId === proposal.medicineId
    );
    if (existing) {
      Object.assign(existing, {
        ...proposal,
        id: existing.id,
        updatedAt: new Date().toISOString(),
      });
      this.persist(true);
      return existing;
    }
    this.dataset.procurementProposals.unshift(proposal);
    this.persist(true);
    return proposal;
  }

  // ============================================================================
  // HUMAN-AUTHORIZED TRANSACTIONAL MUTATIONS (NEVER CALLABLE BY GEMINI)
  // ============================================================================

  public modifyTransferProposal(
    proposalId: string,
    newQuantity: number,
    operatorName: string
  ): { ok: boolean; proposal?: TransferProposal; error?: string } {
    const proposal = this.dataset.transferProposals.find((p) => p.id === proposalId);
    if (!proposal) return { ok: false, error: 'Transfer proposal not found.' };
    if (proposal.status !== 'Proposed') {
      return {
        ok: false,
        error: `Cannot modify transfer in status "${proposal.status}". Only Proposed transfers can be edited.`,
      };
    }
    if (!Number.isInteger(newQuantity) || !Number.isFinite(newQuantity) || newQuantity <= 0) {
      return { ok: false, error: 'Transfer quantity must be a positive integer.' };
    }

    const validation = validateTransferProposal(this.dataset, {
      id: proposal.id,
      sourceFacilityId: proposal.sourceFacilityId,
      destinationFacilityId: proposal.destinationFacilityId,
      medicineId: proposal.medicineId,
      batchId: proposal.batchId,
      quantity: newQuantity,
    });

    if (!validation.valid) {
      return {
        ok: false,
        error: `Safety Validation rejected quantity ${newQuantity}: ${validation.errors.join(' ')}`,
      };
    }

    const donorFc = forecastFacilityMedicine(this.dataset, proposal.sourceFacilityId, proposal.medicineId);
    const recipFc = forecastFacilityMedicine(this.dataset, proposal.destinationFacilityId, proposal.medicineId);
    const prevQty = proposal.quantity;

    proposal.quantity = newQuantity;
    proposal.validation = validation;
    proposal.donorBeforeQty = donorFc?.currentUsableInventory ?? proposal.donorBeforeQty;
    proposal.donorAfterQty = proposal.donorBeforeQty - newQuantity;
    proposal.recipientBeforeQty = recipFc?.currentUsableInventory ?? proposal.recipientBeforeQty;
    proposal.recipientProjectedAfterTransfer = proposal.recipientBeforeQty + newQuantity;
    proposal.remainingShortageAfterTransfer = Math.max(0, (recipFc?.shortage14d ?? 0) - newQuantity);
    proposal.updatedAt = new Date().toISOString();

    this.addAudit(
      operatorName,
      'TRANSFER_MODIFIED_AND_REVALIDATED',
      'transfer',
      proposal.id,
      `Quantity changed from ${prevQty} to ${newQuantity} units and passed all deterministic safety checks.`,
      true
    );
    return { ok: true, proposal };
  }

  public approveTransferProposal(
    proposalId: string,
    operatorName: string
  ): { ok: boolean; proposal?: TransferProposal; error?: string } {
    if (this.txLock) return { ok: false, error: 'Concurrent inventory transaction in progress. Retry.' };
    this.txLock = true;
    try {
      const proposal = this.dataset.transferProposals.find((p) => p.id === proposalId);
      if (!proposal) return { ok: false, error: 'Transfer proposal not found.' };
      if (proposal.status !== 'Proposed') {
        return { ok: false, error: `Transfer is already in status "${proposal.status}".` };
      }

      const validation = validateTransferProposal(this.dataset, {
        id: proposal.id,
        sourceFacilityId: proposal.sourceFacilityId,
        destinationFacilityId: proposal.destinationFacilityId,
        medicineId: proposal.medicineId,
        batchId: proposal.batchId,
        quantity: proposal.quantity,
      });
      proposal.validation = validation;
      if (!validation.valid) {
        return {
          ok: false,
          error: `Blocked by Safety Validation Agent: ${validation.errors.join(' ')}`,
        };
      }

      const batch = this.dataset.batches.find((b) => b.id === proposal.batchId);
      if (!batch) return { ok: false, error: 'Source batch no longer exists.' };
      const available = batch.quantity - batch.reservedQuantity;
      if (available < proposal.quantity) {
        return { ok: false, error: `Insufficient unreserved stock (${available} < ${proposal.quantity}).` };
      }

      batch.reservedQuantity += proposal.quantity;
      proposal.status = 'Approved';
      proposal.approvedBy = sanitizeText(operatorName);
      proposal.approvedAt = new Date().toISOString();
      proposal.updatedAt = proposal.approvedAt;

      this.addAudit(
        operatorName,
        'TRANSFER_APPROVED_STOCK_RESERVED',
        'transfer',
        proposal.id,
        `Approved transfer of ${proposal.quantity} units (batch ${proposal.batchNumber}) from ${proposal.sourceFacilityId} to ${proposal.destinationFacilityId}. Stock reserved.`,
        true
      );
      return { ok: true, proposal };
    } finally {
      this.txLock = false;
    }
  }

  public dispatchTransferProposal(
    proposalId: string,
    operatorName: string
  ): { ok: boolean; proposal?: TransferProposal; error?: string } {
    const proposal = this.dataset.transferProposals.find((p) => p.id === proposalId);
    if (!proposal) return { ok: false, error: 'Transfer proposal not found.' };
    if (proposal.status !== 'Approved') {
      return {
        ok: false,
        error: `Only Approved transfers can be dispatched (current: ${proposal.status}).`,
      };
    }
    proposal.status = 'In Transit';
    proposal.updatedAt = new Date().toISOString();
    this.addAudit(
      operatorName,
      'TRANSFER_DISPATCHED',
      'transfer',
      proposal.id,
      `Dispatched simulated shipment of ${proposal.quantity} units from ${proposal.sourceFacilityId} to ${proposal.destinationFacilityId} (ETA ${proposal.transitHours}h).`,
      true
    );
    return { ok: true, proposal };
  }

  public completeTransferProposal(
    proposalId: string,
    operatorName: string
  ): { ok: boolean; proposal?: TransferProposal; error?: string } {
    if (this.txLock) return { ok: false, error: 'Concurrent inventory transaction in progress.' };
    this.txLock = true;
    try {
      const proposal = this.dataset.transferProposals.find((p) => p.id === proposalId);
      if (!proposal) return { ok: false, error: 'Transfer proposal not found.' };
      if (proposal.transactionApplied) {
        return { ok: false, error: 'Transfer transaction has already been applied (idempotency guard).' };
      }
      if (proposal.status !== 'Approved' && proposal.status !== 'In Transit') {
        return {
          ok: false,
          error: `Transfer must be Approved or In Transit to complete (current: ${proposal.status}).`,
        };
      }

      const sourceBatch = this.dataset.batches.find((b) => b.id === proposal.batchId);
      if (!sourceBatch) return { ok: false, error: 'Source batch missing.' };
      if (sourceBatch.quantity < proposal.quantity || sourceBatch.reservedQuantity < proposal.quantity) {
        return { ok: false, error: 'Transactional consistency check failed on source batch.' };
      }

      sourceBatch.quantity -= proposal.quantity;
      sourceBatch.reservedQuantity -= proposal.quantity;

      const destBatchNumber = `${sourceBatch.batchNumber}-T`;
      const existingDestBatch = this.dataset.batches.find(
        (b) =>
          b.facilityId === proposal.destinationFacilityId &&
          b.medicineId === proposal.medicineId &&
          b.batchNumber === destBatchNumber &&
          b.expiryDate === sourceBatch.expiryDate
      );

      if (existingDestBatch) {
        existingDestBatch.quantity += proposal.quantity;
      } else {
        const newBatch: InventoryBatch = {
          id: `BAT-TRF-${Date.now().toString(36).toUpperCase()}`,
          facilityId: proposal.destinationFacilityId,
          medicineId: proposal.medicineId,
          batchNumber: destBatchNumber,
          quantity: proposal.quantity,
          reservedQuantity: 0,
          manufacturingDate: sourceBatch.manufacturingDate,
          expiryDate: sourceBatch.expiryDate,
          unitCostInr: sourceBatch.unitCostInr,
        };
        this.dataset.batches.push(newBatch);
      }

      proposal.transactionApplied = true;
      proposal.status = 'Completed';
      proposal.completedAt = new Date().toISOString();
      proposal.updatedAt = proposal.completedAt;

      this.addAudit(
        operatorName,
        'TRANSFER_COMPLETED_ATOMIC',
        'transfer',
        proposal.id,
        `Completed simulated transfer of ${proposal.quantity} units (${proposal.medicineId}) from ${proposal.sourceFacilityId} to ${proposal.destinationFacilityId}. Both facility inventories updated atomically.`,
        true
      );
      this.queueAutoAnalysis(`Transfer ${proposal.id} completed`);
      return { ok: true, proposal };
    } finally {
      this.txLock = false;
    }
  }

  public rejectOrCancelTransfer(
    proposalId: string,
    targetStatus: 'Rejected' | 'Cancelled',
    operatorName: string,
    reason?: string
  ): { ok: boolean; proposal?: TransferProposal; error?: string } {
    const proposal = this.dataset.transferProposals.find((p) => p.id === proposalId);
    if (!proposal) return { ok: false, error: 'Transfer proposal not found.' };
    if (proposal.status === 'Completed') {
      return { ok: false, error: 'Completed transfers cannot be rejected or cancelled.' };
    }

    if (proposal.status === 'Approved' || proposal.status === 'In Transit') {
      const batch = this.dataset.batches.find((b) => b.id === proposal.batchId);
      if (batch) {
        batch.reservedQuantity = Math.max(0, batch.reservedQuantity - proposal.quantity);
      }
    }

    proposal.status = targetStatus;
    proposal.updatedAt = new Date().toISOString();

    this.addAudit(
      operatorName,
      targetStatus === 'Rejected' ? 'TRANSFER_REJECTED' : 'TRANSFER_CANCELLED',
      'transfer',
      proposal.id,
      `${targetStatus} transfer proposal ${proposal.id}. ${reason ? sanitizeText(reason) : ''}`,
      true
    );
    return { ok: true, proposal };
  }

  public approveProcurementProposal(
    proposalId: string,
    operatorName: string
  ): { ok: boolean; proposal?: ProcurementProposal; purchaseOrder?: PurchaseOrder; error?: string } {
    const proposal = this.dataset.procurementProposals.find((p) => p.id === proposalId);
    if (!proposal) return { ok: false, error: 'Procurement proposal not found.' };
    if (proposal.status !== 'Proposed') {
      return { ok: false, error: `Procurement proposal already in status "${proposal.status}".` };
    }
    const med = this.dataset.medicines.find((m) => m.id === proposal.medicineId);
    if (!med) return { ok: false, error: 'Medicine not found.' };

    proposal.status = 'Ordered';
    proposal.approvedBy = sanitizeText(operatorName);
    proposal.approvedAt = new Date().toISOString();
    proposal.updatedAt = proposal.approvedAt;

    const po: PurchaseOrder = {
      id: `PO-AI-${Date.now().toString(36).toUpperCase().slice(-5)}`,
      facilityId: proposal.facilityId,
      medicineId: proposal.medicineId,
      supplierId: proposal.supplierId,
      quantity: proposal.recommendedQuantity,
      orderDate: this.dataset.referenceDate,
      expectedArrivalDate: proposal.expectedArrivalDate,
      originalArrivalDate: proposal.expectedArrivalDate,
      delayDays: 0,
      status: 'Confirmed',
      unitCostInr: med.unitCostInr,
      totalCostInr: proposal.estimatedCostInr,
      urgency: proposal.urgency,
      createdBy: `${sanitizeText(operatorName)} (AI Proposal ${proposal.id})`,
      reasoning: proposal.reasoning,
    };
    this.dataset.purchaseOrders.unshift(po);

    this.addAudit(
      operatorName,
      'PROCUREMENT_APPROVED_PO_CREATED',
      'procurement',
      proposal.id,
      `Approved procurement of ${proposal.recommendedQuantity} ${med.unit} of ${med.name} for ${proposal.facilityId}. Created simulated PO ${po.id} arriving ${po.expectedArrivalDate}.`,
      true
    );
    this.queueAutoAnalysis(`Procurement ${proposal.id} approved`);
    return { ok: true, proposal, purchaseOrder: po };
  }

  public rejectProcurementProposal(
    proposalId: string,
    operatorName: string
  ): { ok: boolean; proposal?: ProcurementProposal; error?: string } {
    const proposal = this.dataset.procurementProposals.find((p) => p.id === proposalId);
    if (!proposal) return { ok: false, error: 'Procurement proposal not found.' };
    if (proposal.status !== 'Proposed') {
      return { ok: false, error: `Cannot reject procurement in status "${proposal.status}".` };
    }
    proposal.status = 'Rejected';
    proposal.updatedAt = new Date().toISOString();
    this.addAudit(
      operatorName,
      'PROCUREMENT_REJECTED',
      'procurement',
      proposal.id,
      `Rejected procurement proposal for ${proposal.medicineId} at ${proposal.facilityId}.`,
      true
    );
    return { ok: true, proposal };
  }

  public adjustBatchQuantity(
    batchId: string,
    newQuantity: number,
    operatorName: string
  ): { ok: boolean; batch?: InventoryBatch; error?: string } {
    const batch = this.dataset.batches.find((b) => b.id === batchId);
    if (!batch) return { ok: false, error: 'Batch not found.' };
    if (!Number.isInteger(newQuantity) || !Number.isFinite(newQuantity) || newQuantity < batch.reservedQuantity) {
      return {
        ok: false,
        error: `Quantity must be a finite integer >= reserved quantity (${batch.reservedQuantity}).`,
      };
    }
    const oldQty = batch.quantity;
    batch.quantity = newQuantity;
    this.addAudit(
      operatorName,
      'INVENTORY_ADJUSTED',
      'inventory',
      batch.id,
      `Adjusted batch ${batch.batchNumber} (${batch.facilityId}/${batch.medicineId}) from ${oldQty} to ${newQuantity} units.`,
      true
    );
    this.queueAutoAnalysis(`Inventory updated for ${batch.facilityId}/${batch.medicineId}`);
    return { ok: true, batch };
  }

  public delayPurchaseOrder(
    poId: string,
    extraDelayDays: number,
    operatorName: string
  ): { ok: boolean; po?: PurchaseOrder; error?: string } {
    const po = this.dataset.purchaseOrders.find((p) => p.id === poId);
    if (!po) return { ok: false, error: 'Purchase order not found.' };
    if (!Number.isInteger(extraDelayDays) || extraDelayDays < 1 || extraDelayDays > 30) {
      return { ok: false, error: 'Delay must be an integer between 1 and 30 days.' };
    }
    po.delayDays += extraDelayDays;
    po.expectedArrivalDate = addDaysIso(po.expectedArrivalDate, extraDelayDays);
    po.status = 'Delayed';
    this.addAudit(
      operatorName,
      'SUPPLIER_DELAY_SIMULATED',
      'purchase_order',
      po.id,
      `Simulated ${extraDelayDays}-day supplier delay on ${po.id}; new ETA ${po.expectedArrivalDate}.`,
      true
    );
    this.queueAutoAnalysis(`Supplier PO ${po.id} delayed by ${extraDelayDays} days`);
    return { ok: true, po };
  }

  public exportInventoryCsv(): string {
    const headers = [
      'batch_id',
      'facility_id',
      'facility_name',
      'medicine_id',
      'medicine_name',
      'strength',
      'batch_number',
      'quantity',
      'reserved_quantity',
      'manufacturing_date',
      'expiry_date',
      'unit_cost_inr',
    ];
    const rows = this.dataset.batches.map((b) => {
      const fac = this.dataset.facilities.find((f) => f.id === b.facilityId);
      const med = this.dataset.medicines.find((m) => m.id === b.medicineId);
      const cols = [
        b.id,
        b.facilityId,
        fac?.name ?? '',
        b.medicineId,
        med?.name ?? '',
        med?.strength ?? '',
        b.batchNumber,
        String(b.quantity),
        String(b.reservedQuantity),
        b.manufacturingDate,
        b.expiryDate,
        String(b.unitCostInr),
      ];
      return cols.map((v) => `"${sanitizeText(v).replace(/"/g, '""')}"`).join(',');
    });
    return [headers.join(','), ...rows].join('\n');
  }

  public importInventoryCsv(
    csvText: string,
    operatorName: string
  ): { ok: boolean; importedCount: number; updatedCount: number; errors: string[] } {
    if (typeof csvText !== 'string' || csvText.trim().length === 0) {
      return { ok: false, importedCount: 0, updatedCount: 0, errors: ['CSV payload is empty.'] };
    }
    if (csvText.length > 500_000) {
      return { ok: false, importedCount: 0, updatedCount: 0, errors: ['CSV payload exceeds 500KB safety limit.'] };
    }

    const lines = csvText
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => l.length > 0);
    if (lines.length < 2) {
      return {
        ok: false,
        importedCount: 0,
        updatedCount: 0,
        errors: ['CSV must include a header row and at least one data row.'],
      };
    }

    const parseCsvLine = (line: string): string[] => {
      const out: string[] = [];
      let cur = '';
      let inQuotes = false;
      for (let i = 0; i < line.length; i++) {
        const ch = line[i];
        if (ch === '"') {
          if (inQuotes && line[i + 1] === '"') {
            cur += '"';
            i++;
          } else {
            inQuotes = !inQuotes;
          }
        } else if (ch === ',' && !inQuotes) {
          out.push(cur.trim());
          cur = '';
        } else {
          cur += ch;
        }
      }
      out.push(cur.trim());
      return out;
    };

    const headers = parseCsvLine(lines[0]).map((h) => h.toLowerCase().trim());
    const idxFac = headers.indexOf('facility_id');
    const idxMed = headers.indexOf('medicine_id');
    const idxBatch = headers.indexOf('batch_number');
    const idxQty = headers.indexOf('quantity');
    const idxExp = headers.indexOf('expiry_date');
    const idxMfg = headers.indexOf('manufacturing_date');

    if (idxFac < 0 || idxMed < 0 || idxQty < 0 || idxExp < 0) {
      return {
        ok: false,
        importedCount: 0,
        updatedCount: 0,
        errors: ['Required columns missing: facility_id, medicine_id, quantity, expiry_date.'],
      };
    }

    const errors: string[] = [];
    let importedCount = 0;
    let updatedCount = 0;
    const isoDateRegex = /^\d{4}-\d{2}-\d{2}$/;

    for (let i = 1; i < Math.min(lines.length, 501); i++) {
      const cols = parseCsvLine(lines[i]);
      const facilityId = sanitizeText(cols[idxFac] ?? '');
      const medicineId = sanitizeText(cols[idxMed] ?? '');
      const batchNumber = sanitizeText(cols[idxBatch] ?? `CSV-${Date.now().toString(36)}-${i}`);
      const quantity = Number(cols[idxQty]);
      const expiryDate = sanitizeText(cols[idxExp] ?? '');
      const manufacturingDate =
        idxMfg >= 0 && isoDateRegex.test(sanitizeText(cols[idxMfg] ?? ''))
          ? sanitizeText(cols[idxMfg])
          : addDaysIso(this.dataset.referenceDate, -60);

      const fac = this.dataset.facilities.find((f) => f.id === facilityId);
      const med = this.dataset.medicines.find((m) => m.id === medicineId);
      if (!fac) {
        errors.push(`Row ${i + 1}: Unknown facility_id "${facilityId}".`);
        continue;
      }
      if (!med) {
        errors.push(`Row ${i + 1}: Unknown medicine_id "${medicineId}".`);
        continue;
      }
      if (!Number.isInteger(quantity) || !Number.isFinite(quantity) || quantity < 0 || quantity > 50000) {
        errors.push(`Row ${i + 1}: Invalid quantity "${cols[idxQty]}".`);
        continue;
      }
      if (!isoDateRegex.test(expiryDate)) {
        errors.push(`Row ${i + 1}: Invalid expiry_date "${expiryDate}" (use YYYY-MM-DD).`);
        continue;
      }

      const existing = this.dataset.batches.find(
        (b) => b.facilityId === facilityId && b.medicineId === medicineId && b.batchNumber === batchNumber
      );
      if (existing) {
        existing.quantity = Math.max(existing.reservedQuantity, quantity);
        existing.expiryDate = expiryDate;
        updatedCount++;
      } else {
        this.dataset.batches.push({
          id: `BAT-CSV-${Date.now().toString(36).toUpperCase()}-${i}`,
          facilityId,
          medicineId,
          batchNumber,
          quantity,
          reservedQuantity: 0,
          manufacturingDate,
          expiryDate,
          unitCostInr: med.unitCostInr,
        });
        importedCount++;
      }
    }

    if (importedCount > 0 || updatedCount > 0) {
      this.addAudit(
        operatorName,
        'CSV_INVENTORY_IMPORTED',
        'inventory',
        'CSV-BATCH',
        `Imported ${importedCount} new batches and updated ${updatedCount} existing batches via validated CSV upload.`,
        true
      );
      this.queueAutoAnalysis(`CSV import (${importedCount} new, ${updatedCount} updated batches)`);
    }

    return {
      ok: importedCount > 0 || updatedCount > 0,
      importedCount,
      updatedCount,
      errors,
    };
  }

  public getNetworkKpis() {
    const forecasts = forecastAllPairs(this.dataset);
    const expiryAll = analyzeExpiryBatches(this.dataset);

    const totalUsableInventory = forecasts.reduce((s, f) => s + f.currentUsableInventory, 0);
    const predictedStockouts = forecasts.filter((f) => f.shortage14d > 0).length;
    const criticalShortageAlerts = forecasts.filter((f) => f.riskLevel === 'Critical').length;
    const expiringBatches30d = expiryAll.filter(
      (e) => e.daysUntilExpiry > 0 && e.daysUntilExpiry <= 30 && e.usableQty > 0
    ).length;
    const transferableSurplusUnits = expiryAll.reduce((s, e) => s + e.transferableSurplusQty, 0);
    const pendingRecommendations =
      this.dataset.transferProposals.filter((t) => t.status === 'Proposed').length +
      this.dataset.procurementProposals.filter((p) => p.status === 'Proposed').length;
    const approvedTransfers = this.dataset.transferProposals.filter(
      (t) => t.status === 'Approved' || t.status === 'In Transit' || t.status === 'Completed'
    ).length;
    const estimatedAvoidableWastageInr = expiryAll
      .filter((e) => e.daysUntilExpiry > 0 && e.daysUntilExpiry <= 60)
      .reduce((s, e) => s + e.valueAtRiskInr, 0);

    return {
      facilitiesMonitored: this.dataset.facilities.length,
      medicinesTracked: this.dataset.medicines.length,
      totalUsableInventory,
      predictedStockouts,
      criticalShortageAlerts,
      expiringBatches30d,
      transferableSurplusUnits,
      pendingRecommendations,
      approvedTransfers,
      estimatedAvoidableWastageInr,
      routeCount: this.dataset.routes.length,
    };
  }
}

export const primaryStore = new MediFlowStore();

interface SessionStoreContext {
  sessionKey: string;
  store: MediFlowStore;
}

interface ManagedDemoSession {
  store: MediFlowStore;
  createdAt: number;
  lastAccessedAt: number;
}

const MAX_CONCURRENT_DEMO_SESSIONS = 50;
const DEMO_SESSION_IDLE_TTL_MS = 2 * 60 * 60 * 1000; // 2 hours

const sessionContextStorage = new AsyncLocalStorage<SessionStoreContext>();
const demoSessionStores = new Map<string, ManagedDemoSession>();
let sharedAutoAnalysisHandler: ((reasons: string[]) => boolean | Promise<boolean>) | null = null;

function pruneExpiredDemoSessions(now = Date.now()): void {
  for (const [sessionId, entry] of demoSessionStores.entries()) {
    if (now - entry.lastAccessedAt > DEMO_SESSION_IDLE_TTL_MS) {
      entry.store.clearAutoAnalysisTimers();
      demoSessionStores.delete(sessionId);
    }
  }
}

export function getOrCreateDemoStore(demoSessionId: string): MediFlowStore {
  const now = Date.now();
  pruneExpiredDemoSessions(now);

  const existing = demoSessionStores.get(demoSessionId);
  if (existing) {
    existing.lastAccessedAt = now;
    return existing.store;
  }

  // Enforce bounded memory by evicting the least-recently-used demo sandbox when at capacity
  if (demoSessionStores.size >= MAX_CONCURRENT_DEMO_SESSIONS) {
    let oldestKey: string | null = null;
    let oldestAccess = Number.POSITIVE_INFINITY;
    for (const [key, entry] of demoSessionStores.entries()) {
      if (entry.lastAccessedAt < oldestAccess) {
        oldestAccess = entry.lastAccessedAt;
        oldestKey = key;
      }
    }
    if (oldestKey) {
      demoSessionStores.get(oldestKey)?.store.clearAutoAnalysisTimers();
      demoSessionStores.delete(oldestKey);
    }
  }

  // Isolated in-memory store: never reads or writes primary data/mediflow-state.json
  const sandboxStore = new MediFlowStore({ persistEnabled: false });
  if (sharedAutoAnalysisHandler) {
    const handler = sharedAutoAnalysisHandler;
    sandboxStore.registerAutoAnalysisHandler((reasons) =>
      runWithDemoSession(demoSessionId, () => handler(reasons))
    );
  }
  demoSessionStores.set(demoSessionId, {
    store: sandboxStore,
    createdAt: now,
    lastAccessedAt: now,
  });
  return sandboxStore;
}

export function runWithDemoSession<T>(demoSessionId: string, fn: () => T): T {
  const demoStore = getOrCreateDemoStore(demoSessionId);
  return sessionContextStorage.run({ sessionKey: demoSessionId, store: demoStore }, fn);
}

export function getActiveSessionKey(): string {
  return sessionContextStorage.getStore()?.sessionKey ?? 'primary';
}

export function getActiveStore(): MediFlowStore {
  return sessionContextStorage.getStore()?.store ?? primaryStore;
}

export function disposeDemoSession(demoSessionId: string): boolean {
  const entry = demoSessionStores.get(demoSessionId);
  if (!entry) return false;
  entry.store.clearAutoAnalysisTimers();
  demoSessionStores.delete(demoSessionId);
  return true;
}

export function clearAllDemoSessions(): void {
  for (const entry of demoSessionStores.values()) {
    entry.store.clearAutoAnalysisTimers();
  }
  demoSessionStores.clear();
}

export function getActiveDemoSessionCount(): number {
  pruneExpiredDemoSessions();
  return demoSessionStores.size;
}

// Transparent session-aware Proxy: routes all store calls to the caller's isolated sandbox when
// inside a demo_evaluator session context, or to primaryStore for regular operators & read-only views.
export const store: MediFlowStore = new Proxy(primaryStore, {
  get(_target, prop) {
    if (prop === 'registerAutoAnalysisHandler') {
      return (cb: (reasons: string[]) => boolean | Promise<boolean>) => {
        const active = getActiveStore();
        if (active === primaryStore) {
          sharedAutoAnalysisHandler = cb;
          primaryStore.registerAutoAnalysisHandler(cb);
          for (const [demoId, entry] of demoSessionStores.entries()) {
            entry.store.registerAutoAnalysisHandler((reasons) =>
              runWithDemoSession(demoId, () => cb(reasons))
            );
          }
          return;
        }
        active.registerAutoAnalysisHandler(cb);
      };
    }
    const active = getActiveStore();
    const value = Reflect.get(active, prop, active);
    return typeof value === 'function' ? value.bind(active) : value;
  },
});

export { getRoute };

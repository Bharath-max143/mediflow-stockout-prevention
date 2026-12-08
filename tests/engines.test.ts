import { describe, expect, it } from 'vitest';
import {
  analyzeExpiryBatches,
  backtestMethods,
  calculateImpactMetrics,
  calculateProcurementPlan,
  calculateSafetyStock,
  forecastAllPairs,
  forecastFacilityMedicine,
  getCacheStats,
  invalidateDatasetCache,
  optimizeRedistributionPlan,
  predictHolt,
  predictSES,
  predictWMA,
  resetCacheStats,
  runDigitalTwinSimulation,
  validateTransferProposal,
} from '../server/engines.ts';
import { CRISIS_SCENARIO_IDS, createSeedDataset } from '../server/seedData.ts';

describe('Deterministic Forecasting & Safety Stock Math (Independent Verification)', () => {
  it('computes Weighted Moving Average (WMA) matching hand calculation', () => {
    // Weights 1, 2, 3 -> (10*1 + 20*2 + 30*3) / (1+2+3) = 140 / 6 = 23.333333...
    const wma = predictWMA([10, 20, 30], 3);
    expect(wma).toBeCloseTo(140 / 6, 6);
  });

  it('computes Simple Exponential Smoothing (SES) matching hand calculation', () => {
    // s0 = 10; s1 = 0.5*20 + 0.5*10 = 15; s2 = 0.5*30 + 0.5*15 = 22.5
    const ses = predictSES([10, 20, 30], 0.5);
    expect(ses).toBeCloseTo(22.5, 6);
  });

  it('computes Holt Linear Trend accurately on a linear upward series', () => {
    // Exact linear series with step +2: next value should be exactly 20
    const { next, trend } = predictHolt([10, 12, 14, 16, 18], 0.5, 0.5);
    expect(trend).toBeCloseTo(2, 5);
    expect(next).toBeCloseTo(20, 5);
  });

  it('selects HoltLinear on a strong linear trend via walk-forward backtesting', () => {
    const linearSeries = Array.from({ length: 40 }, (_, i) => 10 + i * 2);
    const bt = backtestMethods(linearSeries);
    expect(bt.bestMethod).toBe('HoltLinear');
    expect(bt.bestMape).toBeLessThan(2);
    expect(bt.methodErrors).toHaveLength(3);
  });

  it('calculates dynamic safety stock with criticality Z-score and respects floor', () => {
    // Criticality Critical => z = 1.65 (95% one-sided service level).
    // std = 4, leadTime = 4 => ceil(1.65 * 4 * sqrt(4)) = ceil(13.2) = 14
    // Min floor = 25 => must return max(14, 25, ceil(5*1.5)=8) = 25
    expect(calculateSafetyStock(5, 4, 4, 'Critical', 25)).toBe(25);
    // High std = 10, leadTime = 9 => ceil(1.65 * 10 * sqrt(9)) = ceil(49.5) = 50 > floor 20
    expect(calculateSafetyStock(5, 10, 9, 'Critical', 20)).toBe(50);
  });
});

describe('Crisis Prevention Ground Truth & 5-Pillar Engine Integrity', () => {
  it('predicts Shamshabad (FAC-08) Insulin Glargine stockout on Day 4 with 25-unit 14-day shortage', () => {
    const ds = createSeedDataset();
    const fc = forecastFacilityMedicine(
      ds,
      CRISIS_SCENARIO_IDS.recipientFacilityId,
      CRISIS_SCENARIO_IDS.medicineId
    );
    expect(fc).not.toBeNull();
    // 20 usable units @ 5/day -> depleted on Day 4; confirmed PO of 60 arrives Day 10
    // Days 5, 6, 7, 8, 9 = 5 stockout days * 5 units/day = 25-unit 14-day shortage
    expect(fc!.currentUsableInventory).toBe(20);
    expect(fc!.expectedDailyDemand).toBeCloseTo(5, 1);
    expect(fc!.stockoutInDays).toBe(4);
    expect(fc!.shortage14d).toBe(25);
    expect(fc!.riskLevel).toBe('Critical');
  });

  it('analyzes FEFO expiry sequentially without double-counting consumption across batches', () => {
    const ds = createSeedDataset();
    const donorBatches = analyzeExpiryBatches(ds, {
      facilityId: CRISIS_SCENARIO_IDS.donorFacilityId,
      medicineId: CRISIS_SCENARIO_IDS.medicineId,
    });
    expect(donorBatches.length).toBeGreaterThanOrEqual(2);
    const expiring = donorBatches.find((b) => b.batchId === CRISIS_SCENARIO_IDS.expiringBatchId)!;
    expect(expiring.daysUntilExpiry).toBe(15);
    expect(expiring.usableQty).toBe(50);
    // Donor has 150 total usable, 5/day, safety stock 30, 10d replenishment = 50 -> retention 80 -> max surplus 70, capped by batch 50
    expect(expiring.transferableSurplusQty).toBe(50);

    // Verify expired batches are strictly quarantined with zero transferable surplus
    const expired = analyzeExpiryBatches(ds, { maxDays: 0 });
    expect(expired.length).toBeGreaterThan(0);
    for (const eb of expired) {
      expect(eb.bucket).toBe('Expired');
      expect(eb.estimatedConsumedBeforeExpiry).toBe(0);
      expect(eb.estimatedWastageQty).toBe(eb.usableQty);
      expect(eb.transferableSurplusQty).toBe(0);
    }
  });

  it('recommends transferring 25 units from FAC-09 expiring batch to FAC-08 eliminating Crisis stockout', () => {
    const ds = createSeedDataset();
    const proposals = optimizeRedistributionPlan(ds, {
      scopeFacilityId: CRISIS_SCENARIO_IDS.recipientFacilityId,
      scopeMedicineId: CRISIS_SCENARIO_IDS.medicineId,
    });
    expect(proposals.length).toBe(1);
    const crisis = proposals[0]!;
    expect(crisis.sourceFacilityId).toBe(CRISIS_SCENARIO_IDS.donorFacilityId);
    expect(crisis.destinationFacilityId).toBe(CRISIS_SCENARIO_IDS.recipientFacilityId);
    expect(crisis.batchId).toBe(CRISIS_SCENARIO_IDS.expiringBatchId);
    expect(crisis.quantity).toBe(25);
    expect(crisis.donorAfterQty).toBe(125);
    expect(crisis.donorAfterQty).toBeGreaterThanOrEqual(crisis.donorSafetyStock);
    expect(crisis.validation.valid).toBe(true);

    // Apply proposal virtually and confirm FAC-08 14-day unmet shortage is completely eliminated
    ds.transferProposals.push(crisis);
    invalidateDatasetCache(ds);
    const afterFc = forecastFacilityMedicine(
      ds,
      CRISIS_SCENARIO_IDS.recipientFacilityId,
      CRISIS_SCENARIO_IDS.medicineId,
      { includeProposedTransfers: true }
    );
    expect(afterFc!.shortage14d).toBe(0);
    // 30-day demand = 150u vs 20 usable + 25 transfer + 60 PO = 105u -> exact 45u gap after Day 21 (covered by Pillar 4 procurement)
    expect(afterFc!.shortage30d).toBe(45);
    // Day 9 closes at exact 0 usable with 0 unmet demand before Day-10 confirmed PO (+60) arrives
    expect(afterFc!.stockoutInDays === null || afterFc!.stockoutInDays >= 9).toBe(true);
    expect(afterFc!.riskLevel).not.toBe('Critical');
  });

  it('enforces unoverridable Safety & Validation guardrails on invalid transfer proposals', () => {
    const ds = createSeedDataset();

    // 1. Expired batch strictly blocked
    const expiredBatch = analyzeExpiryBatches(ds, { maxDays: 0 })[0]!;
    const expCheck = validateTransferProposal(ds, {
      sourceFacilityId: expiredBatch.facilityId,
      destinationFacilityId: 'FAC-08',
      medicineId: expiredBatch.medicineId,
      batchId: expiredBatch.batchId,
      quantity: 5,
    });
    expect(expCheck.valid).toBe(false);
    expect(expCheck.errors.some((e) => /expir/i.test(e))).toBe(true);
    expect(expCheck.checks.some((c) => !c.passed && /expired/i.test(c.message))).toBe(true);

    // 2. Non-cold-chain recipient blocked for ColdChain_2_8C medicine (MED-01 Insulin)
    const nonColdFac = ds.facilities.find((f) => !f.coldChainCapable)!;
    const coldCheck = validateTransferProposal(ds, {
      sourceFacilityId: CRISIS_SCENARIO_IDS.donorFacilityId,
      destinationFacilityId: nonColdFac.id,
      medicineId: CRISIS_SCENARIO_IDS.medicineId,
      batchId: CRISIS_SCENARIO_IDS.expiringBatchId,
      quantity: 10,
    });
    expect(coldCheck.valid).toBe(false);
    expect(coldCheck.errors.some((e) => e.toLowerCase().includes('cold-chain'))).toBe(true);

    // 3. Donor safety-stock violation blocked
    const donorSafetyCheck = validateTransferProposal(ds, {
      sourceFacilityId: CRISIS_SCENARIO_IDS.donorFacilityId,
      destinationFacilityId: CRISIS_SCENARIO_IDS.recipientFacilityId,
      medicineId: CRISIS_SCENARIO_IDS.medicineId,
      batchId: CRISIS_SCENARIO_IDS.expiringBatchId,
      quantity: 140,
    });
    expect(donorSafetyCheck.valid).toBe(false);

    // 4. Negative or zero quantity blocked
    const negCheck = validateTransferProposal(ds, {
      sourceFacilityId: CRISIS_SCENARIO_IDS.donorFacilityId,
      destinationFacilityId: CRISIS_SCENARIO_IDS.recipientFacilityId,
      medicineId: CRISIS_SCENARIO_IDS.medicineId,
      batchId: CRISIS_SCENARIO_IDS.expiringBatchId,
      quantity: -5,
    });
    expect(negCheck.valid).toBe(false);
  });

  it('calculates post-redistribution procurement without double-counting incoming POs or planned transfers', () => {
    const ds = createSeedDataset();
    const transfers = optimizeRedistributionPlan(ds);
    const procurements = calculateProcurementPlan(ds, transfers);

    expect(procurements.length).toBeGreaterThan(0);
    // Verify exact post-redistribution procurement equation without double-counting incoming POs or transfers:
    // totalRequirement = ceil(daily * (leadTimeDays + 21)) + safetyStock + expiryLoss
    // grossGap = totalRequirement - (usable + incomingPO + approvedTransfers)
    // netGap = grossGap - coveredByRedistribution
    const crisisProc = procurements.find(
      (p) =>
        p.facilityId === CRISIS_SCENARIO_IDS.recipientFacilityId &&
        p.medicineId === CRISIS_SCENARIO_IDS.medicineId
    );
    expect(crisisProc).toBeDefined();
    expect(crisisProc!.coveredByRedistribution).toBe(25);
    expect(crisisProc!.netProcurementGap).toBe(
      Math.max(0, crisisProc!.grossGapQuantity - crisisProc!.coveredByRedistribution)
    );
    expect(crisisProc!.recommendedQuantity).toBe(
      Math.max(10, Math.ceil(crisisProc!.netProcurementGap / 10) * 10)
    );
  });

  it('executes isolated Digital Twin simulation without mutating live dataset and improves availability with AI intervention', () => {
    const ds = createSeedDataset();
    const beforeQtySum = ds.batches.reduce((s, b) => s + b.quantity, 0);
    const beforePoDates = ds.purchaseOrders.map((p) => p.expectedArrivalDate);

    const sim = runDigitalTwinSimulation(ds, {
      demandMultiplierPct: 140,
      seasonalWavePct: 10,
      supplierDelayDays: 5,
      transportDisruptionFactor: 1.25,
      closedFacilityId: null,
      shockMedicineId: null,
      shockFacilityId: null,
      shockInventoryDropPct: 0,
    });

    // Live dataset remains 100% untouched
    expect(ds.batches.reduce((s, b) => s + b.quantity, 0)).toBe(beforeQtySum);
    expect(ds.purchaseOrders.map((p) => p.expectedArrivalDate)).toEqual(beforePoDates);

    // Intervention reduces or equals baseline stockouts
    expect(sim.intervention.predictedStockouts).toBeLessThanOrEqual(sim.baseline.predictedStockouts);
    expect(sim.impact.stockoutDaysReduced).toBeGreaterThanOrEqual(0);
  });

  it('memoizes engine outputs via versioned cache and invalidates cleanly on mutation', () => {
    const ds = createSeedDataset();
    resetCacheStats();
    invalidateDatasetCache(ds);

    const first = forecastAllPairs(ds);
    const second = forecastAllPairs(ds);
    expect(second).toBe(first); // exact cached reference hit

    const statsAfterHit = getCacheStats();
    expect(statsAfterHit.hits).toBeGreaterThanOrEqual(1);

    // Mutate and invalidate -> must recompute fresh array
    ds.batches[0]!.quantity += 5;
    invalidateDatasetCache(ds);
    const third = forecastAllPairs(ds);
    expect(third).not.toBe(first);

    const impact1 = calculateImpactMetrics(ds, { includeProposed: true });
    const impact2 = calculateImpactMetrics(ds, { includeProposed: true });
    expect(impact2).toBe(impact1);
  });
});

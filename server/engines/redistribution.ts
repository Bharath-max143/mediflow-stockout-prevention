import type {
  NetworkDataset,
  ProcurementProposal,
  RiskLevel,
  TransferProposal,
} from '../../src/shared/types.ts';
import { addDaysIso } from '../seedData.ts';
import { analyzeExpiryBatches } from './expiry.ts';
import { forecastAllPairs } from './forecasting.ts';
import { getRoute, validateProcurementProposal, validateTransferProposal } from './validation.ts';

export function optimizeRedistributionPlan(
  dataset: NetworkDataset,
  options: {
    scopeFacilityId?: string;
    scopeMedicineId?: string;
    priorityFacilityIds?: string[];
    priorityMedicineIds?: string[];
    workflowRunId?: string;
    demandMultiplier?: number;
    seasonalWavePct?: number;
    transportCostMultiplier?: number;
    excludeFacilityId?: string | null;
  } = {}
): TransferProposal[] {
  const forecasts = forecastAllPairs(dataset, {
    demandMultiplier: options.demandMultiplier ?? 1.0,
    seasonalWavePct: options.seasonalWavePct ?? 0,
  });

  const priorityFacSet =
    options.priorityFacilityIds && options.priorityFacilityIds.length > 0
      ? new Set(options.priorityFacilityIds)
      : null;
  const priorityMedSet =
    options.priorityMedicineIds && options.priorityMedicineIds.length > 0
      ? new Set(options.priorityMedicineIds)
      : null;

  const critWeight: Record<string, number> = { Critical: 0, High: 1, Standard: 2 };
  const recipients = forecasts
    .filter((f) => {
      if (options.excludeFacilityId && f.facilityId === options.excludeFacilityId) return false;
      if (options.scopeFacilityId && f.facilityId !== options.scopeFacilityId) return false;
      if (options.scopeMedicineId && f.medicineId !== options.scopeMedicineId) return false;
      return (
        f.shortage14d > 0 ||
        (f.stockoutInDays !== null && f.stockoutInDays <= 10) ||
        f.riskLevel === 'Critical' ||
        f.riskLevel === 'High'
      );
    })
    .sort((a, b) => {
      // Elevate targets prioritized by the Supervisor Agent plan
      const aPri = (priorityFacSet?.has(a.facilityId) ? 0 : 1) + (priorityMedSet?.has(a.medicineId) ? 0 : 1);
      const bPri = (priorityFacSet?.has(b.facilityId) ? 0 : 1) + (priorityMedSet?.has(b.medicineId) ? 0 : 1);
      return (
        aPri - bPri ||
        critWeight[a.criticality] - critWeight[b.criticality] ||
        (a.stockoutInDays ?? 999) - (b.stockoutInDays ?? 999) ||
        b.shortage14d - a.shortage14d
      );
    });

  const proposals: TransferProposal[] = [];
  const batchAllocMap = new Map<string, number>();
  const donorAllocMap = new Map<string, number>();
  let counter = 1;

  const expiryAll = analyzeExpiryBatches(dataset, {
    demandMultiplier: options.demandMultiplier ?? 1.0,
  });

  for (const rec of recipients) {
    const targetGap = Math.max(
      rec.shortage14d,
      Math.ceil(
        rec.expectedDailyDemand * Math.min(10, rec.leadTimeDays) +
          rec.safetyStock -
          rec.currentUsableInventory -
          rec.approvedTransferInUnits -
          rec.incomingPOUnits
      )
    );
    const neededQty = Math.max(rec.shortage14d, targetGap);
    if (neededQty <= 0) continue;

    let remainingNeed = neededQty;
    const med = dataset.medicines.find((m) => m.id === rec.medicineId);
    if (!med) continue;

    const candidateBatches = expiryAll
      .filter((eb) => {
        if (eb.medicineId !== rec.medicineId) return false;
        if (eb.facilityId === rec.facilityId) return false;
        if (options.excludeFacilityId && eb.facilityId === options.excludeFacilityId) return false;
        if (eb.daysUntilExpiry <= med.minShelfLifeDaysOnTransfer + 1) return false;
        if (eb.transferableSurplusQty <= 0) return false;
        const route = getRoute(dataset, eb.facilityId, rec.facilityId);
        if (!route) return false;
        if (med.storageRequirement === 'ColdChain_2_8C' && !route.coldChainSupported) return false;
        return eb.daysUntilExpiry - route.transitDays >= med.minShelfLifeDaysOnTransfer;
      })
      .map((eb) => {
        const route = getRoute(dataset, eb.facilityId, rec.facilityId)!;
        const donorForecast = forecasts.find(
          (f) => f.facilityId === eb.facilityId && f.medicineId === eb.medicineId
        );
        const wastageBonus = eb.estimatedWastageQty > 0 ? -eb.estimatedWastageQty * med.unitCostInr * 0.85 : 0;
        const expiryUrgencyBonus = eb.daysUntilExpiry <= 30 ? -(35 - eb.daysUntilExpiry) * 45 : 0;
        const latePenalty =
          rec.stockoutInDays !== null && route.transitDays >= rec.stockoutInDays ? 4000 : 0;
        const transportCost = Math.round(route.costInr * (options.transportCostMultiplier ?? 1));
        const score = transportCost + latePenalty + wastageBonus + expiryUrgencyBonus;
        return { eb, route, donorForecast, transportCost, score };
      })
      .sort((a, b) => a.score - b.score);

    for (const cand of candidateBatches) {
      if (remainingNeed <= 0) break;

      const donorKey = `${cand.eb.facilityId}:${rec.medicineId}`;
      const usedOnBatch = batchAllocMap.get(cand.eb.batchId) ?? 0;
      const usedOnDonor = donorAllocMap.get(donorKey) ?? 0;

      const donorUsable = cand.donorForecast?.currentUsableInventory ?? cand.eb.usableQty;
      const donorSafety = cand.donorForecast?.safetyStock ?? 30;
      const donorDaily = cand.donorForecast?.expectedDailyDemand ?? 5;
      const donorRetention = donorSafety + Math.ceil(donorDaily * Math.min(10, med.leadTimeDays));

      const donorMinProjected14d = cand.donorForecast
        ? Math.min(...cand.donorForecast.dailyProjections.slice(0, 14).map((p) => p.projectedInventory))
        : donorUsable;
      const maxFromDonorRetention = Math.max(0, donorUsable - donorRetention - usedOnDonor);
      const maxFromDonor14d =
        (cand.donorForecast?.shortage14d ?? 0) > 0
          ? 0
          : Math.max(0, Math.floor(donorMinProjected14d - 1 - usedOnDonor));
      const maxFromDonor = Math.min(maxFromDonorRetention, maxFromDonor14d);
      const maxFromBatch = Math.max(0, cand.eb.usableQty - usedOnBatch);
      const transferable = Math.min(remainingNeed, maxFromDonor, maxFromBatch);

      if (transferable < 5 && transferable < remainingNeed) continue;
      if (transferable <= 0) continue;

      const validation = validateTransferProposal(
        dataset,
        {
          sourceFacilityId: cand.eb.facilityId,
          destinationFacilityId: rec.facilityId,
          medicineId: rec.medicineId,
          batchId: cand.eb.batchId,
          quantity: transferable,
        },
        batchAllocMap,
        donorAllocMap,
        {
          demandMultiplier: options.demandMultiplier,
          seasonalWavePct: options.seasonalWavePct,
        }
      );

      if (!validation.valid) continue;

      batchAllocMap.set(cand.eb.batchId, usedOnBatch + transferable);
      donorAllocMap.set(donorKey, usedOnDonor + transferable);

      const remainingShortage = Math.max(0, remainingNeed - transferable);
      const expirySaved = Math.min(transferable, cand.eb.estimatedWastageQty);
      const donorBefore = donorUsable - usedOnDonor;
      const donorAfter = donorBefore - transferable;

      const evidence: string[] = [
        `${rec.facilityName} holds ${rec.currentUsableInventory} usable ${med.unit} at ${rec.expectedDailyDemand}/day (${rec.methodUsed}, MAPE ${rec.backtestMape}%), projected to stock out in ${rec.stockoutInDays ?? '>30'} days.`,
        `${cand.eb.facilityName} holds ${donorBefore} usable ${med.unit} (safety stock ${donorSafety}, daily demand ${donorDaily}/day) with batch ${cand.eb.batchNumber} expiring in ${cand.eb.daysUntilExpiry} days.`,
        `Transfer of ${transferable} ${med.unit} via ${cand.route.distanceKm} km route (${cand.route.transitHours}h / ${cand.route.transitDays}d, est. ₹${cand.transportCost}) preserves donor retention (${donorAfter} >= ${donorRetention}).`,
      ];
      if (expirySaved > 0) {
        evidence.push(
          `FEFO optimization prevents ${expirySaved} ${med.unit} of potential expiry wastage (est. ₹${Math.round(expirySaved * med.unitCostInr)} saved).`
        );
      }
      if (rec.incomingPOUnits > 0) {
        evidence.push(
          `Bridges gap until ${rec.incomingPOUnits} confirmed PO units arrive, eliminating interim stockout.`
        );
      }

      const nowIso = new Date().toISOString();
      proposals.push({
        id: `TRF-${Date.now().toString(36).toUpperCase().slice(-4)}-${String(counter++).padStart(3, '0')}`,
        sourceFacilityId: cand.eb.facilityId,
        destinationFacilityId: rec.facilityId,
        medicineId: rec.medicineId,
        batchId: cand.eb.batchId,
        batchNumber: cand.eb.batchNumber,
        batchExpiryDate: cand.eb.expiryDate,
        medicineStrength: med.strength,
        medicineFormulation: med.formulation,
        quantity: transferable,
        transitHours: cand.route.transitHours,
        transitDays: cand.route.transitDays,
        estimatedTransportCostInr: cand.transportCost,
        donorBeforeQty: donorBefore,
        donorAfterQty: donorAfter,
        donorSafetyStock: donorSafety,
        recipientBeforeQty: rec.currentUsableInventory,
        recipientProjectedAfterTransfer: rec.currentUsableInventory + transferable,
        remainingShortageAfterTransfer: remainingShortage,
        expiryRiskUnitsSaved: expirySaved,
        status: 'Proposed',
        validation,
        evidence,
        reasoning: `Optimal minimum-cost FEFO transfer from ${cand.eb.facilityName} to cover ${rec.facilityName}'s predicted ${rec.shortage14d}-unit shortage while safeguarding donor safety stock.`,
        createdAt: nowIso,
        updatedAt: nowIso,
        workflowRunId: options.workflowRunId,
        transactionApplied: false,
      });

      remainingNeed -= transferable;
    }
  }

  return proposals;
}

export function calculateProcurementPlan(
  dataset: NetworkDataset,
  plannedTransfers: TransferProposal[],
  options: {
    scopeFacilityId?: string;
    scopeMedicineId?: string;
    planningHorizonDays?: number;
    workflowRunId?: string;
    demandMultiplier?: number;
    excludeFacilityId?: string | null;
  } = {}
): ProcurementProposal[] {
  const planningDays = options.planningHorizonDays ?? 21;
  const forecasts = forecastAllPairs(dataset, {
    demandMultiplier: options.demandMultiplier ?? 1.0,
  });
  const expiryAll = analyzeExpiryBatches(dataset, {
    demandMultiplier: options.demandMultiplier ?? 1.0,
  });

  const proposals: ProcurementProposal[] = [];
  let counter = 1;

  for (const fc of forecasts) {
    if (options.excludeFacilityId && fc.facilityId === options.excludeFacilityId) continue;
    if (options.scopeFacilityId && fc.facilityId !== options.scopeFacilityId) continue;
    if (options.scopeMedicineId && fc.medicineId !== options.scopeMedicineId) continue;

    const med = dataset.medicines.find((m) => m.id === fc.medicineId);
    if (!med) continue;

    const expectedExpiryLoss = expiryAll
      .filter(
        (e) =>
          e.facilityId === fc.facilityId &&
          e.medicineId === fc.medicineId &&
          e.daysUntilExpiry > 0 &&
          e.daysUntilExpiry <= fc.leadTimeDays + planningDays
      )
      .reduce((s, e) => s + e.estimatedWastageQty, 0);

    const plannedRedistIn = plannedTransfers
      .filter(
        (tp) =>
          tp.destinationFacilityId === fc.facilityId &&
          tp.medicineId === fc.medicineId &&
          tp.status === 'Proposed'
      )
      .reduce((s, tp) => s + tp.quantity, 0);

    const plannedRedistOut = plannedTransfers
      .filter(
        (tp) =>
          tp.sourceFacilityId === fc.facilityId &&
          tp.medicineId === fc.medicineId &&
          tp.status === 'Proposed'
      )
      .reduce((s, tp) => s + tp.quantity, 0);

    const totalDemandWindow = Math.ceil(fc.expectedDailyDemand * (fc.leadTimeDays + planningDays));
    const totalRequirement = totalDemandWindow + fc.safetyStock + expectedExpiryLoss + plannedRedistOut;
    const availableSupplyBeforeRedist =
      fc.currentUsableInventory + fc.incomingPOUnits + fc.approvedTransferInUnits;

    const grossGap = Math.max(0, totalRequirement - availableSupplyBeforeRedist);
    const netGap = Math.max(0, grossGap - plannedRedistIn);

    if (netGap <= 0) continue;
    if (fc.riskLevel === 'Low' && netGap < fc.safetyStock * 0.5) continue;

    const recommendedQuantity = Math.max(10, Math.ceil(netGap / 10) * 10);
    const orderLeadBuffer =
      fc.stockoutInDays !== null ? Math.max(0, fc.stockoutInDays - fc.leadTimeDays - 2) : 2;
    const recommendedOrderDate = addDaysIso(dataset.referenceDate, Math.min(3, orderLeadBuffer));
    const expectedArrivalDate = addDaysIso(recommendedOrderDate, fc.leadTimeDays);
    const estimatedCostInr = recommendedQuantity * med.unitCostInr;

    const validation = validateProcurementProposal(dataset, {
      facilityId: fc.facilityId,
      medicineId: fc.medicineId,
      recommendedQuantity,
      grossGapQuantity: grossGap,
      coveredByRedistribution: plannedRedistIn,
    });

    if (!validation.valid) continue;

    const nowIso = new Date().toISOString();
    proposals.push({
      id: `PRC-${Date.now().toString(36).toUpperCase().slice(-4)}-${String(counter++).padStart(3, '0')}`,
      facilityId: fc.facilityId,
      medicineId: fc.medicineId,
      supplierId: med.supplierId,
      recommendedQuantity,
      recommendedOrderDate,
      expectedArrivalDate,
      estimatedCostInr,
      urgency: fc.riskLevel,
      leadTimeDays: fc.leadTimeDays,
      grossGapQuantity: grossGap,
      coveredByRedistribution: plannedRedistIn,
      netProcurementGap: netGap,
      status: 'Proposed',
      validation,
      evidence: [
        `Demand over ${fc.leadTimeDays}d lead time + ${planningDays}d planning horizon = ${totalDemandWindow} ${med.unit} (+ ${fc.safetyStock} safety stock).`,
        `Supply accounted without double-counting: ${fc.currentUsableInventory} usable + ${fc.incomingPOUnits} confirmed PO + ${fc.approvedTransferInUnits} approved transfers + ${plannedRedistIn} planned redistribution.`,
        `Net remaining gap after redistribution = ${netGap} ${med.unit}; ordering ${recommendedQuantity} ${med.unit} by ${recommendedOrderDate} (arrives ${expectedArrivalDate}).`,
      ],
      reasoning:
        plannedRedistIn > 0
          ? `Redistribution covers ${plannedRedistIn} ${med.unit}; supplemental purchase of ${recommendedQuantity} ${med.unit} secures full lead-time + ${planningDays}d buffer.`
          : `No sufficient network surplus available; direct procurement of ${recommendedQuantity} ${med.unit} prevents projected stockout.`,
      createdAt: nowIso,
      updatedAt: nowIso,
      workflowRunId: options.workflowRunId,
    });
  }

  const rank: Record<RiskLevel, number> = { Critical: 0, High: 1, Medium: 2, Low: 3 };
  return proposals.sort((a, b) => rank[a.urgency] - rank[b.urgency] || b.estimatedCostInr - a.estimatedCostInr);
}

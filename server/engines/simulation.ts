import type {
  DigitalTwinParams,
  DigitalTwinResult,
  ForecastResult,
  ImpactMetrics,
  NetworkDataset,
} from '../../src/shared/types.ts';
import { addDaysIso } from '../seedData.ts';
import { getCachedOrCompute, invalidateDatasetCache } from './cache.ts';
import { analyzeExpiryBatches } from './expiry.ts';
import { forecastAllPairs } from './forecasting.ts';
import { calculateProcurementPlan, optimizeRedistributionPlan } from './redistribution.ts';

function round1(n: number): number {
  return Math.round(n * 10) / 10;
}

export function calculateImpactMetrics(
  dataset: NetworkDataset,
  options: { includeProposed?: boolean; demandMultiplier?: number; seasonalWavePct?: number } = {}
): ImpactMetrics {
  const cacheKey = `impact:${options.includeProposed !== false ? 1 : 0}:${options.demandMultiplier ?? 1}:${options.seasonalWavePct ?? 0}`;

  return getCachedOrCompute(dataset, cacheKey, () => {
    const mult = options.demandMultiplier ?? 1.0;
    const wave = options.seasonalWavePct ?? 0;

    const baselineDataset: NetworkDataset = {
      ...dataset,
      transferProposals: [],
      batches: dataset.batches.map((b) => ({ ...b, reservedQuantity: 0 })),
    };

    const baselineForecasts = forecastAllPairs(baselineDataset, {
      includeProposedTransfers: false,
      demandMultiplier: mult,
      seasonalWavePct: wave,
    });

    const interventionForecasts = forecastAllPairs(dataset, {
      includeProposedTransfers: options.includeProposed ?? true,
      demandMultiplier: mult,
      seasonalWavePct: wave,
    });

    const countStockoutDays = (fcs: ForecastResult[]) =>
      fcs.reduce(
        (sum, f) =>
          sum + f.dailyProjections.slice(0, 14).filter((p) => p.projectedInventory <= 0).length,
        0
      );

    const baselineStockoutEvents = baselineForecasts.filter((f) => f.shortage14d > 0).length;
    const interventionStockoutEvents = interventionForecasts.filter((f) => f.shortage14d > 0).length;
    const baselineStockoutDays = countStockoutDays(baselineForecasts);
    const interventionStockoutDays = countStockoutDays(interventionForecasts);

    const baselineExpiry = analyzeExpiryBatches(baselineDataset, { demandMultiplier: mult });
    const baselineExpiryWastageUnits = baselineExpiry
      .filter((e) => e.daysUntilExpiry > 0 && e.daysUntilExpiry <= 60)
      .reduce((s, e) => s + e.estimatedWastageQty, 0);

    const activeStatuses = options.includeProposed
      ? new Set(['Proposed', 'Approved', 'In Transit', 'Completed'])
      : new Set(['Approved', 'In Transit', 'Completed']);

    const activeTransfers = dataset.transferProposals.filter((t) => activeStatuses.has(t.status));
    const unitsSavedFromExpiry = activeTransfers.reduce((s, t) => s + t.expiryRiskUnitsSaved, 0);
    const interventionExpiryWastageUnits = Math.max(0, baselineExpiryWastageUnits - unitsSavedFromExpiry);

    const avoidableWastageCostInr = activeTransfers.reduce((s, t) => {
      const med = dataset.medicines.find((m) => m.id === t.medicineId);
      return s + t.expiryRiskUnitsSaved * (med?.unitCostInr ?? 0);
    }, 0);

    const transportCostInr = activeTransfers.reduce((s, t) => s + t.estimatedTransportCostInr, 0);

    const procurementCostReductionInr = activeTransfers.reduce((s, t) => {
      const med = dataset.medicines.find((m) => m.id === t.medicineId);
      return s + Math.round(t.quantity * (med?.unitCostInr ?? 0) * 0.25);
    }, 0);

    const netSimulatedSavingsInr = Math.round(
      avoidableWastageCostInr + procurementCostReductionInr - transportCostInr
    );

    const facilitiesSupported = new Set(activeTransfers.map((t) => t.destinationFacilityId)).size;
    const totalPairs = Math.max(1, baselineForecasts.length);
    const baselineAvailabilityPct = round1(
      ((totalPairs * 14 - baselineStockoutDays) / (totalPairs * 14)) * 100
    );
    const interventionAvailabilityPct = round1(
      ((totalPairs * 14 - interventionStockoutDays) / (totalPairs * 14)) * 100
    );

    return {
      baselineStockoutEvents,
      interventionStockoutEvents,
      stockoutEventsPrevented: Math.max(0, baselineStockoutEvents - interventionStockoutEvents),
      baselineStockoutDays,
      interventionStockoutDays,
      stockoutDaysReduced: Math.max(0, baselineStockoutDays - interventionStockoutDays),
      baselineExpiryWastageUnits,
      interventionExpiryWastageUnits,
      unitsSavedFromExpiry,
      avoidableWastageCostInr: Math.round(avoidableWastageCostInr),
      transportCostInr: Math.round(transportCostInr),
      procurementCostReductionInr: Math.round(procurementCostReductionInr),
      netSimulatedSavingsInr,
      facilitiesSupported,
      baselineAvailabilityPct,
      interventionAvailabilityPct,
      availabilityGainPct: round1(interventionAvailabilityPct - baselineAvailabilityPct),
      isSimulated: true,
    };
  });
}

export function runDigitalTwinSimulation(
  liveDataset: NetworkDataset,
  params: DigitalTwinParams
): DigitalTwinResult {
  const simDataset: NetworkDataset = JSON.parse(JSON.stringify(liveDataset));
  simDataset.transferProposals = [];
  simDataset.procurementProposals = [];

  if (params.supplierDelayDays > 0) {
    for (const po of simDataset.purchaseOrders) {
      if (po.status === 'Confirmed' || po.status === 'Pending' || po.status === 'Delayed') {
        po.expectedArrivalDate = addDaysIso(po.expectedArrivalDate, params.supplierDelayDays);
        po.delayDays += params.supplierDelayDays;
        po.status = 'Delayed';
      }
    }
    for (const m of simDataset.medicines) {
      m.leadTimeDays += params.supplierDelayDays;
    }
  }

  if (params.transportDisruptionFactor > 1) {
    for (const r of simDataset.routes) {
      r.transitHours = Math.round(r.transitHours * params.transportDisruptionFactor * 10) / 10;
      r.transitDays = Math.max(1, Math.ceil(r.transitHours / 24));
      r.costInr = Math.round(r.costInr * params.transportDisruptionFactor);
    }
  }

  if (params.shockInventoryDropPct > 0) {
    const keepRatio = Math.max(0.05, 1 - params.shockInventoryDropPct / 100);
    for (const b of simDataset.batches) {
      const medMatch = !params.shockMedicineId || b.medicineId === params.shockMedicineId;
      const facMatch = !params.shockFacilityId || b.facilityId === params.shockFacilityId;
      if (medMatch && facMatch) {
        b.quantity = Math.max(0, Math.floor(b.quantity * keepRatio));
        b.reservedQuantity = Math.min(b.reservedQuantity, b.quantity);
      }
    }
  }

  const mult = Math.max(0.5, params.demandMultiplierPct / 100);

  const baselineFcs = forecastAllPairs(simDataset, {
    includeProposedTransfers: false,
    demandMultiplier: mult,
    seasonalWavePct: params.seasonalWavePct,
  });
  const baselineExpiry = analyzeExpiryBatches(simDataset, { demandMultiplier: mult });
  const baselineProcs = calculateProcurementPlan(simDataset, [], {
    demandMultiplier: mult,
    excludeFacilityId: params.closedFacilityId,
  });

  const proposedTransfers = optimizeRedistributionPlan(simDataset, {
    demandMultiplier: mult,
    seasonalWavePct: params.seasonalWavePct,
    transportCostMultiplier: 1,
    excludeFacilityId: params.closedFacilityId,
  });
  simDataset.transferProposals = proposedTransfers;
  invalidateDatasetCache(simDataset);

  const proposedProcurements = calculateProcurementPlan(simDataset, proposedTransfers, {
    demandMultiplier: mult,
    excludeFacilityId: params.closedFacilityId,
  });

  const interventionFcs = forecastAllPairs(simDataset, {
    includeProposedTransfers: true,
    demandMultiplier: mult,
    seasonalWavePct: params.seasonalWavePct,
  });

  const impact = calculateImpactMetrics(simDataset, {
    includeProposed: true,
    demandMultiplier: mult,
    seasonalWavePct: params.seasonalWavePct,
  });

  const baselineExpCost = baselineExpiry
    .filter((e) => e.daysUntilExpiry > 0 && e.daysUntilExpiry <= 60)
    .reduce((s, e) => s + e.valueAtRiskInr, 0);

  const topAffectedItems = baselineFcs
    .filter((b) => b.shortage14d > 0 || b.riskLevel === 'Critical' || b.riskLevel === 'High')
    .slice(0, 10)
    .map((b) => {
      const iv = interventionFcs.find(
        (x) => x.facilityId === b.facilityId && x.medicineId === b.medicineId
      );
      const trfs = proposedTransfers.filter(
        (t) => t.destinationFacilityId === b.facilityId && t.medicineId === b.medicineId
      );
      const prc = proposedProcurements.find(
        (p) => p.facilityId === b.facilityId && p.medicineId === b.medicineId
      );
      const parts: string[] = [];
      if (trfs.length > 0) {
        const q = trfs.reduce((s, t) => s + t.quantity, 0);
        parts.push(`Transfer ${q} units`);
      }
      if (prc) parts.push(`Procure ${prc.recommendedQuantity} units`);
      return {
        facilityId: b.facilityId,
        facilityName: b.facilityName,
        medicineId: b.medicineId,
        medicineName: b.medicineName,
        baselineStockoutDays: b.stockoutInDays,
        interventionStockoutDays: iv?.stockoutInDays ?? null,
        baselineShortage14d: b.shortage14d,
        interventionShortage14d: iv?.shortage14d ?? 0,
        actionSummary: parts.length > 0 ? parts.join(' + ') : 'Monitor inventory',
      };
    });

  return {
    params,
    baseline: {
      predictedStockouts: baselineFcs.filter((f) => f.shortage14d > 0).length,
      criticalAlerts: baselineFcs.filter((f) => f.riskLevel === 'Critical').length,
      totalShortageUnits14d: baselineFcs.reduce((s, f) => s + f.shortage14d, 0),
      expiryWastageUnits: impact.baselineExpiryWastageUnits,
      expiryWastageCostInr: baselineExpCost,
      availabilityPct: impact.baselineAvailabilityPct,
      procurementNeededInr: baselineProcs.reduce((s, p) => s + p.estimatedCostInr, 0),
    },
    intervention: {
      predictedStockouts: interventionFcs.filter((f) => f.shortage14d > 0).length,
      criticalAlerts: interventionFcs.filter((f) => f.riskLevel === 'Critical').length,
      totalShortageUnits14d: interventionFcs.reduce((s, f) => s + f.shortage14d, 0),
      expiryWastageUnits: impact.interventionExpiryWastageUnits,
      expiryWastageCostInr: Math.max(0, baselineExpCost - impact.avoidableWastageCostInr),
      availabilityPct: impact.interventionAvailabilityPct,
      procurementNeededInr: proposedProcurements.reduce((s, p) => s + p.estimatedCostInr, 0),
      recommendedTransfersCount: proposedTransfers.length,
      recommendedTransferUnits: proposedTransfers.reduce((s, t) => s + t.quantity, 0),
      estimatedTransportCostInr: impact.transportCostInr,
      recommendedProcurementsCount: proposedProcurements.length,
    },
    impact,
    topAffectedItems,
    proposedTransfers,
    proposedProcurements,
  };
}

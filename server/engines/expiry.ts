import type {
  ExpiryBatchAnalysis,
  ExpiryBucket,
  InventoryBatch,
  NetworkDataset,
} from '../../src/shared/types.ts';
import { daysBetweenIso } from '../seedData.ts';
import { getCachedOrCompute } from './cache.ts';
import { forecastFacilityMedicine } from './forecasting.ts';

export function analyzeExpiryBatches(
  dataset: NetworkDataset,
  options: { facilityId?: string; medicineId?: string; maxDays?: number; demandMultiplier?: number } = {}
): ExpiryBatchAnalysis[] {
  const cacheKey = `exp:${options.facilityId ?? '*'}:${options.medicineId ?? '*'}:${options.maxDays ?? '*'}:${options.demandMultiplier ?? 1}`;

  return getCachedOrCompute(dataset, cacheKey, () => {
    const refDate = dataset.referenceDate;
    const mult = options.demandMultiplier ?? 1.0;

    const groups = new Map<string, InventoryBatch[]>();
    for (const b of dataset.batches) {
      if (options.facilityId && b.facilityId !== options.facilityId) continue;
      if (options.medicineId && b.medicineId !== options.medicineId) continue;
      const key = `${b.facilityId}:${b.medicineId}`;
      const arr = groups.get(key) ?? [];
      arr.push(b);
      groups.set(key, arr);
    }

    const analyses: ExpiryBatchAnalysis[] = [];

    for (const [key, groupBatches] of groups.entries()) {
      const [facilityId, medicineId] = key.split(':');
      const fac = dataset.facilities.find((f) => f.id === facilityId);
      const med = dataset.medicines.find((m) => m.id === medicineId);
      if (!fac || !med) continue;

      const forecast = forecastFacilityMedicine(dataset, facilityId, medicineId, {
        demandMultiplier: mult,
      });
      const dailyDemand = forecast?.expectedDailyDemand ?? 1;
      const safetyStock = forecast?.safetyStock ?? 20;

      const sorted = [...groupBatches].sort((a, b) => a.expiryDate.localeCompare(b.expiryDate));
      const totalUsableAllBatches = sorted.reduce(
        (s, b) =>
          s + (daysBetweenIso(refDate, b.expiryDate) > 0 ? Math.max(0, b.quantity - b.reservedQuantity) : 0),
        0
      );

      // Single forward FEFO cursor guarantees zero double-counting of future consumption across batches
      let consumptionCursorDay = 0;

      const donorRequiredHold = Math.ceil(dailyDemand * Math.min(12, med.leadTimeDays) + safetyStock);
      let remainingSurplusAllowance = Math.max(0, totalUsableAllBatches - donorRequiredHold);

      for (const b of sorted) {
        const daysUntilExpiry = daysBetweenIso(refDate, b.expiryDate);
        const usableQty = Math.max(0, b.quantity - b.reservedQuantity);

        let bucket: ExpiryBucket = '>60d';
        if (daysUntilExpiry <= 0) bucket = 'Expired';
        else if (daysUntilExpiry <= 7) bucket = '0-7d';
        else if (daysUntilExpiry <= 15) bucket = '8-15d';
        else if (daysUntilExpiry <= 30) bucket = '16-30d';
        else if (daysUntilExpiry <= 60) bucket = '31-60d';

        let estimatedConsumedBeforeExpiry: number;
        let estimatedWastageQty: number;

        if (daysUntilExpiry <= 0) {
          estimatedConsumedBeforeExpiry = 0;
          estimatedWastageQty = b.quantity;
        } else {
          const availableConsumptionDays = Math.max(0, daysUntilExpiry - consumptionCursorDay);
          const maxDemandBeforeExp = Math.floor(availableConsumptionDays * dailyDemand);
          estimatedConsumedBeforeExpiry = Math.min(usableQty, maxDemandBeforeExp);
          estimatedWastageQty = Math.max(0, usableQty - estimatedConsumedBeforeExpiry);
          if (dailyDemand > 0) {
            consumptionCursorDay += estimatedConsumedBeforeExpiry / dailyDemand;
          }
        }

        const eligibleForTransfer =
          daysUntilExpiry > med.minShelfLifeDaysOnTransfer + 1 && usableQty > 0;
        const transferableSurplusQty = eligibleForTransfer
          ? Math.min(usableQty, remainingSurplusAllowance)
          : 0;
        if (transferableSurplusQty > 0) {
          remainingSurplusAllowance = Math.max(0, remainingSurplusAllowance - transferableSurplusQty);
        }

        let recommendedAction = 'Monitor normal FEFO dispensing';
        if (bucket === 'Expired') {
          recommendedAction = 'Quarantine immediately & log expired disposal (blocked from transfer)';
        } else if (estimatedWastageQty > 0 && transferableSurplusQty > 0) {
          recommendedAction = `Prioritize redistribution of up to ${transferableSurplusQty} ${med.unit} to high-demand facilities`;
        } else if (estimatedWastageQty > 0) {
          recommendedAction = `High wastage risk (${estimatedWastageQty} ${med.unit}); prioritize internal FEFO dispense & clinical awareness`;
        } else if (daysUntilExpiry <= 30) {
          recommendedAction = 'Enforce strict FEFO dispensing queue before newer batches';
        }

        if (options.maxDays === undefined || daysUntilExpiry <= options.maxDays) {
          analyses.push({
            batchId: b.id,
            facilityId,
            facilityName: fac.name,
            medicineId,
            medicineName: med.name,
            strength: med.strength,
            formulation: med.formulation,
            batchNumber: b.batchNumber,
            expiryDate: b.expiryDate,
            daysUntilExpiry,
            bucket,
            totalQty: b.quantity,
            reservedQty: b.reservedQuantity,
            usableQty,
            unitCostInr: b.unitCostInr,
            estimatedConsumedBeforeExpiry,
            estimatedWastageQty,
            valueAtRiskInr: Math.round(estimatedWastageQty * b.unitCostInr),
            transferableSurplusQty,
            recommendedAction,
          });
        }
      }
    }

    return analyses.sort(
      (a, b) => a.daysUntilExpiry - b.daysUntilExpiry || b.valueAtRiskInr - a.valueAtRiskInr
    );
  });
}

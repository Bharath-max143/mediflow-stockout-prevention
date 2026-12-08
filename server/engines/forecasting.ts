import type {
  DailyProjectionPoint,
  ForecastMethodError,
  ForecastResult,
  NetworkDataset,
  RiskLevel,
} from '../../src/shared/types.ts';
import { addDaysIso, daysBetweenIso } from '../seedData.ts';
import { getCachedOrCompute } from './cache.ts';

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function round1(n: number): number {
  return Math.round(n * 10) / 10;
}

export function predictWMA(series: number[], window = 14): number {
  if (series.length === 0) return 0;
  const slice = series.slice(-Math.min(window, series.length));
  let weightedSum = 0;
  let weightTotal = 0;
  for (let i = 0; i < slice.length; i++) {
    const w = i + 1;
    weightedSum += slice[i] * w;
    weightTotal += w;
  }
  return weightTotal > 0 ? weightedSum / weightTotal : 0;
}

export function predictSES(series: number[], alpha = 0.25): number {
  if (series.length === 0) return 0;
  let level = series[0];
  for (let i = 1; i < series.length; i++) {
    level = alpha * series[i] + (1 - alpha) * level;
  }
  return level;
}

export function predictHolt(
  series: number[],
  alpha = 0.3,
  beta = 0.15
): { level: number; trend: number; next: number } {
  if (series.length === 0) return { level: 0, trend: 0, next: 0 };
  if (series.length < 2) {
    const v = series[0];
    return { level: v, trend: 0, next: v };
  }
  let level = series[0];
  let trend = series[1] - series[0];
  for (let i = 1; i < series.length; i++) {
    const prevLevel = level;
    level = alpha * series[i] + (1 - alpha) * (level + trend);
    trend = beta * (level - prevLevel) + (1 - beta) * trend;
  }
  return { level, trend, next: Math.max(0.1, level + trend) };
}

export function backtestMethods(series: number[]): {
  bestMethod: 'WMA' | 'SES' | 'HoltLinear';
  bestMape: number;
  methodErrors: ForecastMethodError[];
  expectedDailyDemand: number;
  demandTrendPct: number;
  residualStd: number;
} {
  const n = series.length;
  const evalStart = Math.max(15, n - 21);

  const evalMethod = (
    method: 'WMA' | 'SES' | 'HoltLinear'
  ): { mape: number; rmse: number; residuals: number[] } => {
    let absPctSum = 0;
    let sqErrSum = 0;
    let count = 0;
    const residuals: number[] = [];

    for (let t = evalStart; t < n; t++) {
      const history = series.slice(0, t);
      const pred =
        method === 'WMA'
          ? predictWMA(history, 14)
          : method === 'SES'
          ? predictSES(history, 0.25)
          : predictHolt(history, 0.3, 0.15).next;

      const actual = series[t];
      const err = actual - pred;
      residuals.push(err);
      sqErrSum += err * err;
      if (actual > 0) {
        absPctSum += Math.abs(err) / actual;
      }
      count++;
    }
    return {
      mape: count > 0 ? round2((absPctSum / count) * 100) : 0,
      rmse: count > 0 ? round2(Math.sqrt(sqErrSum / count)) : 0,
      residuals,
    };
  };

  const wmaRes = evalMethod('WMA');
  const sesRes = evalMethod('SES');
  const holtRes = evalMethod('HoltLinear');

  const methodErrors: ForecastMethodError[] = [
    { method: 'WMA', mape: wmaRes.mape, rmse: wmaRes.rmse },
    { method: 'SES', mape: sesRes.mape, rmse: sesRes.rmse },
    { method: 'HoltLinear', mape: holtRes.mape, rmse: holtRes.rmse },
  ];

  const sorted = [...methodErrors].sort((a, b) => a.rmse - b.rmse || a.mape - b.mape);
  const bestMethod = sorted[0].method;
  const bestMape = sorted[0].mape;

  const holtFull = predictHolt(series, 0.3, 0.15);
  const expectedDailyDemand =
    bestMethod === 'WMA'
      ? predictWMA(series, 14)
      : bestMethod === 'SES'
      ? predictSES(series, 0.25)
      : holtFull.next;

  const recent14 = series.slice(-14).reduce((s, v) => s + v, 0) / Math.max(1, Math.min(14, series.length));
  const prior30 =
    series.slice(-44, -14).reduce((s, v) => s + v, 0) /
    Math.max(1, Math.min(30, Math.max(1, series.length - 14)));
  const demandTrendPct = prior30 > 0 ? round1(((recent14 - prior30) / prior30) * 100) : 0;

  const chosenResiduals =
    bestMethod === 'WMA' ? wmaRes.residuals : bestMethod === 'SES' ? sesRes.residuals : holtRes.residuals;
  const meanRes = chosenResiduals.reduce((s, v) => s + v, 0) / Math.max(1, chosenResiduals.length);
  const variance =
    chosenResiduals.reduce((s, v) => s + (v - meanRes) ** 2, 0) / Math.max(1, chosenResiduals.length);
  const residualStd = round2(Math.sqrt(variance));

  return {
    bestMethod,
    bestMape,
    methodErrors,
    expectedDailyDemand: Math.max(0.1, round2(expectedDailyDemand)),
    demandTrendPct,
    residualStd,
  };
}

export function calculateSafetyStock(
  expectedDailyDemand: number,
  residualStd: number,
  leadTimeDays: number,
  criticality: 'Critical' | 'High' | 'Standard',
  minSafetyStockFloor: number
): number {
  const z = criticality === 'Critical' ? 1.65 : criticality === 'High' ? 1.28 : 1.04;
  const statisticalBuffer = Math.ceil(
    z * Math.max(residualStd, expectedDailyDemand * 0.12) * Math.sqrt(Math.max(1, leadTimeDays))
  );
  return Math.max(minSafetyStockFloor, statisticalBuffer);
}

export interface ForecastOptions {
  includeProposedTransfers?: boolean;
  demandMultiplier?: number;
  seasonalWavePct?: number;
}

export function forecastFacilityMedicine(
  dataset: NetworkDataset,
  facilityId: string,
  medicineId: string,
  options: ForecastOptions = {}
): ForecastResult | null {
  const cacheKey = `fc:${facilityId}:${medicineId}:${options.includeProposedTransfers ? 1 : 0}:${options.demandMultiplier ?? 1}:${options.seasonalWavePct ?? 0}`;

  return getCachedOrCompute(dataset, cacheKey, () => {
    const facility = dataset.facilities.find((f) => f.id === facilityId);
    const medicine = dataset.medicines.find((m) => m.id === medicineId);
    const seriesObj = dataset.consumption.find(
      (c) => c.facilityId === facilityId && c.medicineId === medicineId
    );

    if (!facility || !medicine || !seriesObj) return null;

    const refDate = dataset.referenceDate;
    const bt = backtestMethods(seriesObj.dailyValues);
    const mult = options.demandMultiplier ?? 1.0;
    const wavePct = (options.seasonalWavePct ?? 0) / 100;
    const expectedDailyDemand = round2(bt.expectedDailyDemand * mult);

    const itemBatches = dataset.batches
      .filter((b) => b.facilityId === facilityId && b.medicineId === medicineId)
      .sort((a, b) => a.expiryDate.localeCompare(b.expiryDate));

    let expiredInventory = 0;
    let reservedInventory = 0;
    let currentUsableInventory = 0;
    const simBatches: Array<{ remaining: number; expiryDay: number }> = [];

    for (const b of itemBatches) {
      const daysToExp = daysBetweenIso(refDate, b.expiryDate);
      if (daysToExp <= 0) {
        expiredInventory += b.quantity;
      } else {
        const usable = Math.max(0, b.quantity - b.reservedQuantity);
        reservedInventory += b.reservedQuantity;
        currentUsableInventory += usable;
        if (usable > 0) {
          simBatches.push({ remaining: usable, expiryDay: daysToExp });
        }
      }
    }

    const poByDay = new Map<number, number>();
    let incomingPOUnits = 0;
    for (const po of dataset.purchaseOrders) {
      if (
        po.facilityId === facilityId &&
        po.medicineId === medicineId &&
        (po.status === 'Confirmed' || po.status === 'Pending' || po.status === 'Delayed')
      ) {
        const d = daysBetweenIso(refDate, po.expectedArrivalDate);
        if (d >= 0 && d <= 30) {
          poByDay.set(d, (poByDay.get(d) ?? 0) + po.quantity);
          incomingPOUnits += po.quantity;
        }
      }
    }

    const validStatuses = options.includeProposedTransfers
      ? new Set(['Approved', 'In Transit', 'Proposed'])
      : new Set(['Approved', 'In Transit']);

    const transferInByDay = new Map<number, number>();
    const transferOutByDay = new Map<number, number>();
    let approvedTransferInUnits = 0;
    let approvedTransferOutUnits = 0;

    for (const tp of dataset.transferProposals) {
      if (tp.medicineId !== medicineId || !validStatuses.has(tp.status)) continue;
      if (tp.destinationFacilityId === facilityId) {
        const arrDay = Math.max(1, tp.transitDays);
        transferInByDay.set(arrDay, (transferInByDay.get(arrDay) ?? 0) + tp.quantity);
        approvedTransferInUnits += tp.quantity;
      }
      if (tp.sourceFacilityId === facilityId) {
        if (tp.status === 'Proposed' && options.includeProposedTransfers) {
          transferOutByDay.set(1, (transferOutByDay.get(1) ?? 0) + tp.quantity);
        }
        approvedTransferOutUnits += tp.quantity;
      }
    }

    const safetyStock = calculateSafetyStock(
      expectedDailyDemand,
      bt.residualStd * mult,
      medicine.leadTimeDays,
      medicine.criticality,
      seriesObj.minSafetyStock
    );

    const dailyProjections: DailyProjectionPoint[] = [];
    let cumulativeShortage7 = 0;
    let cumulativeShortage14 = 0;
    let cumulativeShortage30 = 0;
    let stockoutInDays: number | null = null;

    for (let day = 1; day <= 30; day++) {
      const date = addDaysIso(refDate, day);
      const incomingPO = poByDay.get(day) ?? 0;
      const incomingTransfer = transferInByDay.get(day) ?? 0;
      const outgoingTransfer = transferOutByDay.get(day) ?? 0;

      if (incomingPO > 0) {
        simBatches.push({ remaining: incomingPO, expiryDay: day + 180 });
      }
      if (incomingTransfer > 0) {
        simBatches.push({
          remaining: incomingTransfer,
          expiryDay: day + Math.max(14, medicine.minShelfLifeDaysOnTransfer),
        });
      }
      simBatches.sort((a, b) => a.expiryDay - b.expiryDay);

      let outToDeduct = outgoingTransfer;
      for (const sb of simBatches) {
        if (outToDeduct <= 0) break;
        const take = Math.min(sb.remaining, outToDeduct);
        sb.remaining -= take;
        outToDeduct -= take;
      }

      let expiringOut = 0;
      for (const sb of simBatches) {
        if (sb.expiryDay < day && sb.remaining > 0) {
          expiringOut += sb.remaining;
          sb.remaining = 0;
        }
      }

      const seasonalFactor = wavePct > 0 ? 1 + wavePct * Math.sin((day / 30) * Math.PI) : 1;
      const dayDemand = round2(expectedDailyDemand * seasonalFactor);

      let demandLeft = dayDemand;
      for (const sb of simBatches) {
        if (demandLeft <= 0) break;
        if (sb.remaining <= 0 || sb.expiryDay < day) continue;
        const consumed = Math.min(sb.remaining, demandLeft);
        sb.remaining -= consumed;
        demandLeft -= consumed;
      }

      const unmetToday = Math.max(0, round2(demandLeft));
      const endBalance = round1(
        simBatches.reduce((s, b) => s + (b.expiryDay >= day ? b.remaining : 0), 0)
      );

      if ((endBalance <= 0 || unmetToday > 0) && stockoutInDays === null) {
        stockoutInDays = day;
      }

      if (day <= 7) cumulativeShortage7 += unmetToday;
      if (day <= 14) cumulativeShortage14 += unmetToday;
      cumulativeShortage30 += unmetToday;

      const uncertaintyBand = round1(
        1.28 * Math.max(bt.residualStd, expectedDailyDemand * 0.1) * Math.sqrt(day)
      );
      dailyProjections.push({
        day,
        date,
        projectedInventory: Math.max(0, endBalance),
        lowerBound: Math.max(0, round1(endBalance - uncertaintyBand)),
        upperBound: round1(endBalance + uncertaintyBand),
        expectedDemand: dayDemand,
        unmetDemand: unmetToday,
        incomingPO,
        incomingTransfer,
        outgoingTransfer,
        expiringOut: round1(expiringOut),
      });
    }

    const first14 = dailyProjections.slice(0, 14);
    const unmetDemandDays14 = first14.filter((p) => p.unmetDemand > 0).length;
    const zeroEndingInventoryDays14 = first14.filter((p) => p.projectedInventory <= 0).length;

    const daysOfInventoryRemaining =
      expectedDailyDemand > 0 ? round1(currentUsableInventory / expectedDailyDemand) : 999;
    const estimatedStockoutDate =
      stockoutInDays !== null ? addDaysIso(refDate, stockoutInDays) : null;
    const leadTimeRisk =
      stockoutInDays !== null && stockoutInDays <= medicine.leadTimeDays && cumulativeShortage14 > 0;

    const t = dataset.riskThresholds;
    const critLimit =
      medicine.criticality === 'Critical'
        ? Math.round(t.criticalStockoutDays * t.criticalMedMultiplier)
        : t.criticalStockoutDays;

    let riskLevel: RiskLevel = 'Low';
    if (
      (stockoutInDays !== null && stockoutInDays <= critLimit && cumulativeShortage14 > 0) ||
      currentUsableInventory <= 0
    ) {
      riskLevel = 'Critical';
    } else if (
      (stockoutInDays !== null && stockoutInDays <= t.highStockoutDays) ||
      leadTimeRisk
    ) {
      riskLevel = 'High';
    } else if (
      (stockoutInDays !== null && stockoutInDays <= t.mediumStockoutDays) ||
      currentUsableInventory < safetyStock
    ) {
      riskLevel = 'Medium';
    }

    return {
      facilityId,
      facilityName: facility.name,
      medicineId,
      medicineName: `${medicine.name} ${medicine.strength}`,
      criticality: medicine.criticality,
      methodUsed: bt.bestMethod,
      backtestMape: bt.bestMape,
      methodErrors: bt.methodErrors,
      expectedDailyDemand,
      demandTrendPct: bt.demandTrendPct,
      forecastUncertaintyStd: round2(bt.residualStd * mult),
      currentUsableInventory: Math.round(currentUsableInventory),
      reservedInventory: Math.round(reservedInventory),
      expiredInventory: Math.round(expiredInventory),
      incomingPOUnits,
      approvedTransferInUnits,
      approvedTransferOutUnits,
      safetyStock,
      daysOfInventoryRemaining,
      estimatedStockoutDate,
      stockoutInDays,
      unmetDemandDays14,
      zeroEndingInventoryDays14,
      shortage7d: Math.ceil(cumulativeShortage7),
      shortage14d: Math.ceil(cumulativeShortage14),
      shortage30d: Math.ceil(cumulativeShortage30),
      leadTimeDays: medicine.leadTimeDays,
      leadTimeRisk,
      riskLevel,
      dailyProjections,
    };
  });
}

export function forecastAllPairs(
  dataset: NetworkDataset,
  options: ForecastOptions = {}
): ForecastResult[] {
  const cacheKey = `fcAll:${options.includeProposedTransfers ? 1 : 0}:${options.demandMultiplier ?? 1}:${options.seasonalWavePct ?? 0}`;
  return getCachedOrCompute(dataset, cacheKey, () => {
    const results: ForecastResult[] = [];
    for (const c of dataset.consumption) {
      const res = forecastFacilityMedicine(dataset, c.facilityId, c.medicineId, options);
      if (res) results.push(res);
    }
    const rank: Record<RiskLevel, number> = { Critical: 0, High: 1, Medium: 2, Low: 3 };
    return results.sort(
      (a, b) =>
        rank[a.riskLevel] - rank[b.riskLevel] ||
        (a.stockoutInDays ?? 999) - (b.stockoutInDays ?? 999) ||
        b.shortage14d - a.shortage14d
    );
  });
}

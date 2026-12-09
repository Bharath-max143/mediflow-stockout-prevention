import type { Express } from 'express';
import {
  analyzeExpiryBatches,
  calculateImpactMetrics,
  forecastAllPairs,
  forecastFacilityMedicine,
  getCacheStats,
  runDigitalTwinSimulation,
} from '../engines.ts';
import { getConnectionStatus } from '../geminiAgents.ts';
import {
  ALL_AUTHENTICATED_ROLES,
  parseBody,
  requireAuth,
} from '../middleware/authMiddleware.ts';
import { CRISIS_SCENARIO_IDS } from '../seedData.ts';
import { readRateLimiter, simulationRateLimiter } from '../security/rateLimiter.ts';
import { DigitalTwinSchema } from '../security/schemas.ts';
import { getActiveDemoSessionCount, store } from '../store.ts';
import type { NetworkDataset } from '../../src/shared/types.ts';

/**
 * Reconstruct a pure pre-intervention baseline copy of the dataset with completed
 * crisis transfers reversed so baseline vs. intervention trajectories remain distinct.
 */
function buildCrisisBaselineDataset(ds: NetworkDataset): NetworkDataset {
  const { recipientFacilityId, medicineId } = CRISIS_SCENARIO_IDS;
  const completedCrisisTransfers = ds.transferProposals.filter(
    (tp) =>
      tp.destinationFacilityId === recipientFacilityId &&
      tp.medicineId === medicineId &&
      tp.status === 'Completed' &&
      tp.transactionApplied
  );

  const baselineBatches = ds.batches.map((b) => ({ ...b, reservedQuantity: 0 }));
  for (const tp of completedCrisisTransfers) {
    const srcBatch = baselineBatches.find((b) => b.id === tp.batchId);
    if (srcBatch) {
      srcBatch.quantity += tp.quantity;
    }
    const transferredDestBatch = baselineBatches.find(
      (b) =>
        b.facilityId === tp.destinationFacilityId &&
        b.medicineId === tp.medicineId &&
        (b.batchNumber === `${tp.batchNumber}-T` || b.id.startsWith('BAT-TRF-')) &&
        b.quantity > 0
    );
    if (transferredDestBatch) {
      transferredDestBatch.quantity = Math.max(0, transferredDestBatch.quantity - tp.quantity);
    }
  }

  return {
    ...ds,
    transferProposals: [],
    batches: baselineBatches.filter((b) => !(b.id.startsWith('BAT-TRF-') && b.quantity <= 0)),
  };
}

/**
 * Register health probe, network overview, forecasting, FEFO expiry, Crisis Mode telemetry,
 * isolated Digital Twin simulation, and authenticated cache telemetry routes.
 */
export function registerAnalyticsRoutes(app: Express): void {
  // Lightweight Cloud Run liveness/readiness probe (exposes zero secrets)
  app.get('/api/health', (_req, res) => {
    res.json({
      status: 'ok',
      service: 'mediflow-ai',
      timestamp: new Date().toISOString(),
      uptimeSec: Math.round(process.uptime()),
      activeDemoSessions: getActiveDemoSessionCount(),
      storageMode: 'ephemeral-json-plus-in-memory-demo-sandboxes',
    });
  });

  app.get('/api/metrics/cache', requireAuth(ALL_AUTHENTICATED_ROLES), readRateLimiter, (_req, res) => {
    res.json(getCacheStats());
  });

  app.get('/api/overview', readRateLimiter, (_req, res) => {
    res.setHeader('X-MediFlow-Data-Scope', 'synthetic-demo-read-only');
    const ds = store.getDataset();
    const kpis = store.getNetworkKpis();
    const forecasts = forecastAllPairs(ds);
    const expiryAll = analyzeExpiryBatches(ds);
    const impact = calculateImpactMetrics(ds, { includeProposed: true });

    const facilityHealth = ds.facilities.map((fac) => {
      const fcs = forecasts.filter((f) => f.facilityId === fac.id);
      const exps = expiryAll.filter((e) => e.facilityId === fac.id);
      const critCount = fcs.filter((f) => f.riskLevel === 'Critical').length;
      const highCount = fcs.filter((f) => f.riskLevel === 'High').length;
      const medCount = fcs.filter((f) => f.riskLevel === 'Medium').length;
      const lowCount = fcs.filter((f) => f.riskLevel === 'Low').length;
      const usableUnits = fcs.reduce((s, f) => s + f.currentUsableInventory, 0);
      const surplusUnits = exps.reduce((s, e) => s + e.transferableSurplusQty, 0);
      const expiring30d = exps.filter(
        (e) => e.daysUntilExpiry > 0 && e.daysUntilExpiry <= 30 && e.usableQty > 0
      ).length;
      const healthStatus =
        critCount > 0 ? 'Critical' : highCount > 0 ? 'High' : medCount > 1 ? 'Medium' : 'Low';
      return {
        ...fac,
        usableUnits,
        surplusUnits,
        expiring30d,
        critCount,
        highCount,
        medCount,
        lowCount,
        healthStatus,
      };
    });

    const buckets = ['Expired', '0-7d', '8-15d', '16-30d', '31-60d', '>60d'] as const;
    const expiryBuckets = buckets.map((bucket) => {
      const matching = expiryAll.filter((e) => e.bucket === bucket);
      return {
        bucket,
        batches: matching.length,
        usableUnits: matching.reduce((s, e) => s + e.usableQty, 0),
        wastageUnits: matching.reduce((s, e) => s + e.estimatedWastageQty, 0),
        valueAtRiskInr: matching.reduce((s, e) => s + e.valueAtRiskInr, 0),
      };
    });

    const historyTrend: Array<{
      label: string;
      historicalConsumption: number | null;
      forecastDemand: number | null;
    }> = [];
    for (let d = 60; d < 90; d++) {
      const total = ds.consumption.reduce((s, c) => s + (c.dailyValues[d] ?? 0), 0);
      historyTrend.push({
        label: `D-${90 - d}`,
        historicalConsumption: total,
        forecastDemand: null,
      });
    }
    const totalDailyForecast = Math.round(forecasts.reduce((s, f) => s + f.expectedDailyDemand, 0));
    for (let d = 1; d <= 14; d++) {
      historyTrend.push({
        label: `D+${d}`,
        historicalConsumption: null,
        forecastDemand: Math.round(totalDailyForecast * (1 + 0.03 * Math.sin(d / 3))),
      });
    }

    res.json({
      referenceDate: ds.referenceDate,
      isSimulated: true,
      kpis,
      impact,
      connection: getConnectionStatus(),
      pendingAutoTriggers: store.getPendingAutoTriggers(),
      facilities: facilityHealth,
      medicines: ds.medicines,
      suppliers: ds.suppliers,
      routes: ds.routes,
      riskThresholds: ds.riskThresholds,
      expiryBuckets,
      historyTrend,
      topCriticalForecasts: forecasts.slice(0, 12),
      transferProposals: ds.transferProposals,
      procurementProposals: ds.procurementProposals,
      purchaseOrders: ds.purchaseOrders,
      auditLog: ds.auditLog.slice(0, 40),
    });
  });

  app.get('/api/forecasts', readRateLimiter, (req, res) => {
    res.setHeader('X-MediFlow-Data-Scope', 'synthetic-demo-read-only');
    const ds = store.getDataset();
    const facilityId = typeof req.query.facilityId === 'string' ? req.query.facilityId : undefined;
    const medicineId = typeof req.query.medicineId === 'string' ? req.query.medicineId : undefined;
    const includeProposed = req.query.includeProposed === 'true';

    if (facilityId && medicineId) {
      const detail = forecastFacilityMedicine(ds, facilityId, medicineId, {
        includeProposedTransfers: includeProposed,
      });
      const series = ds.consumption.find((c) => c.facilityId === facilityId && c.medicineId === medicineId);
      res.json({ detail, history90d: series?.dailyValues ?? [] });
      return;
    }

    let list = forecastAllPairs(ds, { includeProposedTransfers: includeProposed });
    if (facilityId) list = list.filter((f) => f.facilityId === facilityId);
    if (medicineId) list = list.filter((f) => f.medicineId === medicineId);
    res.json({ forecasts: list, riskThresholds: ds.riskThresholds });
  });

  app.get('/api/expiry', readRateLimiter, (req, res) => {
    res.setHeader('X-MediFlow-Data-Scope', 'synthetic-demo-read-only');
    const ds = store.getDataset();
    let maxDays: number | undefined;
    if (req.query.maxDays !== undefined) {
      const parsed = Number(req.query.maxDays);
      if (!Number.isFinite(parsed) || parsed < 0 || parsed > 3650) {
        res.status(400).json({ error: 'maxDays query parameter must be a finite number between 0 and 3650.' });
        return;
      }
      maxDays = parsed;
    }
    const facilityId = typeof req.query.facilityId === 'string' ? req.query.facilityId : undefined;
    const medicineId = typeof req.query.medicineId === 'string' ? req.query.medicineId : undefined;
    const batches = analyzeExpiryBatches(ds, { facilityId, medicineId, maxDays });
    res.json({ batches, referenceDate: ds.referenceDate });
  });

  app.get('/api/crisis-scenario', readRateLimiter, (_req, res) => {
    res.setHeader('X-MediFlow-Data-Scope', 'synthetic-demo-read-only');
    const ds = store.getDataset();
    const { recipientFacilityId, donorFacilityId, medicineId, expiringBatchId } = CRISIS_SCENARIO_IDS;

    const recipientFacility = ds.facilities.find((f) => f.id === recipientFacilityId);
    const donorFacility = ds.facilities.find((f) => f.id === donorFacilityId);
    const medicine = ds.medicines.find((m) => m.id === medicineId);

    const activeCrisisProposal = ds.transferProposals.find(
      (tp) =>
        tp.destinationFacilityId === recipientFacilityId &&
        tp.medicineId === medicineId &&
        (tp.status === 'Proposed' || tp.status === 'Approved' || tp.status === 'In Transit')
    );
    const completedCrisisTransfers = ds.transferProposals.filter(
      (tp) =>
        tp.destinationFacilityId === recipientFacilityId &&
        tp.medicineId === medicineId &&
        tp.status === 'Completed' &&
        tp.transactionApplied
    );
    const crisisProposal = activeCrisisProposal ?? completedCrisisTransfers[0] ?? null;

    const baselineDs = buildCrisisBaselineDataset(ds);

    const recipientBaselineForecast = forecastFacilityMedicine(baselineDs, recipientFacilityId, medicineId, {
      includeProposedTransfers: false,
    });
    const recipientCurrentForecast = forecastFacilityMedicine(ds, recipientFacilityId, medicineId, {
      includeProposedTransfers: false,
    });
    const recipientWithProposedForecast = forecastFacilityMedicine(ds, recipientFacilityId, medicineId, {
      includeProposedTransfers: true,
    });
    const donorBaselineForecast = forecastFacilityMedicine(baselineDs, donorFacilityId, medicineId, {
      includeProposedTransfers: false,
    });
    const donorForecast = forecastFacilityMedicine(ds, donorFacilityId, medicineId);
    const donorExpiryBatches = analyzeExpiryBatches(ds, {
      facilityId: donorFacilityId,
      medicineId,
    });
    const baselineDonorExpiryBatches = analyzeExpiryBatches(baselineDs, {
      facilityId: donorFacilityId,
      medicineId,
    });
    const route = ds.routes.find(
      (r) => r.fromFacilityId === donorFacilityId && r.toFacilityId === recipientFacilityId
    );
    const pendingPO = ds.purchaseOrders.find(
      (po) => po.facilityId === recipientFacilityId && po.medicineId === medicineId
    );
    const crisisProcurement = ds.procurementProposals.find(
      (p) => p.facilityId === recipientFacilityId && p.medicineId === medicineId
    );
    const latestCrisisRun =
      ds.workflowRuns.find(
        (r) =>
          (r.scopeFacilityId === recipientFacilityId && r.scopeMedicineId === medicineId) ||
          (!r.scopeFacilityId && !r.scopeMedicineId)
      ) ?? null;

    const isCompleted = crisisProposal?.status === 'Completed';
    const interventionForecast = isCompleted ? recipientCurrentForecast : recipientWithProposedForecast;

    res.json({
      ids: CRISIS_SCENARIO_IDS,
      recipientFacility,
      donorFacility,
      medicine,
      route,
      pendingPO: pendingPO ?? null,
      expiringBatch: donorExpiryBatches.find((b) => b.batchId === expiringBatchId) ?? donorExpiryBatches[0] ?? null,
      baselineExpiringBatch:
        baselineDonorExpiryBatches.find((b) => b.batchId === expiringBatchId) ??
        baselineDonorExpiryBatches[0] ??
        null,
      donorExpiryBatches,
      recipientBaselineForecast,
      recipientCurrentForecast,
      recipientWithProposedForecast,
      donorBaselineForecast,
      donorForecast,
      crisisProposal,
      crisisProcurement: crisisProcurement ?? null,
      latestCrisisRun,
      metrics: {
        hasIntervention: Boolean(crisisProposal),
        baselineUnmetDemandDays14: recipientBaselineForecast?.unmetDemandDays14 ?? 0,
        interventionUnmetDemandDays14: interventionForecast?.unmetDemandDays14 ?? 0,
        baselineZeroEndingInventoryDays14: recipientBaselineForecast?.zeroEndingInventoryDays14 ?? 0,
        interventionZeroEndingInventoryDays14: interventionForecast?.zeroEndingInventoryDays14 ?? 0,
        baselineShortage14d: recipientBaselineForecast?.shortage14d ?? 0,
        interventionShortage14d: interventionForecast?.shortage14d ?? 0,
        baselineStockoutInDays: recipientBaselineForecast?.stockoutInDays ?? null,
        interventionStockoutInDays: interventionForecast?.stockoutInDays ?? null,
      },
    });
  });

  app.post('/api/digital-twin/simulate', simulationRateLimiter, (req, res) => {
    res.setHeader('X-MediFlow-Data-Scope', 'synthetic-demo-sandbox');
    const parsed = parseBody(DigitalTwinSchema, req.body ?? {}, res);
    if (!parsed.ok) return;
    const ds = store.getDataset();
    const result = runDigitalTwinSimulation(ds, parsed.data);
    res.json(result);
  });
}

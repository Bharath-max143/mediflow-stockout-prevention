import type { Express } from 'express';
import { getActiveWorkflowRun, requestStopWorkflow } from '../geminiAgents.ts';
import {
  ALL_AUTHENTICATED_ROLES,
  APPROVER_ROLES,
  getRequestOperator,
  parseBody,
  requireAuth,
  requireHumanConfirmHeader,
  sendActionResult,
} from '../middleware/authMiddleware.ts';
import { exportRateLimiter, mutationRateLimiter, readRateLimiter } from '../security/rateLimiter.ts';
import {
  AdjustBatchSchema,
  CsvImportSchema,
  DelayPoSchema,
  RiskThresholdsSchema,
} from '../security/schemas.ts';
import { store } from '../store.ts';

/**
 * Register inventory batch inspection/mutation, purchase order delay, risk thresholds,
 * CSV import/export, crisis scenario reset, and admin-only dataset reset routes.
 */
export function registerInventoryRoutes(app: Express): void {
  app.put(
    '/api/settings/thresholds',
    requireAuth(APPROVER_ROLES),
    requireHumanConfirmHeader,
    mutationRateLimiter,
    (req, res) => {
      const parsed = parseBody(RiskThresholdsSchema, req.body, res);
      if (!parsed.ok) return;
      const current = store.getDataset().riskThresholds;
      const updated = store.updateRiskThresholds(
        {
          ...parsed.data,
          criticalMedMultiplier: parsed.data.criticalMedMultiplier ?? current.criticalMedMultiplier,
        },
        getRequestOperator(req).operatorName
      );
      res.json({ ok: true, riskThresholds: updated });
    }
  );

  app.get('/api/inventory/batches', readRateLimiter, (req, res) => {
    res.setHeader('X-MediFlow-Data-Scope', 'synthetic-demo-read-only');
    const ds = store.getDataset();
    const facilityId = typeof req.query.facilityId === 'string' ? req.query.facilityId : undefined;
    const medicineId = typeof req.query.medicineId === 'string' ? req.query.medicineId : undefined;
    const facilityById = new Map(ds.facilities.map((f) => [f.id, f]));
    const medicineById = new Map(ds.medicines.map((m) => [m.id, m]));
    const batches = ds.batches
      .filter((b) => (!facilityId || b.facilityId === facilityId) && (!medicineId || b.medicineId === medicineId))
      .map((b) => {
        const fac = facilityById.get(b.facilityId);
        const med = medicineById.get(b.medicineId);
        return {
          ...b,
          facilityName: fac?.name ?? b.facilityId,
          medicineName: med?.name ?? b.medicineId,
          strength: med?.strength ?? '',
          formulation: med?.formulation ?? '',
          unit: med?.unit ?? 'units',
        };
      });
    res.json({ batches });
  });

  app.patch(
    '/api/inventory/batches/:id',
    requireAuth(APPROVER_ROLES),
    requireHumanConfirmHeader,
    mutationRateLimiter,
    (req, res) => {
      const parsed = parseBody(AdjustBatchSchema, req.body, res);
      if (!parsed.ok) return;
      sendActionResult(
        res,
        store.adjustBatchQuantity(
          String(req.params.id ?? ''),
          parsed.data.quantity,
          getRequestOperator(req).operatorName
        )
      );
    }
  );

  app.post(
    '/api/purchase-orders/:id/delay',
    requireAuth(APPROVER_ROLES),
    requireHumanConfirmHeader,
    mutationRateLimiter,
    (req, res) => {
      const parsed = parseBody(DelayPoSchema, req.body, res);
      if (!parsed.ok) return;
      sendActionResult(
        res,
        store.delayPurchaseOrder(
          String(req.params.id ?? ''),
          parsed.data.delayDays,
          getRequestOperator(req).operatorName
        )
      );
    }
  );

  app.get(
    '/api/data/export-csv',
    requireAuth(ALL_AUTHENTICATED_ROLES),
    exportRateLimiter,
    (req, res) => {
      const operator = getRequestOperator(req);
      const csv = store.exportInventoryCsv();
      store.addAudit(
        operator.operatorName,
        'INVENTORY_CSV_EXPORTED',
        'inventory',
        'ALL_BATCHES',
        `Operator "${operator.username}" (${operator.role}) exported simulated inventory CSV.`
      );
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', 'attachment; filename="mediflow-simulated-inventory.csv"');
      res.send(csv);
    }
  );

  app.post(
    '/api/data/import-csv',
    requireAuth(APPROVER_ROLES),
    requireHumanConfirmHeader,
    mutationRateLimiter,
    (req, res) => {
      const payload = typeof req.body === 'string' ? { csv: req.body } : req.body;
      const parsed = parseBody(CsvImportSchema, payload, res);
      if (!parsed.ok) return;
      const result = store.importInventoryCsv(parsed.data.csv, getRequestOperator(req).operatorName);
      res.status(result.ok ? 200 : 400).json(result);
    }
  );

  app.post(
    '/api/crisis-scenario/reset',
    requireAuth(APPROVER_ROLES),
    requireHumanConfirmHeader,
    mutationRateLimiter,
    (req, res) => {
      const existing = getActiveWorkflowRun();
      if (existing && existing.status === 'running') {
        requestStopWorkflow();
      }
      const result = store.resetCrisisScenario(getRequestOperator(req).operatorName);
      res.json(result);
    }
  );

  app.post(
    '/api/data/reset',
    requireAuth(['admin']),
    requireHumanConfirmHeader,
    mutationRateLimiter,
    (req, res) => {
      store.resetDemoData(getRequestOperator(req).operatorName);
      res.json({ ok: true, message: 'Demo dataset reset to reproducible Hyderabad seed.' });
    }
  );
}

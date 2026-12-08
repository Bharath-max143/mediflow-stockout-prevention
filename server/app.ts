import express, { type Express, type NextFunction, type Request, type Response } from 'express';
import type { ZodType } from 'zod';
import type { OperatorRole } from '../src/shared/types.ts';
import {
  analyzeExpiryBatches,
  calculateImpactMetrics,
  forecastAllPairs,
  forecastFacilityMedicine,
  getCacheStats,
  runDigitalTwinSimulation,
} from './engines.ts';
import {
  chatWithDecisionAssistant,
  disposeSessionWorkflowState,
  getActiveWorkflowRun,
  getConnectionStatus,
  listAvailableGeminiModels,
  requestStopWorkflow,
  runAutonomousWorkflow,
  testGeminiConnection,
} from './geminiAgents.ts';
import { CRISIS_SCENARIO_IDS } from './seedData.ts';
import { authService, type AuthenticatedOperator } from './security/auth.ts';
import {
  aiLayeredRateLimiter,
  aiRateLimiter,
  authRateLimiter,
  demoSessionCreateRateLimiter,
  exportRateLimiter,
  mutationRateLimiter,
  readRateLimiter,
  simulationRateLimiter,
} from './security/rateLimiter.ts';
import {
  AdjustBatchSchema,
  AssistantChatSchema,
  BootstrapAdminSchema,
  CreateOperatorSchema,
  CsvImportSchema,
  DelayPoSchema,
  DemoSessionSchema,
  DigitalTwinSchema,
  LoginSchema,
  ModifyTransferSchema,
  RejectReasonSchema,
  RiskThresholdsSchema,
  RunAgentsSchema,
} from './security/schemas.ts';
import {
  disposeDemoSession,
  getActiveDemoSessionCount,
  runWithDemoSession,
  sanitizeText,
  store,
} from './store.ts';

declare global {
  namespace Express {
    interface Request {
      operator?: AuthenticatedOperator;
    }
  }
}

function parseBody<T>(
  schema: ZodType<T>,
  body: unknown,
  res: Response
): { ok: true; data: T } | { ok: false } {
  const result = schema.safeParse(body);
  if (!result.success) {
    const issue = result.error.issues[0];
    const pathStr = issue?.path?.length ? `${issue.path.join('.')}: ` : '';
    res.status(400).json({
      error: `Invalid request payload — ${pathStr}${issue?.message ?? 'validation failed'}.`,
      issues: result.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
    });
    return { ok: false };
  }
  return { ok: true, data: result.data };
}

function extractBearerToken(req: Request): string | undefined {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) return undefined;
  return authHeader.slice(7).trim();
}

function requireAuth(allowedRoles?: OperatorRole[]) {
  return (req: Request, res: Response, next: NextFunction): void => {
    const token = extractBearerToken(req);
    if (!token) {
      res.status(401).json({
        error: 'Operator authentication required. Please sign in with valid credentials.',
      });
      return;
    }
    const session = authService.verifyToken(token);
    if (!session) {
      res.status(401).json({
        error: 'Session token is invalid, expired, or revoked. Please sign in again.',
      });
      return;
    }
    if (allowedRoles && !allowedRoles.includes(session.role)) {
      res.status(403).json({
        error: `Insufficient role permissions. Role "${session.role}" cannot perform this action (requires: ${allowedRoles.join(' or ')}).`,
      });
      return;
    }
    req.operator = session;
    next();
  };
}

function requireHumanConfirmHeader(req: Request, res: Response, next: NextFunction): void {
  if (req.headers['x-human-approval-confirmed'] !== 'true') {
    res.status(403).json({
      error:
        'Explicit human confirmation header missing. Autonomous agents cannot approve or execute inventory mutations.',
    });
    return;
  }
  next();
}

export function createApp(options?: { enableAutoAnalysis?: boolean }): Express {
  const app = express();
  // Cloud Run / reverse-proxy compatibility: accurately resolve client IP from X-Forwarded-For
  app.set('trust proxy', 1);
  app.disable('x-powered-by');
  app.use((_req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
    next();
  });
  app.use(express.json({ limit: '1mb' }));
  app.use(express.text({ type: 'text/csv', limit: '600kb' }));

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

  // Reject malformed JSON syntax cleanly with HTTP 400
  app.use((err: unknown, _req: Request, res: Response, next: NextFunction) => {
    if (err instanceof SyntaxError && 'body' in err) {
      res.status(400).json({ error: 'Malformed JSON request body.' });
      return;
    }
    next(err);
  });

  // Resolve verified demo_evaluator tokens into their isolated in-memory sandbox store
  // so every read, simulation, AI workflow, and simulated approval stays strictly session-scoped.
  app.use((req: Request, res: Response, next: NextFunction) => {
    const token = extractBearerToken(req);
    const session = token ? authService.verifyToken(token) : null;
    if (session) {
      req.operator = session;
      if (session.role === 'demo_evaluator' && session.demoSessionId) {
        res.setHeader('X-MediFlow-Session-Scope', 'isolated-demo-sandbox');
        runWithDemoSession(session.demoSessionId, () => {
          next();
        });
        return;
      }
    }
    next();
  });

  if (options?.enableAutoAnalysis !== false) {
    // Non-dropping debounced automatic analysis handler: returns false when busy so store defers triggers
    store.registerAutoAnalysisHandler((reasons) => {
      const active = getActiveWorkflowRun();
      if (active && active.status === 'running') {
        return false;
      }
      void runAutonomousWorkflow({
        objective: `Automatic re-analysis triggered by: ${reasons.join('; ')}`,
        triggerType: `Auto-Trigger (${reasons[0]})`,
      });
      return true;
    });
  }

  // ============================================================================
  // SERVER-SIDE AUTHENTICATION & RBAC ENDPOINTS
  // ============================================================================

  app.get('/api/auth/status', readRateLimiter, (_req, res) => {
    res.json(authService.getStatus());
  });

  app.post('/api/auth/bootstrap-admin', authRateLimiter, (req, res) => {
    const parsed = parseBody(BootstrapAdminSchema, req.body, res);
    if (!parsed.ok) return;

    const created = authService.bootstrapAdmin(parsed.data);
    if (!created.ok) {
      res.status(created.status).json({ error: created.error });
      return;
    }

    const auth = authService.authenticate(parsed.data.username, parsed.data.password);
    if (!auth.ok) {
      res.status(500).json({ error: 'Administrator created but token issuance failed.' });
      return;
    }

    store.addAudit(
      auth.session.operatorName,
      'ADMIN_BOOTSTRAPPED',
      'auth',
      auth.session.username,
      `First-run administrator account "${auth.session.username}" initialized using verified server setup secret.`
    );
    res.status(201).json({
      token: auth.token,
      session: auth.session,
      status: authService.getStatus(),
    });
  });

  app.post('/api/auth/login', authRateLimiter, (req, res) => {
    const parsed = parseBody(LoginSchema, req.body, res);
    if (!parsed.ok) return;

    const auth = authService.authenticate(parsed.data.username, parsed.data.password);
    if (!auth.ok) {
      res.status(401).json({ error: auth.error });
      return;
    }

    store.addAudit(
      auth.session.operatorName,
      'OPERATOR_AUTHENTICATED',
      'auth',
      `${auth.session.username}:${auth.session.role}`,
      `Operator "${auth.session.operatorName}" authenticated with server-assigned role "${auth.session.role}".`
    );
    res.json({ token: auth.token, session: auth.session });
  });

  app.post('/api/auth/demo-session', authRateLimiter, demoSessionCreateRateLimiter, (req, res) => {
    const parsed = parseBody(DemoSessionSchema, req.body ?? {}, res);
    if (!parsed.ok) return;

    const auth = authService.issueDemoSession(parsed.data.evaluatorName);
    const demoSessionId = auth.session.demoSessionId!;

    runWithDemoSession(demoSessionId, () => {
      store.addAudit(
        auth.session.operatorName,
        'DEMO_EVALUATOR_SESSION_STARTED',
        'auth',
        demoSessionId,
        `Started isolated evaluator sandbox session "${demoSessionId}" with server-assigned restricted role "demo_evaluator".`
      );
    });

    res.setHeader('X-MediFlow-Session-Scope', 'isolated-demo-sandbox');
    res.status(201).json({
      token: auth.token,
      session: auth.session,
      permissions: {
        isolatedSandbox: true,
        canRunAiAnalysis: true,
        canApproveSimulatedTransfers: true,
        canApproveSimulatedProcurement: true,
        canRunDigitalTwin: true,
        canManageUsers: false,
        canResetPrimaryDataset: false,
      },
    });
  });

  app.post('/api/auth/logout', requireAuth(), (req, res) => {
    const token = extractBearerToken(req);
    authService.revokeToken(token);
    if (req.operator!.role === 'demo_evaluator' && req.operator!.demoSessionId) {
      disposeSessionWorkflowState(req.operator!.demoSessionId);
      disposeDemoSession(req.operator!.demoSessionId);
    } else {
      store.addAudit(
        req.operator!.operatorName,
        'OPERATOR_SIGNED_OUT',
        'auth',
        req.operator!.username,
        `Operator "${req.operator!.operatorName}" signed out and revoked active session token.`
      );
    }
    res.json({ ok: true });
  });

  app.get('/api/auth/me', requireAuth(), (req, res) => {
    res.json({ session: req.operator });
  });

  app.get('/api/auth/users', requireAuth(['admin']), (_req, res) => {
    res.json({ users: authService.listUsersPublic() });
  });

  app.post('/api/auth/users', requireAuth(['admin']), mutationRateLimiter, (req, res) => {
    const parsed = parseBody(CreateOperatorSchema, req.body, res);
    if (!parsed.ok) return;

    const created = authService.createUserInternal(parsed.data);
    if (!created.ok) {
      res.status(created.status).json({ error: created.error });
      return;
    }

    store.addAudit(
      req.operator!.operatorName,
      'OPERATOR_ACCOUNT_CREATED',
      'auth',
      `${created.user.username}:${created.user.role}`,
      `Administrator created operator "${created.user.username}" (${created.user.displayName}) with role "${created.user.role}".`
    );
    res.status(201).json({
      user: {
        id: created.user.id,
        username: created.user.username,
        displayName: created.user.displayName,
        role: created.user.role,
        createdAt: created.user.createdAt,
      },
    });
  });

  // ============================================================================
  // CORE NETWORK, INVENTORY, FORECASTING & EXPIRY ENDPOINTS
  // Intentionally public read-only synthetic demo endpoints are rate-limited
  // and tagged with X-MediFlow-Data-Scope: synthetic-demo-read-only.
  // Operational telemetry (/api/metrics/cache) and bulk CSV export require login.
  // ============================================================================

  app.get(
    '/api/metrics/cache',
    requireAuth(['admin', 'approver', 'analyst', 'demo_evaluator']),
    readRateLimiter,
    (_req, res) => {
      res.json(getCacheStats());
    }
  );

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
      const expiring30d = exps.filter((e) => e.daysUntilExpiry > 0 && e.daysUntilExpiry <= 30 && e.usableQty > 0).length;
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

    const historyTrend: Array<{ label: string; historicalConsumption: number | null; forecastDemand: number | null }> =
      [];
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

  app.put(
    '/api/settings/thresholds',
    requireAuth(['admin', 'approver', 'demo_evaluator']),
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
        req.operator!.operatorName
      );
      res.json({ ok: true, riskThresholds: updated });
    }
  );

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

  app.get('/api/inventory/batches', readRateLimiter, (req, res) => {
    res.setHeader('X-MediFlow-Data-Scope', 'synthetic-demo-read-only');
    const ds = store.getDataset();
    const facilityId = typeof req.query.facilityId === 'string' ? req.query.facilityId : undefined;
    const medicineId = typeof req.query.medicineId === 'string' ? req.query.medicineId : undefined;
    const batches = ds.batches
      .filter((b) => (!facilityId || b.facilityId === facilityId) && (!medicineId || b.medicineId === medicineId))
      .map((b) => {
        const fac = ds.facilities.find((f) => f.id === b.facilityId);
        const med = ds.medicines.find((m) => m.id === b.medicineId);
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
    requireAuth(['admin', 'approver', 'demo_evaluator']),
    requireHumanConfirmHeader,
    mutationRateLimiter,
    (req, res) => {
      const parsed = parseBody(AdjustBatchSchema, req.body, res);
      if (!parsed.ok) return;
      const batchId = String(req.params.id ?? '');
      const result = store.adjustBatchQuantity(batchId, parsed.data.quantity, req.operator!.operatorName);
      if (!result.ok) {
        res.status(400).json({ error: result.error });
        return;
      }
      res.json(result);
    }
  );

  app.post(
    '/api/purchase-orders/:id/delay',
    requireAuth(['admin', 'approver', 'demo_evaluator']),
    requireHumanConfirmHeader,
    mutationRateLimiter,
    (req, res) => {
      const parsed = parseBody(DelayPoSchema, req.body, res);
      if (!parsed.ok) return;
      const poId = String(req.params.id ?? '');
      const result = store.delayPurchaseOrder(poId, parsed.data.delayDays, req.operator!.operatorName);
      if (!result.ok) {
        res.status(400).json({ error: result.error });
        return;
      }
      res.json(result);
    }
  );

  // ============================================================================
  // HUMAN-IN-THE-LOOP APPROVAL & EXECUTION ENDPOINTS (RBAC PROTECTED)
  // ============================================================================

  app.post(
    '/api/proposals/transfer/:id/modify',
    requireAuth(['admin', 'approver', 'demo_evaluator']),
    requireHumanConfirmHeader,
    mutationRateLimiter,
    (req, res) => {
      const parsed = parseBody(ModifyTransferSchema, req.body, res);
      if (!parsed.ok) return;
      const result = store.modifyTransferProposal(
        String(req.params.id ?? ''),
        parsed.data.quantity,
        req.operator!.operatorName
      );
      if (!result.ok) {
        res.status(400).json({ error: result.error });
        return;
      }
      res.json(result);
    }
  );

  app.post(
    '/api/proposals/transfer/:id/approve',
    requireAuth(['admin', 'approver', 'demo_evaluator']),
    requireHumanConfirmHeader,
    mutationRateLimiter,
    (req, res) => {
      const result = store.approveTransferProposal(String(req.params.id ?? ''), req.operator!.operatorName);
      if (!result.ok) {
        res.status(400).json({ error: result.error });
        return;
      }
      res.json(result);
    }
  );

  app.post(
    '/api/proposals/transfer/:id/dispatch',
    requireAuth(['admin', 'approver', 'demo_evaluator']),
    requireHumanConfirmHeader,
    mutationRateLimiter,
    (req, res) => {
      const result = store.dispatchTransferProposal(String(req.params.id ?? ''), req.operator!.operatorName);
      if (!result.ok) {
        res.status(400).json({ error: result.error });
        return;
      }
      res.json(result);
    }
  );

  app.post(
    '/api/proposals/transfer/:id/complete',
    requireAuth(['admin', 'approver', 'demo_evaluator']),
    requireHumanConfirmHeader,
    mutationRateLimiter,
    (req, res) => {
      const result = store.completeTransferProposal(String(req.params.id ?? ''), req.operator!.operatorName);
      if (!result.ok) {
        res.status(400).json({ error: result.error });
        return;
      }
      res.json(result);
    }
  );

  app.post(
    '/api/proposals/transfer/:id/reject',
    requireAuth(['admin', 'approver', 'demo_evaluator']),
    requireHumanConfirmHeader,
    mutationRateLimiter,
    (req, res) => {
      const parsed = parseBody(RejectReasonSchema, req.body ?? {}, res);
      if (!parsed.ok) return;
      const reason = sanitizeText(parsed.data.reason);
      const result = store.rejectOrCancelTransfer(
        String(req.params.id ?? ''),
        'Rejected',
        req.operator!.operatorName,
        reason
      );
      if (!result.ok) {
        res.status(400).json({ error: result.error });
        return;
      }
      res.json(result);
    }
  );

  app.post(
    '/api/proposals/transfer/:id/cancel',
    requireAuth(['admin', 'approver', 'demo_evaluator']),
    requireHumanConfirmHeader,
    mutationRateLimiter,
    (req, res) => {
      const parsed = parseBody(RejectReasonSchema, req.body ?? {}, res);
      if (!parsed.ok) return;
      const reason = sanitizeText(parsed.data.reason);
      const result = store.rejectOrCancelTransfer(
        String(req.params.id ?? ''),
        'Cancelled',
        req.operator!.operatorName,
        reason
      );
      if (!result.ok) {
        res.status(400).json({ error: result.error });
        return;
      }
      res.json(result);
    }
  );

  app.post(
    '/api/proposals/procurement/:id/approve',
    requireAuth(['admin', 'approver', 'demo_evaluator']),
    requireHumanConfirmHeader,
    mutationRateLimiter,
    (req, res) => {
      const result = store.approveProcurementProposal(String(req.params.id ?? ''), req.operator!.operatorName);
      if (!result.ok) {
        res.status(400).json({ error: result.error });
        return;
      }
      res.json(result);
    }
  );

  app.post(
    '/api/proposals/procurement/:id/reject',
    requireAuth(['admin', 'approver', 'demo_evaluator']),
    requireHumanConfirmHeader,
    mutationRateLimiter,
    (req, res) => {
      const result = store.rejectProcurementProposal(String(req.params.id ?? ''), req.operator!.operatorName);
      if (!result.ok) {
        res.status(400).json({ error: result.error });
        return;
      }
      res.json(result);
    }
  );

  // ============================================================================
  // CSV EXPORT, VALIDATED IMPORT & ADMIN-ONLY RESET DEMO DATA
  // ============================================================================

  app.get(
    '/api/data/export-csv',
    requireAuth(['admin', 'approver', 'analyst', 'demo_evaluator']),
    exportRateLimiter,
    (req, res) => {
      const csv = store.exportInventoryCsv();
      store.addAudit(
        req.operator!.operatorName,
        'INVENTORY_CSV_EXPORTED',
        'inventory',
        'ALL_BATCHES',
        `Operator "${req.operator!.username}" (${req.operator!.role}) exported simulated inventory CSV.`
      );
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', 'attachment; filename="mediflow-simulated-inventory.csv"');
      res.send(csv);
    }
  );

  app.post(
    '/api/data/import-csv',
    requireAuth(['admin', 'approver', 'demo_evaluator']),
    requireHumanConfirmHeader,
    mutationRateLimiter,
    (req, res) => {
      const payload = typeof req.body === 'string' ? { csv: req.body } : req.body;
      const parsed = parseBody(CsvImportSchema, payload, res);
      if (!parsed.ok) return;
      const result = store.importInventoryCsv(parsed.data.csv, req.operator!.operatorName);
      res.status(result.ok ? 200 : 400).json(result);
    }
  );

  app.post(
    '/api/data/reset',
    requireAuth(['admin']),
    requireHumanConfirmHeader,
    mutationRateLimiter,
    (req, res) => {
      store.resetDemoData(req.operator!.operatorName);
      res.json({ ok: true, message: 'Demo dataset reset to reproducible Hyderabad seed.' });
    }
  );

  // ============================================================================
  // GEMINI AI CONNECTION, MULTI-AGENT WORKFLOW, CRISIS MODE & DIGITAL TWIN
  // All AI execution & assistant routes require login + sliding-window rate limiting
  // ============================================================================

  app.get('/api/ai/status', readRateLimiter, (_req, res) => {
    res.setHeader('X-MediFlow-Data-Scope', 'synthetic-demo-read-only');
    res.json({
      connection: getConnectionStatus(),
      activeRun: getActiveWorkflowRun(),
      history: store.getDataset().workflowRuns.slice(0, 15),
    });
  });

  app.post(
    '/api/ai/test-connection',
    requireAuth(['admin', 'approver', 'analyst', 'demo_evaluator']),
    aiLayeredRateLimiter,
    async (_req, res) => {
      const status = await testGeminiConnection();
      res.json(status);
    }
  );

  app.get(
    '/api/ai/models',
    requireAuth(['admin', 'approver', 'analyst', 'demo_evaluator']),
    aiLayeredRateLimiter,
    async (_req, res) => {
      const result = await listAvailableGeminiModels();
      res.json(result);
    }
  );

  app.post(
    '/api/agents/run',
    requireAuth(['admin', 'approver', 'analyst', 'demo_evaluator']),
    aiLayeredRateLimiter,
    async (req, res) => {
      const parsed = parseBody(RunAgentsSchema, req.body ?? {}, res);
      if (!parsed.ok) return;

      const existing = getActiveWorkflowRun();
      if (existing && existing.status === 'running') {
        res.json({ started: false, alreadyRunning: true, run: existing });
        return;
      }

      const promise = runAutonomousWorkflow({
        objective: parsed.data.objective ? sanitizeText(parsed.data.objective) : undefined,
        triggerType: parsed.data.triggerType
          ? sanitizeText(parsed.data.triggerType)
          : `Manual Autonomous Analysis (${req.operator!.username})`,
        scopeFacilityId: parsed.data.scopeFacilityId,
        scopeMedicineId: parsed.data.scopeMedicineId,
      });
      await new Promise((r) => setTimeout(r, 150));
      const current = getActiveWorkflowRun();
      res.json({ started: true, run: current });
      void promise;
    }
  );

  app.post(
    '/api/agents/stop',
    requireAuth(['admin', 'approver', 'analyst', 'demo_evaluator']),
    aiRateLimiter,
    (_req, res) => {
      const stopped = requestStopWorkflow();
      res.json({ stopped, run: getActiveWorkflowRun() });
    }
  );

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

    // Build a true isolated pre-intervention Baseline dataset (no transfers applied, no reservations)
    // so before-vs-after trajectories remain distinct even after simulated transfer execution.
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
    const baselineDs = {
      ...ds,
      transferProposals: [],
      batches: baselineBatches.filter((b) => !(b.id.startsWith('BAT-TRF-') && b.quantity <= 0)),
    };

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

  app.post(
    '/api/crisis-scenario/reset',
    requireAuth(['admin', 'approver', 'demo_evaluator']),
    requireHumanConfirmHeader,
    mutationRateLimiter,
    (req, res) => {
      const existing = getActiveWorkflowRun();
      if (existing && existing.status === 'running') {
        requestStopWorkflow();
      }
      const result = store.resetCrisisScenario(req.operator!.operatorName);
      res.json(result);
    }
  );

  app.post('/api/digital-twin/simulate', simulationRateLimiter, (req, res) => {
    res.setHeader('X-MediFlow-Data-Scope', 'synthetic-demo-sandbox');
    const parsed = parseBody(DigitalTwinSchema, req.body ?? {}, res);
    if (!parsed.ok) return;
    const ds = store.getDataset();
    const result = runDigitalTwinSimulation(ds, parsed.data);
    res.json(result);
  });

  app.post(
    '/api/assistant/chat',
    requireAuth(['admin', 'approver', 'analyst', 'demo_evaluator']),
    aiLayeredRateLimiter,
    async (req, res) => {
      const parsed = parseBody(AssistantChatSchema, req.body, res);
      if (!parsed.ok) return;
      const response = await chatWithDecisionAssistant(parsed.data.question, parsed.data.history);
      res.json(response);
    }
  );

  // Return clean JSON 404 for unknown /api/* routes rather than falling through to SPA HTML
  app.use('/api', (_req, res) => {
    res.status(404).json({ error: 'API endpoint not found.' });
  });

  // Generic error handler — never leaks stack traces to clients
  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    console.error('[MediFlow API Error]', err instanceof Error ? err.message : err);
    res.status(500).json({ error: 'Internal server error processing MediFlow API request.' });
  });

  return app;
}

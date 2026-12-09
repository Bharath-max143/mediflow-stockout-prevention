import type { Express } from 'express';
import { disposeSessionWorkflowState } from '../geminiAgents.ts';
import {
  extractBearerToken,
  getRequestOperator,
  parseBody,
  requireAuth,
} from '../middleware/authMiddleware.ts';
import { authService } from '../security/auth.ts';
import {
  authRateLimiter,
  demoSessionCreateRateLimiter,
  mutationRateLimiter,
  readRateLimiter,
} from '../security/rateLimiter.ts';
import {
  BootstrapAdminSchema,
  CreateOperatorSchema,
  DemoSessionSchema,
  LoginSchema,
} from '../security/schemas.ts';
import { disposeDemoSession, runWithDemoSession, store } from '../store.ts';

/**
 * Register server-side authentication, RBAC operator management, and evaluator demo session routes.
 */
export function registerAuthRoutes(app: Express): void {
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
    const demoSessionId = auth.session.demoSessionId;
    if (!demoSessionId) {
      res.status(500).json({ error: 'Demo session identifier could not be generated.' });
      return;
    }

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
    const operator = getRequestOperator(req);
    const token = extractBearerToken(req);
    authService.revokeToken(token);
    if (operator.role === 'demo_evaluator' && operator.demoSessionId) {
      disposeSessionWorkflowState(operator.demoSessionId);
      disposeDemoSession(operator.demoSessionId);
    } else {
      store.addAudit(
        operator.operatorName,
        'OPERATOR_SIGNED_OUT',
        'auth',
        operator.username,
        `Operator "${operator.operatorName}" signed out and revoked active session token.`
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

    const operator = getRequestOperator(req);
    store.addAudit(
      operator.operatorName,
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
}

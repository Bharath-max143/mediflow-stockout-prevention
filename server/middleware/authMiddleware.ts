import type { NextFunction, Request, Response } from 'express';
import type { ZodType } from 'zod';
import type { OperatorRole } from '../../src/shared/types.ts';
import { authService, type AuthenticatedOperator } from '../security/auth.ts';
import { runWithDemoSession } from '../store.ts';

declare global {
  namespace Express {
    interface Request {
      operator?: AuthenticatedOperator;
    }
  }
}

export const ALL_AUTHENTICATED_ROLES: OperatorRole[] = [
  'admin',
  'approver',
  'analyst',
  'demo_evaluator',
];

export const APPROVER_ROLES: OperatorRole[] = ['admin', 'approver', 'demo_evaluator'];

/**
 * Parse and validate an Express request body using a strict Zod schema,
 * responding with HTTP 400 and structured field issues on failure.
 */
export function parseBody<T>(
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

/**
 * Extract a Bearer token from the Authorization header when present.
 */
export function extractBearerToken(req: Request): string | undefined {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) return undefined;
  return authHeader.slice(7).trim();
}

/**
 * Resolve verified demo_evaluator tokens into their isolated in-memory sandbox store
 * so every read, simulation, AI workflow, and simulated approval stays strictly session-scoped.
 */
export function attachSessionContext(req: Request, res: Response, next: NextFunction): void {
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
}

/**
 * Enforce authenticated Bearer token verification and optional server-assigned RBAC role checks.
 */
export function requireAuth(allowedRoles?: OperatorRole[]) {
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

/**
 * Retrieve the verified operator session attached by requireAuth without unsafe non-null assertions.
 */
export function getRequestOperator(req: Request): AuthenticatedOperator {
  if (!req.operator) {
    throw new Error('Authenticated operator missing from request context.');
  }
  return req.operator;
}

/**
 * Enforce explicit human-in-the-loop confirmation header before any inventory or approval mutation.
 */
export function requireHumanConfirmHeader(req: Request, res: Response, next: NextFunction): void {
  if (req.headers['x-human-approval-confirmed'] !== 'true') {
    res.status(403).json({
      error:
        'Explicit human confirmation header missing. Autonomous agents cannot approve or execute inventory mutations.',
    });
    return;
  }
  next();
}

/**
 * Standardize HTTP 200 vs 400 response formatting for store domain mutation results.
 */
export function sendActionResult<T extends { ok: boolean; error?: string }>(
  res: Response,
  result: T
): void {
  if (!result.ok) {
    res.status(400).json({ error: result.error ?? 'Operation failed.' });
    return;
  }
  res.json(result);
}

import type { NextFunction, Request, Response } from 'express';

interface RateLimitOptions {
  name: string;
  windowMs: number;
  maxRequests: number | ((req: Request) => number);
  keyGenerator?: (req: Request) => string;
}

const bucketsRegistry: Array<Map<string, number[]>> = [];

export function resetAllRateLimiters(): void {
  for (const map of bucketsRegistry) {
    map.clear();
  }
}

export function createRateLimiter(options: RateLimitOptions) {
  const hits = new Map<string, number[]>();
  bucketsRegistry.push(hits);

  return (req: Request, res: Response, next: NextFunction): void => {
    const now = Date.now();
    const windowStart = now - options.windowMs;
    const key = options.keyGenerator
      ? options.keyGenerator(req)
      : req.operator?.userId || req.ip || 'anonymous';
    const limit = typeof options.maxRequests === 'function' ? options.maxRequests(req) : options.maxRequests;

    const existing = hits.get(key) ?? [];
    const active = existing.filter((ts) => ts > windowStart);

    if (active.length >= limit) {
      const oldest = active[0] ?? now;
      const retryAfterSec = Math.max(1, Math.ceil((oldest + options.windowMs - now) / 1000));
      res.setHeader('Retry-After', String(retryAfterSec));
      res.setHeader('X-RateLimit-Limit', String(limit));
      res.setHeader('X-RateLimit-Remaining', '0');
      res.status(429).json({
        error: `Rate limit exceeded for ${options.name}. Please retry after ${retryAfterSec} seconds.`,
        retryAfterSec,
      });
      return;
    }

    active.push(now);
    hits.set(key, active);
    res.setHeader('X-RateLimit-Limit', String(limit));
    res.setHeader('X-RateLimit-Remaining', String(Math.max(0, limit - active.length)));
    next();
  };
}

export const authRateLimiter = createRateLimiter({
  name: 'authentication',
  windowMs: 15 * 60 * 1000,
  maxRequests: 25,
  keyGenerator: (req) => `auth:${req.ip || 'local'}`,
});

export const demoSessionCreateRateLimiter = createRateLimiter({
  name: 'demo evaluator session creation',
  windowMs: 15 * 60 * 1000,
  maxRequests: () => {
    const envVal = Number(process.env.DEMO_SESSION_CREATE_LIMIT);
    return Number.isInteger(envVal) && envVal >= 2 && envVal <= 200 ? envVal : 15;
  },
  keyGenerator: (req) => `demo-create:${req.ip || 'local'}`,
});

export const aiRateLimiter = createRateLimiter({
  name: 'AI & workflow endpoints (per-session)',
  windowMs: 5 * 60 * 1000,
  maxRequests: (req) => {
    if (req.operator?.role === 'demo_evaluator') {
      const envVal = Number(process.env.DEMO_AI_SESSION_RATE_LIMIT);
      return Number.isInteger(envVal) && envVal >= 1 && envVal <= 100 ? envVal : 20;
    }
    return 20;
  },
  keyGenerator: (req) => `ai:session:${req.operator?.demoSessionId || req.operator?.userId || req.ip || 'local'}`,
});

const demoAiPerIpRateLimiter = createRateLimiter({
  name: 'demo evaluator AI endpoints (per-IP)',
  windowMs: 5 * 60 * 1000,
  maxRequests: () => {
    const envVal = Number(process.env.DEMO_AI_IP_RATE_LIMIT);
    return Number.isInteger(envVal) && envVal >= 1 && envVal <= 200 ? envVal : 40;
  },
  keyGenerator: (req) => `ai:demo-ip:${req.ip || 'local'}`,
});

export const aiGlobalRateLimiter = createRateLimiter({
  name: 'Gemini AI API (global quota protection)',
  windowMs: 5 * 60 * 1000,
  maxRequests: () => {
    const envVal = Number(process.env.GEMINI_GLOBAL_RATE_LIMIT_MAX);
    return Number.isInteger(envVal) && envVal >= 1 && envVal <= 500 ? envVal : 120;
  },
  keyGenerator: () => 'ai:global',
});

/**
 * Layered Gemini API rate limiter:
 * 1) Per-session cap (20/5m for demo_evaluator and authenticated operators)
 * 2) Per-IP cap for demo_evaluator (40/5m) to prevent session-rotation bypass
 * 3) Global Gemini API cap across all active sessions (120/5m default)
 */
export function aiLayeredRateLimiter(req: Request, res: Response, next: NextFunction): void {
  aiRateLimiter(req, res, () => {
    if (req.operator?.role === 'demo_evaluator') {
      demoAiPerIpRateLimiter(req, res, () => {
        aiGlobalRateLimiter(req, res, next);
      });
      return;
    }
    aiGlobalRateLimiter(req, res, next);
  });
}

export const mutationRateLimiter = createRateLimiter({
  name: 'inventory & approval actions',
  windowMs: 5 * 60 * 1000,
  maxRequests: 60,
  keyGenerator: (req) => `mut:${req.operator?.userId || req.ip || 'local'}`,
});

export const simulationRateLimiter = createRateLimiter({
  name: 'Digital Twin simulations',
  windowMs: 5 * 60 * 1000,
  maxRequests: 30,
  keyGenerator: (req) => `sim:${req.operator?.userId || req.ip || 'local'}`,
});

export const exportRateLimiter = createRateLimiter({
  name: 'CSV inventory exports',
  windowMs: 5 * 60 * 1000,
  maxRequests: 20,
  keyGenerator: (req) => `exp:${req.operator?.userId || req.ip || 'local'}`,
});

export const readRateLimiter = createRateLimiter({
  name: 'read-only demo API',
  windowMs: 5 * 60 * 1000,
  maxRequests: 180,
  keyGenerator: (req) => `read:${req.operator?.demoSessionId || req.ip || 'local'}`,
});

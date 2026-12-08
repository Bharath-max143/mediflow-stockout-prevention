import type { NextFunction, Request, Response } from 'express';

interface RateLimitOptions {
  name: string;
  windowMs: number;
  maxRequests: number;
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

    const existing = hits.get(key) ?? [];
    const active = existing.filter((ts) => ts > windowStart);

    if (active.length >= options.maxRequests) {
      const oldest = active[0] ?? now;
      const retryAfterSec = Math.max(1, Math.ceil((oldest + options.windowMs - now) / 1000));
      res.setHeader('Retry-After', String(retryAfterSec));
      res.setHeader('X-RateLimit-Limit', String(options.maxRequests));
      res.setHeader('X-RateLimit-Remaining', '0');
      res.status(429).json({
        error: `Rate limit exceeded for ${options.name}. Please retry after ${retryAfterSec} seconds.`,
        retryAfterSec,
      });
      return;
    }

    active.push(now);
    hits.set(key, active);
    res.setHeader('X-RateLimit-Limit', String(options.maxRequests));
    res.setHeader('X-RateLimit-Remaining', String(Math.max(0, options.maxRequests - active.length)));
    next();
  };
}

export const authRateLimiter = createRateLimiter({
  name: 'authentication',
  windowMs: 15 * 60 * 1000,
  maxRequests: 25,
  keyGenerator: (req) => `auth:${req.ip || 'local'}`,
});

export const aiRateLimiter = createRateLimiter({
  name: 'AI & workflow endpoints',
  windowMs: 5 * 60 * 1000,
  maxRequests: 20,
  keyGenerator: (req) => `ai:${req.operator?.userId || req.ip || 'local'}`,
});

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
  keyGenerator: (req) => `read:${req.ip || 'local'}`,
});

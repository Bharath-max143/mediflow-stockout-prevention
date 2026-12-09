import express, { type Express, type NextFunction, type Request, type Response } from 'express';
import { getErrorMessage } from '../src/shared/errors.ts';
import { getActiveWorkflowRun, runAutonomousWorkflow } from './geminiAgents.ts';
import { attachSessionContext } from './middleware/authMiddleware.ts';
import { registerAiRoutes } from './routes/aiRoutes.ts';
import { registerAnalyticsRoutes } from './routes/analyticsRoutes.ts';
import { registerAuthRoutes } from './routes/authRoutes.ts';
import { registerInventoryRoutes } from './routes/inventoryRoutes.ts';
import { registerProposalRoutes } from './routes/proposalRoutes.ts';
import { store } from './store.ts';

/**
 * Create and configure the MediFlow AI Express application with security headers,
 * reverse-proxy trust, isolated demo session scoping, and modular API route registrars.
 */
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

  // Reject malformed JSON syntax cleanly with HTTP 400
  app.use((err: unknown, _req: Request, res: Response, next: NextFunction) => {
    if (err instanceof SyntaxError && 'body' in err) {
      res.status(400).json({ error: 'Malformed JSON request body.' });
      return;
    }
    next(err);
  });

  // Scope authenticated demo_evaluator sessions into isolated in-memory sandboxes
  app.use(attachSessionContext);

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

  // Register domain-segmented REST API routes
  registerAuthRoutes(app);
  registerAnalyticsRoutes(app);
  registerProposalRoutes(app);
  registerInventoryRoutes(app);
  registerAiRoutes(app);

  // Return clean JSON 404 for unknown /api/* routes rather than falling through to SPA HTML
  app.use('/api', (_req, res) => {
    res.status(404).json({ error: 'API endpoint not found.' });
  });

  // Generic error handler — never leaks stack traces to clients
  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    console.error('[MediFlow API Error]', getErrorMessage(err));
    res.status(500).json({ error: 'Internal server error processing MediFlow API request.' });
  });

  return app;
}

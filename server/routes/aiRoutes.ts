import type { Express } from 'express';
import {
  chatWithDecisionAssistant,
  getActiveWorkflowRun,
  getConnectionStatus,
  listAvailableGeminiModels,
  requestStopWorkflow,
  runAutonomousWorkflow,
  testGeminiConnection,
} from '../geminiAgents.ts';
import {
  ALL_AUTHENTICATED_ROLES,
  getRequestOperator,
  parseBody,
  requireAuth,
} from '../middleware/authMiddleware.ts';
import {
  aiLayeredRateLimiter,
  aiRateLimiter,
  readRateLimiter,
} from '../security/rateLimiter.ts';
import { AssistantChatSchema, RunAgentsSchema } from '../security/schemas.ts';
import { sanitizeText, store } from '../store.ts';

/**
 * Register Gemini connectivity probing, multi-agent workflow orchestration,
 * and conversational AI Decision Assistant routes.
 */
export function registerAiRoutes(app: Express): void {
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
    requireAuth(ALL_AUTHENTICATED_ROLES),
    aiLayeredRateLimiter,
    async (_req, res) => {
      const status = await testGeminiConnection();
      res.json(status);
    }
  );

  app.get(
    '/api/ai/models',
    requireAuth(ALL_AUTHENTICATED_ROLES),
    aiLayeredRateLimiter,
    async (_req, res) => {
      const result = await listAvailableGeminiModels();
      res.json(result);
    }
  );

  app.post(
    '/api/agents/run',
    requireAuth(ALL_AUTHENTICATED_ROLES),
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
          : `Manual Autonomous Analysis (${getRequestOperator(req).username})`,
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
    requireAuth(ALL_AUTHENTICATED_ROLES),
    aiRateLimiter,
    (_req, res) => {
      const stopped = requestStopWorkflow();
      res.json({ stopped, run: getActiveWorkflowRun() });
    }
  );

  app.post(
    '/api/assistant/chat',
    requireAuth(ALL_AUTHENTICATED_ROLES),
    aiLayeredRateLimiter,
    async (req, res) => {
      const parsed = parseBody(AssistantChatSchema, req.body, res);
      if (!parsed.ok) return;
      const response = await chatWithDecisionAssistant(parsed.data.question, parsed.data.history);
      res.json(response);
    }
  );
}

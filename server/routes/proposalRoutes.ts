import type { Express } from 'express';
import {
  APPROVER_ROLES,
  getRequestOperator,
  parseBody,
  requireAuth,
  requireHumanConfirmHeader,
  sendActionResult,
} from '../middleware/authMiddleware.ts';
import { mutationRateLimiter } from '../security/rateLimiter.ts';
import { ModifyTransferSchema, RejectReasonSchema } from '../security/schemas.ts';
import { sanitizeText, store } from '../store.ts';

/**
 * Register human-in-the-loop transfer and procurement proposal lifecycle routes.
 * Every endpoint enforces RBAC, explicit human confirmation header, and mutation rate limiting.
 */
export function registerProposalRoutes(app: Express): void {
  const approvalGuard = [
    requireAuth(APPROVER_ROLES),
    requireHumanConfirmHeader,
    mutationRateLimiter,
  ] as const;

  app.post('/api/proposals/transfer/:id/modify', ...approvalGuard, (req, res) => {
    const parsed = parseBody(ModifyTransferSchema, req.body, res);
    if (!parsed.ok) return;
    sendActionResult(
      res,
      store.modifyTransferProposal(
        String(req.params.id),
        parsed.data.quantity,
        getRequestOperator(req).operatorName
      )
    );
  });

  app.post('/api/proposals/transfer/:id/approve', ...approvalGuard, (req, res) => {
    sendActionResult(
      res,
      store.approveTransferProposal(String(req.params.id), getRequestOperator(req).operatorName)
    );
  });

  app.post('/api/proposals/transfer/:id/dispatch', ...approvalGuard, (req, res) => {
    sendActionResult(
      res,
      store.dispatchTransferProposal(String(req.params.id), getRequestOperator(req).operatorName)
    );
  });

  app.post('/api/proposals/transfer/:id/complete', ...approvalGuard, (req, res) => {
    sendActionResult(
      res,
      store.completeTransferProposal(String(req.params.id), getRequestOperator(req).operatorName)
    );
  });

  app.post('/api/proposals/transfer/:id/reject', ...approvalGuard, (req, res) => {
    const parsed = parseBody(RejectReasonSchema, req.body ?? {}, res);
    if (!parsed.ok) return;
    const reason = sanitizeText(parsed.data.reason);
    sendActionResult(
      res,
      store.rejectOrCancelTransfer(
        String(req.params.id),
        'Rejected',
        getRequestOperator(req).operatorName,
        reason
      )
    );
  });

  app.post('/api/proposals/transfer/:id/cancel', ...approvalGuard, (req, res) => {
    const parsed = parseBody(RejectReasonSchema, req.body ?? {}, res);
    if (!parsed.ok) return;
    const reason = sanitizeText(parsed.data.reason);
    sendActionResult(
      res,
      store.rejectOrCancelTransfer(
        String(req.params.id),
        'Cancelled',
        getRequestOperator(req).operatorName,
        reason
      )
    );
  });

  app.post('/api/proposals/procurement/:id/approve', ...approvalGuard, (req, res) => {
    sendActionResult(
      res,
      store.approveProcurementProposal(
        String(req.params.id),
        getRequestOperator(req).operatorName
      )
    );
  });

  app.post('/api/proposals/procurement/:id/reject', ...approvalGuard, (req, res) => {
    sendActionResult(
      res,
      store.rejectProcurementProposal(
        String(req.params.id),
        getRequestOperator(req).operatorName
      )
    );
  });
}

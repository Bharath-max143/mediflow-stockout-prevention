import { useEffect, useState } from 'react';
import { ShieldCheck, X } from 'lucide-react';
import {
  bootstrapAdminAccount,
  loginOperator,
  startDemoEvaluatorSession,
  type AuthSystemStatus,
  type OperatorSessionInfo,
} from '../lib/api';
import { getErrorMessage } from '../shared/errors';

interface OperatorAuthModalProps {
  open: boolean;
  authStatus: AuthSystemStatus | null;
  onClose: () => void;
  onAuthenticated: (session: OperatorSessionInfo, toastMessage: string) => Promise<void> | void;
}

/**
 * Server-verified Scrypt + RBAC operator sign-in, first-run administrator bootstrap,
 * and isolated Evaluator Demo Sandbox launcher modal.
 */
export function OperatorAuthModal({ open, authStatus, onClose, onAuthenticated }: OperatorAuthModalProps) {
  const [authMode, setAuthMode] = useState<'login' | 'bootstrap'>('login');
  const [usernameInput, setUsernameInput] = useState('');
  const [passwordInput, setPasswordInput] = useState('');
  const [displayNameInput, setDisplayNameInput] = useState('');
  const [setupSecretInput, setSetupSecretInput] = useState('');
  const [authSubmitting, setAuthSubmitting] = useState(false);
  const [demoStarting, setDemoStarting] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setAuthError(null);
    setPasswordInput('');
    setSetupSecretInput('');
    if (authStatus && !authStatus.hasAdminAccount && authStatus.bootstrapSecretConfigured) {
      setAuthMode('bootstrap');
    } else {
      setAuthMode('login');
    }
  }, [open, authStatus]);

  if (!open) return null;

  const handleAuthSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setAuthSubmitting(true);
    setAuthError(null);
    try {
      let sess: OperatorSessionInfo;
      let message: string;
      if (authMode === 'bootstrap') {
        sess = await bootstrapAdminAccount({
          username: usernameInput.trim(),
          displayName: displayNameInput.trim(),
          password: passwordInput,
          setupSecret: setupSecretInput,
        });
        message = `Initialized administrator "${sess.operatorName}" (${sess.role}).`;
      } else {
        sess = await loginOperator(usernameInput.trim(), passwordInput);
        message = `Signed in as ${sess.operatorName} (${sess.role}).`;
      }
      setPasswordInput('');
      setSetupSecretInput('');
      onClose();
      await onAuthenticated(sess, message);
    } catch (err) {
      setAuthError(getErrorMessage(err, 'Authentication failed'));
    } finally {
      setAuthSubmitting(false);
    }
  };

  const handleStartDemoAccess = async () => {
    setDemoStarting(true);
    setAuthError(null);
    try {
      const sess = await startDemoEvaluatorSession();
      setPasswordInput('');
      setSetupSecretInput('');
      onClose();
      await onAuthenticated(
        sess,
        `Evaluator sandbox active (${sess.operatorName}). Isolated inventory, AI analysis, simulated approvals, procurement, and Digital Twin are enabled.`
      );
    } catch (err) {
      setAuthError(getErrorMessage(err, 'Unable to start evaluator demo session'));
    } finally {
      setDemoStarting(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-slate-950/60 flex items-center justify-center p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="auth-modal-title"
    >
      <div className="w-full max-w-md rounded-xl bg-white dark:bg-[#111B2E] border border-slate-200 dark:border-slate-800 p-6 space-y-4">
        <div className="flex items-start justify-between">
          <div>
            <h2 id="auth-modal-title" className="text-base font-semibold text-slate-900 dark:text-slate-50">
              {authMode === 'bootstrap' ? 'Initialize Administrator Account' : 'Operator Sign In'}
            </h2>
            <p className="text-xs text-slate-600 dark:text-slate-400 mt-1">
              {authMode === 'bootstrap'
                ? 'First-run admin initialization requires the server-configured ADMIN_SETUP_SECRET. Roles are strictly server-assigned.'
                : 'Sign in with server-verified operator credentials. Your role (admin, approver, analyst) is assigned strictly by the server and your token stays in memory only.'}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close sign-in dialog"
            className="text-slate-500 hover:text-slate-800 dark:hover:text-slate-200 cursor-pointer"
          >
            <X className="w-4 h-4" aria-hidden="true" />
          </button>
        </div>

        {authStatus && !authStatus.hasAdminAccount && (
          <div className="flex items-center gap-1 p-1 bg-slate-100 dark:bg-slate-900 rounded-lg text-xs">
            <button
              type="button"
              onClick={() => {
                setAuthMode('login');
                setAuthError(null);
              }}
              className={`flex-1 py-1.5 rounded-md font-medium cursor-pointer ${
                authMode === 'login'
                  ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-50'
                  : 'text-slate-600 dark:text-slate-400'
              }`}
            >
              Sign In
            </button>
            <button
              type="button"
              onClick={() => {
                setAuthMode('bootstrap');
                setAuthError(null);
              }}
              className={`flex-1 py-1.5 rounded-md font-medium cursor-pointer ${
                authMode === 'bootstrap'
                  ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-50'
                  : 'text-slate-600 dark:text-slate-400'
              }`}
            >
              Initialize Admin
            </button>
          </div>
        )}

        {authMode === 'bootstrap' && authStatus && !authStatus.bootstrapSecretConfigured && (
          <div className="p-3 rounded-lg bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-900 text-xs text-amber-800 dark:text-amber-300">
            First-run admin setup is locked until <code className="font-mono">ADMIN_SETUP_SECRET</code> (min 12 chars) is configured in server environment variables, or run the documented local demo setup script (<code className="font-mono">npm run seed:demo-users</code>).
          </div>
        )}

        {/* Instant Backend-Authenticated Evaluator Sandbox Access */}
        <div className="p-3.5 rounded-lg bg-teal-50/80 dark:bg-teal-950/30 border border-teal-200 dark:border-teal-800/80 space-y-2.5">
          <div className="text-xs text-teal-950 dark:text-teal-100">
            <div className="font-semibold">Hackathon Judge &amp; Evaluator Sandbox</div>
            <p className="text-[11px] text-teal-800 dark:text-teal-300 mt-0.5">
              Launch a backend-authenticated, isolated session to run AI analysis, approve simulated transfers, test procurement, and run Digital Twin simulations—no admin password required.
            </p>
          </div>
          <button
            type="button"
            onClick={() => void handleStartDemoAccess()}
            disabled={demoStarting || authSubmitting}
            className="w-full py-2 px-3.5 text-xs font-semibold rounded-lg bg-teal-600 hover:bg-teal-700 disabled:opacity-60 text-white transition-colors cursor-pointer flex items-center justify-center gap-2"
          >
            <ShieldCheck className="w-4 h-4" aria-hidden="true" />
            {demoStarting ? 'Starting Evaluator Sandbox...' : 'Try Demo — Evaluator Access'}
          </button>
        </div>

        <div className="relative flex items-center py-0.5">
          <div className="flex-grow border-t border-slate-200 dark:border-slate-800" />
          <span className="px-2.5 text-[11px] text-slate-500 dark:text-slate-400">
            or sign in with operator credentials
          </span>
          <div className="flex-grow border-t border-slate-200 dark:border-slate-800" />
        </div>

        {authError && (
          <div
            role="alert"
            className="p-2.5 rounded-lg bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-900 text-xs text-red-700 dark:text-red-300"
          >
            {authError}
          </div>
        )}

        <form onSubmit={handleAuthSubmit} className="space-y-3">
          <div>
            <label
              htmlFor="auth-username"
              className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1"
            >
              Username
            </label>
            <input
              id="auth-username"
              type="text"
              required
              autoComplete="username"
              value={usernameInput}
              onChange={(e) => setUsernameInput(e.target.value)}
              placeholder="e.g., admin"
              className="w-full px-3 py-2 text-sm rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100"
            />
          </div>

          {authMode === 'bootstrap' && (
            <div>
              <label
                htmlFor="auth-displayname"
                className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1"
              >
                Operator Full Name
              </label>
              <input
                id="auth-displayname"
                type="text"
                required
                value={displayNameInput}
                onChange={(e) => setDisplayNameInput(e.target.value)}
                placeholder="e.g., Dr. Meera Nair"
                className="w-full px-3 py-2 text-sm rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100"
              />
            </div>
          )}

          <div>
            <label
              htmlFor="auth-password"
              className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1"
            >
              Password (min 8 characters)
            </label>
            <input
              id="auth-password"
              type="password"
              required
              minLength={8}
              autoComplete={authMode === 'bootstrap' ? 'new-password' : 'current-password'}
              value={passwordInput}
              onChange={(e) => setPasswordInput(e.target.value)}
              className="w-full px-3 py-2 text-sm rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100"
            />
          </div>

          {authMode === 'bootstrap' && (
            <div>
              <label
                htmlFor="auth-setup-secret"
                className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1"
              >
                Server Setup Secret (ADMIN_SETUP_SECRET)
              </label>
              <input
                id="auth-setup-secret"
                type="password"
                required
                minLength={12}
                value={setupSecretInput}
                onChange={(e) => setSetupSecretInput(e.target.value)}
                className="w-full px-3 py-2 text-sm rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100"
              />
            </div>
          )}

          <div className="flex justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={onClose}
              className="px-3.5 py-2 text-xs font-medium rounded-lg border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-300 cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={authSubmitting}
              className="px-4 py-2 text-xs font-medium rounded-lg bg-teal-600 hover:bg-teal-700 disabled:opacity-60 text-white cursor-pointer"
            >
              {authSubmitting
                ? 'Verifying...'
                : authMode === 'bootstrap'
                ? 'Initialize Administrator'
                : 'Sign In'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

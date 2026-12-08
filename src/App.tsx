import { useCallback, useEffect, useRef, useState } from 'react';
import {
  Activity,
  Bot,
  CalendarClock,
  Cpu,
  Database,
  FlaskConical,
  LayoutDashboard,
  MapPin,
  Menu,
  Moon,
  ShieldAlert,
  ShieldCheck,
  ShoppingCart,
  Sun,
  TrendingDown,
  Truck,
  UserCheck,
  X,
} from 'lucide-react';
import type { AgentWorkflowRun, GeminiConnectionStatus } from './shared/types';
import {
  api,
  bootstrapAdminAccount,
  fetchAuthStatus,
  getOperatorSession,
  loginOperator,
  logoutOperator,
  registerUnauthorizedHandler,
  startDemoEvaluatorSession,
  type AuthSystemStatus,
  type OperatorSessionInfo,
  type OverviewPayload,
} from './lib/api';
import { CommandCenter } from './components/CommandCenter';
import { AgentControlView } from './components/AgentControlView';
import { CrisisPreventionView } from './components/CrisisPreventionView';
import { ForecastingView } from './components/ForecastingView';
import { ExpiryView } from './components/ExpiryView';
import { RedistributionView } from './components/RedistributionView';
import { ProcurementView } from './components/ProcurementView';
import { FacilityNetworkView } from './components/FacilityNetworkView';
import { DigitalTwinView } from './components/DigitalTwinView';
import { DecisionAssistantView } from './components/DecisionAssistantView';
import { DataAuditView } from './components/DataAuditView';

type TabId =
  | 'dashboard'
  | 'agents'
  | 'crisis'
  | 'forecasting'
  | 'expiry'
  | 'redistribution'
  | 'procurement'
  | 'network'
  | 'twin'
  | 'assistant'
  | 'data';

const NAV_ITEMS: Array<{ id: TabId; label: string; group: string; icon: typeof LayoutDashboard }> = [
  { id: 'dashboard', label: 'Command Center', group: 'Intelligence', icon: LayoutDashboard },
  { id: 'agents', label: 'Agent Control Center', group: 'Intelligence', icon: Cpu },
  { id: 'crisis', label: 'Crisis Prevention Mode', group: 'Intelligence', icon: ShieldAlert },
  { id: 'forecasting', label: 'Stockout Forecasting', group: 'Supply Engines', icon: TrendingDown },
  { id: 'expiry', label: 'Expiry Intelligence', group: 'Supply Engines', icon: CalendarClock },
  { id: 'redistribution', label: 'Smart Redistribution', group: 'Supply Engines', icon: Truck },
  { id: 'procurement', label: 'Procurement Planning', group: 'Supply Engines', icon: ShoppingCart },
  { id: 'network', label: 'Facility Network', group: 'Simulation & AI', icon: MapPin },
  { id: 'twin', label: 'Digital Twin & Impact', group: 'Simulation & AI', icon: FlaskConical },
  { id: 'assistant', label: 'AI Decision Assistant', group: 'Simulation & AI', icon: Bot },
  { id: 'data', label: 'Dataset & Audit Log', group: 'Governance', icon: Database },
];

export default function App() {
  const [activeTab, setActiveTab] = useState<TabId>('dashboard');
  const [darkMode, setDarkMode] = useState<boolean>(false);
  const [mobileMenuOpen, setMobileMenuOpen] = useState<boolean>(false);
  const [overview, setOverview] = useState<OverviewPayload | null>(null);
  const [connection, setConnection] = useState<GeminiConnectionStatus | null>(null);
  const [activeRun, setActiveRun] = useState<AgentWorkflowRun | null>(null);
  const [workflowHistory, setWorkflowHistory] = useState<AgentWorkflowRun[]>([]);
  const [testingConn, setTestingConn] = useState(false);
  const [refreshKey, setRefreshKey] = useState(0);

  // Server-verified Operator Session (token strictly in JS memory, never localStorage)
  const [operator, setOperator] = useState<OperatorSessionInfo | null>(getOperatorSession());
  const [authStatus, setAuthStatus] = useState<AuthSystemStatus | null>(null);
  const [authModalOpen, setAuthModalOpen] = useState(false);
  const [authMode, setAuthMode] = useState<'login' | 'bootstrap'>('login');
  const [usernameInput, setUsernameInput] = useState('');
  const [passwordInput, setPasswordInput] = useState('');
  const [displayNameInput, setDisplayNameInput] = useState('');
  const [setupSecretInput, setSetupSecretInput] = useState('');
  const [authSubmitting, setAuthSubmitting] = useState(false);
  const [demoStarting, setDemoStarting] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);

  const [toast, setToast] = useState<{ msg: string; type: 'info' | 'error' } | null>(null);
  const loadInFlightRef = useRef<Promise<void> | null>(null);
  const runStartInFlightRef = useRef(false);

  const notify = useCallback((msg: string, type: 'info' | 'error' = 'info') => {
    setToast({ msg, type });
  }, []);

  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), 5000);
    return () => clearTimeout(t);
  }, [toast]);

  useEffect(() => {
    document.documentElement.classList.toggle('dark', darkMode);
  }, [darkMode]);

  // Automatically recover when an operator or demo session expires or the server restarts
  useEffect(() => {
    registerUnauthorizedHandler(() => {
      setOperator(null);
      setAuthModalOpen(true);
      notify(
        'Your session expired or the server restarted. Sign in or click "Try Demo — Evaluator Access" to start a fresh sandbox.',
        'error'
      );
    });
    return () => registerUnauthorizedHandler(null);
  }, [notify]);

  // Escape key closes modal or mobile drawer (WCAG keyboard requirement)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (authModalOpen) setAuthModalOpen(false);
        if (mobileMenuOpen) setMobileMenuOpen(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [authModalOpen, mobileMenuOpen]);

  const loadAll = useCallback(async () => {
    if (loadInFlightRef.current) {
      return loadInFlightRef.current;
    }
    const promise = (async () => {
      try {
        const [ov, aiSt, aSt] = await Promise.all([api.getOverview(), api.getAiStatus(), fetchAuthStatus()]);
        setOverview(ov);
        setConnection(aiSt.connection);
        setActiveRun(aiSt.activeRun);
        setWorkflowHistory(aiSt.history);
        setAuthStatus(aSt);
        setRefreshKey((k) => k + 1);
      } catch (err) {
        notify(err instanceof Error ? err.message : 'Failed to load server state', 'error');
      } finally {
        loadInFlightRef.current = null;
      }
    })();
    loadInFlightRef.current = promise;
    return promise;
  }, [notify]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  // Poll live agent execution status while workflow is actively running (skip duplicate poll while Crisis view tracks its own run)
  useEffect(() => {
    if (activeRun?.status !== 'running' || activeTab === 'crisis') return;
    const interval = setInterval(async () => {
      try {
        const aiSt = await api.getAiStatus();
        setConnection(aiSt.connection);
        setActiveRun(aiSt.activeRun);
        setWorkflowHistory(aiSt.history);
        if (aiSt.activeRun?.status !== 'running') {
          const ov = await api.getOverview();
          setOverview(ov);
          setRefreshKey((k) => k + 1);
        }
      } catch {
        // ignore transient poll error
      }
    }, 1000);
    return () => clearInterval(interval);
  }, [activeRun?.status, activeTab]);

  const openAuthModal = useCallback(() => {
    setAuthError(null);
    setPasswordInput('');
    setSetupSecretInput('');
    if (authStatus && !authStatus.hasAdminAccount && authStatus.bootstrapSecretConfigured) {
      setAuthMode('bootstrap');
    } else {
      setAuthMode('login');
    }
    setAuthModalOpen(true);
  }, [authStatus]);

  const handleTestConnection = async () => {
    if (!operator) {
      openAuthModal();
      notify('Please sign in before running the Gemini capability smoke test.', 'error');
      return;
    }
    setTestingConn(true);
    try {
      const st = await api.testAiConnection();
      setConnection(st);
      if (st.connected) {
        notify(
          `Gemini API verified (${st.modelName}, structured output + function calling passed in ${st.lastLatencyMs}ms).`
        );
      } else {
        notify(st.errorMessage || 'Gemini unavailable — Algorithm-Only Fallback Mode active.', 'error');
      }
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Connection test failed', 'error');
    } finally {
      setTestingConn(false);
    }
  };

  const handleRunWorkflow = async (opts?: {
    scopeFacilityId?: string;
    scopeMedicineId?: string;
    objective?: string;
    triggerType?: string;
  }): Promise<AgentWorkflowRun | null> => {
    if (!operator) {
      openAuthModal();
      notify('Please sign in to trigger the autonomous 7-agent workflow.', 'error');
      return null;
    }
    if (runStartInFlightRef.current) {
      return activeRun;
    }
    runStartInFlightRef.current = true;
    try {
      const res = await api.runAutonomousAgents(opts);
      setActiveRun(res.run);
      notify(
        res.alreadyRunning ? 'Autonomous workflow is already executing.' : 'Autonomous 7-agent workflow started.'
      );
      if (res.run?.status !== 'running') {
        await loadAll();
      }
      return res.run;
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Failed to start autonomous workflow', 'error');
      return null;
    } finally {
      runStartInFlightRef.current = false;
    }
  };

  const handleStopWorkflow = async () => {
    if (!operator) {
      openAuthModal();
      return;
    }
    try {
      const res = await api.stopAutonomousAgents();
      setActiveRun(res.run);
      notify('Stopped autonomous agent execution.');
      await loadAll();
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Stop failed', 'error');
    }
  };

  const handleAuthSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setAuthSubmitting(true);
    setAuthError(null);
    try {
      let sess: OperatorSessionInfo;
      if (authMode === 'bootstrap') {
        sess = await bootstrapAdminAccount({
          username: usernameInput.trim(),
          displayName: displayNameInput.trim(),
          password: passwordInput,
          setupSecret: setupSecretInput,
        });
        notify(`Initialized administrator "${sess.operatorName}" (${sess.role}).`);
      } else {
        sess = await loginOperator(usernameInput.trim(), passwordInput);
        notify(`Signed in as ${sess.operatorName} (${sess.role}).`);
      }
      setOperator(sess);
      setAuthModalOpen(false);
      setPasswordInput('');
      setSetupSecretInput('');
      await loadAll();
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : 'Authentication failed');
    } finally {
      setAuthSubmitting(false);
    }
  };

  const handleStartDemoAccess = async () => {
    setDemoStarting(true);
    setAuthError(null);
    try {
      const sess = await startDemoEvaluatorSession();
      setOperator(sess);
      setAuthModalOpen(false);
      setPasswordInput('');
      setSetupSecretInput('');
      await loadAll();
      notify(
        `Evaluator sandbox active (${sess.operatorName}). Isolated inventory, AI analysis, simulated approvals, procurement, and Digital Twin are enabled.`
      );
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : 'Unable to start evaluator demo session');
    } finally {
      setDemoStarting(false);
    }
  };

  const handleSignOut = async () => {
    const wasDemo = Boolean(operator?.isDemo);
    await logoutOperator();
    setOperator(null);
    await loadAll();
    notify(
      wasDemo
        ? 'Evaluator demo session ended and isolated sandbox disposed.'
        : 'Operator session signed out and token revoked.'
    );
  };

  const canApprove =
    operator?.role === 'admin' || operator?.role === 'approver' || operator?.role === 'demo_evaluator';
  const activeNavMeta = NAV_ITEMS.find((n) => n.id === activeTab)!;

  return (
    <div className="min-h-screen flex bg-slate-50 dark:bg-[#0B1220] text-slate-900 dark:text-slate-100">
      {/* WCAG 2.1 Skip Link for Keyboard Navigation */}
      <a
        href="#main-content"
        className="sr-only focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-[100] focus:px-4 focus:py-2 focus:rounded-lg focus:bg-teal-600 focus:text-white focus:text-xs focus:font-semibold"
      >
        Skip to main content
      </a>

      {/* Mobile Sidebar Overlay */}
      {mobileMenuOpen && (
        <div
          className="fixed inset-0 z-40 bg-slate-950/60 lg:hidden"
          onClick={() => setMobileMenuOpen(false)}
          aria-hidden="true"
        />
      )}

      {/* Deep Navy Enterprise Sidebar */}
      <aside
        aria-label="Primary application navigation"
        className={`fixed lg:sticky top-0 left-0 z-50 h-screen w-64 shrink-0 bg-[#0B162C] text-slate-200 flex flex-col border-r border-slate-800/80 transition-transform duration-200 ${
          mobileMenuOpen ? 'translate-x-0' : '-translate-x-full lg:translate-x-0'
        }`}
      >
        <div className="px-5 py-5 border-b border-slate-800/80 flex items-center justify-between">
          <div>
            <div className="text-lg font-display font-bold tracking-tight text-white flex items-center gap-2">
              <Activity className="w-5 h-5 text-teal-400" aria-hidden="true" />
              MediFlow AI
            </div>
            <div className="text-[11px] text-slate-400 mt-0.5">Predict. Prevent. Protect.</div>
          </div>
          <button
            type="button"
            onClick={() => setMobileMenuOpen(false)}
            className="lg:hidden p-1 text-slate-400 hover:text-white cursor-pointer"
            aria-label="Close navigation menu"
          >
            <X className="w-5 h-5" aria-hidden="true" />
          </button>
        </div>

        <nav aria-label="MediFlow modules" className="flex-1 overflow-y-auto px-3 py-4 space-y-5">
          {['Intelligence', 'Supply Engines', 'Simulation & AI', 'Governance'].map((group) => (
            <div key={group}>
              <div className="px-3 mb-1.5 text-[11px] font-medium text-slate-400">{group}</div>
              <div className="space-y-0.5">
                {NAV_ITEMS.filter((n) => n.group === group).map((item) => {
                  const Icon = item.icon;
                  const active = activeTab === item.id;
                  return (
                    <button
                      type="button"
                      key={item.id}
                      aria-current={active ? 'page' : undefined}
                      onClick={() => {
                        setActiveTab(item.id);
                        setMobileMenuOpen(false);
                      }}
                      className={`w-full flex items-center gap-2.5 px-3 py-2 rounded-lg text-xs font-medium transition-colors whitespace-nowrap cursor-pointer ${
                        active
                          ? 'bg-teal-600/20 text-teal-300'
                          : 'text-slate-300 hover:bg-white/5 hover:text-white'
                      }`}
                    >
                      <Icon
                        className={`w-4 h-4 shrink-0 ${active ? 'text-teal-400' : 'text-slate-400'}`}
                        aria-hidden="true"
                      />
                      <span className="truncate">{item.label}</span>
                    </button>
                  );
                })}
              </div>
            </div>
          ))}
        </nav>

        <div className="px-4 py-3.5 border-t border-slate-800/80 text-[11px] text-slate-400 space-y-1">
          <div className="font-medium text-slate-300">Simulated Hyderabad Network</div>
          <div>10 Facilities · 30 Essential Medicines</div>
          <div className="text-slate-400">All records &amp; outcomes simulated</div>
        </div>
      </aside>

      {/* Main Content Workspace */}
      <div className="flex-1 min-w-0 flex flex-col">
        {/* Clean 3-Zone Top Bar */}
        <header className="sticky top-0 z-30 h-14 px-4 sm:px-6 bg-white/95 dark:bg-[#0F172A]/95 backdrop-blur border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-4">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={() => setMobileMenuOpen(true)}
              className="lg:hidden p-1.5 rounded-lg text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
              aria-label="Open navigation menu"
            >
              <Menu className="w-5 h-5" aria-hidden="true" />
            </button>
            <div className="flex items-center gap-2 text-xs text-slate-600 dark:text-slate-400 truncate">
              <span className="hidden sm:inline">{activeNavMeta.group}</span>
              <span className="hidden sm:inline" aria-hidden="true">
                /
              </span>
              <span className="font-semibold text-slate-900 dark:text-slate-100 truncate">
                {activeNavMeta.label}
              </span>
            </div>
          </div>

          <div className="flex items-center gap-2.5 shrink-0">
            {operator ? (
              <button
                type="button"
                onClick={() => void handleSignOut()}
                className="px-3 py-1.5 text-xs font-medium rounded-lg border border-emerald-300 dark:border-emerald-800 text-emerald-800 dark:text-emerald-300 bg-emerald-50/70 dark:bg-emerald-950/30 flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
                title="Click to sign out and revoke your active session token"
              >
                <UserCheck className="w-3.5 h-3.5" aria-hidden="true" />
                <span className="hidden sm:inline">
                  {operator.isDemo
                    ? `${operator.operatorName} (Sandbox)`
                    : `${operator.operatorName} (${operator.role})`}
                </span>
                <span className="sm:hidden">{operator.isDemo ? 'Demo' : operator.role}</span>
              </button>
            ) : (
              <button
                type="button"
                onClick={openAuthModal}
                className="px-3 py-1.5 text-xs font-medium rounded-lg border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-200 bg-white dark:bg-slate-900 hover:bg-slate-50 dark:hover:bg-slate-800 flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
              >
                <ShieldCheck className="w-3.5 h-3.5 text-teal-600" aria-hidden="true" />
                Operator Sign In
              </button>
            )}

            <button
              type="button"
              onClick={() => setDarkMode((d) => !d)}
              className="p-2 rounded-lg border border-slate-200 dark:border-slate-800 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
              aria-label={darkMode ? 'Switch to light theme' : 'Switch to dark theme'}
            >
              {darkMode ? <Sun className="w-4 h-4" aria-hidden="true" /> : <Moon className="w-4 h-4" aria-hidden="true" />}
            </button>
          </div>
        </header>

        {/* Accessible Feedback Region */}
        <div aria-live="polite" aria-atomic="true">
          {toast && (
            <div
              role={toast.type === 'error' ? 'alert' : 'status'}
              className={`px-6 py-2.5 text-xs font-medium flex items-center justify-between border-b ${
                toast.type === 'error'
                  ? 'bg-red-50 dark:bg-red-950/50 border-red-200 dark:border-red-900 text-red-800 dark:text-red-200'
                  : 'bg-teal-50 dark:bg-teal-950/40 border-teal-200 dark:border-teal-900 text-teal-900 dark:text-teal-200'
              }`}
            >
              <span>{toast.msg}</span>
              <button
                type="button"
                onClick={() => setToast(null)}
                className="ml-4 hover:underline cursor-pointer"
              >
                Dismiss
              </button>
            </div>
          )}
        </div>

        {/* Active View Viewport */}
        <main id="main-content" tabIndex={-1} className="flex-1 p-4 sm:p-6 lg:p-8 max-w-[1440px] w-full mx-auto">
          {!overview ? (
            <div className="space-y-4" aria-busy="true" aria-label="Loading MediFlow telemetry">
              <div className="h-8 w-64 rounded bg-slate-200 dark:bg-slate-800 animate-pulse" />
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                {[1, 2, 3, 4, 5, 6].map((i) => (
                  <div key={i} className="h-24 rounded-xl bg-slate-200/70 dark:bg-slate-800/60 animate-pulse" />
                ))}
              </div>
            </div>
          ) : (
            <>
              {activeTab === 'dashboard' && (
                <CommandCenter
                  overview={overview}
                  onNavigate={(tab) => setActiveTab(tab as TabId)}
                  onRunAgents={() => {
                    setActiveTab('agents');
                    void handleRunWorkflow({});
                  }}
                  agentsRunning={activeRun?.status === 'running'}
                />
              )}

              {activeTab === 'agents' && connection && (
                <AgentControlView
                  overview={overview}
                  connection={connection}
                  activeRun={activeRun}
                  history={workflowHistory}
                  onTestConnection={handleTestConnection}
                  onRunWorkflow={async (opts) => {
                    await handleRunWorkflow(opts);
                  }}
                  onStopWorkflow={handleStopWorkflow}
                  testingConnection={testingConn}
                />
              )}

              {activeTab === 'crisis' && (
                <CrisisPreventionView
                  signedIn={Boolean(operator)}
                  operatorAuthorized={Boolean(canApprove)}
                  activeRun={activeRun}
                  onRequireAuth={openAuthModal}
                  onRunScopedAgents={async (facilityId, medicineId, objective) => {
                    return handleRunWorkflow({
                      scopeFacilityId: facilityId,
                      scopeMedicineId: medicineId,
                      objective,
                      triggerType: 'Crisis Prevention Mode Analysis',
                    });
                  }}
                  onRefresh={() => void loadAll()}
                  onNotify={notify}
                  refreshKey={refreshKey}
                />
              )}

              {activeTab === 'forecasting' && (
                <ForecastingView
                  overview={overview}
                  operatorAuthorized={Boolean(canApprove)}
                  onRequireAuth={openAuthModal}
                  onRefresh={() => void loadAll()}
                  onNotify={notify}
                />
              )}

              {activeTab === 'expiry' && (
                <ExpiryView overview={overview} onNavigate={(tab) => setActiveTab(tab as TabId)} />
              )}

              {activeTab === 'redistribution' && (
                <RedistributionView
                  overview={overview}
                  operatorAuthorized={Boolean(canApprove)}
                  onRequireAuth={openAuthModal}
                  onRefresh={() => void loadAll()}
                  onNotify={notify}
                />
              )}

              {activeTab === 'procurement' && (
                <ProcurementView
                  overview={overview}
                  operatorAuthorized={Boolean(canApprove)}
                  onRequireAuth={openAuthModal}
                  onRefresh={() => void loadAll()}
                  onNotify={notify}
                />
              )}

              {activeTab === 'network' && (
                <FacilityNetworkView
                  overview={overview}
                  onAnalyzeFacility={(facilityId) => {
                    setActiveTab('agents');
                    void handleRunWorkflow({ scopeFacilityId: facilityId });
                  }}
                />
              )}

              {activeTab === 'twin' && <DigitalTwinView overview={overview} />}

              {activeTab === 'assistant' && (
                <DecisionAssistantView
                  operatorAuthenticated={Boolean(operator)}
                  onRequireAuth={openAuthModal}
                />
              )}

              {activeTab === 'data' && (
                <DataAuditView
                  overview={overview}
                  operatorAuthorized={Boolean(canApprove)}
                  operatorRole={operator?.role ?? null}
                  onRequireAuth={openAuthModal}
                  onRefresh={() => void loadAll()}
                  onNotify={notify}
                />
              )}
            </>
          )}
        </main>
      </div>

      {/* Server-Verified Scrypt + RBAC Operator Authentication Modal */}
      {authModalOpen && (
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
                onClick={() => setAuthModalOpen(false)}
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
                  onClick={() => setAuthModalOpen(false)}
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
      )}
    </div>
  );
}

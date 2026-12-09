import { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react';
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
import { getErrorMessage } from './shared/errors';
import {
  api,
  fetchAuthStatus,
  getOperatorSession,
  logoutOperator,
  registerUnauthorizedHandler,
  type AuthSystemStatus,
  type OperatorSessionInfo,
  type OverviewPayload,
} from './lib/api';
import type { TabId } from './lib/uiHelpers';
import { CommandCenter } from './components/CommandCenter';
import { OperatorAuthModal } from './components/OperatorAuthModal';

const AgentControlView = lazy(() =>
  import('./components/AgentControlView').then((m) => ({ default: m.AgentControlView }))
);
const CrisisPreventionView = lazy(() =>
  import('./components/CrisisPreventionView').then((m) => ({ default: m.CrisisPreventionView }))
);
const ForecastingView = lazy(() =>
  import('./components/ForecastingView').then((m) => ({ default: m.ForecastingView }))
);
const ExpiryView = lazy(() =>
  import('./components/ExpiryView').then((m) => ({ default: m.ExpiryView }))
);
const RedistributionView = lazy(() =>
  import('./components/RedistributionView').then((m) => ({ default: m.RedistributionView }))
);
const ProcurementView = lazy(() =>
  import('./components/ProcurementView').then((m) => ({ default: m.ProcurementView }))
);
const FacilityNetworkView = lazy(() =>
  import('./components/FacilityNetworkView').then((m) => ({ default: m.FacilityNetworkView }))
);
const DigitalTwinView = lazy(() =>
  import('./components/DigitalTwinView').then((m) => ({ default: m.DigitalTwinView }))
);
const DecisionAssistantView = lazy(() =>
  import('./components/DecisionAssistantView').then((m) => ({ default: m.DecisionAssistantView }))
);
const DataAuditView = lazy(() =>
  import('./components/DataAuditView').then((m) => ({ default: m.DataAuditView }))
);

function ViewLoadingFallback() {
  return (
    <div className="space-y-4" aria-busy="true" aria-label="Loading module view">
      <div className="h-7 w-56 rounded bg-slate-200 dark:bg-slate-800 animate-pulse" />
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        {[1, 2, 3].map((i) => (
          <div key={i} className="h-24 rounded-xl bg-slate-200/70 dark:bg-slate-800/60 animate-pulse" />
        ))}
      </div>
    </div>
  );
}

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
        notify(getErrorMessage(err, 'Failed to load server state'), 'error');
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
    setAuthModalOpen(true);
  }, []);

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
      notify(getErrorMessage(err, 'Connection test failed'), 'error');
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
      notify(getErrorMessage(err, 'Failed to start autonomous workflow'), 'error');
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
      notify(getErrorMessage(err, 'Stop failed'), 'error');
    }
  };

  const handleAuthenticated = async (sess: OperatorSessionInfo, message: string) => {
    setOperator(sess);
    await loadAll();
    notify(message);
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
  const activeNavMeta = NAV_ITEMS.find((n) => n.id === activeTab) ?? NAV_ITEMS[0];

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
            <Suspense fallback={<ViewLoadingFallback />}>
              {activeTab === 'dashboard' && (
                <CommandCenter
                  overview={overview}
                  onNavigate={setActiveTab}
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
                <ExpiryView overview={overview} onNavigate={setActiveTab} />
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
            </Suspense>
          )}
        </main>
      </div>

      {/* Server-Verified Scrypt + RBAC Operator Authentication Modal */}
      <OperatorAuthModal
        open={authModalOpen}
        authStatus={authStatus}
        onClose={() => setAuthModalOpen(false)}
        onAuthenticated={handleAuthenticated}
      />
    </div>
  );
}

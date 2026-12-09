import { useState } from 'react';
import {
  Activity,
  CheckCircle2,
  History,
  Play,
  RefreshCw,
  ShieldCheck,
  Square,
  Wifi,
  WifiOff,
} from 'lucide-react';
import type { AgentId, AgentWorkflowRun, GeminiConnectionStatus } from '../shared/types';
import type { OverviewPayload } from '../lib/api';
import { stripSimSuffix } from '../lib/uiHelpers';

interface AgentControlViewProps {
  overview: OverviewPayload;
  connection: GeminiConnectionStatus;
  activeRun: AgentWorkflowRun | null;
  history: AgentWorkflowRun[];
  onTestConnection: () => Promise<void>;
  onRunWorkflow: (opts?: { scopeFacilityId?: string; scopeMedicineId?: string }) => Promise<void>;
  onStopWorkflow: () => Promise<void>;
  testingConnection: boolean;
}

const AGENT_META: Array<{
  id: AgentId;
  name: string;
  role: string;
  x: number;
  y: number;
}> = [
  { id: 'supervisor', name: 'Supervisor Agent', role: 'Central Gemini Orchestrator', x: 400, y: 185 },
  { id: 'demand_forecasting', name: 'Demand Forecasting', role: 'WMA / SES / Holt Backtesting', x: 135, y: 70 },
  { id: 'expiry_intelligence', name: 'Expiry Intelligence', role: 'FEFO Batch Wastage Scanner', x: 135, y: 300 },
  { id: 'redistribution', name: 'Redistribution Agent', role: 'Constrained Transfer Optimizer', x: 400, y: 48 },
  { id: 'procurement', name: 'Procurement Agent', role: 'Lead-Time Purchase Planner', x: 665, y: 70 },
  { id: 'safety_validation', name: 'Safety & Validation', role: 'Deterministic Hard Guardrails', x: 665, y: 300 },
  { id: 'decision_intelligence', name: 'Decision Intelligence', role: 'Evidence Synthesis & Briefs', x: 400, y: 325 },
];

export function AgentControlView({
  overview,
  connection,
  activeRun,
  history,
  onTestConnection,
  onRunWorkflow,
  onStopWorkflow,
  testingConnection,
}: AgentControlViewProps) {
  const [scopeFacilityId, setScopeFacilityId] = useState<string>('');
  const [scopeMedicineId, setScopeMedicineId] = useState<string>('');
  const [selectedHistoryId, setSelectedHistoryId] = useState<string | null>(null);
  const [showHistory, setShowHistory] = useState(false);

  const displayedRun: AgentWorkflowRun | null =
    selectedHistoryId
      ? history.find((h) => h.id === selectedHistoryId) ?? activeRun ?? history[0] ?? null
      : activeRun ?? history[0] ?? null;

  const isRunning = activeRun?.status === 'running';

  // Compute which agent-to-agent edges ACTUALLY fired in the displayed run
  const firedEdges = new Map<string, boolean>();
  const latestEvent = displayedRun?.events[displayedRun.events.length - 1];
  if (displayedRun) {
    for (const ev of displayedRun.events) {
      if (ev.targetAgentId) {
        firedEdges.set(`${ev.agentId}->${ev.targetAgentId}`, true);
      }
      if (ev.agentId !== 'supervisor') {
        firedEdges.set(`supervisor->${ev.agentId}`, true);
      }
    }
  }

  const stateColor = (status: string) => {
    if (status === 'active') return 'text-teal-700 dark:text-teal-400 font-semibold';
    if (status === 'completed') return 'text-emerald-700 dark:text-emerald-400 font-medium';
    if (status === 'failed') return 'text-red-600 dark:text-red-400 font-semibold';
    return 'text-slate-500 dark:text-slate-400';
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4 pb-5 border-b border-slate-200 dark:border-slate-800">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-slate-900 dark:text-slate-50">
            Agent Control Center
          </h1>
          <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">
            Observe → Analyze → Plan → Select Tools → Execute → Validate → Replan → Recommend · Human approval mandatory for all simulated stock mutations
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={onTestConnection}
            disabled={testingConnection}
            className="px-3.5 py-2 text-xs font-medium rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-800 dark:text-slate-100 hover:bg-slate-50 dark:hover:bg-slate-800 flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${testingConnection ? 'animate-spin' : ''}`} />
            {testingConnection ? 'Testing Gemini...' : 'Test AI Connection'}
          </button>
          <button
            type="button"
            onClick={() => setShowHistory((v) => !v)}
            className="px-3.5 py-2 text-xs font-medium rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-800 dark:text-slate-100 hover:bg-slate-50 dark:hover:bg-slate-800 flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
          >
            <History className="w-3.5 h-3.5" />
            Execution History ({history.length})
          </button>
          {isRunning ? (
            <button
              type="button"
              onClick={onStopWorkflow}
              className="px-4 py-2 text-xs font-medium rounded-lg bg-red-600 hover:bg-red-700 text-white flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
            >
              <Square className="w-3.5 h-3.5" />
              Stop Analysis
            </button>
          ) : (
            <button
              type="button"
              onClick={() => {
                setSelectedHistoryId(null);
                void onRunWorkflow({});
              }}
              className="px-4 py-2 text-xs font-medium rounded-lg bg-teal-600 hover:bg-teal-700 text-white flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
            >
              <Play className="w-3.5 h-3.5" />
              Run Autonomous Analysis
            </button>
          )}
        </div>
      </div>

      {/* Real Gemini API Connectivity Diagnostic Panel */}
      <div className="p-4 rounded-xl bg-white dark:bg-[#111B2E] border border-slate-200 dark:border-slate-800 flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4">
        <div className="flex items-start gap-3">
          {connection.connected && connection.mode === 'gemini' ? (
            <Wifi className="w-5 h-5 text-emerald-600 dark:text-emerald-400 mt-0.5 shrink-0" />
          ) : (
            <WifiOff className="w-5 h-5 text-amber-600 dark:text-amber-400 mt-0.5 shrink-0" />
          )}
          <div className="text-xs space-y-1">
            <div className="font-semibold text-sm text-slate-900 dark:text-slate-50">
              {connection.connected && connection.mode === 'gemini'
                ? `Gemini API Connected — Model: ${connection.modelName}`
                : `Algorithm-Only Fallback Mode — Target Model: ${connection.modelName}`}
            </div>
            <div className="text-slate-600 dark:text-slate-400 font-mono tabular-nums">
              Server Key: {connection.apiKeyConfigured ? 'Configured in Server Env' : 'Not Detected'} ·
              Structured JSON: {connection.structuredOutputVerified ? 'Verified' : 'Unverified'} ·
              Function Calling: {connection.functionCallingVerified ? 'Verified' : 'Unverified'} ·
              Latency: {connection.lastLatencyMs !== null ? `${connection.lastLatencyMs}ms` : '—'} ·
              Engine: {connection.activeWorkflowStatus}
            </div>
            {connection.errorMessage && (
              <div className="text-amber-700 dark:text-amber-400">
                {connection.errorMessage}
              </div>
            )}
          </div>
        </div>

        {/* Scoped Execution Controls */}
        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <select
            aria-label="Select facility scope for autonomous analysis"
            value={scopeFacilityId}
            onChange={(e) => setScopeFacilityId(e.target.value)}
            className="px-2.5 py-1.5 text-xs rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-800 dark:text-slate-200"
          >
            <option value="">Select Facility...</option>
            {overview.facilities.map((f) => (
              <option key={f.id} value={f.id}>
                {f.code} — {stripSimSuffix(f.name)}
              </option>
            ))}
          </select>
          <button
            type="button"
            disabled={!scopeFacilityId || isRunning}
            onClick={() => {
              setSelectedHistoryId(null);
              void onRunWorkflow({ scopeFacilityId });
            }}
            className="px-3 py-1.5 text-xs font-medium rounded-lg border border-teal-600 text-teal-700 dark:text-teal-400 hover:bg-teal-50 dark:hover:bg-teal-950/30 disabled:opacity-40 whitespace-nowrap cursor-pointer"
          >
            Analyze Facility
          </button>

          <select
            aria-label="Select medicine scope for autonomous analysis"
            value={scopeMedicineId}
            onChange={(e) => setScopeMedicineId(e.target.value)}
            className="px-2.5 py-1.5 text-xs rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-800 dark:text-slate-200"
          >
            <option value="">Select Medicine...</option>
            {overview.medicines.map((m) => (
              <option key={m.id} value={m.id}>
                {m.id} — {m.name} {m.strength}
              </option>
            ))}
          </select>
          <button
            type="button"
            disabled={!scopeMedicineId || isRunning}
            onClick={() => {
              setSelectedHistoryId(null);
              void onRunWorkflow({ scopeMedicineId });
            }}
            className="px-3 py-1.5 text-xs font-medium rounded-lg border border-teal-600 text-teal-700 dark:text-teal-400 hover:bg-teal-50 dark:hover:bg-teal-950/30 disabled:opacity-40 whitespace-nowrap cursor-pointer"
          >
            Analyze Medicine
          </button>
        </div>
      </div>

      {/* Execution History Picker */}
      {showHistory && (
        <div className="p-4 rounded-xl bg-white dark:bg-[#111B2E] border border-slate-200 dark:border-slate-800 space-y-2">
          <div className="text-xs font-semibold text-slate-800 dark:text-slate-200">
            Recorded Autonomous Workflow Runs
          </div>
          {history.length === 0 ? (
            <p className="text-xs text-slate-500">No workflow runs recorded yet. Click Run Autonomous Analysis.</p>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-2">
              {history.map((run) => (
                <button
                  type="button"
                  key={run.id}
                  onClick={() => setSelectedHistoryId(run.id)}
                  className={`p-3 rounded-lg border text-left text-xs transition-colors cursor-pointer ${
                    displayedRun?.id === run.id
                      ? 'border-teal-600 bg-teal-50/50 dark:bg-teal-950/30'
                      : 'border-slate-200 dark:border-slate-800 hover:bg-slate-50 dark:hover:bg-slate-800/40'
                  }`}
                >
                  <div className="flex items-center justify-between font-mono">
                    <span className="font-semibold text-slate-900 dark:text-slate-100">{run.id}</span>
                    <span className="text-slate-500">{run.totalDurationMs}ms</span>
                  </div>
                  <div className="text-slate-600 dark:text-slate-400 mt-1 truncate">{run.triggerType}</div>
                  <div className="text-[11px] text-slate-500 mt-0.5">
                    {run.mode === 'gemini' ? `Gemini (${run.modelName})` : 'Algorithm Fallback'} ·{' '}
                    {run.proposalsCreated.transfers.length}T / {run.proposalsCreated.procurements.length}P
                  </div>
                </button>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Visual Multi-Agent Communication Graph + Agent Cards */}
      <div className="grid grid-cols-1 lg:grid-cols-5 gap-6">
        <div className="lg:col-span-3 p-5 rounded-xl bg-white dark:bg-[#111B2E] border border-slate-200 dark:border-slate-800 space-y-3">
          <div className="flex items-center justify-between">
            <div>
              <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                Multi-Agent Orchestration Graph
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Connections animate strictly when corresponding backend tool/delegation events fire
              </p>
            </div>
            {displayedRun && (
              <span className="text-xs font-mono text-slate-600 dark:text-slate-300">
                {displayedRun.id} · {displayedRun.status}
              </span>
            )}
          </div>

          <svg
            viewBox="0 0 800 380"
            className="w-full h-auto rounded-lg bg-slate-50 dark:bg-[#0B1220] border border-slate-200/70 dark:border-slate-800"
            role="img"
            aria-label="Multi-Agent Communication Network"
          >
            {/* Edges from Supervisor to all 6 specialists + pipeline handoffs */}
            {[
              ['supervisor', 'demand_forecasting'],
              ['supervisor', 'expiry_intelligence'],
              ['supervisor', 'redistribution'],
              ['supervisor', 'procurement'],
              ['supervisor', 'safety_validation'],
              ['supervisor', 'decision_intelligence'],
              ['demand_forecasting', 'expiry_intelligence'],
              ['expiry_intelligence', 'redistribution'],
              ['redistribution', 'safety_validation'],
              ['safety_validation', 'procurement'],
              ['procurement', 'decision_intelligence'],
            ].map(([fromId, toId]) => {
              const a = AGENT_META.find((m) => m.id === fromId);
              const b = AGENT_META.find((m) => m.id === toId);
              if (!a || !b) return null;
              const fired = firedEdges.has(`${fromId}->${toId}`) || firedEdges.has(`${toId}->${fromId}`);
              const isActiveNow =
                isRunning &&
                latestEvent &&
                ((latestEvent.agentId === fromId && latestEvent.targetAgentId === toId) ||
                  (latestEvent.agentId === toId && fromId === 'supervisor'));
              return (
                <line
                  key={`${fromId}-${toId}`}
                  x1={a.x}
                  y1={a.y}
                  x2={b.x}
                  y2={b.y}
                  stroke={isActiveNow ? '#059669' : fired ? '#0d9488' : '#94a3b8'}
                  strokeWidth={isActiveNow ? 2.8 : fired ? 1.8 : 1}
                  strokeOpacity={isActiveNow ? 1 : fired ? 0.65 : 0.25}
                  className={isActiveNow ? 'animate-route-flow' : undefined}
                />
              );
            })}

            {/* Agent Nodes */}
            {AGENT_META.map((agent) => {
              const st = displayedRun?.agentStates[agent.id]?.status ?? 'idle';
              const tools = displayedRun?.agentStates[agent.id]?.toolCallsCount ?? 0;
              const stroke =
                st === 'active'
                  ? '#0d9488'
                  : st === 'completed'
                  ? '#059669'
                  : st === 'failed'
                  ? '#dc2626'
                  : '#64748b';
              return (
                <g key={agent.id} transform={`translate(${agent.x - 86}, ${agent.y - 26})`}>
                  <rect
                    width="172"
                    height="52"
                    rx="10"
                    className="fill-white dark:fill-[#111B2E]"
                    stroke={stroke}
                    strokeWidth={st === 'active' ? 2.4 : 1.4}
                  />
                  <text
                    x="12"
                    y="22"
                    className="fill-slate-900 dark:fill-slate-100 text-[11px] font-semibold"
                  >
                    {agent.name}
                  </text>
                  <text
                    x="12"
                    y="38"
                    className="fill-slate-500 dark:fill-slate-400 text-[10px]"
                  >
                    {st.toUpperCase()} · {tools} tool{tools === 1 ? '' : 's'}
                  </text>
                </g>
              );
            })}
          </svg>

          {displayedRun && (
            <div className="pt-2 space-y-2 text-xs">
              <div className="font-semibold text-slate-900 dark:text-slate-100">
                Objective: <span className="font-normal text-slate-600 dark:text-slate-300">{displayedRun.objective}</span>
              </div>
              {displayedRun.supervisorPlan && (
                <div className="p-3 rounded-lg bg-teal-50/40 dark:bg-teal-950/20 border border-teal-200/70 dark:border-teal-900/60 space-y-1">
                  <div className="font-semibold text-teal-900 dark:text-teal-300">
                    Validated Supervisor Delegation Plan
                  </div>
                  <div className="text-slate-700 dark:text-slate-300">
                    {displayedRun.supervisorPlan.planRationale}
                  </div>
                  <div className="font-mono text-[11px] text-slate-600 dark:text-slate-400">
                    Selected Agents: {displayedRun.supervisorPlan.selectedAgents.join(', ')}
                    {displayedRun.supervisorPlan.priorityFacilityIds.length > 0 &&
                      ` · Priority Facilities: ${displayedRun.supervisorPlan.priorityFacilityIds.join(', ')}`}
                  </div>
                  {displayedRun.supervisorPlan.skipReasons.length > 0 && (
                    <div className="text-[11px] text-slate-600 dark:text-slate-400">
                      {displayedRun.supervisorPlan.skipReasons.join(' ')}
                    </div>
                  )}
                </div>
              )}
              {displayedRun.executiveSummary && (
                <div className="p-3.5 rounded-lg bg-slate-50 dark:bg-slate-900/70 border border-slate-200 dark:border-slate-800 space-y-2">
                  <div className="font-semibold text-slate-900 dark:text-slate-100 flex items-center justify-between">
                    <span>Decision Intelligence Summary</span>
                    <span className="font-mono text-[11px] text-teal-700 dark:text-teal-400">
                      {displayedRun.mode === 'gemini' ? `Gemini (${displayedRun.modelName})` : 'Algorithm Fallback'} · {displayedRun.totalDurationMs}ms · {displayedRun.replanCount} replans
                    </span>
                  </div>
                  <p className="text-slate-700 dark:text-slate-300 leading-relaxed">
                    {displayedRun.executiveSummary}
                  </p>
                  {displayedRun.rejectedAlternatives.length > 0 && (
                    <div className="pt-2 border-t border-slate-200/80 dark:border-slate-800">
                      <div className="font-medium text-slate-800 dark:text-slate-200 mb-1">
                        Deterministic Safety Guardrails &amp; Rejected Alternatives:
                      </div>
                      <ul className="space-y-0.5 text-slate-600 dark:text-slate-400">
                        {displayedRun.rejectedAlternatives.map((r, idx) => (
                          <li key={idx}>• {r}</li>
                        ))}
                      </ul>
                    </div>
                  )}
                </div>
              )}
            </div>
          )}
        </div>

        {/* 7 Specialized Agent Cards */}
        <div className="lg:col-span-2 space-y-2.5">
          {AGENT_META.map((agent) => {
            const node = displayedRun?.agentStates[agent.id];
            const status = node?.status ?? 'idle';
            return (
              <div
                key={agent.id}
                className="p-3.5 rounded-xl bg-white dark:bg-[#111B2E] border border-slate-200 dark:border-slate-800 flex items-start justify-between gap-3"
              >
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <span className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                      {agent.name}
                    </span>
                    <span className="text-xs text-slate-400">·</span>
                    <span className={`text-xs capitalize ${stateColor(status)}`}>{status}</span>
                  </div>
                  <div className="text-xs text-slate-500 dark:text-slate-400 mt-0.5 truncate">
                    {node?.lastAction || agent.role}
                  </div>
                </div>
                <div className="text-right font-mono tabular-nums text-[11px] text-slate-500 dark:text-slate-400 shrink-0">
                  <div>{node?.toolCallsCount ?? 0} tools</div>
                  <div>{node?.durationMs ?? 0}ms</div>
                </div>
              </div>
            );
          })}
        </div>
      </div>

      {/* Actual Tool & Execution Timeline */}
      <div className="p-5 rounded-xl bg-white dark:bg-[#111B2E] border border-slate-200 dark:border-slate-800 space-y-4">
        <div className="flex items-center justify-between">
          <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100 flex items-center gap-2">
            <Activity className="w-4 h-4 text-teal-600" />
            Real-Time Agent Execution & Tool Audit Timeline
          </h2>
          {displayedRun && (
            <span className="text-xs font-mono text-slate-500">
              {displayedRun.events.length} verified events · {displayedRun.proposalsCreated.transfers.length} transfer & {displayedRun.proposalsCreated.procurements.length} procurement proposals
            </span>
          )}
        </div>

        {!displayedRun || displayedRun.events.length === 0 ? (
          <div className="py-8 text-center text-sm text-slate-500">
            Click <span className="font-medium text-slate-800 dark:text-slate-200">Run Autonomous Analysis</span> to observe live multi-agent orchestration and Gemini tool execution.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="border-b border-slate-200 dark:border-slate-800 text-slate-500 dark:text-slate-400">
                  <th scope="col" className="py-2 pr-3 font-medium">Phase</th>
                  <th scope="col" className="py-2 pr-3 font-medium">Agent</th>
                  <th scope="col" className="py-2 pr-3 font-medium">Tool Selected</th>
                  <th scope="col" className="py-2 pr-3 font-medium">Input Summary</th>
                  <th scope="col" className="py-2 pr-3 font-medium">Output / Decision Summary</th>
                  <th scope="col" className="py-2 font-medium text-right">Duration</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80">
                {displayedRun.events.map((ev) => (
                  <tr key={ev.id} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                    <td className="py-2.5 pr-3 font-medium text-teal-700 dark:text-teal-400 whitespace-nowrap">
                      {ev.phase}
                    </td>
                    <td className="py-2.5 pr-3 text-slate-900 dark:text-slate-100 whitespace-nowrap capitalize">
                      {ev.agentId.replace('_', ' ')}
                    </td>
                    <td className="py-2.5 pr-3 font-mono text-slate-700 dark:text-slate-300 whitespace-nowrap">
                      {ev.toolName ?? 'orchestration'}
                    </td>
                    <td className="py-2.5 pr-3 font-mono text-[11px] text-slate-500 dark:text-slate-400 max-w-[180px] truncate">
                      {ev.inputSummary ?? '—'}
                    </td>
                    <td className="py-2.5 pr-3 text-slate-700 dark:text-slate-300 max-w-md">
                      {ev.outputSummary || ev.message}
                    </td>
                    <td className="py-2.5 text-right font-mono tabular-nums text-slate-500 whitespace-nowrap">
                      {ev.durationMs}ms
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Human Governance Notice */}
      <div className="p-4 rounded-xl bg-slate-100/70 dark:bg-slate-900/60 border border-slate-200 dark:border-slate-800 flex items-center gap-3 text-xs text-slate-700 dark:text-slate-300">
        <ShieldCheck className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0" />
        <span>
          <strong>Governance Safeguard:</strong> Gemini agents can only inspect data, run deterministic engines, and submit validated proposals. Inventory reservation, dispatch, and simulated stock execution require an authorized Human Operator token and explicit approval click.
        </span>
        <CheckCircle2 className="w-4 h-4 text-teal-600 shrink-0 hidden sm:block" />
      </div>
    </div>
  );
}

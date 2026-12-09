import { useEffect, useRef, useState } from 'react';
import {
  CartesianGrid,
  Line,
  LineChart,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { CheckCircle2, Loader2, Play, RotateCcw, ShieldAlert, Truck } from 'lucide-react';
import type { AgentWorkflowRun } from '../shared/types';
import { getErrorMessage } from '../shared/errors';
import { api, formatInr } from '../lib/api';
import { CHART_TOOLTIP_STYLE } from '../lib/uiHelpers';

interface CrisisPreventionViewProps {
  signedIn: boolean;
  operatorAuthorized: boolean;
  activeRun: AgentWorkflowRun | null;
  onRequireAuth: () => void;
  onRunScopedAgents: (
    facilityId: string,
    medicineId: string,
    objective: string
  ) => Promise<AgentWorkflowRun | null>;
  onRefresh: () => void;
  onNotify: (msg: string, type?: 'info' | 'error') => void;
  refreshKey: number;
}

export function CrisisPreventionView({
  signedIn,
  operatorAuthorized,
  activeRun,
  onRequireAuth,
  onRunScopedAgents,
  onRefresh,
  onNotify,
  refreshKey,
}: CrisisPreventionViewProps) {
  const [data, setData] = useState<Awaited<ReturnType<typeof api.getCrisisScenario>> | null>(null);
  const [busyAction, setBusyAction] = useState<'none' | 'analyze' | 'approve' | 'complete' | 'reset'>('none');
  const [analysisFeedback, setAnalysisFeedback] = useState<{
    state: 'idle' | 'running' | 'completed' | 'error';
    message: string;
    runId?: string;
    mode?: string;
    durationMs?: number;
  }>({ state: 'idle', message: '' });
  const mountedRef = useRef(true);
  const busyRef = useRef(false);
  const skipNextRefreshEffectRef = useRef(false);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const loadScenario = async () => {
    try {
      const res = await api.getCrisisScenario();
      if (mountedRef.current) {
        setData(res);
      }
      return res;
    } catch {
      return null;
    }
  };

  useEffect(() => {
    if (skipNextRefreshEffectRef.current) {
      skipNextRefreshEffectRef.current = false;
      return;
    }
    void loadScenario();
  }, [refreshKey]);

  if (!data) {
    return (
      <div className="p-8 rounded-xl bg-white dark:bg-[#111B2E] border border-slate-200 dark:border-slate-800 text-sm text-slate-500">
        Loading Autonomous Crisis Prevention scenario...
      </div>
    );
  }

  const {
    recipientFacility,
    donorFacility,
    medicine,
    route,
    pendingPO,
    expiringBatch,
    baselineExpiringBatch,
    recipientBaselineForecast,
    recipientCurrentForecast,
    recipientWithProposedForecast,
    donorBaselineForecast,
    donorForecast,
    crisisProposal,
    latestCrisisRun,
    metrics,
  } = data;

  const isCompleted = crisisProposal?.status === 'Completed';
  const isApproved = crisisProposal?.status === 'Approved' || crisisProposal?.status === 'In Transit';
  const isRunningExternal = activeRun?.status === 'running';
  const busy = busyAction !== 'none' || isRunningExternal;

  // Separate baseline (pre-intervention) vs intervention 14-day trajectories
  const interventionForecast = isCompleted
    ? recipientCurrentForecast
    : metrics.hasIntervention
      ? recipientWithProposedForecast
      : recipientCurrentForecast;

  const chartData = recipientBaselineForecast.dailyProjections.slice(0, 14).map((basePt, idx) => {
    const ivPt = interventionForecast.dailyProjections[idx];
    return {
      day: `Day ${basePt.day}`,
      noIntervention: basePt.projectedInventory,
      withIntervention: ivPt?.projectedInventory ?? basePt.projectedInventory,
    };
  });

  const handleResetScenario = async () => {
    if (busyRef.current) return;
    if (!operatorAuthorized) {
      onRequireAuth();
      onNotify('Sign in as an Admin or Approver to reset the demo scenario.', 'error');
      return;
    }
    busyRef.current = true;
    setBusyAction('reset');
    try {
      const res = await api.resetCrisisScenario();
      setAnalysisFeedback({
        state: 'idle',
        message: '',
      });
      await loadScenario();
      skipNextRefreshEffectRef.current = true;
      onRefresh();
      onNotify(res.message);
    } catch (err) {
      onNotify(getErrorMessage(err, 'Scenario reset failed'), 'error');
    } finally {
      busyRef.current = false;
      if (mountedRef.current) setBusyAction('none');
    }
  };

  const handleRunCrisisAgents = async () => {
    if (busyRef.current) return;
    if (!signedIn) {
      onRequireAuth();
      onNotify('Please sign in before running AI Crisis Analysis.', 'error');
      return;
    }
    busyRef.current = true;
    setBusyAction('analyze');
    setAnalysisFeedback({
      state: 'running',
      message: 'Running fresh backend multi-agent crisis analysis (forecasting, FEFO expiry, redistribution & safety validation)...',
    });

    try {
      const startedRun = await onRunScopedAgents(
        data.ids.recipientFacilityId,
        data.ids.medicineId,
        `Autonomous Crisis Prevention: Detect emerging ${medicine.name} stockout at ${recipientFacility.name}, evaluate surplus & expiring batch at ${donorFacility.name}, validate safe transfer, and generate action plan.`
      );

      if (!startedRun) {
        if (mountedRef.current) {
          setAnalysisFeedback({
            state: 'error',
            message: 'Unable to start AI Crisis Analysis. Check operator session and try again.',
          });
        }
        return;
      }

      let finalRun: AgentWorkflowRun | null = startedRun;
      const targetRunId = startedRun.id;
      const pollDeadline = Date.now() + 120_000;

      while (finalRun && finalRun.status === 'running' && Date.now() < pollDeadline) {
        await new Promise((r) => setTimeout(r, 900));
        if (!mountedRef.current) return;
        const aiStatus = await api.getAiStatus();
        const matched =
          aiStatus.activeRun?.id === targetRunId
            ? aiStatus.activeRun
            : aiStatus.history.find((h) => h.id === targetRunId) ?? aiStatus.activeRun;
        if (matched) {
          finalRun = matched;
        }
      }

      const refreshed = await loadScenario();
      skipNextRefreshEffectRef.current = true;
      onRefresh();

      if (!mountedRef.current) return;
      if (finalRun && finalRun.status === 'completed') {
        const modeLabel =
          finalRun.mode === 'gemini' ? `Gemini (${finalRun.modelName})` : 'Algorithm-Only Fallback';
        const refreshedProposal = refreshed?.crisisProposal;
        const outcomeNote =
          refreshedProposal?.status === 'Completed'
            ? `Transfer ${refreshedProposal.id} already completed (${refreshed?.recipientCurrentForecast.shortage14d ?? 0} unmet ${medicine.unit}); no duplicate transfer created.`
            : refreshedProposal?.status === 'Approved' || refreshedProposal?.status === 'In Transit'
              ? `Active transfer ${refreshedProposal.id} (${refreshedProposal.quantity} ${medicine.unit}) already ${refreshedProposal.status}; no duplicate created.`
              : refreshedProposal
                ? `Generated validated transfer proposal ${refreshedProposal.id} (${refreshedProposal.quantity} ${medicine.unit}). Awaiting human operator approval.`
                : `Completed analysis with 0 new transfer proposals required.`;

        setAnalysisFeedback({
          state: 'completed',
          runId: finalRun.id,
          mode: modeLabel,
          durationMs: finalRun.totalDurationMs,
          message: outcomeNote,
        });
        onNotify(`Crisis analysis ${finalRun.id} completed (${modeLabel}, ${finalRun.totalDurationMs}ms).`);
      } else {
        setAnalysisFeedback({
          state: 'error',
          runId: finalRun?.id,
          message: `Analysis ended with status "${finalRun?.status ?? 'unknown'}".`,
        });
      }
    } catch (err) {
      if (mountedRef.current) {
        const msg = getErrorMessage(err, 'Crisis analysis failed');
        setAnalysisFeedback({ state: 'error', message: msg });
        onNotify(msg, 'error');
      }
    } finally {
      busyRef.current = false;
      if (mountedRef.current) setBusyAction('none');
    }
  };

  const handleApproveAndExecute = async (step: 'approve' | 'complete') => {
    if (busyRef.current) return;
    if (!operatorAuthorized) {
      onRequireAuth();
      onNotify('Sign in as an Admin or Approver to authorize inventory transfers.', 'error');
      return;
    }
    if (!crisisProposal) return;
    busyRef.current = true;
    setBusyAction(step);
    try {
      if (step === 'approve') {
        await api.approveTransfer(crisisProposal.id);
        onNotify(
          `Approved ${crisisProposal.id} and reserved ${crisisProposal.quantity} ${medicine.unit} at ${donorFacility.name}.`
        );
      } else {
        await api.completeTransfer(crisisProposal.id);
        onNotify(`Executed simulated transfer ${crisisProposal.id}. Forecasts recalculated automatically.`);
      }
      await loadScenario();
      skipNextRefreshEffectRef.current = true;
      onRefresh();
    } catch (err) {
      onNotify(getErrorMessage(err, 'Action failed'), 'error');
    } finally {
      busyRef.current = false;
      if (mountedRef.current) setBusyAction('none');
    }
  };

  const donorBatchForTrace = baselineExpiringBatch ?? expiringBatch;
  const validationPassed = Boolean(crisisProposal?.validation.valid);
  const hasShortageDetected = metrics.baselineShortage14d > 0 || metrics.baselineUnmetDemandDays14 > 0;
  const hasDonorSurplus = donorBaselineForecast.currentUsableInventory > donorBaselineForecast.safetyStock;

  const steps = [
    {
      n: '01',
      label: 'Detect Shortage',
      text: hasShortageDetected
        ? `${recipientFacility.code} baseline holds ${recipientBaselineForecast.currentUsableInventory} ${medicine.unit} at ${recipientBaselineForecast.expectedDailyDemand}/day → hits 0 on Day ${metrics.baselineStockoutInDays ?? '—'}, creating ${metrics.baselineUnmetDemandDays14}d of unmet patient demand (${metrics.baselineShortage14d} ${medicine.unit} uncovered before ${pendingPO ? `${pendingPO.quantity}u PO on ${pendingPO.expectedArrivalDate}` : 'next replenishment'}).`
        : `${recipientFacility.code} baseline holds ${recipientBaselineForecast.currentUsableInventory} ${medicine.unit} at ${recipientBaselineForecast.expectedDailyDemand}/day with 0 unmet demand over 14 days.`,
      done: hasShortageDetected || Boolean(latestCrisisRun),
    },
    {
      n: '02',
      label: 'Identify Donor',
      text: `${donorFacility.code} baseline holds ${donorBaselineForecast.currentUsableInventory} ${medicine.unit} (demand ${donorBaselineForecast.expectedDailyDemand}/day, safety stock ≥ ${donorBaselineForecast.safetyStock})${donorBatchForTrace ? ` including expiring batch ${donorBatchForTrace.batchNumber} (${donorBatchForTrace.usableQty} ${medicine.unit}, ${donorBatchForTrace.daysUntilExpiry}d left)` : ''}; cold-chain route ${route.transitHours}h (${formatInr(route.costInr)}).`,
      done: hasDonorSurplus && Boolean(donorBatchForTrace),
    },
    {
      n: '03',
      label: 'Recommend Transfer',
      text: crisisProposal
        ? `Redistribution agent recommended ${crisisProposal.quantity} ${medicine.unit} from ${donorFacility.code} (${crisisProposal.batchNumber}) → ${recipientFacility.code}, rescuing ${crisisProposal.expiryRiskUnitsSaved} expiring ${medicine.unit}.`
        : recipientCurrentForecast.shortage14d === 0
          ? `No transfer recommended: live inventory at ${recipientFacility.code} already satisfies 14-day demand.`
          : 'Run "1. Run AI Crisis Analysis" to compute and persist a validated transfer recommendation.',
      done: Boolean(crisisProposal),
    },
    {
      n: '04',
      label: 'Validate Safety',
      text: crisisProposal
        ? validationPassed
          ? `Passed all ${crisisProposal.validation.checks.length} deterministic safety guardrails: donor retains ${crisisProposal.donorAfterQty} ≥ ${crisisProposal.donorSafetyStock} safety stock, FEFO shelf life & cold-chain verified.`
          : `Safety Validation blocked proposal: ${crisisProposal.validation.errors.join(' ')}`
        : 'Awaiting transfer recommendation for deterministic safety guardrail verification.',
      done: validationPassed,
    },
    {
      n: '05',
      label: 'Request Human Approval',
      text: isCompleted
        ? `Human operator (${crisisProposal?.approvedBy ?? 'Authorized Operator'}) approved and reserved ${crisisProposal?.quantity} ${medicine.unit} before dispatch.`
        : isApproved
          ? `Approved & reserved by ${crisisProposal?.approvedBy ?? 'Authorized Operator'} (${crisisProposal?.quantity} ${medicine.unit} locked at ${donorFacility.code}). Ready for simulated execution.`
          : crisisProposal
            ? `Proposal ${crisisProposal.id} (${crisisProposal.quantity} ${medicine.unit}) awaiting authorized human operator approval (autonomous stock mutation blocked).`
            : 'Human approval will be requested once a safety-validated transfer proposal is generated.',
      done: isApproved || isCompleted,
    },
    {
      n: '06',
      label: 'Execute Simulated Transfer',
      text: isCompleted
        ? `Executed ${crisisProposal?.id} atomically (${recipientFacility.code}: ${recipientCurrentForecast.currentUsableInventory} ${medicine.unit}, ${donorFacility.code}: ${donorForecast.currentUsableInventory} ${medicine.unit}). Unmet patient demand: ${metrics.baselineUnmetDemandDays14}d → ${metrics.interventionUnmetDemandDays14}d (${metrics.baselineShortage14d} → ${metrics.interventionShortage14d} ${medicine.unit}); zero-ending-inventory days: ${metrics.baselineZeroEndingInventoryDays14}d → ${metrics.interventionZeroEndingInventoryDays14}d.`
        : isApproved
          ? 'Stock reserved. Click "3. Execute Simulated Transfer" to commit atomic transfer and recalculate forecasts.'
          : 'Awaiting human approval prior to simulated transfer execution.',
      done: isCompleted,
    },
  ];

  const chartSubtitle = metrics.hasIntervention
    ? `Baseline depletes to 0 on Day ${metrics.baselineStockoutInDays ?? '—'} (${metrics.baselineUnmetDemandDays14}d unmet patient demand); intervention achieves ${metrics.interventionUnmetDemandDays14}d unmet demand (${metrics.interventionZeroEndingInventoryDays14}d ending at 0 before PO arrival)`
    : `Baseline depletes to 0 on Day ${metrics.baselineStockoutInDays ?? '—'} (${metrics.baselineUnmetDemandDays14}d unmet demand, ${metrics.baselineShortage14d} ${medicine.unit}). Run AI Crisis Analysis to compute redistribution trajectory.`;

  return (
    <div className="space-y-6">
      <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4 pb-5 border-b border-slate-200 dark:border-slate-800">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-slate-900 dark:text-slate-50">
            Autonomous Crisis Prevention Mode
          </h1>
          <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">
            Live guided scenario computed entirely by deterministic forecasting, FEFO expiry & constrained redistribution engines — zero hardcoded outcomes
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <button
            type="button"
            disabled={busy}
            onClick={handleResetScenario}
            className="px-3.5 py-2 text-xs font-medium rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-800 dark:text-slate-100 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-50 flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
          >
            <RotateCcw className={`w-3.5 h-3.5 ${busyAction === 'reset' ? 'animate-spin' : ''}`} />
            {busyAction === 'reset' ? 'Resetting...' : 'Reset Demo Scenario'}
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={handleRunCrisisAgents}
            className="px-4 py-2 text-xs font-medium rounded-lg bg-teal-600 hover:bg-teal-700 disabled:opacity-50 text-white flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
          >
            {busyAction === 'analyze' || isRunningExternal ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <Play className="w-3.5 h-3.5" />
            )}
            {busyAction === 'analyze' || isRunningExternal
              ? 'Running AI Crisis Analysis...'
              : '1. Run AI Crisis Analysis'}
          </button>
          {crisisProposal && crisisProposal.status === 'Proposed' && (
            <button
              type="button"
              disabled={busy}
              onClick={() => handleApproveAndExecute('approve')}
              className="px-4 py-2 text-xs font-medium rounded-lg bg-amber-600 hover:bg-amber-700 disabled:opacity-50 text-white flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
            >
              <CheckCircle2 className="w-3.5 h-3.5" />
              {busyAction === 'approve'
                ? 'Approving...'
                : `2. Approve & Reserve (${crisisProposal.quantity}u)`}
            </button>
          )}
          {crisisProposal && (crisisProposal.status === 'Approved' || crisisProposal.status === 'In Transit') && (
            <button
              type="button"
              disabled={busy}
              onClick={() => handleApproveAndExecute('complete')}
              className="px-4 py-2 text-xs font-medium rounded-lg bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
            >
              <Truck className="w-3.5 h-3.5" />
              {busyAction === 'complete' ? 'Executing...' : '3. Execute Simulated Transfer'}
            </button>
          )}
        </div>
      </div>

      {/* Live Analysis Execution Banner (Visible Loading & Completion States) */}
      {analysisFeedback.state !== 'idle' && (
        <div
          role="status"
          aria-live="polite"
          className={`px-4 py-3 rounded-xl border text-xs flex items-center justify-between gap-3 ${
            analysisFeedback.state === 'running'
              ? 'bg-teal-50/70 dark:bg-teal-950/30 border-teal-200 dark:border-teal-800 text-teal-900 dark:text-teal-200'
              : analysisFeedback.state === 'completed'
                ? 'bg-emerald-50/70 dark:bg-emerald-950/30 border-emerald-200 dark:border-emerald-800 text-emerald-900 dark:text-emerald-200'
                : 'bg-red-50/70 dark:bg-red-950/30 border-red-200 dark:border-red-800 text-red-900 dark:text-red-200'
          }`}
        >
          <div className="flex items-center gap-2">
            {analysisFeedback.state === 'running' && <Loader2 className="w-4 h-4 animate-spin shrink-0" />}
            {analysisFeedback.state === 'completed' && <CheckCircle2 className="w-4 h-4 shrink-0" />}
            <span>
              {analysisFeedback.runId ? (
                <strong className="font-mono mr-1.5">{analysisFeedback.runId}</strong>
              ) : null}
              {analysisFeedback.message}
            </span>
          </div>
          {analysisFeedback.mode && (
            <span className="font-mono text-[11px] shrink-0 opacity-80">
              {analysisFeedback.mode} · {analysisFeedback.durationMs ?? 0}ms
            </span>
          )}
        </div>
      )}

      {/* Live Scenario Inputs: Facility A vs Facility B */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <div className="p-5 rounded-xl bg-white dark:bg-[#111B2E] border border-slate-200 dark:border-slate-800 space-y-3">
          <div className="flex items-center justify-between">
            <div>
              <div className="text-xs text-red-600 dark:text-red-400 font-semibold">
                At-Risk Facility A · Emerging Shortage
              </div>
              <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100 mt-0.5">
                {recipientFacility.name}
              </h2>
            </div>
            <ShieldAlert className="w-5 h-5 text-red-600 dark:text-red-400" />
          </div>
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 pt-2 border-t border-slate-100 dark:border-slate-800 text-xs">
            <div>
              <span className="text-slate-500 block">Medicine</span>
              <span className="font-semibold text-slate-900 dark:text-slate-100">{medicine.name}</span>
            </div>
            <div>
              <span className="text-slate-500 block">Current Usable</span>
              <span className="font-mono font-semibold text-slate-900 dark:text-slate-100">
                {recipientCurrentForecast.currentUsableInventory} {medicine.unit}
              </span>
            </div>
            <div>
              <span className="text-slate-500 block">Daily Consumption</span>
              <span className="font-mono font-semibold text-slate-900 dark:text-slate-100">
                {recipientCurrentForecast.expectedDailyDemand}/day
              </span>
            </div>
            <div>
              <span className="text-slate-500 block">Confirmed PO</span>
              <span className="font-mono font-semibold text-slate-900 dark:text-slate-100">
                {pendingPO ? `${pendingPO.quantity}u on ${pendingPO.expectedArrivalDate}` : 'None'}
              </span>
            </div>
          </div>
        </div>

        <div className="p-5 rounded-xl bg-white dark:bg-[#111B2E] border border-slate-200 dark:border-slate-800 space-y-3">
          <div className="flex items-center justify-between">
            <div>
              <div className="text-xs text-teal-700 dark:text-teal-400 font-semibold">
                Eligible Donor Facility B · Expiring Surplus
              </div>
              <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100 mt-0.5">
                {donorFacility.name}
              </h2>
            </div>
            <Truck className="w-5 h-5 text-teal-600 dark:text-teal-400" />
          </div>
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 pt-2 border-t border-slate-100 dark:border-slate-800 text-xs">
            <div>
              <span className="text-slate-500 block">Total Usable</span>
              <span className="font-mono font-semibold text-slate-900 dark:text-slate-100">
                {donorForecast.currentUsableInventory} {medicine.unit}
              </span>
            </div>
            <div>
              <span className="text-slate-500 block">Safety Stock</span>
              <span className="font-mono font-semibold text-slate-900 dark:text-slate-100">
                &ge; {donorForecast.safetyStock} {medicine.unit}
              </span>
            </div>
            <div>
              <span className="text-slate-500 block">Expiring Batch</span>
              <span className="font-mono font-semibold text-amber-600 dark:text-amber-400">
                {expiringBatch ? `${expiringBatch.usableQty}u (${expiringBatch.daysUntilExpiry}d)` : 'Transferred'}
              </span>
            </div>
            <div>
              <span className="text-slate-500 block">Cold-Chain Route</span>
              <span className="font-mono font-semibold text-slate-900 dark:text-slate-100">
                {route.transitDays}d ({route.transitHours}h · {formatInr(route.costInr)})
              </span>
            </div>
          </div>
        </div>
      </div>

      {/* Trajectory Comparison Chart + Step Verification */}
      <div className="grid grid-cols-1 lg:grid-cols-5 gap-6">
        <div className="lg:col-span-3 p-5 rounded-xl bg-white dark:bg-[#111B2E] border border-slate-200 dark:border-slate-800 space-y-4">
          <div className="flex items-center justify-between">
            <div>
              <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                No Intervention vs. AI Redistribution (14-Day Inventory Trajectory)
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400">{chartSubtitle}</p>
            </div>
          </div>
          <div
            className="h-64 w-full"
            role="img"
            aria-label={`Line chart comparing 14-day ${medicine.name} inventory trajectory at ${recipientFacility.name} with and without AI redistribution`}
          >
            <ResponsiveContainer width="100%" height="100%">
              <LineChart data={chartData} margin={{ top: 8, right: 16, left: 0, bottom: 0 }}>
                <CartesianGrid strokeDasharray="3 3" stroke="rgba(148,163,184,0.2)" />
                <XAxis dataKey="day" tick={{ fontSize: 11, fill: '#64748b' }} />
                <YAxis tick={{ fontSize: 11, fill: '#64748b' }} width={36} />
                <Tooltip contentStyle={CHART_TOOLTIP_STYLE} />
                <ReferenceLine y={0} stroke="#dc2626" strokeWidth={1.5} />
                <Line
                  type="monotone"
                  dataKey="noIntervention"
                  name="No Intervention (Baseline)"
                  stroke="#dc2626"
                  strokeWidth={2}
                  strokeDasharray="4 4"
                />
                <Line
                  type="monotone"
                  dataKey="withIntervention"
                  name={metrics.hasIntervention ? 'With AI Redistribution' : 'Current (No Transfer Yet)'}
                  stroke="#059669"
                  strokeWidth={2.5}
                />
              </LineChart>
            </ResponsiveContainer>
          </div>

          {/* Measurable Difference Scorecard — Distinguishes Unmet Patient Demand vs Zero Ending Inventory */}
          <div className="grid grid-cols-3 gap-4 pt-3 border-t border-slate-100 dark:border-slate-800 text-xs">
            <div>
              <div className="text-slate-500">Unmet Demand Days (14d)</div>
              <div className="font-mono font-semibold text-sm mt-0.5 text-emerald-700 dark:text-emerald-400">
                {metrics.baselineUnmetDemandDays14}d → {metrics.interventionUnmetDemandDays14}d
              </div>
              <div className="text-[11px] text-slate-500 font-mono mt-0.5">
                Zero-end inv: {metrics.baselineZeroEndingInventoryDays14}d →{' '}
                {metrics.interventionZeroEndingInventoryDays14}d
              </div>
            </div>
            <div>
              <div className="text-slate-500">Unmet Shortage Units</div>
              <div className="font-mono font-semibold text-sm mt-0.5 text-emerald-700 dark:text-emerald-400">
                {metrics.baselineShortage14d} → {metrics.interventionShortage14d} {medicine.unit}
              </div>
            </div>
            <div>
              <div className="text-slate-500">Proposal Status</div>
              <div className="font-mono font-semibold text-sm mt-0.5 text-teal-700 dark:text-teal-400">
                {crisisProposal ? `${crisisProposal.status} (${crisisProposal.quantity}u)` : 'Awaiting analysis'}
              </div>
            </div>
          </div>
        </div>

        {/* Guided Verification Checklist */}
        <div className="lg:col-span-2 p-5 rounded-xl bg-white dark:bg-[#111B2E] border border-slate-200 dark:border-slate-800 space-y-3">
          <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
            Autonomous Decision Lifecycle Trace
          </h2>
          <div className="space-y-2.5">
            {steps.map((s) => (
              <div
                key={s.n}
                className="flex items-start gap-3 p-2.5 rounded-lg border border-slate-100 dark:border-slate-800/80 text-xs"
              >
                <span
                  className={`font-mono font-semibold shrink-0 ${
                    s.done ? 'text-emerald-600 dark:text-emerald-400' : 'text-slate-400'
                  }`}
                >
                  {s.n}.
                </span>
                <div className="text-slate-700 dark:text-slate-300 leading-relaxed">
                  <span className="font-semibold text-slate-900 dark:text-slate-100">{s.label}: </span>
                  {s.text}
                </div>
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}

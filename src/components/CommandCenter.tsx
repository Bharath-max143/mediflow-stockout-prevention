import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { ArrowRight, Play, ShieldAlert } from 'lucide-react';
import type { OverviewPayload } from '../lib/api';
import { formatInr } from '../lib/api';

interface CommandCenterProps {
  overview: OverviewPayload;
  onNavigate: (tab: string) => void;
  onRunAgents: () => void;
  agentsRunning: boolean;
}

const RISK_TEXT_CLASS: Record<string, string> = {
  Critical: 'text-red-600 dark:text-red-400 font-semibold',
  High: 'text-amber-600 dark:text-amber-400 font-semibold',
  Medium: 'text-sky-600 dark:text-sky-400 font-medium',
  Low: 'text-emerald-600 dark:text-emerald-400 font-medium',
};

export function CommandCenter({
  overview,
  onNavigate,
  onRunAgents,
  agentsRunning,
}: CommandCenterProps) {
  const { kpis, impact, facilities, expiryBuckets, historyTrend, topCriticalForecasts } = overview;

  const facilityRiskData = facilities.map((f) => ({
    name: f.code.replace('HYD-', ''),
    fullName: f.name,
    Critical: f.critCount,
    High: f.highCount,
    Medium: f.medCount,
  }));

  const kpiCards = [
    { label: 'Facilities Monitored', value: String(kpis.facilitiesMonitored), sub: 'Simulated Hyderabad district' },
    { label: 'Total Usable Inventory', value: kpis.totalUsableInventory.toLocaleString('en-IN'), sub: `${kpis.medicinesTracked} essential medicines` },
    { label: 'Predicted Stockouts (14d)', value: String(kpis.predictedStockouts), sub: `${kpis.criticalShortageAlerts} critical shortage alerts`, tone: kpis.predictedStockouts > 0 ? 'critical' : 'ok' },
    { label: 'Critical Shortage Alerts', value: String(kpis.criticalShortageAlerts), sub: 'Immediate intervention needed', tone: kpis.criticalShortageAlerts > 0 ? 'critical' : 'ok' },
    { label: 'Expiring Batches (<=30d)', value: String(kpis.expiringBatches30d), sub: 'FEFO monitoring active', tone: kpis.expiringBatches30d > 0 ? 'warn' : 'ok' },
    { label: 'Transferable Surplus', value: kpis.transferableSurplusUnits.toLocaleString('en-IN'), sub: 'Above donor safety stock', tone: 'teal' },
    { label: 'Pending AI Recommendations', value: String(kpis.pendingRecommendations), sub: 'Awaiting human approval', tone: 'teal' },
    { label: 'Approved / Active Transfers', value: String(kpis.approvedTransfers), sub: 'Simulated stock reserved/moved', tone: 'ok' },
    { label: 'Avoidable Wastage Risk', value: formatInr(kpis.estimatedAvoidableWastageInr), sub: `Net sim savings ${formatInr(impact.netSimulatedSavingsInr)}`, tone: 'warn' },
  ];

  return (
    <div className="space-y-6">
      {/* Executive Operational Header Strip */}
      <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4 pb-5 border-b border-slate-200 dark:border-slate-800">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-slate-900 dark:text-slate-50">
            Command Center Dashboard
          </h1>
          <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">
            Simulated Hyderabad District Medicine Supply Network · Reference Date{' '}
            <span className="font-mono tabular-nums">{overview.referenceDate}</span> ·{' '}
            {overview.connection.connected && overview.connection.mode === 'gemini'
              ? `Gemini API Active (${overview.connection.modelName})`
              : 'Algorithm-Only Fallback Mode (test AI connection in Agent Control)'}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-3 shrink-0">
          <button
            onClick={() => onNavigate('crisis')}
            className="px-4 py-2 text-sm font-medium rounded-lg border border-slate-300 dark:border-slate-700 text-slate-800 dark:text-slate-100 bg-white dark:bg-slate-900 hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors whitespace-nowrap shrink-0 flex items-center gap-2 cursor-pointer"
          >
            <ShieldAlert className="w-4 h-4 text-amber-600 dark:text-amber-400" />
            Crisis Prevention Demo
          </button>
          <button
            onClick={onRunAgents}
            disabled={agentsRunning}
            className="px-4 py-2 text-sm font-medium rounded-lg bg-teal-600 hover:bg-teal-700 disabled:opacity-60 text-white transition-colors whitespace-nowrap shrink-0 flex items-center gap-2 cursor-pointer"
          >
            <Play className="w-4 h-4" />
            {agentsRunning ? 'Agents Executing...' : 'Run Autonomous Analysis'}
          </button>
        </div>
      </div>

      {/* 9 Live Calculated KPI Grid (Single-Elevation, Hairline Borders, Tabular Numerals) */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
        {kpiCards.map((card) => (
          <div
            key={card.label}
            className="p-4 rounded-xl bg-white dark:bg-[#111B2E] border border-slate-200 dark:border-slate-800"
          >
            <div className="text-xs font-medium text-slate-500 dark:text-slate-400">
              {card.label}
            </div>
            <div
              className={`mt-1.5 text-2xl font-semibold font-mono tabular-nums ${
                card.tone === 'critical'
                  ? 'text-red-600 dark:text-red-400'
                  : card.tone === 'warn'
                  ? 'text-amber-600 dark:text-amber-400'
                  : card.tone === 'teal'
                  ? 'text-teal-700 dark:text-teal-400'
                  : card.tone === 'ok'
                  ? 'text-emerald-700 dark:text-emerald-400'
                  : 'text-slate-900 dark:text-slate-50'
              }`}
            >
              {card.value}
            </div>
            <div className="mt-1 text-xs text-slate-500 dark:text-slate-400">
              {card.sub}
            </div>
          </div>
        ))}
      </div>

      {/* Simulated Intervention Impact Summary Strip */}
      <div className="p-5 rounded-xl bg-white dark:bg-[#111B2E] border border-slate-200 dark:border-slate-800">
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2 pb-4 border-b border-slate-100 dark:border-slate-800">
          <div>
            <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
              Simulated Intervention Impact vs. Baseline (Identical Demand Assumptions)
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
              All impact figures are predicted simulation outputs, not real-world clinical outcomes.
            </p>
          </div>
          <button
            onClick={() => onNavigate('twin')}
            className="text-xs font-medium text-teal-700 dark:text-teal-400 hover:underline flex items-center gap-1 whitespace-nowrap shrink-0 cursor-pointer"
          >
            Open Digital Twin & Impact
            <ArrowRight className="w-3.5 h-3.5" />
          </button>
        </div>
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-4 pt-4">
          <div>
            <div className="text-xs text-slate-500 dark:text-slate-400">Stockouts Prevented</div>
            <div className="text-lg font-semibold font-mono tabular-nums text-emerald-700 dark:text-emerald-400">
              {impact.stockoutEventsPrevented}
            </div>
          </div>
          <div>
            <div className="text-xs text-slate-500 dark:text-slate-400">Stockout Days Reduced</div>
            <div className="text-lg font-semibold font-mono tabular-nums text-emerald-700 dark:text-emerald-400">
              {impact.stockoutDaysReduced}d
            </div>
          </div>
          <div>
            <div className="text-xs text-slate-500 dark:text-slate-400">Units Saved from Expiry</div>
            <div className="text-lg font-semibold font-mono tabular-nums text-teal-700 dark:text-teal-400">
              {impact.unitsSavedFromExpiry.toLocaleString('en-IN')}
            </div>
          </div>
          <div>
            <div className="text-xs text-slate-500 dark:text-slate-400">Avoidable Wastage Value</div>
            <div className="text-lg font-semibold font-mono tabular-nums text-slate-900 dark:text-slate-100">
              {formatInr(impact.avoidableWastageCostInr)}
            </div>
          </div>
          <div>
            <div className="text-xs text-slate-500 dark:text-slate-400">Est. Transport Cost</div>
            <div className="text-lg font-semibold font-mono tabular-nums text-slate-700 dark:text-slate-300">
              {formatInr(impact.transportCostInr)}
            </div>
          </div>
          <div>
            <div className="text-xs text-slate-500 dark:text-slate-400">Availability Lift</div>
            <div className="text-lg font-semibold font-mono tabular-nums text-emerald-700 dark:text-emerald-400">
              {impact.baselineAvailabilityPct}% → {impact.interventionAvailabilityPct}%
            </div>
          </div>
        </div>
      </div>

      {/* Primary Data Visualization Row */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        {/* Historical Consumption & Forecast Demand */}
        <div className="p-5 rounded-xl bg-white dark:bg-[#111B2E] border border-slate-200 dark:border-slate-800">
          <div className="flex items-center justify-between mb-4">
            <div>
              <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                Network Daily Consumption & 14-Day Forecast
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Last 30 days actual (simulated) vs. backtested time-series forecast
              </p>
            </div>
            <button
              onClick={() => onNavigate('forecasting')}
              className="text-xs font-medium text-teal-700 dark:text-teal-400 hover:underline whitespace-nowrap shrink-0 cursor-pointer"
            >
              Inspect Forecasts
            </button>
          </div>
          <div
            className="h-64 w-full"
            role="img"
            aria-label="Area chart comparing 30-day historical daily medicine consumption against 14-day projected network demand"
          >
            <ResponsiveContainer width="100%" height="100%">
              <AreaChart data={historyTrend} margin={{ top: 8, right: 12, left: 0, bottom: 0 }}>
                <CartesianGrid strokeDasharray="3 3" stroke="rgba(148,163,184,0.2)" />
                <XAxis dataKey="label" tick={{ fontSize: 11, fill: '#64748b' }} interval={5} />
                <YAxis tick={{ fontSize: 11, fill: '#64748b' }} width={46} />
                <Tooltip
                  contentStyle={{
                    backgroundColor: '#0f172a',
                    borderColor: '#334155',
                    borderRadius: 8,
                    color: '#f8fafc',
                    fontSize: 12,
                  }}
                />
                <Area
                  type="monotone"
                  dataKey="historicalConsumption"
                  name="Historical Units/Day"
                  stroke="#0d9488"
                  fill="#0d9488"
                  fillOpacity={0.14}
                  strokeWidth={2}
                />
                <Area
                  type="monotone"
                  dataKey="forecastDemand"
                  name="Forecast Units/Day"
                  stroke="#059669"
                  fill="#059669"
                  fillOpacity={0.18}
                  strokeDasharray="4 4"
                  strokeWidth={2}
                />
              </AreaChart>
            </ResponsiveContainer>
          </div>
        </div>

        {/* Facility Risk Distribution */}
        <div className="p-5 rounded-xl bg-white dark:bg-[#111B2E] border border-slate-200 dark:border-slate-800">
          <div className="flex items-center justify-between mb-4">
            <div>
              <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                Facility Stockout Risk Distribution
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Count of medicines per risk tier across 10 Hyderabad district facilities
              </p>
            </div>
            <button
              onClick={() => onNavigate('network')}
              className="text-xs font-medium text-teal-700 dark:text-teal-400 hover:underline whitespace-nowrap shrink-0 cursor-pointer"
            >
              Facility Network
            </button>
          </div>
          <div
            className="h-64 w-full"
            role="img"
            aria-label="Stacked bar chart of critical, high, and medium medicine stockout risk counts across 10 Hyderabad facilities"
          >
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={facilityRiskData} margin={{ top: 8, right: 12, left: 0, bottom: 0 }}>
                <CartesianGrid strokeDasharray="3 3" stroke="rgba(148,163,184,0.2)" />
                <XAxis dataKey="name" tick={{ fontSize: 11, fill: '#64748b' }} />
                <YAxis tick={{ fontSize: 11, fill: '#64748b' }} width={32} allowDecimals={false} />
                <Tooltip
                  contentStyle={{
                    backgroundColor: '#0f172a',
                    borderColor: '#334155',
                    borderRadius: 8,
                    color: '#f8fafc',
                    fontSize: 12,
                  }}
                />
                <Bar dataKey="Critical" stackId="risk" fill="#dc2626" radius={[0, 0, 0, 0]} />
                <Bar dataKey="High" stackId="risk" fill="#d97706" />
                <Bar dataKey="Medium" stackId="risk" fill="#0284c7" radius={[3, 3, 0, 0]} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </div>
      </div>

      {/* Second Row: Expiry Timeline + Critical Shortage Watchlist */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        <div className="p-5 rounded-xl bg-white dark:bg-[#111B2E] border border-slate-200 dark:border-slate-800">
          <div className="flex items-center justify-between mb-4">
            <div>
              <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                FEFO Expiry Timeline
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Projected wastage units by expiry bucket
              </p>
            </div>
            <button
              onClick={() => onNavigate('expiry')}
              className="text-xs font-medium text-teal-700 dark:text-teal-400 hover:underline whitespace-nowrap shrink-0 cursor-pointer"
            >
              Batch View
            </button>
          </div>
          <div
            className="h-56 w-full"
            role="img"
            aria-label="Bar chart showing estimated FEFO medicine expiry wastage units grouped by expiry horizon"
          >
            <ResponsiveContainer width="100%" height="100%">
              <BarChart
                data={expiryBuckets.filter((b) => b.bucket !== '>60d')}
                margin={{ top: 8, right: 8, left: 0, bottom: 0 }}
              >
                <CartesianGrid strokeDasharray="3 3" stroke="rgba(148,163,184,0.2)" />
                <XAxis dataKey="bucket" tick={{ fontSize: 11, fill: '#64748b' }} />
                <YAxis tick={{ fontSize: 11, fill: '#64748b' }} width={40} />
                <Tooltip
                  contentStyle={{
                    backgroundColor: '#0f172a',
                    borderColor: '#334155',
                    borderRadius: 8,
                    color: '#f8fafc',
                    fontSize: 12,
                  }}
                />
                <Bar dataKey="wastageUnits" name="Est. Wastage Units" radius={[4, 4, 0, 0]}>
                  {expiryBuckets
                    .filter((b) => b.bucket !== '>60d')
                    .map((entry) => (
                      <Cell
                        key={entry.bucket}
                        fill={
                          entry.bucket === 'Expired' || entry.bucket === '0-7d'
                            ? '#dc2626'
                            : entry.bucket === '8-15d'
                            ? '#d97706'
                            : '#0d9488'
                        }
                      />
                    ))}
                </Bar>
              </BarChart>
            </ResponsiveContainer>
          </div>
        </div>

        <div className="lg:col-span-2 p-5 rounded-xl bg-white dark:bg-[#111B2E] border border-slate-200 dark:border-slate-800 overflow-hidden">
          <div className="flex items-center justify-between mb-4">
            <div>
              <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                Highest-Priority Predicted Shortages
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Calculated dynamically from 90-day consumption, FEFO expiry, confirmed POs & approved transfers
              </p>
            </div>
            <button
              onClick={() => onNavigate('redistribution')}
              className="text-xs font-medium text-teal-700 dark:text-teal-400 hover:underline whitespace-nowrap shrink-0 cursor-pointer"
            >
              Review Proposals ({kpis.pendingRecommendations})
            </button>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-sm">
              <thead>
                <tr className="border-b border-slate-200 dark:border-slate-800 text-xs text-slate-500 dark:text-slate-400">
                  <th className="py-2 pr-3 font-medium">Facility</th>
                  <th className="py-2 pr-3 font-medium">Medicine</th>
                  <th className="py-2 pr-3 font-medium text-right">Usable</th>
                  <th className="py-2 pr-3 font-medium text-right">Demand/d</th>
                  <th className="py-2 pr-3 font-medium text-right">Stockout</th>
                  <th className="py-2 pr-3 font-medium text-right">14d Gap</th>
                  <th className="py-2 font-medium text-right">Risk</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80">
                {topCriticalForecasts.slice(0, 7).map((fc) => (
                  <tr
                    key={`${fc.facilityId}-${fc.medicineId}`}
                    className="hover:bg-slate-50 dark:hover:bg-slate-800/40 transition-colors"
                  >
                    <td className="py-2.5 pr-3 font-medium text-slate-900 dark:text-slate-100 whitespace-nowrap">
                      {fc.facilityName.replace(' (Sim)', '')}
                    </td>
                    <td className="py-2.5 pr-3 text-slate-700 dark:text-slate-300 whitespace-nowrap">
                      {fc.medicineName}
                    </td>
                    <td className="py-2.5 pr-3 text-right font-mono tabular-nums text-slate-900 dark:text-slate-100">
                      {fc.currentUsableInventory}
                    </td>
                    <td className="py-2.5 pr-3 text-right font-mono tabular-nums text-slate-600 dark:text-slate-400">
                      {fc.expectedDailyDemand}
                    </td>
                    <td className="py-2.5 pr-3 text-right font-mono tabular-nums text-slate-900 dark:text-slate-100">
                      {fc.stockoutInDays !== null ? `${fc.stockoutInDays}d` : '>30d'}
                    </td>
                    <td className="py-2.5 pr-3 text-right font-mono tabular-nums text-red-600 dark:text-red-400">
                      {fc.shortage14d > 0 ? `-${fc.shortage14d}` : '0'}
                    </td>
                    <td className={`py-2.5 text-right text-xs ${RISK_TEXT_CLASS[fc.riskLevel]}`}>
                      {fc.riskLevel}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      </div>
    </div>
  );
}

import { useEffect, useRef, useState } from 'react';
import {
  Area,
  AreaChart,
  CartesianGrid,
  Line,
  LineChart,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { SlidersHorizontal } from 'lucide-react';
import type { ForecastResult, RiskLevel } from '../shared/types';
import { api, type OverviewPayload } from '../lib/api';

interface ForecastingViewProps {
  overview: OverviewPayload;
  operatorAuthorized?: boolean;
  onRequireAuth?: () => void;
  onRefresh: () => void;
  onNotify: (msg: string, type?: 'info' | 'error') => void;
}

const RISK_LABEL_CLASS: Record<RiskLevel, string> = {
  Critical: 'text-red-600 dark:text-red-400 font-semibold',
  High: 'text-amber-600 dark:text-amber-400 font-semibold',
  Medium: 'text-sky-600 dark:text-sky-400 font-medium',
  Low: 'text-emerald-600 dark:text-emerald-400 font-medium',
};

export function ForecastingView({
  overview,
  operatorAuthorized = true,
  onRequireAuth,
  onRefresh,
  onNotify,
}: ForecastingViewProps) {
  const [forecasts, setForecasts] = useState<ForecastResult[]>([]);
  const [selectedFacility, setSelectedFacility] = useState<string>('ALL');
  const [riskFilter, setRiskFilter] = useState<string>('AT_RISK');
  const [includeProposed, setIncludeProposed] = useState<boolean>(false);
  const [activePair, setActivePair] = useState<{ facilityId: string; medicineId: string }>({
    facilityId: 'FAC-08',
    medicineId: 'MED-01',
  });
  const [detail, setDetail] = useState<ForecastResult | null>(null);
  const [history90d, setHistory90d] = useState<number[]>([]);
  const [critDays, setCritDays] = useState(overview.riskThresholds.criticalStockoutDays);
  const [highDays, setHighDays] = useState(overview.riskThresholds.highStockoutDays);
  const [medDays, setMedDays] = useState(overview.riskThresholds.mediumStockoutDays);
  const [showThresholds, setShowThresholds] = useState(false);
  const savingThresholdsRef = useRef(false);

  useEffect(() => {
    setCritDays(overview.riskThresholds.criticalStockoutDays);
    setHighDays(overview.riskThresholds.highStockoutDays);
    setMedDays(overview.riskThresholds.mediumStockoutDays);
  }, [
    overview.riskThresholds.criticalStockoutDays,
    overview.riskThresholds.highStockoutDays,
    overview.riskThresholds.mediumStockoutDays,
  ]);

  useEffect(() => {
    let cancelled = false;
    void api
      .getForecasts({
        facilityId: selectedFacility === 'ALL' ? undefined : selectedFacility,
        includeProposed,
      })
      .then((res) => {
        if (!cancelled && res.forecasts) setForecasts(res.forecasts);
      })
      .catch(() => {
        // Keep last valid forecast table on transient failure
      });
    return () => {
      cancelled = true;
    };
  }, [
    selectedFacility,
    includeProposed,
    overview.referenceDate,
    overview.kpis.totalUsableInventory,
    overview.kpis.approvedTransfers,
    overview.riskThresholds.criticalStockoutDays,
    overview.riskThresholds.highStockoutDays,
    overview.riskThresholds.mediumStockoutDays,
  ]);

  useEffect(() => {
    let cancelled = false;
    void api
      .getForecasts({
        facilityId: activePair.facilityId,
        medicineId: activePair.medicineId,
        includeProposed,
      })
      .then((res) => {
        if (cancelled) return;
        if (res.detail) setDetail(res.detail);
        if (res.history90d) setHistory90d(res.history90d);
      })
      .catch(() => {
        // Keep last valid detail view on transient failure
      });
    return () => {
      cancelled = true;
    };
  }, [
    activePair,
    includeProposed,
    overview.kpis.totalUsableInventory,
    overview.kpis.approvedTransfers,
    overview.riskThresholds.criticalStockoutDays,
    overview.riskThresholds.highStockoutDays,
    overview.riskThresholds.mediumStockoutDays,
  ]);

  const filtered = forecasts.filter((f) => {
    if (riskFilter === 'AT_RISK') return f.riskLevel !== 'Low' || f.shortage30d > 0;
    if (riskFilter === 'ALL') return true;
    return f.riskLevel === riskFilter;
  });

  const handleSaveThresholds = async () => {
    if (savingThresholdsRef.current) return;
    if (!operatorAuthorized) {
      onRequireAuth?.();
      onNotify('Sign in as an authorized operator to update risk thresholds.', 'error');
      return;
    }
    if (
      !Number.isInteger(critDays) ||
      !Number.isInteger(highDays) ||
      !Number.isInteger(medDays) ||
      critDays < 1 ||
      critDays > 14 ||
      highDays < 2 ||
      highDays > 30 ||
      medDays < 3 ||
      medDays > 60 ||
      !(critDays < highDays && highDays < medDays)
    ) {
      onNotify(
        'Risk thresholds must be whole days with Critical < High < Medium (Critical 1–14, High 2–30, Medium 3–60).',
        'error'
      );
      return;
    }

    savingThresholdsRef.current = true;
    try {
      await api.updateThresholds({
        criticalStockoutDays: critDays,
        highStockoutDays: highDays,
        mediumStockoutDays: medDays,
      });
      onNotify('Updated risk classification thresholds and recalculated forecasts.');
      onRefresh();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Failed to update thresholds', 'error');
    } finally {
      savingThresholdsRef.current = false;
    }
  };

  const historyChartData = history90d.slice(-45).map((val, idx) => ({
    day: `D-${45 - idx}`,
    actual: val,
    expected: detail?.expectedDailyDemand ?? val,
  }));

  return (
    <div className="space-y-6">
      <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4 pb-5 border-b border-slate-200 dark:border-slate-800">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-slate-900 dark:text-slate-50">
            Predictive Stockout Intelligence
          </h1>
          <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">
            Historical backtesting across Weighted Moving Average, Simple Exponential Smoothing & Holt Linear Trend · Accounts for FEFO expiry, confirmed POs & approved transfers
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <label className="flex items-center gap-2 text-xs text-slate-700 dark:text-slate-300 cursor-pointer">
            <input
              type="checkbox"
              checked={includeProposed}
              onChange={(e) => setIncludeProposed(e.target.checked)}
              className="rounded border-slate-300 text-teal-600 focus:ring-teal-500"
            />
            Preview with Proposed Transfers
          </label>
          <button
            onClick={() => setShowThresholds((v) => !v)}
            className="px-3 py-1.5 text-xs font-medium rounded-lg border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-200 bg-white dark:bg-slate-900 hover:bg-slate-50 dark:hover:bg-slate-800 flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer"
          >
            <SlidersHorizontal className="w-3.5 h-3.5" />
            Risk Thresholds
          </button>
        </div>
      </div>

      {showThresholds && (
        <div className="p-4 rounded-xl bg-white dark:bg-[#111B2E] border border-slate-200 dark:border-slate-800 flex flex-wrap items-end gap-4">
          <div>
            <label htmlFor="threshold-crit-days" className="block text-xs text-slate-600 dark:text-slate-400 mb-1">Critical (&le; days)</label>
            <input
              id="threshold-crit-days"
              type="number"
              min={1}
              max={14}
              value={critDays}
              onChange={(e) => setCritDays(Number(e.target.value))}
              className="w-24 px-3 py-1.5 text-sm font-mono rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
            />
          </div>
          <div>
            <label htmlFor="threshold-high-days" className="block text-xs text-slate-600 dark:text-slate-400 mb-1">High (&le; days)</label>
            <input
              id="threshold-high-days"
              type="number"
              min={2}
              max={30}
              value={highDays}
              onChange={(e) => setHighDays(Number(e.target.value))}
              className="w-24 px-3 py-1.5 text-sm font-mono rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
            />
          </div>
          <div>
            <label htmlFor="threshold-med-days" className="block text-xs text-slate-600 dark:text-slate-400 mb-1">Medium (&le; days)</label>
            <input
              id="threshold-med-days"
              type="number"
              min={3}
              max={60}
              value={medDays}
              onChange={(e) => setMedDays(Number(e.target.value))}
              className="w-24 px-3 py-1.5 text-sm font-mono rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
            />
          </div>
          <button
            onClick={handleSaveThresholds}
            className="px-4 py-1.5 text-xs font-medium rounded-lg bg-teal-600 hover:bg-teal-700 text-white whitespace-nowrap cursor-pointer"
          >
            Save Thresholds
          </button>
        </div>
      )}

      {/* Selected Pair Deep-Dive Charts */}
      {detail && (
        <div className="p-5 rounded-xl bg-white dark:bg-[#111B2E] border border-slate-200 dark:border-slate-800 space-y-5">
          <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-3 pb-4 border-b border-slate-100 dark:border-slate-800">
            <div>
              <div className="text-xs text-slate-500 dark:text-slate-400">
                {detail.facilityName} · {detail.criticality} Criticality · Lead Time {detail.leadTimeDays}d
              </div>
              <h2 className="text-lg font-semibold text-slate-900 dark:text-slate-50 mt-0.5">
                {detail.medicineName}
              </h2>
            </div>
            <div className="flex flex-wrap items-center gap-6 text-xs">
              <div>
                <span className="text-slate-500 dark:text-slate-400 block">Selected Model</span>
                <span className="font-mono font-semibold text-teal-700 dark:text-teal-400">
                  {detail.methodUsed} (MAPE {detail.backtestMape}%)
                </span>
              </div>
              <div>
                <span className="text-slate-500 dark:text-slate-400 block">Expected Demand</span>
                <span className="font-mono font-semibold text-slate-900 dark:text-slate-100">
                  {detail.expectedDailyDemand}/day ({detail.demandTrendPct >= 0 ? '+' : ''}
                  {detail.demandTrendPct}%)
                </span>
              </div>
              <div>
                <span className="text-slate-500 dark:text-slate-400 block">Stockout ETA</span>
                <span className={`font-mono ${RISK_LABEL_CLASS[detail.riskLevel]}`}>
                  {detail.stockoutInDays !== null
                    ? `${detail.stockoutInDays}d (${detail.estimatedStockoutDate})`
                    : 'No stockout in 30d'}
                </span>
              </div>
              <div>
                <span className="text-slate-500 dark:text-slate-400 block">Safety Stock</span>
                <span className="font-mono font-semibold text-slate-900 dark:text-slate-100">
                  {detail.safetyStock} units
                </span>
              </div>
            </div>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
            <div>
              <h3 className="text-xs font-semibold text-slate-700 dark:text-slate-300 mb-3">
                30-Day Projected Inventory Trajectory (with Uncertainty Band & Safety Stock)
              </h3>
              <div
                className="h-60 w-full"
                role="img"
                aria-label={`30-day projected usable inventory trajectory for ${detail.medicineName} at ${detail.facilityName}`}
              >
                <ResponsiveContainer width="100%" height="100%">
                  <AreaChart data={detail.dailyProjections} margin={{ top: 8, right: 12, left: 0, bottom: 0 }}>
                    <CartesianGrid strokeDasharray="3 3" stroke="rgba(148,163,184,0.2)" />
                    <XAxis dataKey="day" tickFormatter={(d) => `D+${d}`} tick={{ fontSize: 11, fill: '#64748b' }} />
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
                    <ReferenceLine
                      y={detail.safetyStock}
                      stroke="#d97706"
                      strokeDasharray="4 4"
                      label={{ value: `Safety (${detail.safetyStock})`, position: 'insideTopRight', fill: '#d97706', fontSize: 11 }}
                    />
                    <Area
                      type="monotone"
                      dataKey="upperBound"
                      name="Upper Uncertainty"
                      stroke="none"
                      fill="#0d9488"
                      fillOpacity={0.1}
                    />
                    <Area
                      type="monotone"
                      dataKey="projectedInventory"
                      name="Projected Usable Stock"
                      stroke="#0d9488"
                      fill="#0d9488"
                      fillOpacity={0.22}
                      strokeWidth={2}
                    />
                  </AreaChart>
                </ResponsiveContainer>
              </div>
            </div>

            <div>
              <h3 className="text-xs font-semibold text-slate-700 dark:text-slate-300 mb-3">
                45-Day Historical Consumption & Method Backtest Error Comparison
              </h3>
              <div
                className="h-44 w-full"
                role="img"
                aria-label={`45-day historical daily consumption chart for ${detail.medicineName} at ${detail.facilityName}`}
              >
                <ResponsiveContainer width="100%" height="100%">
                  <LineChart data={historyChartData} margin={{ top: 6, right: 12, left: 0, bottom: 0 }}>
                    <CartesianGrid strokeDasharray="3 3" stroke="rgba(148,163,184,0.2)" />
                    <XAxis dataKey="day" tick={{ fontSize: 10, fill: '#64748b' }} interval={8} />
                    <YAxis tick={{ fontSize: 11, fill: '#64748b' }} width={36} />
                    <Tooltip
                      contentStyle={{
                        backgroundColor: '#0f172a',
                        borderColor: '#334155',
                        borderRadius: 8,
                        color: '#f8fafc',
                        fontSize: 12,
                      }}
                    />
                    <Line type="monotone" dataKey="actual" name="Actual Daily Use" stroke="#334155" strokeWidth={1.75} dot={false} />
                    <Line type="monotone" dataKey="expected" name="Selected Baseline" stroke="#059669" strokeDasharray="4 4" strokeWidth={2} dot={false} />
                  </LineChart>
                </ResponsiveContainer>
              </div>
              <div className="mt-3 grid grid-cols-3 gap-3 text-xs pt-2 border-t border-slate-100 dark:border-slate-800">
                {detail.methodErrors.map((me) => (
                  <div
                    key={me.method}
                    className={`p-2 rounded-lg border ${
                      me.method === detail.methodUsed
                        ? 'border-teal-500/60 bg-teal-50/50 dark:bg-teal-950/30'
                        : 'border-slate-200 dark:border-slate-800'
                    }`}
                  >
                    <div className="font-medium text-slate-800 dark:text-slate-200">
                      {me.method} {me.method === detail.methodUsed ? '· Selected' : ''}
                    </div>
                    <div className="font-mono tabular-nums text-slate-500 dark:text-slate-400 mt-0.5">
                      MAPE {me.mape}% · RMSE {me.rmse}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Filter Bar & Full Forecast Table */}
      <div className="p-5 rounded-xl bg-white dark:bg-[#111B2E] border border-slate-200 dark:border-slate-800 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-1 p-1 bg-slate-100 dark:bg-slate-900 rounded-lg">
            {[
              { id: 'AT_RISK', label: 'At Risk' },
              { id: 'Critical', label: 'Critical' },
              { id: 'High', label: 'High' },
              { id: 'Medium', label: 'Medium' },
              { id: 'ALL', label: 'All Pairs' },
            ].map((tab) => (
              <button
                key={tab.id}
                onClick={() => setRiskFilter(tab.id)}
                className={`px-3 py-1 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  riskFilter === tab.id
                    ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-50 shadow-xs'
                    : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>

          <select
            aria-label="Filter stockout forecasts by facility"
            value={selectedFacility}
            onChange={(e) => setSelectedFacility(e.target.value)}
            className="px-3 py-1.5 text-xs rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-800 dark:text-slate-200"
          >
            <option value="ALL">All 10 Facilities</option>
            {overview.facilities.map((f) => (
              <option key={f.id} value={f.id}>
                {f.name}
              </option>
            ))}
          </select>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse text-xs">
            <thead>
              <tr className="border-b border-slate-200 dark:border-slate-800 text-slate-500 dark:text-slate-400">
                <th className="py-2 pr-3 font-medium">Facility</th>
                <th className="py-2 pr-3 font-medium">Medicine</th>
                <th className="py-2 pr-3 font-medium">Model</th>
                <th className="py-2 pr-3 font-medium text-right">Usable</th>
                <th className="py-2 pr-3 font-medium text-right">In PO</th>
                <th className="py-2 pr-3 font-medium text-right">Daily</th>
                <th className="py-2 pr-3 font-medium text-right">Safety</th>
                <th className="py-2 pr-3 font-medium text-right">Stockout</th>
                <th className="py-2 pr-3 font-medium text-right">7d Gap</th>
                <th className="py-2 pr-3 font-medium text-right">14d Gap</th>
                <th className="py-2 pr-3 font-medium text-right">30d Gap</th>
                <th className="py-2 font-medium text-right">Risk</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80">
              {filtered.slice(0, 45).map((fc) => {
                const isSelected =
                  activePair.facilityId === fc.facilityId && activePair.medicineId === fc.medicineId;
                return (
                  <tr
                    key={`${fc.facilityId}-${fc.medicineId}`}
                    onClick={() => setActivePair({ facilityId: fc.facilityId, medicineId: fc.medicineId })}
                    className={`cursor-pointer transition-colors ${
                      isSelected
                        ? 'bg-teal-50/70 dark:bg-teal-950/40'
                        : 'hover:bg-slate-50 dark:hover:bg-slate-800/40'
                    }`}
                  >
                    <td className="py-2.5 pr-3 font-medium text-slate-900 dark:text-slate-100 whitespace-nowrap">
                      {fc.facilityName.replace(' (Sim)', '')}
                    </td>
                    <td className="py-2.5 pr-3 text-slate-700 dark:text-slate-300 whitespace-nowrap">
                      {fc.medicineName}
                    </td>
                    <td className="py-2.5 pr-3 font-mono text-slate-500 dark:text-slate-400">
                      {fc.methodUsed}
                    </td>
                    <td className="py-2.5 pr-3 text-right font-mono tabular-nums text-slate-900 dark:text-slate-100">
                      {fc.currentUsableInventory}
                    </td>
                    <td className="py-2.5 pr-3 text-right font-mono tabular-nums text-slate-600 dark:text-slate-400">
                      {fc.incomingPOUnits}
                    </td>
                    <td className="py-2.5 pr-3 text-right font-mono tabular-nums text-slate-700 dark:text-slate-300">
                      {fc.expectedDailyDemand}
                    </td>
                    <td className="py-2.5 pr-3 text-right font-mono tabular-nums text-slate-600 dark:text-slate-400">
                      {fc.safetyStock}
                    </td>
                    <td className="py-2.5 pr-3 text-right font-mono tabular-nums text-slate-900 dark:text-slate-100">
                      {fc.stockoutInDays !== null ? `${fc.stockoutInDays}d` : '>30d'}
                    </td>
                    <td className="py-2.5 pr-3 text-right font-mono tabular-nums text-slate-700 dark:text-slate-300">
                      {fc.shortage7d}
                    </td>
                    <td className="py-2.5 pr-3 text-right font-mono tabular-nums text-red-600 dark:text-red-400">
                      {fc.shortage14d}
                    </td>
                    <td className="py-2.5 pr-3 text-right font-mono tabular-nums text-slate-700 dark:text-slate-300">
                      {fc.shortage30d}
                    </td>
                    <td className={`py-2.5 text-right ${RISK_LABEL_CLASS[fc.riskLevel]}`}>
                      {fc.riskLevel}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}

import { useEffect, useRef, useState } from 'react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { FlaskConical, RotateCcw } from 'lucide-react';
import type { DigitalTwinParams, DigitalTwinResult } from '../shared/types';
import { getErrorMessage } from '../shared/errors';
import { api, formatInr, type OverviewPayload } from '../lib/api';
import { CHART_TOOLTIP_STYLE, stripSimSuffix } from '../lib/uiHelpers';

interface DigitalTwinViewProps {
  overview: OverviewPayload;
}

const DEFAULT_PARAMS: DigitalTwinParams = {
  demandMultiplierPct: 140,
  seasonalWavePct: 15,
  supplierDelayDays: 4,
  transportDisruptionFactor: 1.25,
  closedFacilityId: null,
  shockMedicineId: null,
  shockFacilityId: null,
  shockInventoryDropPct: 0,
};

export function DigitalTwinView({ overview }: DigitalTwinViewProps) {
  const [params, setParams] = useState<DigitalTwinParams>(DEFAULT_PARAMS);
  const [result, setResult] = useState<DigitalTwinResult | null>(null);
  const [loading, setLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const loadingRef = useRef(false);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const runSim = async (p: DigitalTwinParams) => {
    if (loadingRef.current) return;
    loadingRef.current = true;
    setLoading(true);
    setErrorMsg(null);
    try {
      const res = await api.simulateDigitalTwin(p);
      if (mountedRef.current) setResult(res);
    } catch (err) {
      if (mountedRef.current) {
        setErrorMsg(getErrorMessage(err, 'Digital Twin simulation failed. Please try again.'));
      }
    } finally {
      loadingRef.current = false;
      if (mountedRef.current) setLoading(false);
    }
  };

  useEffect(() => {
    void runSim(DEFAULT_PARAMS);
  }, []);

  const compareChartData = result
    ? [
        {
          metric: 'Predicted Stockouts',
          Baseline: result.baseline.predictedStockouts,
          Intervention: result.intervention.predictedStockouts,
        },
        {
          metric: 'Critical Alerts',
          Baseline: result.baseline.criticalAlerts,
          Intervention: result.intervention.criticalAlerts,
        },
        {
          metric: 'Stockout Days (14d)',
          Baseline: result.impact.baselineStockoutDays,
          Intervention: result.impact.interventionStockoutDays,
        },
      ]
    : [];

  return (
    <div className="space-y-6">
      <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4 pb-5 border-b border-slate-200 dark:border-slate-800">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-slate-900 dark:text-slate-50">
            Medicine Digital Twin & Impact Measurement
          </h1>
          <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">
            Isolated sandbox clone of the simulated Hyderabad network — stress-test surges, delays & facility closures without altering live inventory
          </p>
        </div>
        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            disabled={loading}
            onClick={() => {
              const base: DigitalTwinParams = {
                demandMultiplierPct: 100,
                seasonalWavePct: 0,
                supplierDelayDays: 0,
                transportDisruptionFactor: 1,
                closedFacilityId: null,
                shockMedicineId: null,
                shockFacilityId: null,
                shockInventoryDropPct: 0,
              };
              setParams(base);
              void runSim(base);
            }}
            className="px-3 py-2 text-xs font-medium rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200 disabled:opacity-50 flex items-center gap-1.5 cursor-pointer"
          >
            <RotateCcw className="w-3.5 h-3.5" />
            Reset Baseline
          </button>
          <button
            type="button"
            disabled={loading}
            onClick={() => runSim(params)}
            className="px-4 py-2 text-xs font-medium rounded-lg bg-teal-600 hover:bg-teal-700 disabled:opacity-50 text-white flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
          >
            <FlaskConical className="w-3.5 h-3.5" />
            {loading ? 'Simulating...' : 'Run Twin Simulation'}
          </button>
        </div>
      </div>

      {errorMsg && (
        <div
          role="alert"
          className="p-3.5 rounded-xl bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-900/60 text-xs text-red-700 dark:text-red-300"
        >
          {errorMsg}
        </div>
      )}

      {/* Scenario Parameters */}
      <div className="p-5 rounded-xl bg-white dark:bg-[#111B2E] border border-slate-200 dark:border-slate-800 grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-5 text-xs">
        <div>
          <div className="flex justify-between font-medium text-slate-800 dark:text-slate-200 mb-1.5">
            <label htmlFor="twin-demand-mult">Sudden Demand Multiplier</label>
            <span className="font-mono text-teal-700 dark:text-teal-400">
              {params.demandMultiplierPct}% ({params.demandMultiplierPct - 100 >= 0 ? '+' : ''}
              {params.demandMultiplierPct - 100}%)
            </span>
          </div>
          <input
            id="twin-demand-mult"
            type="range"
            min={70}
            max={220}
            step={5}
            value={params.demandMultiplierPct}
            onChange={(e) => setParams({ ...params, demandMultiplierPct: Number(e.target.value) })}
            className="w-full accent-teal-600"
          />
        </div>

        <div>
          <div className="flex justify-between font-medium text-slate-800 dark:text-slate-200 mb-1.5">
            <label htmlFor="twin-seasonal-wave">Seasonal Demand Wave</label>
            <span className="font-mono text-teal-700 dark:text-teal-400">+{params.seasonalWavePct}%</span>
          </div>
          <input
            id="twin-seasonal-wave"
            type="range"
            min={0}
            max={40}
            step={5}
            value={params.seasonalWavePct}
            onChange={(e) => setParams({ ...params, seasonalWavePct: Number(e.target.value) })}
            className="w-full accent-teal-600"
          />
        </div>

        <div>
          <div className="flex justify-between font-medium text-slate-800 dark:text-slate-200 mb-1.5">
            <label htmlFor="twin-supplier-delay">Supplier Delivery Delay</label>
            <span className="font-mono text-amber-600 dark:text-amber-400">+{params.supplierDelayDays} days</span>
          </div>
          <input
            id="twin-supplier-delay"
            type="range"
            min={0}
            max={14}
            step={1}
            value={params.supplierDelayDays}
            onChange={(e) => setParams({ ...params, supplierDelayDays: Number(e.target.value) })}
            className="w-full accent-teal-600"
          />
        </div>

        <div>
          <div className="flex justify-between font-medium text-slate-800 dark:text-slate-200 mb-1.5">
            <label htmlFor="twin-transport-factor">Transport Disruption Multiplier</label>
            <span className="font-mono text-slate-700 dark:text-slate-300">
              {params.transportDisruptionFactor.toFixed(2)}x
            </span>
          </div>
          <input
            id="twin-transport-factor"
            type="range"
            min={1}
            max={2.5}
            step={0.25}
            value={params.transportDisruptionFactor}
            onChange={(e) => setParams({ ...params, transportDisruptionFactor: Number(e.target.value) })}
            className="w-full accent-teal-600"
          />
        </div>

        <div>
          <label htmlFor="twin-closed-facility" className="block font-medium text-slate-800 dark:text-slate-200 mb-1.5">
            Temporary Facility Closure (Unavailable Donor)
          </label>
          <select
            id="twin-closed-facility"
            value={params.closedFacilityId ?? ''}
            onChange={(e) => setParams({ ...params, closedFacilityId: e.target.value || null })}
            className="w-full px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-800 dark:text-slate-200"
          >
            <option value="">None (All 10 Operational)</option>
            {overview.facilities.map((f) => (
              <option key={f.id} value={f.id}>
                Close {stripSimSuffix(f.name)}
              </option>
            ))}
          </select>
        </div>

        <div>
          <div className="flex justify-between font-medium text-slate-800 dark:text-slate-200 mb-1.5">
            <label htmlFor="twin-inventory-shock">Unexpected Network Inventory Shock</label>
            <span className="font-mono text-red-600 dark:text-red-400">-{params.shockInventoryDropPct}%</span>
          </div>
          <input
            id="twin-inventory-shock"
            type="range"
            min={0}
            max={60}
            step={5}
            value={params.shockInventoryDropPct}
            onChange={(e) => setParams({ ...params, shockInventoryDropPct: Number(e.target.value) })}
            className="w-full accent-teal-600"
          />
        </div>
      </div>

      {/* Results: Baseline vs Intervention + Impact Measurement */}
      {result && (
        <>
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
            <div className="p-4 rounded-xl bg-white dark:bg-[#111B2E] border border-slate-200 dark:border-slate-800">
              <div className="text-xs text-slate-500">Stockouts Prevented (Sim)</div>
              <div className="mt-1 text-2xl font-semibold font-mono tabular-nums text-emerald-700 dark:text-emerald-400">
                {result.impact.stockoutEventsPrevented}
              </div>
              <div className="text-xs text-slate-500 mt-0.5 font-mono">
                {result.baseline.predictedStockouts} → {result.intervention.predictedStockouts} events
              </div>
            </div>
            <div className="p-4 rounded-xl bg-white dark:bg-[#111B2E] border border-slate-200 dark:border-slate-800">
              <div className="text-xs text-slate-500">Stockout Days Reduced</div>
              <div className="mt-1 text-2xl font-semibold font-mono tabular-nums text-emerald-700 dark:text-emerald-400">
                {result.impact.stockoutDaysReduced}d
              </div>
              <div className="text-xs text-slate-500 mt-0.5 font-mono">
                Availability {result.impact.baselineAvailabilityPct}% → {result.impact.interventionAvailabilityPct}%
              </div>
            </div>
            <div className="p-4 rounded-xl bg-white dark:bg-[#111B2E] border border-slate-200 dark:border-slate-800">
              <div className="text-xs text-slate-500">Units Saved from Expiry</div>
              <div className="mt-1 text-2xl font-semibold font-mono tabular-nums text-teal-700 dark:text-teal-400">
                {result.impact.unitsSavedFromExpiry}
              </div>
              <div className="text-xs text-slate-500 mt-0.5 font-mono">
                Avoidable waste {formatInr(result.impact.avoidableWastageCostInr)}
              </div>
            </div>
            <div className="p-4 rounded-xl bg-white dark:bg-[#111B2E] border border-slate-200 dark:border-slate-800">
              <div className="text-xs text-slate-500">Net Simulated Savings</div>
              <div className="mt-1 text-2xl font-semibold font-mono tabular-nums text-slate-900 dark:text-slate-50">
                {formatInr(result.impact.netSimulatedSavingsInr)}
              </div>
              <div className="text-xs text-slate-500 mt-0.5 font-mono">
                After {formatInr(result.impact.transportCostInr)} transport cost
              </div>
            </div>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
            <div className="p-5 rounded-xl bg-white dark:bg-[#111B2E] border border-slate-200 dark:border-slate-800">
              <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100 mb-3">
                Baseline vs. AI Intervention Outcomes (Identical Demand)
              </h2>
              <div
                className="h-60 w-full"
                role="img"
                aria-label="Bar chart comparing baseline versus AI intervention stockouts, critical alerts, and 14-day stockout days under Digital Twin scenario"
              >
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={compareChartData} margin={{ top: 8, right: 16, left: 0, bottom: 0 }}>
                    <CartesianGrid strokeDasharray="3 3" stroke="rgba(148,163,184,0.2)" />
                    <XAxis dataKey="metric" tick={{ fontSize: 11, fill: '#64748b' }} />
                    <YAxis tick={{ fontSize: 11, fill: '#64748b' }} width={36} />
                    <Tooltip contentStyle={CHART_TOOLTIP_STYLE} />
                    <Bar dataKey="Baseline" fill="#dc2626" radius={[4, 4, 0, 0]} />
                    <Bar dataKey="Intervention" fill="#059669" radius={[4, 4, 0, 0]} />
                  </BarChart>
                </ResponsiveContainer>
              </div>
              <div className="mt-3 text-xs text-slate-500 dark:text-slate-400">
                Recommended in twin: {result.intervention.recommendedTransfersCount} transfers ({result.intervention.recommendedTransferUnits} units, {result.impact.facilitiesSupported} facilities supported) and {result.intervention.recommendedProcurementsCount} procurement orders ({formatInr(result.intervention.procurementNeededInr)}).
              </div>
            </div>

            <div className="p-5 rounded-xl bg-white dark:bg-[#111B2E] border border-slate-200 dark:border-slate-800 overflow-x-auto">
              <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100 mb-3">
                Most Impacted Facilities & Medicines Under Scenario
              </h2>
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="border-b border-slate-200 dark:border-slate-800 text-slate-500">
                    <th scope="col" className="py-2 pr-2 font-medium">Facility</th>
                    <th scope="col" className="py-2 pr-2 font-medium">Medicine</th>
                    <th scope="col" className="py-2 pr-2 font-medium text-right">Base Gap</th>
                    <th scope="col" className="py-2 pr-2 font-medium text-right">After AI</th>
                    <th scope="col" className="py-2 font-medium">Simulated Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80">
                  {result.topAffectedItems.map((item) => (
                    <tr key={`${item.facilityId}-${item.medicineId}`}>
                      <td className="py-2 pr-2 font-medium text-slate-900 dark:text-slate-100 whitespace-nowrap">
                        {stripSimSuffix(item.facilityName)}
                      </td>
                      <td className="py-2 pr-2 text-slate-700 dark:text-slate-300 whitespace-nowrap">
                        {item.medicineName}
                      </td>
                      <td className="py-2 pr-2 text-right font-mono text-red-600 dark:text-red-400">
                        -{item.baselineShortage14d}
                      </td>
                      <td className="py-2 pr-2 text-right font-mono text-emerald-700 dark:text-emerald-400">
                        {item.interventionShortage14d > 0 ? `-${item.interventionShortage14d}` : '0'}
                      </td>
                      <td className="py-2 text-slate-600 dark:text-slate-400">{item.actionSummary}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </>
      )}
    </div>
  );
}

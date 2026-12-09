import { useEffect, useState } from 'react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import type { ExpiryBatchAnalysis } from '../shared/types';
import { api, formatInr, type OverviewPayload } from '../lib/api';
import { CHART_TOOLTIP_STYLE, stripSimSuffix, type TabId } from '../lib/uiHelpers';

interface ExpiryViewProps {
  overview: OverviewPayload;
  onNavigate: (tab: TabId) => void;
}

export function ExpiryView({ overview, onNavigate }: ExpiryViewProps) {
  const [batches, setBatches] = useState<ExpiryBatchAnalysis[]>([]);
  const [windowDays, setWindowDays] = useState<number>(60);
  const [search, setSearch] = useState('');

  useEffect(() => {
    let cancelled = false;
    void api
      .getExpiry({ maxDays: windowDays })
      .then((res) => {
        if (!cancelled) setBatches(res.batches);
      })
      .catch(() => {
        // Preserve last valid batch list on transient network failure
      });
    return () => {
      cancelled = true;
    };
  }, [
    windowDays,
    overview.referenceDate,
    overview.kpis.totalUsableInventory,
    overview.kpis.approvedTransfers,
    overview.transferProposals.length,
  ]);

  const filtered = batches.filter((b) => {
    if (!search.trim()) return true;
    const q = search.toLowerCase();
    return (
      b.medicineName.toLowerCase().includes(q) ||
      b.facilityName.toLowerCase().includes(q) ||
      b.batchNumber.toLowerCase().includes(q)
    );
  });

  const totalWastageUnits = filtered.reduce((s, b) => s + b.estimatedWastageQty, 0);
  const totalValueAtRisk = filtered.reduce((s, b) => s + b.valueAtRiskInr, 0);
  const totalTransferable = filtered.reduce((s, b) => s + b.transferableSurplusQty, 0);
  const expiredCount = filtered.filter((b) => b.bucket === 'Expired').length;

  return (
    <div className="space-y-6">
      <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4 pb-5 border-b border-slate-200 dark:border-slate-800">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-slate-900 dark:text-slate-50">
            Medicine Expiry Intelligence
          </h1>
          <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">
            Strict First Expiry, First Out (FEFO) sequential consumption simulation — zero double-counting across batches, expired stock strictly blocked from redistribution
          </p>
        </div>
        <button
          type="button"
          onClick={() => onNavigate('redistribution')}
          className="px-4 py-2 text-xs font-medium rounded-lg bg-teal-600 hover:bg-teal-700 text-white whitespace-nowrap shrink-0 cursor-pointer"
        >
          View Redistribution Matches
        </button>
      </div>

      {/* Summary Strip */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="p-4 rounded-xl bg-white dark:bg-[#111B2E] border border-slate-200 dark:border-slate-800">
          <div className="text-xs text-slate-500 dark:text-slate-400">Batches Within {windowDays}d</div>
          <div className="mt-1 text-2xl font-semibold font-mono tabular-nums text-slate-900 dark:text-slate-50">
            {filtered.length}
          </div>
          <div className="text-xs text-red-600 dark:text-red-400 mt-0.5">
            {expiredCount} already expired (quarantined)
          </div>
        </div>
        <div className="p-4 rounded-xl bg-white dark:bg-[#111B2E] border border-slate-200 dark:border-slate-800">
          <div className="text-xs text-slate-500 dark:text-slate-400">Projected Wastage (FEFO)</div>
          <div className="mt-1 text-2xl font-semibold font-mono tabular-nums text-amber-600 dark:text-amber-400">
            {totalWastageUnits.toLocaleString('en-IN')}
          </div>
          <div className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">Unconsumed before expiry</div>
        </div>
        <div className="p-4 rounded-xl bg-white dark:bg-[#111B2E] border border-slate-200 dark:border-slate-800">
          <div className="text-xs text-slate-500 dark:text-slate-400">Estimated Value at Risk</div>
          <div className="mt-1 text-2xl font-semibold font-mono tabular-nums text-red-600 dark:text-red-400">
            {formatInr(totalValueAtRisk)}
          </div>
          <div className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">Simulated unit valuation</div>
        </div>
        <div className="p-4 rounded-xl bg-white dark:bg-[#111B2E] border border-slate-200 dark:border-slate-800">
          <div className="text-xs text-slate-500 dark:text-slate-400">Transferable Expiring Surplus</div>
          <div className="mt-1 text-2xl font-semibold font-mono tabular-nums text-teal-700 dark:text-teal-400">
            {totalTransferable.toLocaleString('en-IN')}
          </div>
          <div className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">Meets min shelf life + safety stock</div>
        </div>
      </div>

      {/* Expiry Buckets Bar Chart */}
      <div className="p-5 rounded-xl bg-white dark:bg-[#111B2E] border border-slate-200 dark:border-slate-800">
        <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100 mb-3">
          Expiry Value at Risk by Window (INR)
        </h2>
        <div
          className="h-52 w-full"
          role="img"
          aria-label="Bar chart displaying estimated INR medicine expiry value at risk by expiration window"
        >
          <ResponsiveContainer width="100%" height="100%">
            <BarChart data={overview.expiryBuckets} margin={{ top: 8, right: 16, left: 0, bottom: 0 }}>
              <CartesianGrid strokeDasharray="3 3" stroke="rgba(148,163,184,0.2)" />
              <XAxis dataKey="bucket" tick={{ fontSize: 11, fill: '#64748b' }} />
              <YAxis tick={{ fontSize: 11, fill: '#64748b' }} width={56} />
              <Tooltip formatter={(val) => formatInr(Number(val))} contentStyle={CHART_TOOLTIP_STYLE} />
              <Bar dataKey="valueAtRiskInr" name="Value at Risk (INR)" radius={[4, 4, 0, 0]}>
                {overview.expiryBuckets.map((entry) => (
                  <Cell
                    key={entry.bucket}
                    fill={
                      entry.bucket === 'Expired' || entry.bucket === '0-7d'
                        ? '#dc2626'
                        : entry.bucket === '8-15d'
                        ? '#d97706'
                        : entry.bucket === '16-30d'
                        ? '#0d9488'
                        : '#64748b'
                    }
                  />
                ))}
              </Bar>
            </BarChart>
          </ResponsiveContainer>
        </div>
      </div>

      {/* Filter & Batch-Level Table */}
      <div className="p-5 rounded-xl bg-white dark:bg-[#111B2E] border border-slate-200 dark:border-slate-800 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-1 p-1 bg-slate-100 dark:bg-slate-900 rounded-lg">
            {[7, 15, 30, 60].map((d) => (
              <button
                type="button"
                key={d}
                onClick={() => setWindowDays(d)}
                className={`px-3 py-1 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  windowDays === d
                    ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-50 shadow-xs'
                    : 'text-slate-600 dark:text-slate-400'
                }`}
              >
                Within {d}d
              </button>
            ))}
          </div>
          <input
            type="text"
            aria-label="Filter expiring batches by facility, medicine, or batch number"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Filter by facility, medicine, or batch..."
            className="w-64 px-3 py-1.5 text-xs rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100"
          />
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse text-xs">
            <thead>
              <tr className="border-b border-slate-200 dark:border-slate-800 text-slate-500 dark:text-slate-400">
                <th scope="col" className="py-2 pr-3 font-medium">Batch</th>
                <th scope="col" className="py-2 pr-3 font-medium">Facility</th>
                <th scope="col" className="py-2 pr-3 font-medium">Medicine</th>
                <th scope="col" className="py-2 pr-3 font-medium text-right">Expiry</th>
                <th scope="col" className="py-2 pr-3 font-medium text-right">Usable</th>
                <th scope="col" className="py-2 pr-3 font-medium text-right">FEFO Used</th>
                <th scope="col" className="py-2 pr-3 font-medium text-right">Est. Waste</th>
                <th scope="col" className="py-2 pr-3 font-medium text-right">Value Risk</th>
                <th scope="col" className="py-2 pr-3 font-medium text-right">Transferable</th>
                <th scope="col" className="py-2 font-medium">Recommended Preventive Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80">
              {filtered.map((b) => (
                <tr key={b.batchId} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                  <td className="py-2.5 pr-3 font-mono text-slate-900 dark:text-slate-100 whitespace-nowrap">
                    {b.batchNumber}
                  </td>
                  <td className="py-2.5 pr-3 text-slate-700 dark:text-slate-300 whitespace-nowrap">
                    {stripSimSuffix(b.facilityName)}
                  </td>
                  <td className="py-2.5 pr-3 text-slate-900 dark:text-slate-100 whitespace-nowrap">
                    {b.medicineName} {b.strength}
                  </td>
                  <td
                    className={`py-2.5 pr-3 text-right font-mono tabular-nums whitespace-nowrap ${
                      b.daysUntilExpiry <= 0
                        ? 'text-red-600 dark:text-red-400 font-semibold'
                        : b.daysUntilExpiry <= 15
                        ? 'text-amber-600 dark:text-amber-400 font-semibold'
                        : 'text-slate-700 dark:text-slate-300'
                    }`}
                  >
                    {b.daysUntilExpiry <= 0 ? `Expired (${b.daysUntilExpiry}d)` : `${b.daysUntilExpiry}d (${b.expiryDate})`}
                  </td>
                  <td className="py-2.5 pr-3 text-right font-mono tabular-nums">{b.usableQty}</td>
                  <td className="py-2.5 pr-3 text-right font-mono tabular-nums text-emerald-700 dark:text-emerald-400">
                    {b.estimatedConsumedBeforeExpiry}
                  </td>
                  <td className="py-2.5 pr-3 text-right font-mono tabular-nums text-red-600 dark:text-red-400">
                    {b.estimatedWastageQty}
                  </td>
                  <td className="py-2.5 pr-3 text-right font-mono tabular-nums">
                    {formatInr(b.valueAtRiskInr)}
                  </td>
                  <td className="py-2.5 pr-3 text-right font-mono tabular-nums text-teal-700 dark:text-teal-400">
                    {b.transferableSurplusQty}
                  </td>
                  <td className="py-2.5 text-slate-600 dark:text-slate-400 max-w-xs">
                    {b.recommendedAction}
                  </td>
                </tr>
              ))}
              {filtered.length === 0 && (
                <tr>
                  <td colSpan={10} className="py-8 text-center text-slate-500">
                    No batches match this expiry window and search query.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}

import { useState } from 'react';
import { Snowflake, Truck } from 'lucide-react';
import type { FacilityHealth, OverviewPayload } from '../lib/api';
import { formatInr } from '../lib/api';
import { stripSimSuffix } from '../lib/uiHelpers';

interface FacilityNetworkViewProps {
  overview: OverviewPayload;
  onAnalyzeFacility: (facilityId: string) => void;
}

export function FacilityNetworkView({ overview, onAnalyzeFacility }: FacilityNetworkViewProps) {
  const [selectedId, setSelectedId] = useState<string>('FAC-08');
  const selected = overview.facilities.find((f) => f.id === selectedId) ?? overview.facilities[0];

  // Project simulated Hyderabad lat/lng into clean 820x480 SVG canvas
  const lats = overview.facilities.map((f) => f.lat);
  const lngs = overview.facilities.map((f) => f.lng);
  const minLat = Math.min(...lats) - 0.04;
  const maxLat = Math.max(...lats) + 0.04;
  const minLng = Math.min(...lngs) - 0.04;
  const maxLng = Math.max(...lngs) + 0.04;

  const project = (lat: number, lng: number) => ({
    x: 60 + ((lng - minLng) / (maxLng - minLng)) * 700,
    y: 430 - ((lat - minLat) / (maxLat - minLat)) * 380,
  });

  const activeTransfers = overview.transferProposals.filter((t) =>
    ['Proposed', 'Approved', 'In Transit'].includes(t.status)
  );

  const healthFill = (status: FacilityHealth['healthStatus']) => {
    if (status === 'Critical') return '#dc2626';
    if (status === 'High') return '#d97706';
    if (status === 'Medium') return '#0284c7';
    return '#059669';
  };

  const selectedTransfers = overview.transferProposals.filter(
    (t) => t.sourceFacilityId === selected.id || t.destinationFacilityId === selected.id
  );
  const selectedRisks = overview.topCriticalForecasts.filter((f) => f.facilityId === selected.id);

  return (
    <div className="space-y-6">
      <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4 pb-5 border-b border-slate-200 dark:border-slate-800">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-slate-900 dark:text-slate-50">
            Hyderabad District Healthcare Facility Network (Simulated)
          </h1>
          <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">
            Interactive spatial distribution of 10 simulated facilities · Solid animated arcs indicate Approved / In Transit shipments; dashed lines show Proposed transfers
          </p>
        </div>
        <div className="flex items-center gap-4 text-xs text-slate-600 dark:text-slate-400">
          <span className="flex items-center gap-1.5">
            <span className="w-2.5 h-2.5 rounded-full bg-red-600 inline-block" /> Critical Risk
          </span>
          <span className="flex items-center gap-1.5">
            <span className="w-2.5 h-2.5 rounded-full bg-amber-600 inline-block" /> High Risk
          </span>
          <span className="flex items-center gap-1.5">
            <span className="w-2.5 h-2.5 rounded-full bg-emerald-600 inline-block" /> Healthy / Surplus
          </span>
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        {/* Interactive Spatial SVG Network Map */}
        <div className="lg:col-span-2 p-4 rounded-xl bg-white dark:bg-[#111B2E] border border-slate-200 dark:border-slate-800">
          <div className="w-full overflow-x-auto">
            <svg
              viewBox="0 0 820 480"
              className="w-full h-auto min-w-[600px] rounded-lg bg-slate-50 dark:bg-[#0B1220] border border-slate-200/70 dark:border-slate-800"
              role="group"
              aria-label="Simulated Hyderabad Healthcare Facility Network Map"
            >
              {/* Subtle Coordinate Grid */}
              {[120, 240, 360].map((y) => (
                <line key={`h-${y}`} x1="0" y1={y} x2="820" y2={y} stroke="rgba(148,163,184,0.14)" strokeWidth="1" />
              ))}
              {[160, 320, 480, 640].map((x) => (
                <line key={`v-${x}`} x1={x} y1="0" x2={x} y2="480" stroke="rgba(148,163,184,0.14)" strokeWidth="1" />
              ))}

              {/* Transfer Routes */}
              {activeTransfers.map((tp) => {
                const src = overview.facilities.find((f) => f.id === tp.sourceFacilityId);
                const dst = overview.facilities.find((f) => f.id === tp.destinationFacilityId);
                if (!src || !dst) return null;
                const p1 = project(src.lat, src.lng);
                const p2 = project(dst.lat, dst.lng);
                const mx = (p1.x + p2.x) / 2;
                const my = (p1.y + p2.y) / 2 - 26;
                const isActiveShipment = tp.status === 'Approved' || tp.status === 'In Transit';
                const pathD = `M ${p1.x} ${p1.y} Q ${mx} ${my} ${p2.x} ${p2.y}`;
                return (
                  <g key={tp.id}>
                    <path
                      d={pathD}
                      fill="none"
                      stroke={isActiveShipment ? '#059669' : '#0d9488'}
                      strokeWidth={isActiveShipment ? 2.6 : 1.5}
                      strokeOpacity={isActiveShipment ? 0.95 : 0.45}
                      className={isActiveShipment ? 'animate-route-flow' : undefined}
                      strokeDasharray={isActiveShipment ? undefined : '4 4'}
                    />
                    <circle cx={mx} cy={my + 12} r="2.5" fill={isActiveShipment ? '#059669' : '#0d9488'} />
                  </g>
                );
              })}

              {/* Facility Nodes */}
              {overview.facilities.map((fac) => {
                const { x, y } = project(fac.lat, fac.lng);
                const isSelected = fac.id === selected.id;
                const fill = healthFill(fac.healthStatus);
                return (
                  <g
                    key={fac.id}
                    role="button"
                    tabIndex={0}
                    aria-label={`Select ${stripSimSuffix(fac.name)} (${fac.healthStatus} risk)`}
                    aria-pressed={isSelected}
                    onClick={() => setSelectedId(fac.id)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        setSelectedId(fac.id);
                      }
                    }}
                    className="cursor-pointer focus-visible:outline-none"
                  >
                    {isSelected && (
                      <circle cx={x} cy={y} r="20" fill="none" stroke="#0d9488" strokeWidth="2.5" strokeOpacity="0.8" />
                    )}
                    <circle
                      cx={x}
                      cy={y}
                      r={fac.type === 'Central Pharmacy' ? 13 : 10}
                      fill={fill}
                      stroke="#ffffff"
                      strokeWidth="2.5"
                    />
                    <text
                      x={x}
                      y={y - 17}
                      textAnchor="middle"
                      className="fill-slate-800 dark:fill-slate-100 text-[11px] font-semibold"
                    >
                      {fac.code.replace('HYD-', '')}
                    </text>
                    <text
                      x={x}
                      y={y + 24}
                      textAnchor="middle"
                      className="fill-slate-500 dark:fill-slate-400 text-[10px]"
                    >
                      {stripSimSuffix(fac.name).split(' ').slice(0, 2).join(' ')}
                    </text>
                  </g>
                );
              })}
            </svg>
          </div>
          <div className="mt-3 flex flex-wrap items-center justify-between text-xs text-slate-500 dark:text-slate-400">
            <span>Simulated coordinates bounded to Hyderabad Metro & Peri-Urban District (17.24°N–17.63°N)</span>
            <span className="font-mono">{activeTransfers.length} active/proposed transfer arcs rendered</span>
          </div>
        </div>

        {/* Selected Facility Inspector Drawer */}
        <div className="p-5 rounded-xl bg-white dark:bg-[#111B2E] border border-slate-200 dark:border-slate-800 space-y-4">
          <div className="pb-3 border-b border-slate-100 dark:border-slate-800">
            <div className="text-xs text-slate-500 dark:text-slate-400 font-mono">
              {selected.id} · {selected.code} · {selected.zone}
            </div>
            <h2 className="text-lg font-semibold text-slate-900 dark:text-slate-50 mt-0.5">
              {selected.name}
            </h2>
            <div className="mt-1 text-xs text-slate-600 dark:text-slate-400">
              {selected.type} · Lead: {selected.contactOfficer}
            </div>
          </div>

          <div className="grid grid-cols-2 gap-3 text-xs">
            <div>
              <div className="text-slate-500 dark:text-slate-400">Health Tier</div>
              <div
                className={`font-semibold mt-0.5 ${
                  selected.healthStatus === 'Critical'
                    ? 'text-red-600 dark:text-red-400'
                    : selected.healthStatus === 'High'
                    ? 'text-amber-600 dark:text-amber-400'
                    : 'text-emerald-700 dark:text-emerald-400'
                }`}
              >
                {selected.healthStatus} ({selected.critCount} Crit / {selected.highCount} High)
              </div>
            </div>
            <div>
              <div className="text-slate-500 dark:text-slate-400">Cold Chain (2–8°C)</div>
              <div className="font-medium mt-0.5 flex items-center gap-1 text-slate-900 dark:text-slate-100">
                <Snowflake className="w-3.5 h-3.5 text-sky-500" />
                {selected.coldChainCapable ? 'Verified Certified' : 'Ambient Only (Blocked)'}
              </div>
            </div>
            <div>
              <div className="text-slate-500 dark:text-slate-400">Usable Inventory</div>
              <div className="font-mono tabular-nums font-semibold text-slate-900 dark:text-slate-100 mt-0.5">
                {selected.usableUnits.toLocaleString('en-IN')} units
              </div>
            </div>
            <div>
              <div className="text-slate-500 dark:text-slate-400">Transferable Surplus</div>
              <div className="font-mono tabular-nums font-semibold text-teal-700 dark:text-teal-400 mt-0.5">
                {selected.surplusUnits.toLocaleString('en-IN')} units
              </div>
            </div>
          </div>

          <button
            type="button"
            onClick={() => onAnalyzeFacility(selected.id)}
            className="w-full py-2 px-3 text-xs font-medium rounded-lg bg-teal-600 hover:bg-teal-700 text-white transition-colors cursor-pointer"
          >
            Run Autonomous Agents on {selected.code}
          </button>

          <div className="pt-3 border-t border-slate-100 dark:border-slate-800 space-y-2">
            <h3 className="text-xs font-semibold text-slate-800 dark:text-slate-200">
              Linked Transfer Proposals ({selectedTransfers.length})
            </h3>
            {selectedTransfers.length === 0 ? (
              <p className="text-xs text-slate-500">No active transfer routes linked to this facility.</p>
            ) : (
              <div className="space-y-2 max-h-40 overflow-y-auto">
                {selectedTransfers.slice(0, 6).map((tp) => {
                  const isDonor = tp.sourceFacilityId === selected.id;
                  return (
                    <div
                      key={tp.id}
                      className="p-2.5 rounded-lg border border-slate-200 dark:border-slate-800 text-xs"
                    >
                      <div className="flex items-center justify-between font-medium text-slate-900 dark:text-slate-100">
                        <span className="flex items-center gap-1">
                          <Truck className="w-3 h-3 text-teal-600" />
                          {isDonor ? `Outbound → ${tp.destinationFacilityId}` : `Inbound ← ${tp.sourceFacilityId}`}
                        </span>
                        <span className="font-mono">{tp.quantity} u</span>
                      </div>
                      <div className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                        {tp.medicineId} · {tp.status} · {tp.transitHours}h · {formatInr(tp.estimatedTransportCostInr)}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          {selectedRisks.length > 0 && (
            <div className="pt-3 border-t border-slate-100 dark:border-slate-800 space-y-1.5">
              <h3 className="text-xs font-semibold text-slate-800 dark:text-slate-200">
                Top Shortage Alerts
              </h3>
              {selectedRisks.slice(0, 3).map((r) => (
                <div key={r.medicineId} className="flex items-center justify-between text-xs">
                  <span className="text-slate-700 dark:text-slate-300 truncate pr-2">{r.medicineName}</span>
                  <span className="font-mono text-red-600 dark:text-red-400 whitespace-nowrap">
                    {r.stockoutInDays !== null ? `${r.stockoutInDays}d` : '>30d'}
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

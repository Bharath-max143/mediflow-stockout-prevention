import { useRef, useState } from 'react';
import { CheckCircle2, Edit3, ShieldCheck, Truck, XCircle } from 'lucide-react';
import type { TransferProposal, TransferStatus } from '../shared/types';
import { getErrorMessage } from '../shared/errors';
import { api, formatInr, type OverviewPayload } from '../lib/api';
import { formatFacilityName, formatMedicineName } from '../lib/uiHelpers';

interface RedistributionViewProps {
  overview: OverviewPayload;
  operatorAuthorized: boolean;
  onRequireAuth: () => void;
  onRefresh: () => void;
  onNotify: (msg: string, type?: 'info' | 'error') => void;
}

const STATUS_CLASS: Record<TransferStatus, string> = {
  Proposed: 'text-amber-700 dark:text-amber-400 font-semibold',
  Approved: 'text-teal-700 dark:text-teal-400 font-semibold',
  'In Transit': 'text-sky-700 dark:text-sky-400 font-semibold',
  Completed: 'text-emerald-700 dark:text-emerald-400 font-semibold',
  Rejected: 'text-red-600 dark:text-red-400 font-medium',
  Cancelled: 'text-slate-500 dark:text-slate-400 font-medium',
};

export function RedistributionView({
  overview,
  operatorAuthorized,
  onRequireAuth,
  onRefresh,
  onNotify,
}: RedistributionViewProps) {
  const [statusFilter, setStatusFilter] = useState<string>('ALL');
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editQty, setEditQty] = useState<number>(0);
  const [busyId, setBusyId] = useState<string | null>(null);
  const busyRef = useRef(false);

  const facilityName = (id: string) => formatFacilityName(overview.facilities, id);
  const medicineName = (id: string) => formatMedicineName(overview.medicines, id);

  const runAction = async (id: string, fn: () => Promise<unknown>, successMsg: string) => {
    if (busyRef.current) return;
    if (!operatorAuthorized) {
      onRequireAuth();
      return;
    }
    busyRef.current = true;
    setBusyId(id);
    try {
      await fn();
      onNotify(successMsg);
      setEditingId(null);
      onRefresh();
    } catch (err) {
      onNotify(getErrorMessage(err, 'Action failed'), 'error');
    } finally {
      busyRef.current = false;
      setBusyId(null);
    }
  };

  const filtered = overview.transferProposals.filter((t) =>
    statusFilter === 'ALL' ? true : t.status === statusFilter
  );

  const counts = {
    Proposed: overview.transferProposals.filter((t) => t.status === 'Proposed').length,
    Approved: overview.transferProposals.filter((t) => t.status === 'Approved').length,
    'In Transit': overview.transferProposals.filter((t) => t.status === 'In Transit').length,
    Completed: overview.transferProposals.filter((t) => t.status === 'Completed').length,
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4 pb-5 border-b border-slate-200 dark:border-slate-800">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-slate-900 dark:text-slate-50">
            Smart Resource Redistribution
          </h1>
          <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">
            Constrained FEFO optimization preserving donor safety stock · Approved transfers reserve donor stock; completed transfers execute atomically once
          </p>
        </div>
        <div className="text-xs text-slate-600 dark:text-slate-400 font-mono tabular-nums">
          Proposed {counts.Proposed} · Approved {counts.Approved} · In Transit {counts['In Transit']} · Completed {counts.Completed}
        </div>
      </div>

      {/* Filter Bar */}
      <div className="flex flex-wrap items-center gap-1 p-1 bg-slate-100 dark:bg-slate-900 rounded-lg w-fit">
        {['ALL', 'Proposed', 'Approved', 'In Transit', 'Completed', 'Rejected', 'Cancelled'].map((s) => (
          <button
            type="button"
            key={s}
            onClick={() => setStatusFilter(s)}
            className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
              statusFilter === s
                ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-50 shadow-xs'
                : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
            }`}
          >
            {s === 'ALL' ? `All (${overview.transferProposals.length})` : s}
          </button>
        ))}
      </div>

      {/* Proposal List */}
      <div className="space-y-4">
        {filtered.map((tp: TransferProposal) => {
          const isEditing = editingId === tp.id;
          const isBusy = busyId === tp.id;
          return (
            <div
              key={tp.id}
              className="p-5 rounded-xl bg-white dark:bg-[#111B2E] border border-slate-200 dark:border-slate-800 space-y-4"
            >
              <div className="flex flex-col lg:flex-row lg:items-start lg:justify-between gap-4">
                <div>
                  <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500 dark:text-slate-400">
                    <span className="font-mono font-medium text-slate-800 dark:text-slate-200">{tp.id}</span>
                    <span aria-hidden="true">·</span>
                    <span className={STATUS_CLASS[tp.status]}>{tp.status}</span>
                    <span aria-hidden="true">·</span>
                    <span className="font-mono">Batch {tp.batchNumber} (exp {tp.batchExpiryDate})</span>
                    {tp.approvedBy && (
                      <>
                        <span aria-hidden="true">·</span>
                        <span>Approved by {tp.approvedBy}</span>
                      </>
                    )}
                  </div>
                  <h2 className="mt-1 text-base font-semibold text-slate-900 dark:text-slate-50">
                    {medicineName(tp.medicineId)} — {tp.quantity} units: {facilityName(tp.sourceFacilityId)} → {facilityName(tp.destinationFacilityId)}
                  </h2>
                  <p className="mt-1 text-xs text-slate-600 dark:text-slate-400">{tp.reasoning}</p>
                </div>

                {/* Human-in-the-loop Controls */}
                <div className="flex flex-wrap items-center gap-2 shrink-0">
                  {tp.status === 'Proposed' && !isEditing && (
                    <>
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => {
                          setEditingId(tp.id);
                          setEditQty(tp.quantity);
                        }}
                        className="px-3 py-1.5 text-xs font-medium rounded-lg border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
                      >
                        <Edit3 className="w-3.5 h-3.5" />
                        Modify Qty
                      </button>
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() =>
                          runAction(
                            tp.id,
                            () => api.approveTransfer(tp.id),
                            `Approved transfer ${tp.id} and reserved ${tp.quantity} units at donor facility.`
                          )
                        }
                        className="px-3 py-1.5 text-xs font-medium rounded-lg bg-teal-600 hover:bg-teal-700 text-white flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
                      >
                        <CheckCircle2 className="w-3.5 h-3.5" />
                        Approve & Reserve
                      </button>
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() =>
                          runAction(
                            tp.id,
                            () => api.rejectTransfer(tp.id, 'Rejected by pharmacy operations lead'),
                            `Rejected transfer proposal ${tp.id}.`
                          )
                        }
                        className="px-3 py-1.5 text-xs font-medium rounded-lg border border-red-300 dark:border-red-900 text-red-700 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/40 flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
                      >
                        <XCircle className="w-3.5 h-3.5" />
                        Reject
                      </button>
                    </>
                  )}

                  {tp.status === 'Proposed' && isEditing && (
                    <div className="flex items-center gap-2">
                      <input
                        type="number"
                        aria-label={`Updated transfer quantity for proposal ${tp.id}`}
                        min={1}
                        value={editQty}
                        onChange={(e) => setEditQty(Number(e.target.value))}
                        className="w-20 px-2.5 py-1.5 text-xs font-mono rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
                      />
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => {
                          if (!Number.isInteger(editQty) || editQty < 1 || editQty > 100000) {
                            onNotify('Transfer quantity must be a whole number between 1 and 100,000.', 'error');
                            return;
                          }
                          void runAction(
                            tp.id,
                            () => api.modifyTransfer(tp.id, editQty),
                            `Revalidated and updated ${tp.id} to ${editQty} units.`
                          );
                        }}
                        className="px-3 py-1.5 text-xs font-medium rounded-lg bg-teal-600 hover:bg-teal-700 text-white whitespace-nowrap cursor-pointer"
                      >
                        Revalidate & Save
                      </button>
                      <button
                        type="button"
                        onClick={() => setEditingId(null)}
                        className="px-2.5 py-1.5 text-xs text-slate-600 dark:text-slate-400 hover:underline cursor-pointer"
                      >
                        Cancel
                      </button>
                    </div>
                  )}

                  {tp.status === 'Approved' && (
                    <>
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() =>
                          runAction(
                            tp.id,
                            () => api.dispatchTransfer(tp.id),
                            `Transfer ${tp.id} dispatched (In Transit).`
                          )
                        }
                        className="px-3 py-1.5 text-xs font-medium rounded-lg bg-sky-600 hover:bg-sky-700 text-white flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
                      >
                        <Truck className="w-3.5 h-3.5" />
                        Dispatch Transit
                      </button>
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() =>
                          runAction(
                            tp.id,
                            () => api.completeTransfer(tp.id),
                            `Completed simulated transfer ${tp.id}. Both facility inventories updated atomically.`
                          )
                        }
                        className="px-3 py-1.5 text-xs font-medium rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
                      >
                        <CheckCircle2 className="w-3.5 h-3.5" />
                        Complete Transfer
                      </button>
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() =>
                          runAction(
                            tp.id,
                            () => api.cancelTransfer(tp.id),
                            `Cancelled transfer ${tp.id} and released reserved donor stock.`
                          )
                        }
                        className="px-3 py-1.5 text-xs font-medium rounded-lg border border-slate-300 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 whitespace-nowrap cursor-pointer"
                      >
                        Cancel
                      </button>
                    </>
                  )}

                  {tp.status === 'In Transit' && (
                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={() =>
                        runAction(
                          tp.id,
                          () => api.completeTransfer(tp.id),
                          `Completed simulated transfer ${tp.id}. Both facility inventories updated atomically.`
                        )
                      }
                      className="px-3 py-1.5 text-xs font-medium rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
                    >
                      <CheckCircle2 className="w-3.5 h-3.5" />
                      Confirm Delivery (Simulated)
                    </button>
                  )}
                </div>
              </div>

              {/* Quantitative Metrics Grid */}
              <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-4 pt-3 border-t border-slate-100 dark:border-slate-800 text-xs">
                <div>
                  <div className="text-slate-500 dark:text-slate-400">Donor Before → After</div>
                  <div className="font-mono tabular-nums font-medium text-slate-900 dark:text-slate-100 mt-0.5">
                    {tp.donorBeforeQty} → {tp.donorAfterQty} (safe &ge; {tp.donorSafetyStock})
                  </div>
                </div>
                <div>
                  <div className="text-slate-500 dark:text-slate-400">Recipient Before → Proj.</div>
                  <div className="font-mono tabular-nums font-medium text-emerald-700 dark:text-emerald-400 mt-0.5">
                    {tp.recipientBeforeQty} → {tp.recipientProjectedAfterTransfer}
                  </div>
                </div>
                <div>
                  <div className="text-slate-500 dark:text-slate-400">Remaining Gap</div>
                  <div className="font-mono tabular-nums font-medium text-slate-900 dark:text-slate-100 mt-0.5">
                    {tp.remainingShortageAfterTransfer} units
                  </div>
                </div>
                <div>
                  <div className="text-slate-500 dark:text-slate-400">Transit ETA</div>
                  <div className="font-mono tabular-nums font-medium text-slate-900 dark:text-slate-100 mt-0.5">
                    {tp.transitHours}h ({tp.transitDays}d)
                  </div>
                </div>
                <div>
                  <div className="text-slate-500 dark:text-slate-400">Est. Transport Cost</div>
                  <div className="font-mono tabular-nums font-medium text-slate-900 dark:text-slate-100 mt-0.5">
                    {formatInr(tp.estimatedTransportCostInr)}
                  </div>
                </div>
                <div>
                  <div className="text-slate-500 dark:text-slate-400">Expiry Units Rescued</div>
                  <div className="font-mono tabular-nums font-medium text-teal-700 dark:text-teal-400 mt-0.5">
                    {tp.expiryRiskUnitsSaved} units
                  </div>
                </div>
              </div>

              {/* Deterministic Safety Validation Disclosure */}
              <div className="pt-3 border-t border-slate-100 dark:border-slate-800 flex flex-col sm:flex-row sm:items-start sm:justify-between gap-3 text-xs">
                <div className="space-y-1">
                  <div className="font-medium text-slate-700 dark:text-slate-300 flex items-center gap-1.5">
                    <ShieldCheck className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
                    Safety Validation Agent: {tp.validation.valid ? 'All deterministic guardrails passed' : 'Validation failed'}
                  </div>
                  <ul className="space-y-0.5 text-slate-500 dark:text-slate-400">
                    {tp.evidence.slice(0, 3).map((ev, i) => (
                      <li key={i}>• {ev}</li>
                    ))}
                  </ul>
                </div>
                {tp.validation.warnings.length > 0 && (
                  <div className="text-amber-700 dark:text-amber-400 max-w-sm">
                    Warning: {tp.validation.warnings[0]}
                  </div>
                )}
              </div>
            </div>
          );
        })}

        {filtered.length === 0 && (
          <div className="p-8 text-center rounded-xl bg-white dark:bg-[#111B2E] border border-slate-200 dark:border-slate-800 text-sm text-slate-500">
            No transfer proposals in this status filter. Run Autonomous Analysis to generate fresh safety-validated proposals.
          </div>
        )}
      </div>
    </div>
  );
}

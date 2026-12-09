import { useRef, useState } from 'react';
import { CheckCircle2, Clock, XCircle } from 'lucide-react';
import { getErrorMessage } from '../shared/errors';
import { api, formatInr, type OverviewPayload } from '../lib/api';
import { formatFacilityName, formatMedicineName, formatSupplierName } from '../lib/uiHelpers';

interface ProcurementViewProps {
  overview: OverviewPayload;
  operatorAuthorized: boolean;
  onRequireAuth: () => void;
  onRefresh: () => void;
  onNotify: (msg: string, type?: 'info' | 'error') => void;
}

export function ProcurementView({
  overview,
  operatorAuthorized,
  onRequireAuth,
  onRefresh,
  onNotify,
}: ProcurementViewProps) {
  const [busyId, setBusyId] = useState<string | null>(null);
  const busyRef = useRef(false);

  const facilityName = (id: string) => formatFacilityName(overview.facilities, id);
  const medicineName = (id: string) => formatMedicineName(overview.medicines, id);
  const supplierName = (id: string) => formatSupplierName(overview.suppliers, id);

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
      onRefresh();
    } catch (err) {
      onNotify(getErrorMessage(err, 'Action failed'), 'error');
    } finally {
      busyRef.current = false;
      setBusyId(null);
    }
  };

  const pendingProposals = overview.procurementProposals.filter((p) => p.status === 'Proposed');
  const totalProposedCost = pendingProposals.reduce((s, p) => s + p.estimatedCostInr, 0);
  const totalRedistOffset = pendingProposals.reduce((s, p) => s + p.coveredByRedistribution, 0);

  return (
    <div className="space-y-6">
      <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4 pb-5 border-b border-slate-200 dark:border-slate-800">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-slate-900 dark:text-slate-50">
            Intelligent Procurement Planning
          </h1>
          <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">
            Dynamic lead-time + 21-day planning calculations · Prioritizes redistribution first and eliminates double-counting of pending purchase orders
          </p>
        </div>
        <div className="text-xs font-mono tabular-nums text-slate-600 dark:text-slate-400">
          Pending Proposals: {pendingProposals.length} · Est. Spend: {formatInr(totalProposedCost)} · Units Offset by Redistribution: {totalRedistOffset}
        </div>
      </div>

      {/* AI Procurement Recommendations */}
      <div className="p-5 rounded-xl bg-white dark:bg-[#111B2E] border border-slate-200 dark:border-slate-800 space-y-4">
        <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
          AI Procurement Proposals (Awaiting Human Approval)
        </h2>
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse text-xs">
            <thead>
              <tr className="border-b border-slate-200 dark:border-slate-800 text-slate-500 dark:text-slate-400">
                <th scope="col" className="py-2 pr-3 font-medium">Facility</th>
                <th scope="col" className="py-2 pr-3 font-medium">Medicine</th>
                <th scope="col" className="py-2 pr-3 font-medium">Supplier</th>
                <th scope="col" className="py-2 pr-3 font-medium text-right">Redist. Offset</th>
                <th scope="col" className="py-2 pr-3 font-medium text-right">Order Qty</th>
                <th scope="col" className="py-2 pr-3 font-medium text-right">Order / ETA</th>
                <th scope="col" className="py-2 pr-3 font-medium text-right">Est. Cost</th>
                <th scope="col" className="py-2 pr-3 font-medium text-right">Status</th>
                <th scope="col" className="py-2 font-medium text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80">
              {overview.procurementProposals.map((pr) => (
                <tr key={pr.id} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                  <td className="py-3 pr-3 font-medium text-slate-900 dark:text-slate-100 whitespace-nowrap">
                    {facilityName(pr.facilityId)}
                  </td>
                  <td className="py-3 pr-3 text-slate-700 dark:text-slate-300 whitespace-nowrap">
                    <div>{medicineName(pr.medicineId)}</div>
                    <div className="text-[11px] text-slate-500 dark:text-slate-400 max-w-xs truncate">
                      {pr.reasoning}
                    </div>
                  </td>
                  <td className="py-3 pr-3 text-slate-600 dark:text-slate-400 whitespace-nowrap">
                    {supplierName(pr.supplierId)} ({pr.leadTimeDays}d)
                  </td>
                  <td className="py-3 pr-3 text-right font-mono tabular-nums text-teal-700 dark:text-teal-400">
                    -{pr.coveredByRedistribution}
                  </td>
                  <td className="py-3 pr-3 text-right font-mono tabular-nums font-semibold text-slate-900 dark:text-slate-100">
                    {pr.recommendedQuantity}
                  </td>
                  <td className="py-3 pr-3 text-right font-mono tabular-nums text-slate-600 dark:text-slate-400 whitespace-nowrap">
                    {pr.recommendedOrderDate} → {pr.expectedArrivalDate}
                  </td>
                  <td className="py-3 pr-3 text-right font-mono tabular-nums text-slate-900 dark:text-slate-100">
                    {formatInr(pr.estimatedCostInr)}
                  </td>
                  <td className="py-3 pr-3 text-right whitespace-nowrap">
                    <span
                      className={
                        pr.status === 'Ordered'
                          ? 'text-emerald-700 dark:text-emerald-400 font-semibold'
                          : pr.status === 'Rejected'
                          ? 'text-red-600 dark:text-red-400'
                          : 'text-amber-700 dark:text-amber-400 font-semibold'
                      }
                    >
                      {pr.status} · {pr.urgency}
                    </span>
                  </td>
                  <td className="py-3 text-right whitespace-nowrap">
                    {pr.status === 'Proposed' ? (
                      <div className="inline-flex items-center gap-1.5">
                        <button
                          type="button"
                          disabled={busyId === pr.id}
                          onClick={() =>
                            runAction(
                              pr.id,
                              () => api.approveProcurement(pr.id),
                              `Approved procurement ${pr.id} and issued simulated Purchase Order.`
                            )
                          }
                          className="px-2.5 py-1 text-xs font-medium rounded-md bg-teal-600 hover:bg-teal-700 text-white inline-flex items-center gap-1 cursor-pointer"
                        >
                          <CheckCircle2 className="w-3 h-3" />
                          Approve
                        </button>
                        <button
                          type="button"
                          disabled={busyId === pr.id}
                          onClick={() =>
                            runAction(
                              pr.id,
                              () => api.rejectProcurement(pr.id),
                              `Rejected procurement proposal ${pr.id}.`
                            )
                          }
                          className="px-2.5 py-1 text-xs font-medium rounded-md border border-slate-300 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 inline-flex items-center gap-1 cursor-pointer"
                        >
                          <XCircle className="w-3 h-3" />
                          Reject
                        </button>
                      </div>
                    ) : (
                      <span className="text-slate-400">{pr.approvedBy ?? '—'}</span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      {/* Active & Simulated Purchase Order Ledger */}
      <div className="p-5 rounded-xl bg-white dark:bg-[#111B2E] border border-slate-200 dark:border-slate-800 space-y-4">
        <div>
          <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
            Simulated Purchase Order History & Supplier Deliveries
          </h2>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
            Triggering a simulated supplier delay automatically queues debounced agent re-analysis.
          </p>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse text-xs">
            <thead>
              <tr className="border-b border-slate-200 dark:border-slate-800 text-slate-500 dark:text-slate-400">
                <th scope="col" className="py-2 pr-3 font-medium">PO ID</th>
                <th scope="col" className="py-2 pr-3 font-medium">Facility</th>
                <th scope="col" className="py-2 pr-3 font-medium">Medicine</th>
                <th scope="col" className="py-2 pr-3 font-medium text-right">Qty</th>
                <th scope="col" className="py-2 pr-3 font-medium text-right">Total Cost</th>
                <th scope="col" className="py-2 pr-3 font-medium text-right">Expected Arrival</th>
                <th scope="col" className="py-2 pr-3 font-medium text-right">Status</th>
                <th scope="col" className="py-2 font-medium text-right">Test Disruption</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80">
              {overview.purchaseOrders.slice(0, 20).map((po) => (
                <tr key={po.id} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                  <td className="py-2.5 pr-3 font-mono text-slate-900 dark:text-slate-100 whitespace-nowrap">
                    {po.id}
                  </td>
                  <td className="py-2.5 pr-3 text-slate-700 dark:text-slate-300 whitespace-nowrap">
                    {facilityName(po.facilityId)}
                  </td>
                  <td className="py-2.5 pr-3 text-slate-900 dark:text-slate-100 whitespace-nowrap">
                    {medicineName(po.medicineId)}
                  </td>
                  <td className="py-2.5 pr-3 text-right font-mono tabular-nums">{po.quantity}</td>
                  <td className="py-2.5 pr-3 text-right font-mono tabular-nums">
                    {formatInr(po.totalCostInr)}
                  </td>
                  <td className="py-2.5 pr-3 text-right font-mono tabular-nums whitespace-nowrap">
                    {po.expectedArrivalDate}
                    {po.delayDays > 0 ? ` (+${po.delayDays}d)` : ''}
                  </td>
                  <td className="py-2.5 pr-3 text-right whitespace-nowrap">
                    <span
                      className={
                        po.status === 'Delayed'
                          ? 'text-red-600 dark:text-red-400 font-semibold'
                          : 'text-emerald-700 dark:text-emerald-400 font-medium'
                      }
                    >
                      {po.status}
                    </span>
                  </td>
                  <td className="py-2.5 text-right whitespace-nowrap">
                    <button
                      type="button"
                      disabled={busyId === po.id}
                      onClick={() =>
                        runAction(
                          po.id,
                          () => api.delayPurchaseOrder(po.id, 4),
                          `Simulated +4d supplier delay on ${po.id}. Auto-analysis queued.`
                        )
                      }
                      className="px-2.5 py-1 text-xs rounded-md border border-amber-300 dark:border-amber-800 text-amber-700 dark:text-amber-400 hover:bg-amber-50 dark:hover:bg-amber-950/40 inline-flex items-center gap-1 cursor-pointer"
                    >
                      <Clock className="w-3 h-3" />
                      Delay +4d
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}

import { useCallback, useEffect, useRef, useState } from 'react';
import { Download, RotateCcw, Upload, UserPlus } from 'lucide-react';
import type { OperatorRole } from '../shared/types';
import { getErrorMessage } from '../shared/errors';
import { api, type OverviewPayload, type PublicOperatorUser } from '../lib/api';
import { stripSimSuffix } from '../lib/uiHelpers';

interface DataAuditViewProps {
  overview: OverviewPayload;
  operatorAuthorized: boolean;
  operatorRole: OperatorRole | null;
  onRequireAuth: () => void;
  onRefresh: () => void;
  onNotify: (msg: string, type?: 'info' | 'error') => void;
}

const SAMPLE_CSV = `facility_id,medicine_id,batch_number,quantity,expiry_date,manufacturing_date
FAC-08,MED-03,CSV-CEF-901,15,2027-06-15,2026-06-01
FAC-09,MED-03,CSV-CEF-902,180,2027-01-12,2026-05-01`;

export function DataAuditView({
  overview,
  operatorAuthorized,
  operatorRole,
  onRequireAuth,
  onRefresh,
  onNotify,
}: DataAuditViewProps) {
  const [batches, setBatches] = useState<
    Array<{
      id: string;
      facilityId: string;
      facilityName: string;
      medicineId: string;
      medicineName: string;
      strength: string;
      batchNumber: string;
      quantity: number;
      reservedQuantity: number;
      expiryDate: string;
    }>
  >([]);
  const [facilityFilter, setFacilityFilter] = useState('FAC-08');
  const [csvText, setCsvText] = useState(SAMPLE_CSV);
  const [importResult, setImportResult] = useState<string | null>(null);
  const [editingBatchId, setEditingBatchId] = useState<string | null>(null);
  const [editQty, setEditQty] = useState<number>(0);
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const skipNextBatchRefreshRef = useRef(false);

  // Admin-only RBAC Operator Management
  const [users, setUsers] = useState<PublicOperatorUser[]>([]);
  const [newUsername, setNewUsername] = useState('');
  const [newDisplayName, setNewDisplayName] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [newRole, setNewRole] = useState<OperatorRole>('approver');

  const loadBatches = useCallback(async () => {
    const res = await api.getBatches({
      facilityId: facilityFilter === 'ALL' ? undefined : facilityFilter,
    });
    setBatches(res.batches);
  }, [facilityFilter]);

  useEffect(() => {
    if (skipNextBatchRefreshRef.current) {
      skipNextBatchRefreshRef.current = false;
      return;
    }
    void loadBatches();
  }, [loadBatches, overview.kpis.totalUsableInventory]);

  useEffect(() => {
    if (operatorRole !== 'admin') {
      setUsers([]);
      return;
    }
    void api
      .getUsers()
      .then((res) => setUsers(res.users))
      .catch(() => setUsers([]));
  }, [operatorRole]);

  const handleSaveBatch = async (batchId: string, reservedQuantity: number) => {
    if (busyRef.current) return;
    if (!operatorAuthorized) {
      onRequireAuth();
      return;
    }
    if (!Number.isInteger(editQty) || editQty < reservedQuantity || editQty > 500000) {
      onNotify(
        `Batch quantity must be a whole number between ${reservedQuantity} (reserved) and 500,000.`,
        'error'
      );
      return;
    }
    busyRef.current = true;
    setBusy(true);
    try {
      await api.adjustBatch(batchId, editQty);
      setEditingBatchId(null);
      onNotify('Simulated batch quantity updated. Debounced autonomous re-analysis queued.');
      await loadBatches();
      skipNextBatchRefreshRef.current = true;
      onRefresh();
    } catch (err) {
      onNotify(getErrorMessage(err, 'Update failed'), 'error');
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  };

  const handleImportCsv = async () => {
    if (busyRef.current) return;
    if (!operatorAuthorized) {
      onRequireAuth();
      return;
    }
    if (!csvText.trim()) {
      const msg = 'CSV payload cannot be empty.';
      setImportResult(msg);
      onNotify(msg, 'error');
      return;
    }
    busyRef.current = true;
    setBusy(true);
    try {
      const res = await api.importCsv(csvText);
      const summary = `Imported ${res.importedCount} new and updated ${res.updatedCount} existing batches.${
        res.errors.length ? ` Warnings: ${res.errors.join(' ')}` : ''
      }`;
      setImportResult(summary);
      onNotify('CSV validated & imported. Automatic agent analysis queued.');
      await loadBatches();
      skipNextBatchRefreshRef.current = true;
      onRefresh();
    } catch (err) {
      const msg = getErrorMessage(err, 'CSV import failed');
      setImportResult(msg);
      onNotify(msg, 'error');
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  };

  const handleResetDemo = async () => {
    if (busyRef.current) return;
    if (operatorRole !== 'admin') {
      onRequireAuth();
      onNotify('Administrator role is required to reset the simulated dataset.', 'error');
      return;
    }
    busyRef.current = true;
    setBusy(true);
    try {
      await api.resetDemoData();
      onNotify('Simulated Hyderabad healthcare dataset reset to reproducible baseline seed.');
      await loadBatches();
      skipNextBatchRefreshRef.current = true;
      onRefresh();
    } catch (err) {
      onNotify(getErrorMessage(err, 'Reset failed'), 'error');
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  };

  const handleCreateUser = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    try {
      const res = await api.createUser({
        username: newUsername.trim(),
        displayName: newDisplayName.trim(),
        password: newPassword,
        role: newRole,
      });
      setUsers((prev) => [...prev, res.user]);
      setNewUsername('');
      setNewDisplayName('');
      setNewPassword('');
      onNotify(`Created ${res.user.role} operator "${res.user.username}".`);
    } catch (err) {
      onNotify(getErrorMessage(err, 'Failed to create operator'), 'error');
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  };

  const handleExportCsv = async () => {
    if (busyRef.current) return;
    if (!operatorRole) {
      onRequireAuth();
      return;
    }
    busyRef.current = true;
    setBusy(true);
    try {
      const csv = await api.exportInventoryCsv();
      const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = 'mediflow-simulated-inventory.csv';
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      onNotify('Exported simulated inventory CSV.');
    } catch (err) {
      onNotify(getErrorMessage(err, 'Failed to export CSV'), 'error');
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4 pb-5 border-b border-slate-200 dark:border-slate-800">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-slate-900 dark:text-slate-50">
            Simulated Dataset, CSV Import/Export &amp; Audit Ledger
          </h1>
          <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">
            All facilities, batches, and consumption records are synthetic Hyderabad district simulation data · Modifying stock or importing CSV automatically queues debounced AI analysis
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={handleExportCsv}
            className="px-3.5 py-2 text-xs font-medium rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-800 dark:text-slate-100 hover:bg-slate-50 dark:hover:bg-slate-800 flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
          >
            <Download className="w-3.5 h-3.5" aria-hidden="true" />
            Export Inventory CSV
          </button>
          <button
            type="button"
            onClick={handleResetDemo}
            className="px-3.5 py-2 text-xs font-medium rounded-lg border border-red-300 dark:border-red-900 text-red-700 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/40 flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
          >
            <RotateCcw className="w-3.5 h-3.5" aria-hidden="true" />
            Reset Demo Data
          </button>
        </div>
      </div>

      {/* CSV Import + Batch Editor Grid */}
      <div className="grid grid-cols-1 lg:grid-cols-5 gap-6">
        <div className="lg:col-span-2 p-5 rounded-xl bg-white dark:bg-[#111B2E] border border-slate-200 dark:border-slate-800 space-y-3">
          <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
            Validated CSV Inventory Import
          </h2>
          <p className="text-xs text-slate-600 dark:text-slate-400">
            Required columns: <code className="font-mono">facility_id, medicine_id, batch_number, quantity, expiry_date</code>. Untrusted CSV strings are sanitized and validated against schema bounds.
          </p>
          <label htmlFor="csv-import-textarea" className="sr-only">
            Inventory CSV payload
          </label>
          <textarea
            id="csv-import-textarea"
            value={csvText}
            onChange={(e) => setCsvText(e.target.value)}
            rows={6}
            className="w-full p-3 text-xs font-mono rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-[#0B1220] text-slate-900 dark:text-slate-100"
          />
          <div className="flex items-center justify-between gap-2">
            <label className="text-xs text-teal-700 dark:text-teal-400 hover:underline cursor-pointer">
              Load .csv file
              <input
                type="file"
                accept=".csv,text/csv"
                className="sr-only"
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  if (!file) return;
                  void file.text().then((t) => setCsvText(t));
                }}
              />
            </label>
            <button
              type="button"
              disabled={busy}
              onClick={handleImportCsv}
              className="px-4 py-2 text-xs font-medium rounded-lg bg-teal-600 hover:bg-teal-700 disabled:opacity-50 text-white flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
            >
              <Upload className="w-3.5 h-3.5" aria-hidden="true" />
              Validate &amp; Import CSV
            </button>
          </div>
          {importResult && (
            <div className="p-2.5 rounded-lg bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-800 text-xs text-slate-700 dark:text-slate-300">
              {importResult}
            </div>
          )}
        </div>

        <div className="lg:col-span-3 p-5 rounded-xl bg-white dark:bg-[#111B2E] border border-slate-200 dark:border-slate-800 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
              Live Batch Inventory (Edit to Trigger Auto-Analysis)
            </h2>
            <select
              aria-label="Filter live batches by facility"
              value={facilityFilter}
              onChange={(e) => setFacilityFilter(e.target.value)}
              className="px-2.5 py-1.5 text-xs rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-800 dark:text-slate-200"
            >
              <option value="ALL">All Facilities (First 40)</option>
              {overview.facilities.map((f) => (
                <option key={f.id} value={f.id}>
                  {f.code} — {stripSimSuffix(f.name)}
                </option>
              ))}
            </select>
          </div>

          <div className="overflow-x-auto max-h-72 overflow-y-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="border-b border-slate-200 dark:border-slate-800 text-slate-500">
                  <th scope="col" className="py-2 pr-2 font-medium">Batch</th>
                  <th scope="col" className="py-2 pr-2 font-medium">Medicine</th>
                  <th scope="col" className="py-2 pr-2 font-medium text-right">Expiry</th>
                  <th scope="col" className="py-2 pr-2 font-medium text-right">Reserved</th>
                  <th scope="col" className="py-2 pr-2 font-medium text-right">Qty</th>
                  <th scope="col" className="py-2 font-medium text-right">Edit</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80">
                {batches.slice(0, 40).map((b) => (
                  <tr key={b.id}>
                    <td className="py-2 pr-2 font-mono text-slate-800 dark:text-slate-200 whitespace-nowrap">
                      {b.batchNumber}
                    </td>
                    <td className="py-2 pr-2 text-slate-700 dark:text-slate-300 whitespace-nowrap">
                      {b.medicineName} {b.strength}
                    </td>
                    <td className="py-2 pr-2 text-right font-mono text-slate-500 whitespace-nowrap">
                      {b.expiryDate}
                    </td>
                    <td className="py-2 pr-2 text-right font-mono text-slate-500">{b.reservedQuantity}</td>
                    <td className="py-2 pr-2 text-right font-mono font-semibold text-slate-900 dark:text-slate-100">
                      {editingBatchId === b.id ? (
                        <input
                          type="number"
                          aria-label={`Edit quantity for batch ${b.batchNumber}`}
                          min={b.reservedQuantity}
                          value={editQty}
                          onChange={(e) => setEditQty(Number(e.target.value))}
                          className="w-16 px-1.5 py-0.5 text-right rounded border border-teal-500 bg-white dark:bg-slate-900"
                        />
                      ) : (
                        b.quantity
                      )}
                    </td>
                    <td className="py-2 text-right whitespace-nowrap">
                      {editingBatchId === b.id ? (
                        <div className="inline-flex gap-1.5">
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => void handleSaveBatch(b.id, b.reservedQuantity)}
                            className="text-teal-700 dark:text-teal-400 font-semibold hover:underline disabled:opacity-50 cursor-pointer"
                          >
                            Save
                          </button>
                          <button
                            type="button"
                            onClick={() => setEditingBatchId(null)}
                            className="text-slate-500 hover:underline cursor-pointer"
                          >
                            Cancel
                          </button>
                        </div>
                      ) : (
                        <button
                          type="button"
                          onClick={() => {
                            setEditingBatchId(b.id);
                            setEditQty(b.quantity);
                          }}
                          className="text-teal-700 dark:text-teal-400 hover:underline cursor-pointer"
                        >
                          Adjust
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      </div>

      {/* Admin-Only RBAC Operator Provisioning */}
      {operatorRole === 'admin' && (
        <div className="p-5 rounded-xl bg-white dark:bg-[#111B2E] border border-slate-200 dark:border-slate-800 space-y-4">
          <div>
            <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100 flex items-center gap-2">
              <UserPlus className="w-4 h-4 text-teal-600" aria-hidden="true" />
              Operator Access Governance (Admin Only)
            </h2>
            <p className="text-xs text-slate-600 dark:text-slate-400 mt-0.5">
              Provision scrypt-authenticated operators with server-enforced RBAC roles (admin, approver, analyst).
            </p>
          </div>
          <form onSubmit={handleCreateUser} className="grid grid-cols-1 sm:grid-cols-5 gap-3 items-end text-xs">
            <div>
              <label htmlFor="new-op-username" className="block text-slate-600 dark:text-slate-400 mb-1">
                Username
              </label>
              <input
                id="new-op-username"
                type="text"
                required
                value={newUsername}
                onChange={(e) => setNewUsername(e.target.value)}
                placeholder="approver01"
                className="w-full px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
              />
            </div>
            <div>
              <label htmlFor="new-op-display" className="block text-slate-600 dark:text-slate-400 mb-1">
                Display Name
              </label>
              <input
                id="new-op-display"
                type="text"
                required
                value={newDisplayName}
                onChange={(e) => setNewDisplayName(e.target.value)}
                placeholder="Dr. Arjun Rao"
                className="w-full px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
              />
            </div>
            <div>
              <label htmlFor="new-op-password" className="block text-slate-600 dark:text-slate-400 mb-1">
                Password (min 8)
              </label>
              <input
                id="new-op-password"
                type="password"
                required
                minLength={8}
                value={newPassword}
                onChange={(e) => setNewPassword(e.target.value)}
                className="w-full px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
              />
            </div>
            <div>
              <label htmlFor="new-op-role" className="block text-slate-600 dark:text-slate-400 mb-1">
                Server Role
              </label>
              <select
                id="new-op-role"
                value={newRole}
                onChange={(e) => {
                  const v = e.target.value;
                  if (v === 'approver' || v === 'analyst' || v === 'admin') {
                    setNewRole(v);
                  }
                }}
                className="w-full px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
              >
                <option value="approver">approver (approvals + AI)</option>
                <option value="analyst">analyst (AI + read-only)</option>
                <option value="admin">admin (full governance)</option>
              </select>
            </div>
            <button
              type="submit"
              className="px-3.5 py-2 rounded-lg bg-teal-600 hover:bg-teal-700 text-white font-medium cursor-pointer"
            >
              Create Operator
            </button>
          </form>
          {users.length > 0 && (
            <div className="text-xs text-slate-600 dark:text-slate-400">
              Active accounts:{' '}
              {users.map((u) => `${u.username} (${u.role})`).join(' · ')}
            </div>
          )}
        </div>
      )}

      {/* Audit History Ledger */}
      <div className="p-5 rounded-xl bg-white dark:bg-[#111B2E] border border-slate-200 dark:border-slate-800 space-y-3">
        <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
          Governance &amp; Execution Audit Trail
        </h2>
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse text-xs">
            <thead>
              <tr className="border-b border-slate-200 dark:border-slate-800 text-slate-500">
                <th scope="col" className="py-2 pr-3 font-medium">Timestamp</th>
                <th scope="col" className="py-2 pr-3 font-medium">Actor</th>
                <th scope="col" className="py-2 pr-3 font-medium">Action</th>
                <th scope="col" className="py-2 pr-3 font-medium">Entity</th>
                <th scope="col" className="py-2 font-medium">Details</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80">
              {overview.auditLog.map((entry) => (
                <tr key={entry.id}>
                  <td className="py-2 pr-3 font-mono text-slate-500 whitespace-nowrap">
                    {new Date(entry.timestamp).toLocaleTimeString()}
                  </td>
                  <td className="py-2 pr-3 font-medium text-slate-900 dark:text-slate-100 whitespace-nowrap">
                    {entry.actor}
                  </td>
                  <td className="py-2 pr-3 font-mono text-teal-700 dark:text-teal-400 whitespace-nowrap">
                    {entry.action}
                  </td>
                  <td className="py-2 pr-3 font-mono text-slate-500 whitespace-nowrap">{entry.entityId}</td>
                  <td className="py-2 text-slate-600 dark:text-slate-400">{entry.details}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}

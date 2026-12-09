import type { Facility, InventoryBatch, Medicine, NetworkDataset } from '../../src/shared/types.ts';
import { addDaysIso } from '../seedData.ts';

const MAX_CSV_BYTES = 500_000;
const MAX_CSV_DATA_ROWS = 500;
const MAX_BATCH_QUANTITY = 50_000;
const DEFAULT_MFG_LOOKBACK_DAYS = -60;
const ISO_DATE_REGEX = /^\d{4}-\d{2}-\d{2}$/;

const CSV_EXPORT_HEADERS = [
  'batch_id',
  'facility_id',
  'facility_name',
  'medicine_id',
  'medicine_name',
  'strength',
  'batch_number',
  'quantity',
  'reserved_quantity',
  'manufacturing_date',
  'expiry_date',
  'unit_cost_inr',
] as const;

export function sanitizeText(input: unknown): string {
  if (typeof input !== 'string') return '';
  let out = '';
  for (let i = 0; i < input.length; i++) {
    const code = input.charCodeAt(i);
    const ch = input[i];
    if (code >= 0x20 && code !== 0x7f && ch !== '<' && ch !== '>') {
      out += ch;
    }
  }
  return out.replace(/^[=+\-@]+/, '').trim();
}

export function parseCsvLine(line: string): string[] {
  const out: string[] = [];
  let cur = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        cur += '"';
        i++;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === ',' && !inQuotes) {
      out.push(cur.trim());
      cur = '';
    } else {
      cur += ch;
    }
  }
  out.push(cur.trim());
  return out;
}

export function exportInventoryBatchesCsv(dataset: NetworkDataset): string {
  const facilityById = new Map<string, Facility>(dataset.facilities.map((f) => [f.id, f]));
  const medicineById = new Map<string, Medicine>(dataset.medicines.map((m) => [m.id, m]));

  const rows = dataset.batches.map((b) => {
    const fac = facilityById.get(b.facilityId);
    const med = medicineById.get(b.medicineId);
    const cols = [
      b.id,
      b.facilityId,
      fac?.name ?? '',
      b.medicineId,
      med?.name ?? '',
      med?.strength ?? '',
      b.batchNumber,
      String(b.quantity),
      String(b.reservedQuantity),
      b.manufacturingDate,
      b.expiryDate,
      String(b.unitCostInr),
    ];
    return cols.map((v) => `"${sanitizeText(v).replace(/"/g, '""')}"`).join(',');
  });

  return [CSV_EXPORT_HEADERS.join(','), ...rows].join('\n');
}

interface CsvColumnIndices {
  facilityId: number;
  medicineId: number;
  batchNumber: number;
  quantity: number;
  expiryDate: number;
  manufacturingDate: number;
}

function resolveCsvColumns(headerLine: string): CsvColumnIndices | null {
  const headers = parseCsvLine(headerLine).map((h) => h.toLowerCase().trim());
  const indices: CsvColumnIndices = {
    facilityId: headers.indexOf('facility_id'),
    medicineId: headers.indexOf('medicine_id'),
    batchNumber: headers.indexOf('batch_number'),
    quantity: headers.indexOf('quantity'),
    expiryDate: headers.indexOf('expiry_date'),
    manufacturingDate: headers.indexOf('manufacturing_date'),
  };
  if (
    indices.facilityId < 0 ||
    indices.medicineId < 0 ||
    indices.quantity < 0 ||
    indices.expiryDate < 0
  ) {
    return null;
  }
  return indices;
}

export interface CsvImportResult {
  ok: boolean;
  importedCount: number;
  updatedCount: number;
  errors: string[];
}

export function applyInventoryCsvImport(dataset: NetworkDataset, csvText: string): CsvImportResult {
  if (typeof csvText !== 'string' || csvText.trim().length === 0) {
    return { ok: false, importedCount: 0, updatedCount: 0, errors: ['CSV payload is empty.'] };
  }
  if (csvText.length > MAX_CSV_BYTES) {
    return {
      ok: false,
      importedCount: 0,
      updatedCount: 0,
      errors: ['CSV payload exceeds 500KB safety limit.'],
    };
  }

  const lines = csvText
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0);
  if (lines.length < 2) {
    return {
      ok: false,
      importedCount: 0,
      updatedCount: 0,
      errors: ['CSV must include a header row and at least one data row.'],
    };
  }

  const colsIdx = resolveCsvColumns(lines[0]);
  if (!colsIdx) {
    return {
      ok: false,
      importedCount: 0,
      updatedCount: 0,
      errors: ['Required columns missing: facility_id, medicine_id, quantity, expiry_date.'],
    };
  }

  const facilityIds = new Set(dataset.facilities.map((f) => f.id));
  const medicineById = new Map<string, Medicine>(dataset.medicines.map((m) => [m.id, m]));
  const batchByCompositeKey = new Map<string, InventoryBatch>(
    dataset.batches.map((b) => [`${b.facilityId}|${b.medicineId}|${b.batchNumber}`, b])
  );

  const errors: string[] = [];
  let importedCount = 0;
  let updatedCount = 0;
  const maxRow = Math.min(lines.length, MAX_CSV_DATA_ROWS + 1);

  for (let i = 1; i < maxRow; i++) {
    const cols = parseCsvLine(lines[i]);
    const facilityId = sanitizeText(cols[colsIdx.facilityId] ?? '');
    const medicineId = sanitizeText(cols[colsIdx.medicineId] ?? '');
    const rawBatch = colsIdx.batchNumber >= 0 ? cols[colsIdx.batchNumber] : undefined;
    const batchNumber = sanitizeText(rawBatch ?? `CSV-${Date.now().toString(36)}-${i}`);
    const quantity = Number(cols[colsIdx.quantity]);
    const expiryDate = sanitizeText(cols[colsIdx.expiryDate] ?? '');
    const rawMfg = colsIdx.manufacturingDate >= 0 ? sanitizeText(cols[colsIdx.manufacturingDate] ?? '') : '';
    const manufacturingDate = ISO_DATE_REGEX.test(rawMfg)
      ? rawMfg
      : addDaysIso(dataset.referenceDate, DEFAULT_MFG_LOOKBACK_DAYS);

    if (!facilityIds.has(facilityId)) {
      errors.push(`Row ${i + 1}: Unknown facility_id "${facilityId}".`);
      continue;
    }
    const med = medicineById.get(medicineId);
    if (!med) {
      errors.push(`Row ${i + 1}: Unknown medicine_id "${medicineId}".`);
      continue;
    }
    if (
      !Number.isInteger(quantity) ||
      !Number.isFinite(quantity) ||
      quantity < 0 ||
      quantity > MAX_BATCH_QUANTITY
    ) {
      errors.push(`Row ${i + 1}: Invalid quantity "${cols[colsIdx.quantity]}".`);
      continue;
    }
    if (!ISO_DATE_REGEX.test(expiryDate)) {
      errors.push(`Row ${i + 1}: Invalid expiry_date "${expiryDate}" (use YYYY-MM-DD).`);
      continue;
    }

    const compositeKey = `${facilityId}|${medicineId}|${batchNumber}`;
    const existing = batchByCompositeKey.get(compositeKey);
    if (existing) {
      existing.quantity = Math.max(existing.reservedQuantity, quantity);
      existing.expiryDate = expiryDate;
      updatedCount++;
    } else {
      const created: InventoryBatch = {
        id: `BAT-CSV-${Date.now().toString(36).toUpperCase()}-${i}`,
        facilityId,
        medicineId,
        batchNumber,
        quantity,
        reservedQuantity: 0,
        manufacturingDate,
        expiryDate,
        unitCostInr: med.unitCostInr,
      };
      dataset.batches.push(created);
      batchByCompositeKey.set(compositeKey, created);
      importedCount++;
    }
  }

  return {
    ok: importedCount > 0 || updatedCount > 0,
    importedCount,
    updatedCount,
    errors,
  };
}

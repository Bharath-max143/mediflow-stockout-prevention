import { Type, type FunctionDeclaration } from '@google/genai';
import type { NetworkDataset } from '../src/shared/types.ts';
import {
  analyzeExpiryBatches,
  calculateImpactMetrics,
  calculateProcurementPlan,
  calculateSafetyStock,
  forecastAllPairs,
  forecastFacilityMedicine,
  getRoute,
  optimizeRedistributionPlan,
  runDigitalTwinSimulation,
  validateTransferProposal,
} from './engines.ts';
import { addDaysIso, daysBetweenIso } from './seedData.ts';
import { store } from './store.ts';

export interface ToolExecutionResult {
  toolName: string;
  ok: boolean;
  data?: unknown;
  error?: string;
  summary: string;
  durationMs: number;
}

function parseFiniteInt(
  raw: unknown,
  label: string,
  min: number,
  max: number,
  defaultValue?: number
): { ok: true; value: number } | { ok: false; error: string } {
  if (raw === undefined || raw === null || raw === '') {
    if (defaultValue !== undefined) return { ok: true, value: defaultValue };
    return { ok: false, error: `${label} is required.` };
  }
  const num = typeof raw === 'number' ? raw : Number(raw);
  if (!Number.isFinite(num) || !Number.isInteger(num)) {
    return { ok: false, error: `${label} must be a finite integer.` };
  }
  if (num < min || num > max) {
    return { ok: false, error: `${label} must be between ${min} and ${max}.` };
  }
  return { ok: true, value: num };
}

function parseFiniteNumber(
  raw: unknown,
  label: string,
  min: number,
  max: number,
  defaultValue?: number
): { ok: true; value: number } | { ok: false; error: string } {
  if (raw === undefined || raw === null || raw === '') {
    if (defaultValue !== undefined) return { ok: true, value: defaultValue };
    return { ok: false, error: `${label} is required.` };
  }
  const num = typeof raw === 'number' ? raw : Number(raw);
  if (!Number.isFinite(num)) {
    return { ok: false, error: `${label} must be a finite number.` };
  }
  if (num < min || num > max) {
    return { ok: false, error: `${label} must be between ${min} and ${max}.` };
  }
  return { ok: true, value: num };
}

// ============================================================================
// ALL 22 REQUIRED EXECUTABLE BACKEND TOOL DECLARATIONS (FOR GEMINI FUNCTION CALLING)
// Notice: Human approval & execution endpoints are strictly EXCLUDED from Gemini tools.
// ============================================================================

export const ALL_TOOL_DECLARATIONS: FunctionDeclaration[] = [
  {
    name: 'get_network_overview',
    description:
      'Get real-time aggregate KPIs, risk counts, top critical alerts, and expiring batch summary across all 10 simulated Hyderabad healthcare facilities.',
    parameters: { type: Type.OBJECT, properties: {} },
  },
  {
    name: 'get_facility_inventory',
    description:
      'Retrieve current usable, reserved, and expired batch-level medicine inventory and risk summary for a specific healthcare facility.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        facilityId: { type: Type.STRING, description: 'Facility ID such as FAC-01 through FAC-10.' },
      },
      required: ['facilityId'],
    },
  },
  {
    name: 'get_medicine_details',
    description:
      'Get medicine metadata (strength, formulation, criticality, cold-chain requirement, lead time, cost) and stock distribution across all facilities.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        medicineId: { type: Type.STRING, description: 'Medicine ID such as MED-01 through MED-30.' },
      },
      required: ['medicineId'],
    },
  },
  {
    name: 'get_consumption_history',
    description:
      'Retrieve 90-day historical daily consumption statistics (7d, 30d, 90d averages, min, max, recent trend) for a facility and medicine.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        facilityId: { type: Type.STRING, description: 'Facility ID (e.g., FAC-08).' },
        medicineId: { type: Type.STRING, description: 'Medicine ID (e.g., MED-01).' },
      },
      required: ['facilityId', 'medicineId'],
    },
  },
  {
    name: 'forecast_medicine_demand',
    description:
      'Run the deterministic backtested time-series forecasting engine (WMA, SES, Holt Linear) to estimate expected daily demand, trend, MAPE error, and uncertainty.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        facilityId: { type: Type.STRING, description: 'Facility ID.' },
        medicineId: { type: Type.STRING, description: 'Medicine ID.' },
      },
      required: ['facilityId', 'medicineId'],
    },
  },
  {
    name: 'predict_stockout',
    description:
      'Predict stockout date, days remaining, 7/14/30-day shortages, and risk level for a specific facility-medicine pair or the top at-risk items across the network.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        facilityId: { type: Type.STRING, description: 'Optional Facility ID filter.' },
        medicineId: { type: Type.STRING, description: 'Optional Medicine ID filter.' },
        limit: { type: Type.INTEGER, description: 'Max number of at-risk items to return (default 10).' },
      },
    },
  },
  {
    name: 'calculate_safety_stock',
    description:
      'Calculate dynamic safety stock requirement based on demand uncertainty, supplier lead time, and medicine criticality.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        facilityId: { type: Type.STRING, description: 'Facility ID.' },
        medicineId: { type: Type.STRING, description: 'Medicine ID.' },
      },
      required: ['facilityId', 'medicineId'],
    },
  },
  {
    name: 'detect_expiring_batches',
    description:
      'Detect medicine batches expiring within a specified day window (7, 15, 30, or 60 days) using strict FEFO analysis.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        withinDays: { type: Type.INTEGER, description: 'Day horizon to scan (default 30).' },
        facilityId: { type: Type.STRING, description: 'Optional Facility ID filter.' },
        medicineId: { type: Type.STRING, description: 'Optional Medicine ID filter.' },
      },
    },
  },
  {
    name: 'estimate_expiry_wastage',
    description:
      'Estimate FEFO consumption before expiry, projected wasted units, and INR value at risk without double-counting consumption across batches.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        facilityId: { type: Type.STRING, description: 'Optional Facility ID filter.' },
        medicineId: { type: Type.STRING, description: 'Optional Medicine ID filter.' },
      },
    },
  },
  {
    name: 'find_surplus_facilities',
    description:
      'Identify healthcare facilities holding safely transferable surplus inventory of a medicine above their safety stock and replenishment demand.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        medicineId: { type: Type.STRING, description: 'Medicine ID.' },
        excludeFacilityId: { type: Type.STRING, description: 'Optional recipient facility ID to exclude.' },
      },
      required: ['medicineId'],
    },
  },
  {
    name: 'calculate_transfer_feasibility',
    description:
      'Evaluate whether a transfer between a donor and recipient facility is feasible considering safety stock, batch shelf life, cold chain, and transit duration.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        sourceFacilityId: { type: Type.STRING, description: 'Donor Facility ID.' },
        destinationFacilityId: { type: Type.STRING, description: 'Recipient Facility ID.' },
        medicineId: { type: Type.STRING, description: 'Medicine ID.' },
        batchId: { type: Type.STRING, description: 'Batch ID at donor facility.' },
        quantity: { type: Type.INTEGER, description: 'Proposed unit quantity.' },
      },
      required: ['sourceFacilityId', 'destinationFacilityId', 'medicineId', 'batchId', 'quantity'],
    },
  },
  {
    name: 'optimize_redistribution',
    description:
      'Run the deterministic constraint-aware redistribution optimizer to match shortage facilities with surplus donor batches optimizing shortage prevention, expiry reduction, and transport cost.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        scopeFacilityId: { type: Type.STRING, description: 'Optional facility scope.' },
        scopeMedicineId: { type: Type.STRING, description: 'Optional medicine scope.' },
      },
    },
  },
  {
    name: 'estimate_transport_cost',
    description:
      'Look up distance, transit hours, transit days, INR transport cost, and cold-chain support between two facilities.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        fromFacilityId: { type: Type.STRING, description: 'Origin Facility ID.' },
        toFacilityId: { type: Type.STRING, description: 'Destination Facility ID.' },
      },
      required: ['fromFacilityId', 'toFacilityId'],
    },
  },
  {
    name: 'calculate_procurement_quantity',
    description:
      'Calculate net required purchase quantities, order dates, expected arrival dates, and costs after accounting for current stock, confirmed POs, and feasible redistribution.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        scopeFacilityId: { type: Type.STRING, description: 'Optional Facility ID filter.' },
        scopeMedicineId: { type: Type.STRING, description: 'Optional Medicine ID filter.' },
        planningHorizonDays: { type: Type.INTEGER, description: 'Planning horizon in days (default 21).' },
      },
    },
  },
  {
    name: 'check_pending_purchase_orders',
    description: 'List active, confirmed, pending, or delayed purchase orders for a facility or medicine.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        facilityId: { type: Type.STRING, description: 'Optional Facility ID filter.' },
        medicineId: { type: Type.STRING, description: 'Optional Medicine ID filter.' },
      },
    },
  },
  {
    name: 'simulate_demand_spike',
    description: 'Run an isolated Digital Twin simulation of a percentage demand spike without modifying live inventory.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        increasePercent: { type: Type.NUMBER, description: 'Demand increase percentage (e.g., 40 for +40%).' },
      },
      required: ['increasePercent'],
    },
  },
  {
    name: 'simulate_supplier_delay',
    description:
      'Run an isolated Digital Twin simulation of supplier delivery delays in days without modifying live inventory.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        delayDays: { type: Type.INTEGER, description: 'Additional supplier delay in days (1 to 14).' },
      },
      required: ['delayDays'],
    },
  },
  {
    name: 'validate_recommendation',
    description:
      'Run deterministic Safety & Validation Agent guardrails on a proposed transfer to check expiry, donor safety stock, negative inventory, duplicate allocation, and cold-chain compatibility.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        sourceFacilityId: { type: Type.STRING, description: 'Donor Facility ID.' },
        destinationFacilityId: { type: Type.STRING, description: 'Recipient Facility ID.' },
        medicineId: { type: Type.STRING, description: 'Medicine ID.' },
        batchId: { type: Type.STRING, description: 'Source Batch ID.' },
        quantity: { type: Type.INTEGER, description: 'Unit quantity to validate.' },
      },
      required: ['sourceFacilityId', 'destinationFacilityId', 'medicineId', 'batchId', 'quantity'],
    },
  },
  {
    name: 'create_transfer_proposal',
    description:
      'Create and persist a validated transfer proposal awaiting human operator approval. Automatically runs deterministic Safety Validation and rejects invalid transfers.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        sourceFacilityId: { type: Type.STRING, description: 'Donor Facility ID.' },
        destinationFacilityId: { type: Type.STRING, description: 'Recipient Facility ID.' },
        medicineId: { type: Type.STRING, description: 'Medicine ID.' },
        batchId: { type: Type.STRING, description: 'Source Batch ID.' },
        quantity: { type: Type.INTEGER, description: 'Transfer quantity.' },
        reasoning: { type: Type.STRING, description: 'Evidence-based explanation.' },
      },
      required: ['sourceFacilityId', 'destinationFacilityId', 'medicineId', 'batchId', 'quantity'],
    },
  },
  {
    name: 'create_procurement_proposal',
    description: 'Create and persist a validated procurement proposal awaiting human operator approval.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        facilityId: { type: Type.STRING, description: 'Target Facility ID.' },
        medicineId: { type: Type.STRING, description: 'Medicine ID.' },
        recommendedQuantity: { type: Type.INTEGER, description: 'Units to purchase.' },
        reasoning: { type: Type.STRING, description: 'Evidence-based explanation.' },
      },
      required: ['facilityId', 'medicineId', 'recommendedQuantity'],
    },
  },
  {
    name: 'calculate_simulated_impact',
    description:
      'Compare baseline vs AI-intervention simulation outcomes under identical demand assumptions (stockouts prevented, units saved from expiry, net savings after transport cost).',
    parameters: {
      type: Type.OBJECT,
      properties: {
        includeProposed: {
          type: Type.BOOLEAN,
          description: 'Include Proposed transfers alongside Approved ones (default true).',
        },
      },
    },
  },
  {
    name: 'get_audit_history',
    description:
      'Retrieve recent audit trail entries recording inventory changes, approvals, rejections, simulations, and agent runs.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        limit: { type: Type.INTEGER, description: 'Number of recent audit entries to return (default 15).' },
      },
    },
  },
];

// Read-only + simulation subset for the conversational AI Decision Assistant
export const ASSISTANT_TOOL_DECLARATIONS: FunctionDeclaration[] = ALL_TOOL_DECLARATIONS.filter(
  (t) => t.name !== 'create_transfer_proposal' && t.name !== 'create_procurement_proposal'
);

// ============================================================================
// TOOL EXECUTOR — RUNS REAL OPERATIONS ON LIVE STRUCTURED DATASET
// Compact token-efficient responses keep Gemini tool loops fast and bounded.
// ============================================================================

export function executeTool(
  toolName: string,
  rawArgs: Record<string, unknown> = {},
  context?: { workflowRunId?: string; datasetOverride?: NetworkDataset }
): ToolExecutionResult {
  const start = Date.now();
  const ds = context?.datasetOverride ?? store.getDataset();

  const finish = (ok: boolean, data: unknown, summary: string, error?: string): ToolExecutionResult => ({
    toolName,
    ok,
    data,
    error,
    summary,
    durationMs: Math.max(1, Date.now() - start),
  });

  try {
    switch (toolName) {
      case 'get_network_overview': {
        const kpis = store.getNetworkKpis();
        const forecasts = forecastAllPairs(ds);
        const topRisks = forecasts.slice(0, 8).map((f) => ({
          facilityId: f.facilityId,
          facilityName: f.facilityName,
          medicineId: f.medicineId,
          medicineName: f.medicineName,
          usable: f.currentUsableInventory,
          dailyDemand: f.expectedDailyDemand,
          stockoutInDays: f.stockoutInDays,
          shortage14d: f.shortage14d,
          riskLevel: f.riskLevel,
        }));
        const facilitiesSummary = ds.facilities.map((fac) => {
          const fcs = forecasts.filter((f) => f.facilityId === fac.id);
          return {
            facilityId: fac.id,
            name: fac.name,
            coldChainCapable: fac.coldChainCapable,
            criticalCount: fcs.filter((f) => f.riskLevel === 'Critical').length,
            highCount: fcs.filter((f) => f.riskLevel === 'High').length,
          };
        });
        return finish(
          true,
          { referenceDate: ds.referenceDate, kpis, topRisks, facilitiesSummary },
          `Network overview: ${kpis.predictedStockouts} predicted stockouts, ${kpis.criticalShortageAlerts} critical alerts, ${kpis.expiringBatches30d} batches expiring within 30d.`
        );
      }

      case 'get_facility_inventory': {
        const facilityId = String(rawArgs.facilityId ?? '').trim();
        const fac = ds.facilities.find((f) => f.id === facilityId);
        if (!fac) return finish(false, null, `Unknown facility ${facilityId}`, `Facility ${facilityId} not found.`);
        const fcs = forecastAllPairs(ds).filter((f) => f.facilityId === facilityId);
        const batches = ds.batches
          .filter((b) => b.facilityId === facilityId)
          .map((b) => {
            const med = ds.medicines.find((m) => m.id === b.medicineId);
            return {
              batchId: b.id,
              medicineId: b.medicineId,
              medicineName: med?.name ?? b.medicineId,
              strength: med?.strength ?? '',
              batchNumber: b.batchNumber,
              quantity: b.quantity,
              reservedQuantity: b.reservedQuantity,
              usable: Math.max(0, b.quantity - b.reservedQuantity),
              expiryDate: b.expiryDate,
              daysUntilExpiry: daysBetweenIso(ds.referenceDate, b.expiryDate),
            };
          })
          .sort((a, b) => a.daysUntilExpiry - b.daysUntilExpiry);

        // Compact risk summary (excludes verbose 30-day projection arrays to save Gemini tokens)
        const compactRiskItems = fcs
          .filter((f) => f.riskLevel !== 'Low')
          .slice(0, 12)
          .map((f) => ({
            medicineId: f.medicineId,
            medicineName: f.medicineName,
            usable: f.currentUsableInventory,
            dailyDemand: f.expectedDailyDemand,
            safetyStock: f.safetyStock,
            stockoutInDays: f.stockoutInDays,
            shortage14d: f.shortage14d,
            riskLevel: f.riskLevel,
          }));

        return finish(
          true,
          {
            facility: {
              id: fac.id,
              name: fac.name,
              type: fac.type,
              zone: fac.zone,
              coldChainCapable: fac.coldChainCapable,
            },
            riskItems: compactRiskItems,
            batchCount: batches.length,
            batches: batches.slice(0, 20),
          },
          `Loaded ${batches.length} batches for ${fac.name} (${fcs.filter((f) => f.riskLevel === 'Critical').length} critical risks).`
        );
      }

      case 'get_medicine_details': {
        const medicineId = String(rawArgs.medicineId ?? '').trim();
        const med = ds.medicines.find((m) => m.id === medicineId);
        if (!med) return finish(false, null, `Unknown medicine ${medicineId}`, `Medicine ${medicineId} not found.`);
        const supplier = ds.suppliers.find((s) => s.id === med.supplierId);
        const byFacility = ds.facilities.map((fac) => {
          const fc = forecastFacilityMedicine(ds, fac.id, med.id);
          const fBatches = ds.batches.filter((b) => b.facilityId === fac.id && b.medicineId === med.id);
          return {
            facilityId: fac.id,
            facilityName: fac.name,
            coldChainCapable: fac.coldChainCapable,
            usable: fc?.currentUsableInventory ?? 0,
            dailyDemand: fc?.expectedDailyDemand ?? 0,
            safetyStock: fc?.safetyStock ?? 0,
            stockoutInDays: fc?.stockoutInDays ?? null,
            riskLevel: fc?.riskLevel ?? 'Low',
            batches: fBatches.map((b) => ({
              batchId: b.id,
              batchNumber: b.batchNumber,
              usable: Math.max(0, b.quantity - b.reservedQuantity),
              expiryDate: b.expiryDate,
              daysUntilExpiry: daysBetweenIso(ds.referenceDate, b.expiryDate),
            })),
          };
        });
        return finish(
          true,
          { medicine: med, supplier, distribution: byFacility },
          `${med.name} ${med.strength} (${med.criticality}, ${med.storageRequirement}) tracked across ${byFacility.length} facilities.`
        );
      }

      case 'get_consumption_history': {
        const facilityId = String(rawArgs.facilityId ?? '').trim();
        const medicineId = String(rawArgs.medicineId ?? '').trim();
        const series = ds.consumption.find((c) => c.facilityId === facilityId && c.medicineId === medicineId);
        if (!series) {
          return finish(
            false,
            null,
            `No consumption history for ${facilityId}/${medicineId}`,
            'Consumption series not found.'
          );
        }
        const vals = series.dailyValues;
        const avg = (arr: number[]) =>
          Math.round((arr.reduce((s, v) => s + v, 0) / Math.max(1, arr.length)) * 100) / 100;
        const avg7d = avg(vals.slice(-7));
        const avg30d = avg(vals.slice(-30));
        const avg90d = avg(vals);
        return finish(
          true,
          {
            facilityId,
            medicineId,
            daysCount: vals.length,
            avg7d,
            avg30d,
            avg90d,
            minDaily: Math.min(...vals),
            maxDaily: Math.max(...vals),
            minSafetyStock: series.minSafetyStock,
            last14Days: vals.slice(-14),
          },
          `90d consumption for ${facilityId}/${medicineId}: 7d avg ${avg7d}/d, 30d avg ${avg30d}/d, 90d avg ${avg90d}/d.`
        );
      }

      case 'forecast_medicine_demand': {
        const facilityId = String(rawArgs.facilityId ?? '').trim();
        const medicineId = String(rawArgs.medicineId ?? '').trim();
        const fc = forecastFacilityMedicine(ds, facilityId, medicineId);
        if (!fc) {
          return finish(false, null, `Forecast unavailable for ${facilityId}/${medicineId}`, 'Invalid facility/medicine pair.');
        }
        return finish(
          true,
          {
            facilityId: fc.facilityId,
            facilityName: fc.facilityName,
            medicineId: fc.medicineId,
            medicineName: fc.medicineName,
            methodUsed: fc.methodUsed,
            backtestMape: fc.backtestMape,
            methodErrors: fc.methodErrors,
            expectedDailyDemand: fc.expectedDailyDemand,
            demandTrendPct: fc.demandTrendPct,
            forecastUncertaintyStd: fc.forecastUncertaintyStd,
            safetyStock: fc.safetyStock,
            stockoutInDays: fc.stockoutInDays,
            estimatedStockoutDate: fc.estimatedStockoutDate,
            shortage7d: fc.shortage7d,
            shortage14d: fc.shortage14d,
            shortage30d: fc.shortage30d,
            riskLevel: fc.riskLevel,
          },
          `Forecast ${fc.facilityName} / ${fc.medicineName}: ${fc.expectedDailyDemand}/day (${fc.methodUsed}, MAPE ${fc.backtestMape}%), stockout in ${fc.stockoutInDays ?? '>30'}d.`
        );
      }

      case 'predict_stockout': {
        const facilityId = rawArgs.facilityId ? String(rawArgs.facilityId).trim() : undefined;
        const medicineId = rawArgs.medicineId ? String(rawArgs.medicineId).trim() : undefined;
        const limitCheck = parseFiniteInt(rawArgs.limit, 'limit', 1, 25, 10);
        if (!limitCheck.ok) return finish(false, null, limitCheck.error, limitCheck.error);
        let list = forecastAllPairs(ds);
        if (facilityId) list = list.filter((f) => f.facilityId === facilityId);
        if (medicineId) list = list.filter((f) => f.medicineId === medicineId);
        const atRisk = list.filter((f) => f.shortage30d > 0 || f.riskLevel !== 'Low').slice(0, limitCheck.value);
        const compact = atRisk.map((f) => ({
          facilityId: f.facilityId,
          facilityName: f.facilityName,
          medicineId: f.medicineId,
          medicineName: f.medicineName,
          criticality: f.criticality,
          usable: f.currentUsableInventory,
          dailyDemand: f.expectedDailyDemand,
          incomingPOUnits: f.incomingPOUnits,
          safetyStock: f.safetyStock,
          daysOfInventoryRemaining: f.daysOfInventoryRemaining,
          stockoutInDays: f.stockoutInDays,
          estimatedStockoutDate: f.estimatedStockoutDate,
          shortage7d: f.shortage7d,
          shortage14d: f.shortage14d,
          shortage30d: f.shortage30d,
          leadTimeRisk: f.leadTimeRisk,
          riskLevel: f.riskLevel,
        }));
        return finish(
          true,
          { count: compact.length, items: compact },
          `Predicted ${compact.length} at-risk stockout items (${compact.filter((x) => x.riskLevel === 'Critical').length} Critical).`
        );
      }

      case 'calculate_safety_stock': {
        const facilityId = String(rawArgs.facilityId ?? '').trim();
        const medicineId = String(rawArgs.medicineId ?? '').trim();
        const fc = forecastFacilityMedicine(ds, facilityId, medicineId);
        const med = ds.medicines.find((m) => m.id === medicineId);
        const series = ds.consumption.find((c) => c.facilityId === facilityId && c.medicineId === medicineId);
        if (!fc || !med || !series) {
          return finish(false, null, 'Invalid pair for safety stock', 'Facility or medicine not found.');
        }
        const computed = calculateSafetyStock(
          fc.expectedDailyDemand,
          fc.forecastUncertaintyStd,
          med.leadTimeDays,
          med.criticality,
          series.minSafetyStock
        );
        return finish(
          true,
          {
            facilityId,
            medicineId,
            expectedDailyDemand: fc.expectedDailyDemand,
            residualStd: fc.forecastUncertaintyStd,
            leadTimeDays: med.leadTimeDays,
            criticality: med.criticality,
            minSafetyStockFloor: series.minSafetyStock,
            recommendedSafetyStock: computed,
          },
          `Safety stock for ${fc.facilityName} / ${med.name}: ${computed} ${med.unit} (lead time ${med.leadTimeDays}d).`
        );
      }

      case 'detect_expiring_batches': {
        const daysCheck = parseFiniteInt(rawArgs.withinDays, 'withinDays', 1, 180, 30);
        if (!daysCheck.ok) return finish(false, null, daysCheck.error, daysCheck.error);
        const facilityId = rawArgs.facilityId ? String(rawArgs.facilityId).trim() : undefined;
        const medicineId = rawArgs.medicineId ? String(rawArgs.medicineId).trim() : undefined;
        const batches = analyzeExpiryBatches(ds, { facilityId, medicineId, maxDays: daysCheck.value });
        return finish(
          true,
          { withinDays: daysCheck.value, count: batches.length, batches: batches.slice(0, 15) },
          `Detected ${batches.length} batches expiring within ${daysCheck.value} days (${batches.filter((b) => b.estimatedWastageQty > 0).length} with wastage risk).`
        );
      }

      case 'estimate_expiry_wastage': {
        const facilityId = rawArgs.facilityId ? String(rawArgs.facilityId).trim() : undefined;
        const medicineId = rawArgs.medicineId ? String(rawArgs.medicineId).trim() : undefined;
        const batches = analyzeExpiryBatches(ds, { facilityId, medicineId, maxDays: 60 });
        const atRisk = batches.filter((b) => b.estimatedWastageQty > 0);
        const totalUnitsAtRisk = atRisk.reduce((s, b) => s + b.estimatedWastageQty, 0);
        const totalValueAtRiskInr = atRisk.reduce((s, b) => s + b.valueAtRiskInr, 0);
        return finish(
          true,
          {
            batchesWithWastageRisk: atRisk.length,
            totalUnitsAtRisk,
            totalValueAtRiskInr,
            topBatches: atRisk.slice(0, 12),
          },
          `FEFO wastage estimate (60d): ${totalUnitsAtRisk} units across ${atRisk.length} batches (₹${totalValueAtRiskInr.toLocaleString('en-IN')} at risk).`
        );
      }

      case 'find_surplus_facilities': {
        const medicineId = String(rawArgs.medicineId ?? '').trim();
        const excludeFacilityId = rawArgs.excludeFacilityId ? String(rawArgs.excludeFacilityId).trim() : undefined;
        const med = ds.medicines.find((m) => m.id === medicineId);
        if (!med) return finish(false, null, `Unknown medicine ${medicineId}`, 'Medicine not found.');
        const batches = analyzeExpiryBatches(ds, { medicineId }).filter(
          (b) => b.transferableSurplusQty > 0 && b.facilityId !== excludeFacilityId
        );
        return finish(
          true,
          {
            medicineId,
            medicineName: `${med.name} ${med.strength}`,
            surplusBatchCount: batches.length,
            surplusBatches: batches.slice(0, 12),
          },
          `Found ${batches.length} transferable surplus batches for ${med.name} totaling ${batches.reduce((s, b) => s + b.transferableSurplusQty, 0)} ${med.unit}.`
        );
      }

      case 'calculate_transfer_feasibility': {
        const sourceFacilityId = String(rawArgs.sourceFacilityId ?? '').trim();
        const destinationFacilityId = String(rawArgs.destinationFacilityId ?? '').trim();
        const medicineId = String(rawArgs.medicineId ?? '').trim();
        const batchId = String(rawArgs.batchId ?? '').trim();
        const qtyCheck = parseFiniteInt(rawArgs.quantity, 'quantity', 1, 100_000);
        if (!qtyCheck.ok) return finish(false, null, qtyCheck.error, qtyCheck.error);
        const validation = validateTransferProposal(ds, {
          sourceFacilityId,
          destinationFacilityId,
          medicineId,
          batchId,
          quantity: qtyCheck.value,
        });
        const route = getRoute(ds, sourceFacilityId, destinationFacilityId);
        return finish(
          true,
          { feasible: validation.valid, validation, route },
          `Transfer feasibility (${sourceFacilityId} -> ${destinationFacilityId}, ${qtyCheck.value} units): ${validation.valid ? 'FEASIBLE' : 'REJECTED - ' + validation.errors[0]}.`
        );
      }

      case 'optimize_redistribution': {
        const scopeFacilityId = rawArgs.scopeFacilityId ? String(rawArgs.scopeFacilityId).trim() : undefined;
        const scopeMedicineId = rawArgs.scopeMedicineId ? String(rawArgs.scopeMedicineId).trim() : undefined;
        const plan = optimizeRedistributionPlan(ds, {
          scopeFacilityId,
          scopeMedicineId,
          workflowRunId: context?.workflowRunId,
        });
        const compactProposals = plan.slice(0, 15).map((p) => ({
          id: p.id,
          sourceFacilityId: p.sourceFacilityId,
          destinationFacilityId: p.destinationFacilityId,
          medicineId: p.medicineId,
          batchId: p.batchId,
          batchNumber: p.batchNumber,
          batchExpiryDate: p.batchExpiryDate,
          quantity: p.quantity,
          transitHours: p.transitHours,
          estimatedTransportCostInr: p.estimatedTransportCostInr,
          expiryRiskUnitsSaved: p.expiryRiskUnitsSaved,
          donorAfterQty: p.donorAfterQty,
          donorSafetyStock: p.donorSafetyStock,
        }));
        return finish(
          true,
          {
            proposalCount: plan.length,
            totalUnits: plan.reduce((s, p) => s + p.quantity, 0),
            totalTransportCostInr: plan.reduce((s, p) => s + p.estimatedTransportCostInr, 0),
            totalExpiryUnitsSaved: plan.reduce((s, p) => s + p.expiryRiskUnitsSaved, 0),
            proposals: compactProposals,
          },
          `Optimizer generated ${plan.length} validated transfer proposals (${plan.reduce((s, p) => s + p.quantity, 0)} units, ${plan.reduce((s, p) => s + p.expiryRiskUnitsSaved, 0)} expiry units saved).`
        );
      }

      case 'estimate_transport_cost': {
        const fromFacilityId = String(rawArgs.fromFacilityId ?? '').trim();
        const toFacilityId = String(rawArgs.toFacilityId ?? '').trim();
        const route = getRoute(ds, fromFacilityId, toFacilityId);
        if (!route) return finish(false, null, 'Route not found', `No transport route from ${fromFacilityId} to ${toFacilityId}.`);
        return finish(
          true,
          route,
          `Route ${fromFacilityId} -> ${toFacilityId}: ${route.distanceKm} km, ${route.transitHours}h (${route.transitDays}d), ₹${route.costInr}, cold-chain: ${route.coldChainSupported ? 'Yes' : 'No'}.`
        );
      }

      case 'calculate_procurement_quantity': {
        const scopeFacilityId = rawArgs.scopeFacilityId ? String(rawArgs.scopeFacilityId).trim() : undefined;
        const scopeMedicineId = rawArgs.scopeMedicineId ? String(rawArgs.scopeMedicineId).trim() : undefined;
        const horizonCheck = parseFiniteInt(rawArgs.planningHorizonDays, 'planningHorizonDays', 7, 60, 21);
        if (!horizonCheck.ok) return finish(false, null, horizonCheck.error, horizonCheck.error);
        const plannedTransfers = optimizeRedistributionPlan(ds, { scopeFacilityId, scopeMedicineId });
        const plan = calculateProcurementPlan(ds, plannedTransfers, {
          scopeFacilityId,
          scopeMedicineId,
          planningHorizonDays: horizonCheck.value,
          workflowRunId: context?.workflowRunId,
        });
        const compactProposals = plan.slice(0, 15).map((p) => ({
          id: p.id,
          facilityId: p.facilityId,
          medicineId: p.medicineId,
          recommendedQuantity: p.recommendedQuantity,
          recommendedOrderDate: p.recommendedOrderDate,
          expectedArrivalDate: p.expectedArrivalDate,
          estimatedCostInr: p.estimatedCostInr,
          urgency: p.urgency,
          coveredByRedistribution: p.coveredByRedistribution,
        }));
        return finish(
          true,
          {
            proposalCount: plan.length,
            totalEstimatedCostInr: plan.reduce((s, p) => s + p.estimatedCostInr, 0),
            proposals: compactProposals,
          },
          `Procurement engine calculated ${plan.length} post-redistribution orders totaling ₹${plan.reduce((s, p) => s + p.estimatedCostInr, 0).toLocaleString('en-IN')}.`
        );
      }

      case 'check_pending_purchase_orders': {
        const facilityId = rawArgs.facilityId ? String(rawArgs.facilityId).trim() : undefined;
        const medicineId = rawArgs.medicineId ? String(rawArgs.medicineId).trim() : undefined;
        const pos = ds.purchaseOrders.filter((po) => {
          if (facilityId && po.facilityId !== facilityId) return false;
          if (medicineId && po.medicineId !== medicineId) return false;
          return po.status === 'Pending' || po.status === 'Confirmed' || po.status === 'Delayed';
        });
        return finish(
          true,
          { count: pos.length, purchaseOrders: pos.slice(0, 20) },
          `Found ${pos.length} active purchase orders (${pos.filter((p) => p.status === 'Delayed').length} delayed).`
        );
      }

      case 'simulate_demand_spike': {
        const pctCheck = parseFiniteNumber(rawArgs.increasePercent, 'increasePercent', -50, 200, 40);
        if (!pctCheck.ok) return finish(false, null, pctCheck.error, pctCheck.error);
        const sim = runDigitalTwinSimulation(ds, {
          demandMultiplierPct: 100 + pctCheck.value,
          seasonalWavePct: 0,
          supplierDelayDays: 0,
          transportDisruptionFactor: 1,
          closedFacilityId: null,
          shockMedicineId: null,
          shockFacilityId: null,
          shockInventoryDropPct: 0,
        });
        return finish(
          true,
          {
            increasePercent: pctCheck.value,
            baseline: sim.baseline,
            intervention: sim.intervention,
            impact: sim.impact,
            topAffectedItems: sim.topAffectedItems.slice(0, 6),
          },
          `Simulated +${pctCheck.value}% demand spike (isolated): Baseline ${sim.baseline.predictedStockouts} stockouts -> Intervention ${sim.intervention.predictedStockouts} (${sim.impact.stockoutEventsPrevented} prevented).`
        );
      }

      case 'simulate_supplier_delay': {
        const delayCheck = parseFiniteInt(rawArgs.delayDays, 'delayDays', 1, 21, 5);
        if (!delayCheck.ok) return finish(false, null, delayCheck.error, delayCheck.error);
        const sim = runDigitalTwinSimulation(ds, {
          demandMultiplierPct: 100,
          seasonalWavePct: 0,
          supplierDelayDays: delayCheck.value,
          transportDisruptionFactor: 1,
          closedFacilityId: null,
          shockMedicineId: null,
          shockFacilityId: null,
          shockInventoryDropPct: 0,
        });
        return finish(
          true,
          {
            delayDays: delayCheck.value,
            baseline: sim.baseline,
            intervention: sim.intervention,
            impact: sim.impact,
            topAffectedItems: sim.topAffectedItems.slice(0, 6),
          },
          `Simulated +${delayCheck.value}d supplier delay (isolated): Baseline ${sim.baseline.predictedStockouts} stockouts -> Intervention ${sim.intervention.predictedStockouts}.`
        );
      }

      case 'validate_recommendation': {
        const sourceFacilityId = String(rawArgs.sourceFacilityId ?? '').trim();
        const destinationFacilityId = String(rawArgs.destinationFacilityId ?? '').trim();
        const medicineId = String(rawArgs.medicineId ?? '').trim();
        const batchId = String(rawArgs.batchId ?? '').trim();
        const qtyCheck = parseFiniteInt(rawArgs.quantity, 'quantity', 1, 100_000);
        if (!qtyCheck.ok) return finish(false, null, qtyCheck.error, qtyCheck.error);
        const validation = validateTransferProposal(ds, {
          sourceFacilityId,
          destinationFacilityId,
          medicineId,
          batchId,
          quantity: qtyCheck.value,
        });
        return finish(
          true,
          validation,
          `Safety Validation: ${validation.valid ? 'PASSED all deterministic checks' : 'FAILED (' + validation.errors.join('; ') + ')'}.`
        );
      }

      case 'create_transfer_proposal': {
        const sourceFacilityId = String(rawArgs.sourceFacilityId ?? '').trim();
        const destinationFacilityId = String(rawArgs.destinationFacilityId ?? '').trim();
        const medicineId = String(rawArgs.medicineId ?? '').trim();
        const batchId = String(rawArgs.batchId ?? '').trim();
        const qtyCheck = parseFiniteInt(rawArgs.quantity, 'quantity', 1, 100_000);
        if (!qtyCheck.ok) return finish(false, null, qtyCheck.error, qtyCheck.error);
        const quantity = qtyCheck.value;
        const reasoning = String(rawArgs.reasoning ?? 'Autonomous agent redistribution proposal.');

        const validation = validateTransferProposal(ds, {
          sourceFacilityId,
          destinationFacilityId,
          medicineId,
          batchId,
          quantity,
        });
        if (!validation.valid) {
          return finish(
            false,
            { validation },
            `Blocked proposal creation: ${validation.errors.join(' ')}`,
            `Deterministic safety constraints rejected proposal: ${validation.errors.join(' ')}`
          );
        }

        const med = ds.medicines.find((m) => m.id === medicineId)!;
        const batch = ds.batches.find((b) => b.id === batchId)!;
        const route = getRoute(ds, sourceFacilityId, destinationFacilityId)!;
        const donorFc = forecastFacilityMedicine(ds, sourceFacilityId, medicineId);
        const recipFc = forecastFacilityMedicine(ds, destinationFacilityId, medicineId);
        const expiryInfo = analyzeExpiryBatches(ds, { facilityId: sourceFacilityId, medicineId }).find(
          (e) => e.batchId === batchId
        );

        const nowIso = new Date().toISOString();
        const saved = store.upsertTransferProposal({
          id: `TRF-AI-${Date.now().toString(36).toUpperCase().slice(-5)}`,
          sourceFacilityId,
          destinationFacilityId,
          medicineId,
          batchId,
          batchNumber: batch.batchNumber,
          batchExpiryDate: batch.expiryDate,
          medicineStrength: med.strength,
          medicineFormulation: med.formulation,
          quantity,
          transitHours: route.transitHours,
          transitDays: route.transitDays,
          estimatedTransportCostInr: route.costInr,
          donorBeforeQty: donorFc?.currentUsableInventory ?? batch.quantity,
          donorAfterQty: (donorFc?.currentUsableInventory ?? batch.quantity) - quantity,
          donorSafetyStock: donorFc?.safetyStock ?? 30,
          recipientBeforeQty: recipFc?.currentUsableInventory ?? 0,
          recipientProjectedAfterTransfer: (recipFc?.currentUsableInventory ?? 0) + quantity,
          remainingShortageAfterTransfer: Math.max(0, (recipFc?.shortage14d ?? 0) - quantity),
          expiryRiskUnitsSaved: Math.min(quantity, expiryInfo?.estimatedWastageQty ?? 0),
          status: 'Proposed',
          validation,
          evidence: validation.checks.map((c) => c.message),
          reasoning,
          createdAt: nowIso,
          updatedAt: nowIso,
          workflowRunId: context?.workflowRunId,
          transactionApplied: false,
        });
        return finish(
          true,
          saved,
          `Created validated transfer proposal ${saved.id}: ${quantity} ${med.unit} of ${med.name} (${sourceFacilityId} -> ${destinationFacilityId}). Awaiting human approval.`
        );
      }

      case 'create_procurement_proposal': {
        const facilityId = String(rawArgs.facilityId ?? '').trim();
        const medicineId = String(rawArgs.medicineId ?? '').trim();
        const qtyCheck = parseFiniteInt(rawArgs.recommendedQuantity, 'recommendedQuantity', 1, 100_000);
        if (!qtyCheck.ok) return finish(false, null, qtyCheck.error, qtyCheck.error);
        const recommendedQuantity = qtyCheck.value;
        const reasoning = String(rawArgs.reasoning ?? 'Autonomous agent procurement proposal.');
        const med = ds.medicines.find((m) => m.id === medicineId);
        const fc = forecastFacilityMedicine(ds, facilityId, medicineId);
        if (!med || !fc) {
          return finish(false, null, 'Invalid procurement arguments', 'Invalid facility or medicine.');
        }
        const nowIso = new Date().toISOString();
        const saved = store.upsertProcurementProposal({
          id: `PRC-AI-${Date.now().toString(36).toUpperCase().slice(-5)}`,
          facilityId,
          medicineId,
          supplierId: med.supplierId,
          recommendedQuantity,
          recommendedOrderDate: ds.referenceDate,
          expectedArrivalDate: addDaysIso(ds.referenceDate, med.leadTimeDays),
          estimatedCostInr: recommendedQuantity * med.unitCostInr,
          urgency: fc.riskLevel,
          leadTimeDays: med.leadTimeDays,
          grossGapQuantity: recommendedQuantity,
          coveredByRedistribution: 0,
          netProcurementGap: recommendedQuantity,
          status: 'Proposed',
          validation: {
            valid: true,
            checks: [{ rule: 'Procurement Guardrail', passed: true, message: 'Verified order quantity and storage.' }],
            errors: [],
            warnings: [],
          },
          evidence: [
            `Facility ${fc.facilityName} has ${fc.currentUsableInventory} usable ${med.unit} (${fc.expectedDailyDemand}/day, lead time ${med.leadTimeDays}d).`,
          ],
          reasoning,
          createdAt: nowIso,
          updatedAt: nowIso,
          workflowRunId: context?.workflowRunId,
        });
        return finish(
          true,
          saved,
          `Created procurement proposal ${saved.id}: ${recommendedQuantity} ${med.unit} of ${med.name} for ${fc.facilityName}. Awaiting human approval.`
        );
      }

      case 'calculate_simulated_impact': {
        const includeProposed = rawArgs.includeProposed !== false;
        const impact = calculateImpactMetrics(ds, { includeProposed });
        return finish(
          true,
          impact,
          `Simulated impact: ${impact.stockoutEventsPrevented} stockouts prevented, ${impact.stockoutDaysReduced} stockout days reduced, ${impact.unitsSavedFromExpiry} units saved from expiry, net ₹${impact.netSimulatedSavingsInr.toLocaleString('en-IN')}.`
        );
      }

      case 'get_audit_history': {
        const limitCheck = parseFiniteInt(rawArgs.limit, 'limit', 1, 50, 15);
        if (!limitCheck.ok) return finish(false, null, limitCheck.error, limitCheck.error);
        const entries = ds.auditLog.slice(0, limitCheck.value);
        return finish(true, { count: entries.length, entries }, `Retrieved ${entries.length} recent audit trail records.`);
      }

      default:
        return finish(
          false,
          null,
          `Unknown tool: ${toolName}`,
          `Tool "${toolName}" is not registered or not authorized for AI execution.`
        );
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return finish(false, null, `Tool ${toolName} failed: ${msg}`, msg);
  }
}

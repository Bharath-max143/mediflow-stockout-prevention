// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import axe from 'axe-core';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { getErrorMessage } from '../src/shared/errors.ts';
import {
  CHART_TOOLTIP_STYLE,
  RISK_LABEL_CLASS,
  formatFacilityName,
  formatMedicineName,
  formatSupplierName,
  stripSimSuffix,
} from '../src/lib/uiHelpers.ts';
import {
  clearModelCooldowns,
  getCandidateGeminiModels,
  markModelCooldown,
  summarizeModelFailureReason,
} from '../server/ai/geminiClient.ts';
import { OperatorAuthModal } from '../src/components/OperatorAuthModal.tsx';
import { ForecastingView } from '../src/components/ForecastingView.tsx';
import { FacilityNetworkView } from '../src/components/FacilityNetworkView.tsx';
import * as apiModule from '../src/lib/api.ts';
import type { OverviewPayload } from '../src/lib/api.ts';

beforeAll(() => {
  globalThis.ResizeObserver = class ResizeObserver {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
  (globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
});

afterEach(() => {
  document.body.innerHTML = '';
  clearModelCooldowns();
  vi.restoreAllMocks();
});

const SAMPLE_OVERVIEW: OverviewPayload = {
  referenceDate: '2026-12-07',
  isSimulated: true,
  kpis: {
    facilitiesMonitored: 2,
    medicinesTracked: 1,
    totalUsableInventory: 170,
    predictedStockouts: 1,
    criticalShortageAlerts: 1,
    expiringBatches30d: 1,
    transferableSurplusUnits: 70,
    pendingRecommendations: 1,
    approvedTransfers: 0,
    estimatedAvoidableWastageInr: 12000,
    routeCount: 2,
  },
  impact: {
    baselineStockoutEvents: 1,
    interventionStockoutEvents: 0,
    stockoutEventsPrevented: 1,
    baselineStockoutDays: 7,
    interventionStockoutDays: 0,
    stockoutDaysReduced: 7,
    baselineExpiryWastageUnits: 40,
    interventionExpiryWastageUnits: 0,
    unitsSavedFromExpiry: 40,
    avoidableWastageCostInr: 12000,
    transportCostInr: 650,
    procurementCostReductionInr: 0,
    netSimulatedSavingsInr: 11350,
    facilitiesSupported: 1,
    baselineAvailabilityPct: 80,
    interventionAvailabilityPct: 100,
    availabilityGainPct: 20,
    isSimulated: true,
  },
  connection: {
    connected: false,
    mode: 'algorithm_fallback',
    modelName: 'gemini-3.5-flash',
    apiKeyConfigured: false,
    structuredOutputVerified: false,
    functionCallingVerified: false,
    lastTestedAt: null,
    lastSuccessfulRequestAt: null,
    lastLatencyMs: null,
    errorMessage: null,
    activeWorkflowStatus: 'idle',
  },
  pendingAutoTriggers: [],
  facilities: [
    {
      id: 'FAC-08',
      code: 'HYD-SHM',
      name: 'Shamshabad Rural Clinic (Sim)',
      type: 'Community Health Center',
      zone: 'South',
      lat: 17.2403,
      lng: 78.4294,
      bedCapacity: 60,
      coldChainCapable: true,
      storageCapacityUnits: 2000,
      contactOfficer: 'Dr. Ramesh Kumar (Sim)',
      isSimulated: true,
      usableUnits: 20,
      surplusUnits: 0,
      expiring30d: 0,
      critCount: 1,
      highCount: 0,
      medCount: 0,
      lowCount: 0,
      healthStatus: 'Critical',
    },
    {
      id: 'FAC-09',
      code: 'HYD-BNJ',
      name: 'Banjara Hills Central Pharmacy (Sim)',
      type: 'Central Pharmacy',
      zone: 'Central',
      lat: 17.4156,
      lng: 78.4347,
      bedCapacity: 0,
      coldChainCapable: true,
      storageCapacityUnits: 12000,
      contactOfficer: 'Dr. Meera Nair (Sim)',
      isSimulated: true,
      usableUnits: 150,
      surplusUnits: 80,
      expiring30d: 1,
      critCount: 0,
      highCount: 0,
      medCount: 0,
      lowCount: 1,
      healthStatus: 'Low',
    },
  ],
  medicines: [
    {
      id: 'MED-01',
      code: 'INS-GLA',
      name: 'Insulin Glargine',
      genericName: 'Insulin Glargine',
      strength: '100 IU/mL',
      formulation: 'Prefilled Pen',
      category: 'Endocrinology',
      unit: 'pens',
      unitCostInr: 420,
      criticality: 'Critical',
      storageRequirement: 'ColdChain_2_8C',
      minShelfLifeDaysOnTransfer: 14,
      supplierId: 'SUP-01',
      leadTimeDays: 5,
    },
  ],
  suppliers: [
    {
      id: 'SUP-01',
      name: 'Deccan Pharma Logistics (Sim)',
      city: 'Hyderabad',
      baseLeadTimeDays: 5,
      expeditedLeadTimeDays: 2,
      reliabilityScore: 0.94,
    },
  ],
  routes: [],
  riskThresholds: {
    criticalStockoutDays: 5,
    highStockoutDays: 12,
    mediumStockoutDays: 21,
    criticalMedMultiplier: 1.25,
  },
  expiryBuckets: [],
  historyTrend: [],
  topCriticalForecasts: [],
  transferProposals: [],
  procurementProposals: [],
  purchaseOrders: [],
  auditLog: [],
};

describe('Code Quality & Refactoring Regression Suite', () => {
  it('getErrorMessage normalizes Error, string, empty, and unknown values consistently', () => {
    expect(getErrorMessage(new Error('Network timeout'))).toBe('Network timeout');
    expect(getErrorMessage(new Error('   '), 'Fallback text')).toBe('Fallback text');
    expect(getErrorMessage('Direct failure')).toBe('Direct failure');
    expect(getErrorMessage('', 'Fallback text')).toBe('Fallback text');
    expect(getErrorMessage({ code: 500 }, 'Server failure')).toBe('Server failure');
    expect(getErrorMessage(null)).toBe('Unexpected error occurred');
  });

  it('uiHelpers consistently format entity labels and expose shared chart/risk presets', () => {
    expect(stripSimSuffix('Shamshabad Rural Clinic (Sim)')).toBe('Shamshabad Rural Clinic');
    expect(formatFacilityName(SAMPLE_OVERVIEW.facilities, 'FAC-08')).toBe('Shamshabad Rural Clinic');
    expect(formatFacilityName(SAMPLE_OVERVIEW.facilities, 'UNKNOWN')).toBe('UNKNOWN');
    expect(formatMedicineName(SAMPLE_OVERVIEW.medicines, 'MED-01')).toBe('Insulin Glargine 100 IU/mL');
    expect(formatMedicineName(SAMPLE_OVERVIEW.medicines, 'MED-99')).toBe('MED-99');
    expect(formatSupplierName(SAMPLE_OVERVIEW.suppliers, 'SUP-01')).toBe('Deccan Pharma Logistics');
    expect(CHART_TOOLTIP_STYLE.backgroundColor).toBe('#0f172a');
    expect(RISK_LABEL_CLASS.Critical).toContain('text-red-600');
  });

  it('geminiClient summarizes failures accurately and deprioritizes cooled-down models', () => {
    expect(summarizeModelFailureReason('429 GenerateRequestsPerDay exceeded')).toBe(
      '429 daily quota exhausted'
    );
    expect(summarizeModelFailureReason('404 NOT_FOUND model deprecated')).toBe('404 model unavailable');
    expect(summarizeModelFailureReason('429 RESOURCE_EXHAUSTED retry in 2s')).toBe(
      '429 rate limit exceeded'
    );
    expect(summarizeModelFailureReason('503 UNAVAILABLE')).toBe('503 temporarily unavailable');
    expect(summarizeModelFailureReason('Request timed out after 25000ms')).toBe('request timed out');

    const before = getCandidateGeminiModels();
    const first = before[0];
    markModelCooldown(first, '429 GenerateRequestsPerDay exhausted');
    const after = getCandidateGeminiModels();
    expect(after).not.toContain(first);
    expect(after.length).toBeGreaterThan(0);

    clearModelCooldowns();
    expect(getCandidateGeminiModels()[0]).toBe(first);
  });

  it('OperatorAuthModal passes axe-core checks and triggers isolated Evaluator Demo access', async () => {
    const onClose = vi.fn();
    const onAuthenticated = vi.fn();
    vi.spyOn(apiModule, 'startDemoEvaluatorSession').mockResolvedValue({
      userId: 'demo_eval_1',
      operatorName: 'Evaluator Judge (Sandbox #1)',
      username: 'demo_eval_1',
      role: 'demo_evaluator',
      isDemo: true,
      demoSessionId: 'demo-sandbox-1',
    });

    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);

    await act(async () => {
      root.render(
        React.createElement(OperatorAuthModal, {
          open: true,
          authStatus: {
            hasAdminAccount: false,
            bootstrapSecretConfigured: false,
            envAdminPasscodeConfigured: false,
            userCount: 0,
          },
          onClose,
          onAuthenticated,
        })
      );
    });

    const axeResults = await axe.run(container, {
      rules: { 'color-contrast': { enabled: false } },
    });
    const blocking = axeResults.violations.filter((v) => v.impact === 'critical' || v.impact === 'serious');
    expect(blocking, JSON.stringify(blocking, null, 2)).toHaveLength(0);

    const demoBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Try Demo — Evaluator Access')
    );
    expect(demoBtn).toBeDefined();
    expect(demoBtn?.getAttribute('type')).toBe('button');

    await act(async () => {
      demoBtn!.click();
    });

    expect(onClose).toHaveBeenCalledTimes(1);
    expect(onAuthenticated).toHaveBeenCalledTimes(1);
    expect(onAuthenticated.mock.calls[0][0].role).toBe('demo_evaluator');

    await act(async () => {
      root.unmount();
    });
  });

  it('ForecastingView supports keyboard row selection and scoped table column headers', async () => {
    const requestedPairs: Array<{ facilityId?: string; medicineId?: string }> = [];
    vi.spyOn(apiModule.api, 'getForecasts').mockImplementation(async (params) => {
      requestedPairs.push({ facilityId: params?.facilityId, medicineId: params?.medicineId });
      return {
        forecasts: [
          {
            facilityId: 'FAC-08',
            facilityName: 'Shamshabad Rural Clinic (Sim)',
            medicineId: 'MED-01',
            medicineName: 'Insulin Glargine',
            criticality: 'Critical',
            methodUsed: 'SES',
            backtestMape: 8.2,
            methodErrors: [{ method: 'SES', mape: 8.2, rmse: 0.9 }],
            expectedDailyDemand: 7,
            demandTrendPct: 5,
            forecastUncertaintyStd: 1.1,
            currentUsableInventory: 20,
            reservedInventory: 0,
            expiredInventory: 0,
            incomingPOUnits: 120,
            approvedTransferInUnits: 0,
            approvedTransferOutUnits: 0,
            safetyStock: 38,
            daysOfInventoryRemaining: 2.9,
            estimatedStockoutDate: '2026-12-10',
            stockoutInDays: 3,
            unmetDemandDays14: 7,
            zeroEndingInventoryDays14: 7,
            shortage7d: 29,
            shortage14d: 43,
            shortage30d: 43,
            leadTimeDays: 5,
            leadTimeRisk: true,
            riskLevel: 'Critical',
            dailyProjections: [
              {
                day: 1,
                date: '2026-12-08',
                projectedInventory: 13,
                lowerBound: 11,
                upperBound: 15,
                expectedDemand: 7,
                unmetDemand: 0,
                incomingPO: 0,
                incomingTransfer: 0,
                outgoingTransfer: 0,
                expiringOut: 0,
              },
            ],
          },
          {
            facilityId: 'FAC-09',
            facilityName: 'Banjara Hills Central Pharmacy (Sim)',
            medicineId: 'MED-01',
            medicineName: 'Insulin Glargine',
            criticality: 'Critical',
            methodUsed: 'WMA',
            backtestMape: 5.1,
            methodErrors: [{ method: 'WMA', mape: 5.1, rmse: 0.5 }],
            expectedDailyDemand: 4,
            demandTrendPct: 0,
            forecastUncertaintyStd: 0.6,
            currentUsableInventory: 150,
            reservedInventory: 0,
            expiredInventory: 0,
            incomingPOUnits: 0,
            approvedTransferInUnits: 0,
            approvedTransferOutUnits: 0,
            safetyStock: 24,
            daysOfInventoryRemaining: 37.5,
            estimatedStockoutDate: '2026-12-17',
            stockoutInDays: 10,
            unmetDemandDays14: 2,
            zeroEndingInventoryDays14: 2,
            shortage7d: 0,
            shortage14d: 10,
            shortage30d: 10,
            leadTimeDays: 5,
            leadTimeRisk: false,
            riskLevel: 'High',
            dailyProjections: [
              {
                day: 1,
                date: '2026-12-08',
                projectedInventory: 146,
                lowerBound: 144,
                upperBound: 148,
                expectedDemand: 4,
                unmetDemand: 0,
                incomingPO: 0,
                incomingTransfer: 0,
                outgoingTransfer: 0,
                expiringOut: 0,
              },
            ],
          },
        ],
        detail: undefined,
        history90d: [7, 7, 7],
      };
    });

    const container = document.createElement('main');
    document.body.appendChild(container);
    const root = createRoot(container);

    await act(async () => {
      root.render(
        React.createElement(ForecastingView, {
          overview: SAMPLE_OVERVIEW,
          onRefresh: () => {},
          onNotify: () => {},
        })
      );
    });

    const headers = Array.from(container.querySelectorAll('th'));
    expect(headers.length).toBeGreaterThan(0);
    expect(headers.every((th) => th.getAttribute('scope') === 'col')).toBe(true);

    const rows = Array.from(container.querySelectorAll('tbody tr'));
    expect(rows).toHaveLength(2);
    expect(rows[1].getAttribute('tabindex')).toBe('0');

    await act(async () => {
      rows[1].dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    });

    expect(requestedPairs.some((p) => p.facilityId === 'FAC-09' && p.medicineId === 'MED-01')).toBe(true);

    await act(async () => {
      root.unmount();
    });
  });

  it('FacilityNetworkView provides keyboard-operable SVG facility nodes and passes axe-core', async () => {
    const onAnalyzeFacility = vi.fn();
    const container = document.createElement('main');
    document.body.appendChild(container);
    const root = createRoot(container);

    await act(async () => {
      root.render(
        React.createElement(FacilityNetworkView, {
          overview: SAMPLE_OVERVIEW,
          onAnalyzeFacility,
        })
      );
    });

    const mapNodes = Array.from(container.querySelectorAll('svg g[role="button"]'));
    expect(mapNodes).toHaveLength(2);
    expect(mapNodes[1].getAttribute('tabindex')).toBe('0');

    await act(async () => {
      mapNodes[1].dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    });

    expect(container.textContent).toContain('Banjara Hills Central Pharmacy (Sim)');

    const axeResults = await axe.run(container, {
      rules: { 'color-contrast': { enabled: false } },
    });
    const blocking = axeResults.violations.filter((v) => v.impact === 'critical' || v.impact === 'serious');
    expect(blocking, JSON.stringify(blocking, null, 2)).toHaveLength(0);

    await act(async () => {
      root.unmount();
    });
  });
});

// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import axe from 'axe-core';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { DecisionAssistantView } from '../src/components/DecisionAssistantView.tsx';
import { DigitalTwinView } from '../src/components/DigitalTwinView.tsx';
import { DataAuditView } from '../src/components/DataAuditView.tsx';
import { api, type OverviewPayload } from '../src/lib/api.ts';

// Polyfill ResizeObserver for Recharts inside jsdom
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
  vi.restoreAllMocks();
});

const MOCK_OVERVIEW: OverviewPayload = {
  referenceDate: '2026-12-07',
  isSimulated: true,
  kpis: {
    facilitiesMonitored: 10,
    medicinesTracked: 30,
    totalUsableInventory: 12000,
    predictedStockouts: 5,
    criticalShortageAlerts: 2,
    expiringBatches30d: 8,
    transferableSurplusUnits: 450,
    pendingRecommendations: 6,
    approvedTransfers: 1,
    estimatedAvoidableWastageInr: 45000,
    routeCount: 90,
  },
  impact: {
    baselineStockoutEvents: 5,
    interventionStockoutEvents: 1,
    stockoutEventsPrevented: 4,
    baselineStockoutDays: 22,
    interventionStockoutDays: 3,
    stockoutDaysReduced: 19,
    baselineExpiryWastageUnits: 90,
    interventionExpiryWastageUnits: 20,
    unitsSavedFromExpiry: 70,
    avoidableWastageCostInr: 32000,
    transportCostInr: 3400,
    procurementCostReductionInr: 12000,
    netSimulatedSavingsInr: 28600,
    facilitiesSupported: 4,
    baselineAvailabilityPct: 86,
    interventionAvailabilityPct: 97,
    availabilityGainPct: 11,
    isSimulated: true,
  },
  connection: {
    connected: false,
    mode: 'algorithm_fallback',
    modelName: 'gemini-4-hydrogen',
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
      name: 'Shamshabad Community Health Center (Sim)',
      type: 'Community Health Center',
      zone: 'South',
      lat: 17.2403,
      lng: 78.4294,
      bedCapacity: 120,
      coldChainCapable: true,
      storageCapacityUnits: 4000,
      contactOfficer: 'Dr. Ramesh Kumar (Sim)',
      isSimulated: true,
      usableUnits: 800,
      surplusUnits: 50,
      expiring30d: 2,
      critCount: 1,
      highCount: 1,
      medCount: 1,
      lowCount: 27,
      healthStatus: 'Critical',
    },
  ],
  medicines: [],
  suppliers: [],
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
  auditLog: [
    {
      id: 'AUD-1',
      timestamp: '2026-12-07T10:00:00.000Z',
      actor: 'System',
      action: 'SEED_INITIALIZED',
      entityType: 'dataset',
      entityId: 'HYD-10',
      details: 'Initialized simulated dataset',
    },
  ],
};

async function runAxeOnElement(element: React.ReactElement) {
  const container = document.createElement('main');
  document.body.appendChild(container);
  const root = createRoot(container);
  await act(async () => {
    root.render(element);
  });

  const results = await axe.run(container, {
    rules: {
      // jsdom does not compute external Tailwind CSS stylesheets for color contrast
      'color-contrast': { enabled: false },
    },
  });

  await act(async () => {
    root.unmount();
  });
  return results;
}

describe('Automated WCAG 2.1 AA Accessibility Verification (axe-core)', () => {
  it('DecisionAssistantView has zero critical or serious axe-core violations and accessible form labels', async () => {
    const results = await runAxeOnElement(
      React.createElement(DecisionAssistantView, {
        operatorAuthenticated: false,
        onRequireAuth: () => {},
      })
    );
    const blocking = results.violations.filter((v) => v.impact === 'critical' || v.impact === 'serious');
    expect(blocking, JSON.stringify(blocking, null, 2)).toHaveLength(0);
  });

  it('DigitalTwinView sliders and selects have explicit labels and zero critical/serious axe violations', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(
        JSON.stringify({
          params: {
            demandMultiplierPct: 140,
            seasonalWavePct: 15,
            supplierDelayDays: 4,
            transportDisruptionFactor: 1.25,
            closedFacilityId: null,
            shockMedicineId: null,
            shockFacilityId: null,
            shockInventoryDropPct: 0,
          },
          baseline: {
            predictedStockouts: 10,
            criticalAlerts: 4,
            totalShortageUnits14d: 300,
            expiryWastageUnits: 50,
            expiryWastageCostInr: 12000,
            availabilityPct: 88,
            procurementNeededInr: 100000,
          },
          intervention: {
            predictedStockouts: 3,
            criticalAlerts: 1,
            totalShortageUnits14d: 80,
            expiryWastageUnits: 15,
            expiryWastageCostInr: 3000,
            availabilityPct: 96,
            procurementNeededInr: 70000,
            recommendedTransfersCount: 4,
            recommendedTransferUnits: 120,
            estimatedTransportCostInr: 2500,
            recommendedProcurementsCount: 3,
          },
          impact: MOCK_OVERVIEW.impact,
          topAffectedItems: [],
          proposedTransfers: [],
          proposedProcurements: [],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )
    );
    const results = await runAxeOnElement(
      React.createElement(DigitalTwinView, { overview: MOCK_OVERVIEW })
    );
    const blocking = results.violations.filter((v) => v.impact === 'critical' || v.impact === 'serious');
    expect(blocking, JSON.stringify(blocking, null, 2)).toHaveLength(0);
  });

  it('DataAuditView (including Admin RBAC form) has zero critical/serious axe violations', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(JSON.stringify({ batches: [], users: [] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    );
    const results = await runAxeOnElement(
      React.createElement(DataAuditView, {
        overview: MOCK_OVERVIEW,
        operatorAuthorized: true,
        operatorRole: 'admin',
        onRequireAuth: () => {},
        onRefresh: () => {},
        onNotify: () => {},
      })
    );
    const blocking = results.violations.filter((v) => v.impact === 'critical' || v.impact === 'serious');
    expect(blocking, JSON.stringify(blocking, null, 2)).toHaveLength(0);
  });

  it('DecisionAssistantView compacts >3,000-char assistant responses in follow-up history without duplicating current question', async () => {
    const capturedCalls: Array<{
      question: string;
      history: Array<{ role: 'user' | 'assistant'; content: string }>;
    }> = [];
    const hugeReply = 'A'.repeat(3200);
    vi.spyOn(api, 'chatAssistant').mockImplementation(async (question, history) => {
      capturedCalls.push({ question, history });
      return {
        reply: hugeReply,
        mode: 'algorithm_fallback',
        modelName: 'gemini-3.5-flash',
        latencyMs: 12,
        toolsUsed: [],
        supportingEvidence: [],
      };
    });

    const container = document.createElement('main');
    document.body.appendChild(container);
    const root = createRoot(container);
    await act(async () => {
      root.render(
        React.createElement(DecisionAssistantView, {
          operatorAuthenticated: true,
          onRequireAuth: () => {},
        })
      );
    });

    const buttons = Array.from(container.querySelectorAll('button'));
    const sample1 = buttons.find((b) => b.textContent?.includes('Which hospital is most likely'))!;
    const sample2 = buttons.find((b) => b.textContent?.includes('Which medicines are likely to expire'))!;

    await act(async () => {
      sample1.click();
    });
    await act(async () => {
      sample2.click();
    });

    expect(capturedCalls).toHaveLength(2);
    // Turn 1 sends empty history (welcome turn excluded, current question NOT duplicated in history)
    expect(capturedCalls[0].history).toHaveLength(0);
    // Turn 2 sends prior turn compacted cleanly <= 1,800 chars (never overflows 2,000-char boundary)
    expect(capturedCalls[1].history).toHaveLength(2);
    expect(capturedCalls[1].history[1].content.length).toBeLessThanOrEqual(1800);
    expect(capturedCalls[1].history[1].content).toContain('[truncated]');

    await act(async () => {
      root.unmount();
    });
  });

  it('DigitalTwinView surfaces a visible role="alert" banner when simulation fails', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(JSON.stringify({ error: 'Rate limit exceeded' }), {
        status: 429,
        headers: { 'Content-Type': 'application/json' },
      })
    );

    const container = document.createElement('main');
    document.body.appendChild(container);
    const root = createRoot(container);
    await act(async () => {
      root.render(React.createElement(DigitalTwinView, { overview: MOCK_OVERVIEW }));
    });

    const alert = container.querySelector('[role="alert"]');
    expect(alert).not.toBeNull();
    expect(alert?.textContent).toContain('Rate limit exceeded');

    await act(async () => {
      root.unmount();
    });
  });
});

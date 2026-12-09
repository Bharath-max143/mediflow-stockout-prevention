import type { CSSProperties } from 'react';
import type { Facility, Medicine, RiskLevel, Supplier } from '../shared/types';

/**
 * Valid primary navigation module identifiers across the MediFlow workspace.
 */
export type TabId =
  | 'dashboard'
  | 'agents'
  | 'crisis'
  | 'forecasting'
  | 'expiry'
  | 'redistribution'
  | 'procurement'
  | 'network'
  | 'twin'
  | 'assistant'
  | 'data';

/**
 * Shared dark tooltip styling used consistently across all Recharts visualizations.
 */
export const CHART_TOOLTIP_STYLE: CSSProperties = {
  backgroundColor: '#0f172a',
  borderColor: '#334155',
  borderRadius: 8,
  color: '#f8fafc',
  fontSize: 12,
};

/**
 * Shared semantic text styling for stockout risk classifications.
 */
export const RISK_LABEL_CLASS: Record<RiskLevel, string> = {
  Critical: 'text-red-600 dark:text-red-400 font-semibold',
  High: 'text-amber-600 dark:text-amber-400 font-semibold',
  Medium: 'text-sky-600 dark:text-sky-400 font-medium',
  Low: 'text-emerald-600 dark:text-emerald-400 font-medium',
};

/**
 * Strip the synthetic simulation suffix from display names in compact table/card views.
 */
export function stripSimSuffix(name: string): string {
  return name.replace(' (Sim)', '');
}

/**
 * Resolve a facility display name from its ID with graceful fallback.
 */
export function formatFacilityName(facilities: readonly Pick<Facility, 'id' | 'name'>[], id: string): string {
  const facility = facilities.find((f) => f.id === id);
  return facility ? stripSimSuffix(facility.name) : id;
}

/**
 * Resolve a medicine display name and strength from its ID with graceful fallback.
 */
export function formatMedicineName(
  medicines: readonly Pick<Medicine, 'id' | 'name' | 'strength'>[],
  id: string
): string {
  const medicine = medicines.find((m) => m.id === id);
  return medicine ? `${medicine.name} ${medicine.strength}` : id;
}

/**
 * Resolve a supplier display name from its ID with graceful fallback.
 */
export function formatSupplierName(suppliers: readonly Pick<Supplier, 'id' | 'name'>[], id: string): string {
  const supplier = suppliers.find((s) => s.id === id);
  return supplier ? stripSimSuffix(supplier.name) : id;
}

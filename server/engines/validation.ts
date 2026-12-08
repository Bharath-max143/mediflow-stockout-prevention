import type {
  NetworkDataset,
  TransportRoute,
  ValidationCheck,
  ValidationResult,
} from '../../src/shared/types.ts';
import { daysBetweenIso } from '../seedData.ts';
import { forecastFacilityMedicine } from './forecasting.ts';

export function getRoute(
  dataset: NetworkDataset,
  fromFacilityId: string,
  toFacilityId: string
): TransportRoute | undefined {
  return dataset.routes.find(
    (r) => r.fromFacilityId === fromFacilityId && r.toFacilityId === toFacilityId
  );
}

export function validateTransferProposal(
  dataset: NetworkDataset,
  proposal: {
    id?: string;
    sourceFacilityId: string;
    destinationFacilityId: string;
    medicineId: string;
    batchId: string;
    quantity: number;
  },
  extraPendingBatchAllocations?: Map<string, number>,
  extraPendingDonorAllocations?: Map<string, number>,
  stressOptions?: { demandMultiplier?: number; seasonalWavePct?: number }
): ValidationResult {
  const checks: ValidationCheck[] = [];
  const errors: string[] = [];
  const warnings: string[] = [];

  const source = dataset.facilities.find((f) => f.id === proposal.sourceFacilityId);
  const dest = dataset.facilities.find((f) => f.id === proposal.destinationFacilityId);
  const med = dataset.medicines.find((m) => m.id === proposal.medicineId);
  const batch = dataset.batches.find((b) => b.id === proposal.batchId);
  const route = getRoute(dataset, proposal.sourceFacilityId, proposal.destinationFacilityId);

  const identityOk =
    Boolean(source && dest && med && batch) &&
    proposal.sourceFacilityId !== proposal.destinationFacilityId &&
    batch?.facilityId === proposal.sourceFacilityId &&
    batch?.medicineId === proposal.medicineId &&
    Number.isInteger(proposal.quantity) &&
    Number.isFinite(proposal.quantity) &&
    proposal.quantity > 0;

  checks.push({
    rule: 'Medicine Identity & Batch Match',
    passed: identityOk,
    message:
      identityOk && med && batch && source
        ? `Verified ${med.name} ${med.strength} (${med.formulation}) batch ${batch.batchNumber} at ${source.name}.`
        : 'Invalid facility, medicine, batch ownership, or non-positive transfer quantity.',
  });
  if (!identityOk || !source || !dest || !med || !batch) {
    errors.push('Medicine identity, batch ownership, or transfer quantity validation failed.');
    return { valid: false, checks, errors, warnings };
  }

  const daysToExpiry = daysBetweenIso(dataset.referenceDate, batch.expiryDate);
  const transitDays = route?.transitDays ?? 1;
  const shelfLifeAfterArrival = daysToExpiry - transitDays;
  const expiryOk = daysToExpiry > 0 && shelfLifeAfterArrival >= med.minShelfLifeDaysOnTransfer;
  checks.push({
    rule: 'Expiry & Shelf-Life Guardrail',
    passed: expiryOk,
    message:
      daysToExpiry <= 0
        ? `REJECTED: Batch ${batch.batchNumber} is expired (${daysToExpiry}d).`
        : expiryOk
        ? `Batch expires in ${daysToExpiry}d (${shelfLifeAfterArrival}d remaining after ${transitDays}d transit >= ${med.minShelfLifeDaysOnTransfer}d minimum).`
        : `REJECTED: Remaining shelf life after transit (${shelfLifeAfterArrival}d) is below minimum required (${med.minShelfLifeDaysOnTransfer}d).`,
  });
  if (!expiryOk) errors.push(`Batch ${batch.batchNumber} fails expiry/shelf-life guardrail.`);

  const otherProposedOnBatch = dataset.transferProposals
    .filter((tp) => tp.id !== proposal.id && tp.batchId === batch.id && tp.status === 'Proposed')
    .reduce((s, tp) => s + tp.quantity, 0);
  const extraBatchAlloc = extraPendingBatchAllocations?.get(batch.id) ?? 0;
  const availableOnBatch = Math.max(
    0,
    batch.quantity - batch.reservedQuantity - otherProposedOnBatch - extraBatchAlloc
  );
  const stockOk = proposal.quantity <= availableOnBatch;
  checks.push({
    rule: 'Batch Availability & Duplicate Allocation Prevention',
    passed: stockOk,
    message: stockOk
      ? `Requested ${proposal.quantity} <= ${availableOnBatch} unreserved units in batch ${batch.batchNumber}.`
      : `REJECTED: Requested ${proposal.quantity} exceeds ${availableOnBatch} unreserved units in batch ${batch.batchNumber}.`,
  });
  if (!stockOk) errors.push(`Insufficient unreserved stock in batch ${batch.batchNumber}.`);

  const donorForecast = forecastFacilityMedicine(dataset, source.id, med.id, {
    demandMultiplier: stressOptions?.demandMultiplier,
    seasonalWavePct: stressOptions?.seasonalWavePct,
  });
  const donorUsable = donorForecast?.currentUsableInventory ?? availableOnBatch;
  const donorSafety = donorForecast?.safetyStock ?? 30;
  const donorDaily = donorForecast?.expectedDailyDemand ?? 5;
  const donorKey = `${source.id}:${med.id}`;
  const otherProposedFromDonor = dataset.transferProposals
    .filter(
      (tp) =>
        tp.id !== proposal.id &&
        tp.sourceFacilityId === source.id &&
        tp.medicineId === med.id &&
        tp.status === 'Proposed'
    )
    .reduce((s, tp) => s + tp.quantity, 0);
  const extraDonorAlloc = extraPendingDonorAllocations?.get(donorKey) ?? 0;

  const donorHorizonDemand = Math.ceil(donorDaily * Math.min(10, med.leadTimeDays));
  const donorMinimumRetention = donorSafety + donorHorizonDemand;
  const donorAfter = donorUsable - otherProposedFromDonor - extraDonorAlloc - proposal.quantity;

  // Also guarantee donor will not experience a 14-day stockout after donating
  const donorMinProjected14d = donorForecast
    ? Math.min(...donorForecast.dailyProjections.slice(0, 14).map((p) => p.projectedInventory))
    : donorUsable;
  const donor14dHeadroomAfter =
    donorMinProjected14d - otherProposedFromDonor - extraDonorAlloc - proposal.quantity;
  const donorSafeOk =
    donorAfter >= donorMinimumRetention &&
    (donorForecast?.shortage14d ?? 0) === 0 &&
    donor14dHeadroomAfter >= 1;

  checks.push({
    rule: 'Donor Safety Stock & Demand Protection',
    passed: donorSafeOk,
    message: donorSafeOk
      ? `Donor retains ${donorAfter} units (>= ${donorMinimumRetention} required: ${donorSafety} safety stock + ${donorHorizonDemand} forecast demand; 14d headroom ${Math.floor(donor14dHeadroomAfter)}u).`
      : `REJECTED: Transfer leaves donor with ${donorAfter} units (min retention ${donorMinimumRetention}) or reduces 14d projected buffer below safe margin (${Math.floor(donor14dHeadroomAfter)}u).`,
  });
  if (!donorSafeOk) {
    errors.push(
      `Transfer would jeopardize donor facility safety stock (${donorAfter} < ${donorMinimumRetention} or 14d buffer depleted).`
    );
  }

  const coldChainNeeded = med.storageRequirement === 'ColdChain_2_8C';
  const storageOk = !coldChainNeeded || (dest.coldChainCapable && Boolean(route?.coldChainSupported));
  checks.push({
    rule: 'Storage & Cold-Chain Compatibility',
    passed: storageOk,
    message: storageOk
      ? coldChainNeeded
        ? `Cold-chain (2-8°C) verified for route and destination ${dest.name}.`
        : `${med.storageRequirement} storage verified at destination ${dest.name}.`
      : `REJECTED: ${med.name} requires 2-8°C Cold Chain, which is unsupported at ${dest.name} or along this route.`,
  });
  if (!storageOk) errors.push(`Cold-chain compatibility check failed for ${dest.name}.`);

  const recipientForecast = forecastFacilityMedicine(dataset, dest.id, med.id, {
    demandMultiplier: stressOptions?.demandMultiplier,
    seasonalWavePct: stressOptions?.seasonalWavePct,
  });
  const routeExists = Boolean(route);
  checks.push({
    rule: 'Transport Route & Delivery Feasibility',
    passed: routeExists,
    message:
      routeExists && route
        ? `Route verified: ${route.distanceKm} km, ${route.transitHours}h (${route.transitDays}d), est. ₹${route.costInr}.`
        : 'REJECTED: No active transport route between source and destination.',
  });
  if (!routeExists) errors.push('No transport route available.');

  if (route && recipientForecast?.stockoutInDays !== null && recipientForecast?.stockoutInDays !== undefined) {
    if (route.transitDays >= recipientForecast.stockoutInDays) {
      warnings.push(
        `Transit time (${route.transitDays}d) meets or exceeds predicted stockout window (${recipientForecast.stockoutInDays}d); brief interim gap may occur.`
      );
    }
  }

  return {
    valid: errors.length === 0,
    checks,
    errors,
    warnings,
  };
}

export function validateProcurementProposal(
  dataset: NetworkDataset,
  proposal: {
    facilityId: string;
    medicineId: string;
    recommendedQuantity: number;
    grossGapQuantity: number;
    coveredByRedistribution: number;
  }
): ValidationResult {
  const checks: ValidationCheck[] = [];
  const errors: string[] = [];
  const warnings: string[] = [];

  const fac = dataset.facilities.find((f) => f.id === proposal.facilityId);
  const med = dataset.medicines.find((m) => m.id === proposal.medicineId);
  const validEntities =
    Boolean(fac && med) &&
    Number.isInteger(proposal.recommendedQuantity) &&
    Number.isFinite(proposal.recommendedQuantity) &&
    proposal.recommendedQuantity > 0;

  checks.push({
    rule: 'Entity & Positive Order Quantity',
    passed: validEntities,
    message:
      validEntities && med && fac
        ? `Verified procurement target: ${proposal.recommendedQuantity} ${med.unit} of ${med.name} for ${fac.name}.`
        : 'Invalid facility, medicine, or non-positive order quantity.',
  });
  if (!validEntities || !fac || !med) {
    errors.push('Invalid procurement parameters.');
    return { valid: false, checks, errors, warnings };
  }

  const coldOk = med.storageRequirement !== 'ColdChain_2_8C' || fac.coldChainCapable;
  checks.push({
    rule: 'Facility Storage Compatibility',
    passed: coldOk,
    message: coldOk
      ? `Facility supports ${med.storageRequirement} storage.`
      : `REJECTED: Facility ${fac.name} lacks cold-chain storage for ${med.name}.`,
  });
  if (!coldOk) errors.push('Destination lacks required cold-chain storage.');

  const noRedundantPurchase = proposal.recommendedQuantity <= Math.max(proposal.grossGapQuantity * 1.6, 50);
  checks.push({
    rule: 'Anti-Overprocurement & Redistribution Priority',
    passed: noRedundantPurchase,
    message: noRedundantPurchase
      ? `Order accounts for ${proposal.coveredByRedistribution} redistributed units and avoids excess stock.`
      : 'REJECTED: Recommended purchase exceeds justified planning gap.',
  });
  if (!noRedundantPurchase) errors.push('Procurement quantity exceeds validated gap.');

  return { valid: errors.length === 0, checks, errors, warnings };
}

import type {
  ConsumptionSeries,
  Facility,
  InventoryBatch,
  Medicine,
  NetworkDataset,
  PurchaseOrder,
  Supplier,
  TransportRoute,
} from '../src/shared/types.ts';

// Deterministic Mulberry32 PRNG for reproducible synthetic healthcare dataset
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return function () {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function addDaysIso(baseIso: string, deltaDays: number): string {
  const dt = new Date(`${baseIso}T00:00:00Z`);
  dt.setUTCDate(dt.getUTCDate() + deltaDays);
  return dt.toISOString().slice(0, 10);
}

export function daysBetweenIso(fromIso: string, toIso: string): number {
  const a = new Date(`${fromIso}T00:00:00Z`).getTime();
  const b = new Date(`${toIso}T00:00:00Z`).getTime();
  return Math.round((b - a) / 86400000);
}

function haversineKm(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const R = 6371;
  const dLat = ((lat2 - lat1) * Math.PI) / 180;
  const dLng = ((lng2 - lng1) * Math.PI) / 180;
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos((lat1 * Math.PI) / 180) *
      Math.cos((lat2 * Math.PI) / 180) *
      Math.sin(dLng / 2) *
      Math.sin(dLng / 2);
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return Math.round(R * c * 1.28 * 10) / 10; // road tortuosity factor 1.28
}

export const CRISIS_SCENARIO_IDS = {
  recipientFacilityId: 'FAC-08', // Shamshabad Rural Clinic (Facility A)
  donorFacilityId: 'FAC-09', // Banjara Hills Central Pharmacy (Facility B)
  medicineId: 'MED-01', // Insulin Glargine 100 U/mL
  expiringBatchId: 'BAT-CRISIS-DONOR-EXP',
};

export function createSeedDataset(seed = 20261207): NetworkDataset {
  const rng = mulberry32(seed);
  const referenceDate = new Date().toISOString().slice(0, 10);

  const facilities: Facility[] = [
    {
      id: 'FAC-01',
      code: 'HYD-CHR',
      name: 'Charminar District General (Sim)',
      type: 'District Hospital',
      zone: 'Old City South',
      lat: 17.3616,
      lng: 78.4747,
      bedCapacity: 420,
      coldChainCapable: true,
      storageCapacityUnits: 45000,
      contactOfficer: 'Dr. Kavitha Reddy',
      isSimulated: true,
    },
    {
      id: 'FAC-02',
      code: 'HYD-SEC',
      name: 'Secunderabad Regional Medical (Sim)',
      type: 'Regional Medical Center',
      zone: 'North Metro',
      lat: 17.4399,
      lng: 78.4983,
      bedCapacity: 560,
      coldChainCapable: true,
      storageCapacityUnits: 62000,
      contactOfficer: 'Dr. Ramesh Naidu',
      isSimulated: true,
    },
    {
      id: 'FAC-03',
      code: 'HYD-GCH',
      name: 'Gachibowli Trauma & Specialty (Sim)',
      type: 'Regional Medical Center',
      zone: 'West Corridor',
      lat: 17.4401,
      lng: 78.3489,
      bedCapacity: 380,
      coldChainCapable: true,
      storageCapacityUnits: 48000,
      contactOfficer: 'Dr. Ananya Deshmukh',
      isSimulated: true,
    },
    {
      id: 'FAC-04',
      code: 'HYD-KKP',
      name: 'Kukatpally Community Health (Sim)',
      type: 'Community Health Center',
      zone: 'North-West',
      lat: 17.4948,
      lng: 78.3996,
      bedCapacity: 180,
      coldChainCapable: true,
      storageCapacityUnits: 22000,
      contactOfficer: 'Dr. Srinivas Rao',
      isSimulated: true,
    },
    {
      id: 'FAC-05',
      code: 'HYD-LBN',
      name: 'LB Nagar Maternal & Child (Sim)',
      type: 'District Hospital',
      zone: 'South-East',
      lat: 17.3457,
      lng: 78.5522,
      bedCapacity: 240,
      coldChainCapable: true,
      storageCapacityUnits: 28000,
      contactOfficer: 'Dr. Padma Lakshmi',
      isSimulated: true,
    },
    {
      id: 'FAC-06',
      code: 'HYD-BGP',
      name: 'Begumpet Civil Hospital (Sim)',
      type: 'District Hospital',
      zone: 'Central',
      lat: 17.4447,
      lng: 78.4664,
      bedCapacity: 310,
      coldChainCapable: true,
      storageCapacityUnits: 36000,
      contactOfficer: 'Dr. Farhan Siddiqui',
      isSimulated: true,
    },
    {
      id: 'FAC-07',
      code: 'HYD-UPL',
      name: 'Uppal Primary Care Hub (Sim)',
      type: 'Primary Care Hub',
      zone: 'East Corridor',
      lat: 17.4058,
      lng: 78.5591,
      bedCapacity: 110,
      coldChainCapable: true,
      storageCapacityUnits: 16000,
      contactOfficer: 'Dr. Meena Kumari',
      isSimulated: true,
    },
    {
      id: 'FAC-08',
      code: 'HYD-SHM',
      name: 'Shamshabad Rural Clinic (Sim)',
      type: 'Rural Clinic',
      zone: 'South Peri-Urban',
      lat: 17.2403,
      lng: 78.4294,
      bedCapacity: 65,
      coldChainCapable: true,
      storageCapacityUnits: 12000,
      contactOfficer: 'Dr. Vivek Chandra',
      isSimulated: true,
    },
    {
      id: 'FAC-09',
      code: 'HYD-BNJ',
      name: 'Banjara Hills Central Pharmacy (Sim)',
      type: 'Central Pharmacy',
      zone: 'Central West',
      lat: 17.4156,
      lng: 78.4347,
      bedCapacity: 0,
      coldChainCapable: true,
      storageCapacityUnits: 85000,
      contactOfficer: 'Priya Subramanian, RPh',
      isSimulated: true,
    },
    {
      id: 'FAC-10',
      code: 'HYD-MDC',
      name: 'Medchal Outpost Clinic (Sim)',
      type: 'Rural Clinic',
      zone: 'North Peri-Urban',
      lat: 17.6297,
      lng: 78.4814,
      bedCapacity: 55,
      coldChainCapable: false, // Intentionally ambient-only to test cold-chain safety constraints
      storageCapacityUnits: 9500,
      contactOfficer: 'Dr. Harish Varma',
      isSimulated: true,
    },
  ];

  const suppliers: Supplier[] = [
    {
      id: 'SUP-01',
      name: 'Deccan BioPharma Logistics (Sim)',
      city: 'Genome Valley, Hyderabad',
      reliabilityScore: 0.94,
      baseLeadTimeDays: 5,
      expeditedLeadTimeDays: 2,
    },
    {
      id: 'SUP-02',
      name: 'Telangana Essential Meds Depot (Sim)',
      city: 'Jeedimetla, Hyderabad',
      reliabilityScore: 0.89,
      baseLeadTimeDays: 7,
      expeditedLeadTimeDays: 3,
    },
    {
      id: 'SUP-03',
      name: 'South India ColdChain Distributors (Sim)',
      city: 'Shamirpet, Hyderabad',
      reliabilityScore: 0.92,
      baseLeadTimeDays: 8,
      expeditedLeadTimeDays: 4,
    },
    {
      id: 'SUP-04',
      name: 'Godavari Generics Supply Co. (Sim)',
      city: 'Pashamylaram, Sangareddy',
      reliabilityScore: 0.86,
      baseLeadTimeDays: 6,
      expeditedLeadTimeDays: 3,
    },
  ];

  const medicines: Medicine[] = [
    { id: 'MED-01', code: 'INS-GLG-100', name: 'Insulin Glargine', genericName: 'Insulin Glargine', strength: '100 U/mL', formulation: 'Prefilled Pen 3mL', category: 'Endocrinology', criticality: 'Critical', unit: 'pens', unitCostInr: 420, storageRequirement: 'ColdChain_2_8C', minShelfLifeDaysOnTransfer: 10, supplierId: 'SUP-03', leadTimeDays: 10 },
    { id: 'MED-02', code: 'EPI-1MG', name: 'Epinephrine', genericName: 'Adrenaline', strength: '1 mg/mL', formulation: 'IV/IM Ampoule 1mL', category: 'Emergency', criticality: 'Critical', unit: 'ampoules', unitCostInr: 48, storageRequirement: 'Ambient', minShelfLifeDaysOnTransfer: 14, supplierId: 'SUP-01', leadTimeDays: 5 },
    { id: 'MED-03', code: 'CEF-1G', name: 'Ceftriaxone Sodium', genericName: 'Ceftriaxone', strength: '1 g', formulation: 'IV Vial', category: 'Antibiotic', criticality: 'Critical', unit: 'vials', unitCostInr: 72, storageRequirement: 'Ambient', minShelfLifeDaysOnTransfer: 14, supplierId: 'SUP-02', leadTimeDays: 7 },
    { id: 'MED-04', code: 'OXY-10IU', name: 'Oxytocin', genericName: 'Oxytocin', strength: '10 IU/mL', formulation: 'IM/IV Ampoule', category: 'Maternal Care', criticality: 'Critical', unit: 'ampoules', unitCostInr: 36, storageRequirement: 'ColdChain_2_8C', minShelfLifeDaysOnTransfer: 12, supplierId: 'SUP-03', leadTimeDays: 8 },
    { id: 'MED-05', code: 'HEP-5K', name: 'Heparin Sodium', genericName: 'Unfractionated Heparin', strength: '5000 IU/mL', formulation: 'Vial 5mL', category: 'Cardiovascular', criticality: 'Critical', unit: 'vials', unitCostInr: 185, storageRequirement: 'Ambient', minShelfLifeDaysOnTransfer: 14, supplierId: 'SUP-01', leadTimeDays: 6 },
    { id: 'MED-06', code: 'MER-1G', name: 'Meropenem', genericName: 'Meropenem', strength: '1 g', formulation: 'IV Injection Vial', category: 'Antibiotic', criticality: 'Critical', unit: 'vials', unitCostInr: 510, storageRequirement: 'Ambient', minShelfLifeDaysOnTransfer: 15, supplierId: 'SUP-01', leadTimeDays: 6 },
    { id: 'MED-07', code: 'VAN-1G', name: 'Vancomycin HCl', genericName: 'Vancomycin', strength: '1 g', formulation: 'IV Powder Vial', category: 'Antibiotic', criticality: 'Critical', unit: 'vials', unitCostInr: 340, storageRequirement: 'Ambient', minShelfLifeDaysOnTransfer: 15, supplierId: 'SUP-02', leadTimeDays: 7 },
    { id: 'MED-08', code: 'MOR-10MG', name: 'Morphine Sulfate', genericName: 'Morphine', strength: '10 mg/mL', formulation: 'Injection Ampoule', category: 'Analgesic', criticality: 'Critical', unit: 'ampoules', unitCostInr: 95, storageRequirement: 'Controlled', minShelfLifeDaysOnTransfer: 20, supplierId: 'SUP-01', leadTimeDays: 8 },
    { id: 'MED-09', code: 'ARV-05', name: 'Anti-Rabies Vaccine', genericName: 'Purified Vero Cell Rabies Vaccine', strength: '2.5 IU', formulation: 'Lyophilized Vial', category: 'Vaccine', criticality: 'Critical', unit: 'doses', unitCostInr: 365, storageRequirement: 'ColdChain_2_8C', minShelfLifeDaysOnTransfer: 14, supplierId: 'SUP-03', leadTimeDays: 9 },
    { id: 'MED-10', code: 'MGS-50', name: 'Magnesium Sulfate', genericName: 'Magnesium Sulfate', strength: '50% w/v', formulation: 'Ampoule 2mL', category: 'Maternal Care', criticality: 'Critical', unit: 'ampoules', unitCostInr: 28, storageRequirement: 'Ambient', minShelfLifeDaysOnTransfer: 14, supplierId: 'SUP-02', leadTimeDays: 5 },
    { id: 'MED-11', code: 'SAL-100', name: 'Salbutamol Inhaler', genericName: 'Albuterol', strength: '100 mcg/puff', formulation: 'MDI 200 Doses', category: 'Respiratory', criticality: 'High', unit: 'inhalers', unitCostInr: 145, storageRequirement: 'Ambient', minShelfLifeDaysOnTransfer: 20, supplierId: 'SUP-04', leadTimeDays: 6 },
    { id: 'MED-12', code: 'AMX-500', name: 'Amoxicillin', genericName: 'Amoxicillin Trihydrate', strength: '500 mg', formulation: 'Capsule Strip (10s)', category: 'Antibiotic', criticality: 'High', unit: 'strips', unitCostInr: 58, storageRequirement: 'Ambient', minShelfLifeDaysOnTransfer: 20, supplierId: 'SUP-04', leadTimeDays: 5 },
    { id: 'MED-13', code: 'AZI-500', name: 'Azithromycin', genericName: 'Azithromycin', strength: '500 mg', formulation: 'Tablet Strip (5s)', category: 'Antibiotic', criticality: 'High', unit: 'strips', unitCostInr: 84, storageRequirement: 'Ambient', minShelfLifeDaysOnTransfer: 20, supplierId: 'SUP-04', leadTimeDays: 6 },
    { id: 'MED-14', code: 'TXA-500', name: 'Tranexamic Acid', genericName: 'Tranexamic Acid', strength: '500 mg/5mL', formulation: 'IV Ampoule', category: 'Emergency', criticality: 'High', unit: 'ampoules', unitCostInr: 64, storageRequirement: 'Ambient', minShelfLifeDaysOnTransfer: 14, supplierId: 'SUP-01', leadTimeDays: 5 },
    { id: 'MED-15', code: 'HYD-100', name: 'Hydrocortisone', genericName: 'Hydrocortisone Sodium Succinate', strength: '100 mg', formulation: 'IV Vial', category: 'Emergency', criticality: 'High', unit: 'vials', unitCostInr: 52, storageRequirement: 'Ambient', minShelfLifeDaysOnTransfer: 14, supplierId: 'SUP-02', leadTimeDays: 6 },
    { id: 'MED-16', code: 'DEX-4MG', name: 'Dexamethasone', genericName: 'Dexamethasone Phosphate', strength: '4 mg/mL', formulation: 'Injection Vial', category: 'Corticosteroid', criticality: 'High', unit: 'vials', unitCostInr: 26, storageRequirement: 'Ambient', minShelfLifeDaysOnTransfer: 14, supplierId: 'SUP-02', leadTimeDays: 5 },
    { id: 'MED-17', code: 'RL-500', name: "Ringer's Lactate", genericName: 'Compound Sodium Lactate', strength: '500 mL', formulation: 'IV Infusion Bottle', category: 'IV Fluid', criticality: 'High', unit: 'bottles', unitCostInr: 44, storageRequirement: 'Ambient', minShelfLifeDaysOnTransfer: 15, supplierId: 'SUP-02', leadTimeDays: 4 },
    { id: 'MED-18', code: 'FUR-40', name: 'Furosemide', genericName: 'Furosemide', strength: '20 mg/2mL', formulation: 'IV Ampoule', category: 'Cardiovascular', criticality: 'High', unit: 'ampoules', unitCostInr: 18, storageRequirement: 'Ambient', minShelfLifeDaysOnTransfer: 15, supplierId: 'SUP-04', leadTimeDays: 5 },
    { id: 'MED-19', code: 'TT-VAC', name: 'Tetanus Toxoid Vaccine', genericName: 'Tetanus Toxoid Adsorbed', strength: '0.5 mL', formulation: 'Ampoule', category: 'Vaccine', criticality: 'High', unit: 'doses', unitCostInr: 34, storageRequirement: 'ColdChain_2_8C', minShelfLifeDaysOnTransfer: 15, supplierId: 'SUP-03', leadTimeDays: 8 },
    { id: 'MED-20', code: 'CLP-75', name: 'Clopidogrel', genericName: 'Clopidogrel Bisulfate', strength: '75 mg', formulation: 'Tablet Strip (10s)', category: 'Cardiovascular', criticality: 'High', unit: 'strips', unitCostInr: 76, storageRequirement: 'Ambient', minShelfLifeDaysOnTransfer: 21, supplierId: 'SUP-04', leadTimeDays: 6 },
    { id: 'MED-21', code: 'DIA-5MG', name: 'Diazepam', genericName: 'Diazepam', strength: '10 mg/2mL', formulation: 'Injection Ampoule', category: 'Neurology', criticality: 'High', unit: 'ampoules', unitCostInr: 32, storageRequirement: 'Controlled', minShelfLifeDaysOnTransfer: 20, supplierId: 'SUP-01', leadTimeDays: 7 },
    { id: 'MED-22', code: 'PCM-500', name: 'Paracetamol', genericName: 'Acetaminophen', strength: '500 mg', formulation: 'Tablet Strip (15s)', category: 'Analgesic', criticality: 'Standard', unit: 'strips', unitCostInr: 22, storageRequirement: 'Ambient', minShelfLifeDaysOnTransfer: 20, supplierId: 'SUP-04', leadTimeDays: 4 },
    { id: 'MED-23', code: 'MET-500', name: 'Metformin HCl', genericName: 'Metformin', strength: '500 mg', formulation: 'Tablet Strip (10s)', category: 'Endocrinology', criticality: 'Standard', unit: 'strips', unitCostInr: 29, storageRequirement: 'Ambient', minShelfLifeDaysOnTransfer: 21, supplierId: 'SUP-04', leadTimeDays: 5 },
    { id: 'MED-24', code: 'ORS-20', name: 'Oral Rehydration Salts', genericName: 'WHO Low-Osmolarity ORS', strength: '20.5 g', formulation: 'Sachet', category: 'Pediatric', criticality: 'Standard', unit: 'sachets', unitCostInr: 14, storageRequirement: 'Ambient', minShelfLifeDaysOnTransfer: 20, supplierId: 'SUP-02', leadTimeDays: 4 },
    { id: 'MED-25', code: 'OND-4MG', name: 'Ondansetron', genericName: 'Ondansetron HCl', strength: '4 mg/2mL', formulation: 'IV Ampoule', category: 'Gastroenterology', criticality: 'Standard', unit: 'ampoules', unitCostInr: 25, storageRequirement: 'Ambient', minShelfLifeDaysOnTransfer: 15, supplierId: 'SUP-04', leadTimeDays: 5 },
    { id: 'MED-26', code: 'ATV-20', name: 'Atorvastatin', genericName: 'Atorvastatin Calcium', strength: '20 mg', formulation: 'Tablet Strip (10s)', category: 'Cardiovascular', criticality: 'Standard', unit: 'strips', unitCostInr: 68, storageRequirement: 'Ambient', minShelfLifeDaysOnTransfer: 21, supplierId: 'SUP-04', leadTimeDays: 6 },
    { id: 'MED-27', code: 'AML-5MG', name: 'Amlodipine', genericName: 'Amlodipine Besylate', strength: '5 mg', formulation: 'Tablet Strip (10s)', category: 'Cardiovascular', criticality: 'Standard', unit: 'strips', unitCostInr: 24, storageRequirement: 'Ambient', minShelfLifeDaysOnTransfer: 21, supplierId: 'SUP-04', leadTimeDays: 5 },
    { id: 'MED-28', code: 'OMP-20', name: 'Omeprazole', genericName: 'Omeprazole', strength: '20 mg', formulation: 'Capsule Strip (10s)', category: 'Gastroenterology', criticality: 'Standard', unit: 'strips', unitCostInr: 35, storageRequirement: 'Ambient', minShelfLifeDaysOnTransfer: 21, supplierId: 'SUP-04', leadTimeDays: 5 },
    { id: 'MED-29', code: 'IFA-100', name: 'Iron + Folic Acid', genericName: 'Ferrous Sulfate + Folic Acid', strength: '100 mg + 0.5 mg', formulation: 'Tablet Strip (10s)', category: 'Maternal Care', criticality: 'Standard', unit: 'strips', unitCostInr: 19, storageRequirement: 'Ambient', minShelfLifeDaysOnTransfer: 25, supplierId: 'SUP-02', leadTimeDays: 5 },
    { id: 'MED-30', code: 'ZNC-20', name: 'Zinc Sulfate', genericName: 'Zinc Sulfate Dispersible', strength: '20 mg', formulation: 'Tablet Strip (10s)', category: 'Pediatric', criticality: 'Standard', unit: 'strips', unitCostInr: 21, storageRequirement: 'Ambient', minShelfLifeDaysOnTransfer: 25, supplierId: 'SUP-02', leadTimeDays: 5 },
  ];

  // Build full pairwise transport route matrix
  const routes: TransportRoute[] = [];
  for (const a of facilities) {
    for (const b of facilities) {
      if (a.id === b.id) continue;
      const distanceKm = haversineKm(a.lat, a.lng, b.lat, b.lng);
      let transitHours = Math.max(2, Math.round((distanceKm / 26 + 1.5) * 10) / 10);
      let transitDays = transitHours <= 12 ? 1 : Math.ceil(transitHours / 24);
      // Match Crisis Prevention spec: Facility B (FAC-09) -> Facility A (FAC-08) takes exactly 1 day
      if (a.id === 'FAC-09' && b.id === 'FAC-08') {
        transitHours = 18;
        transitDays = 1;
      }
      const coldChainSupported = a.coldChainCapable && b.coldChainCapable;
      const baseCost = 320 + Math.round(distanceKm * (coldChainSupported ? 34 : 22));
      routes.push({
        fromFacilityId: a.id,
        toFacilityId: b.id,
        distanceKm,
        transitHours,
        transitDays,
        costInr: baseCost,
        coldChainSupported,
      });
    }
  }

  // Generate 90 days historical consumption & multi-batch inventory
  const consumption: ConsumptionSeries[] = [];
  const batches: InventoryBatch[] = [];
  const purchaseOrders: PurchaseOrder[] = [];

  // Curated realistic demonstration scenarios keyed by `${facilityId}:${medicineId}`
  type ScenarioSpec = {
    avgDaily: number;
    trendSlope: number;
    safetyStock: number;
    batches: Array<{ id?: string; qty: number; expiresInDays: number; mfgAgoDays?: number }>;
    po?: { qty: number; arrivalInDays: number; delayDays?: number; status?: PurchaseOrder['status'] };
  };

  const curatedScenarios: Record<string, ScenarioSpec> = {
    // === EXACT GUIDED CRISIS PREVENTION SCENARIO (Section 15) ===
    // Facility A (FAC-08 Shamshabad): 20 units, 5/day, PO 60 arriving in 10 days -> runs out in 4 days
    'FAC-08:MED-01': {
      avgDaily: 5,
      trendSlope: 0,
      safetyStock: 15,
      batches: [{ id: 'BAT-CRISIS-RECIP-01', qty: 20, expiresInDays: 75, mfgAgoDays: 120 }],
      po: { qty: 60, arrivalInDays: 10, delayDays: 0, status: 'Confirmed' },
    },
    // Facility B (FAC-09 Banjara Hills Central Pharmacy): 150 units total, 5/day, min safety stock 30, 50-unit batch expiring in 15 days
    'FAC-09:MED-01': {
      avgDaily: 5,
      trendSlope: 0,
      safetyStock: 30,
      batches: [
        { id: CRISIS_SCENARIO_IDS.expiringBatchId, qty: 50, expiresInDays: 15, mfgAgoDays: 180 },
        { id: 'BAT-CRISIS-DONOR-STD', qty: 100, expiresInDays: 120, mfgAgoDays: 60 },
      ],
    },

    // === SCENARIO 2: Ceftriaxone 1g IV shortage at Kukatpally due to delayed PO; Secunderabad has expiring surplus ===
    'FAC-04:MED-03': {
      avgDaily: 18,
      trendSlope: 0.14,
      safetyStock: 55,
      batches: [{ qty: 62, expiresInDays: 65 }],
      po: { qty: 240, arrivalInDays: 12, delayDays: 5, status: 'Delayed' },
    },
    'FAC-02:MED-03': {
      avgDaily: 14,
      trendSlope: -0.02,
      safetyStock: 60,
      batches: [
        { qty: 190, expiresInDays: 22 },
        { qty: 320, expiresInDays: 140 },
      ],
    },

    // === SCENARIO 3: Oxytocin 10 IU maternal care demand spike at LB Nagar; Charminar has surplus expiring in 24 days ===
    'FAC-05:MED-04': {
      avgDaily: 14,
      trendSlope: 0.18,
      safetyStock: 42,
      batches: [{ qty: 48, expiresInDays: 50 }],
    },
    'FAC-01:MED-04': {
      avgDaily: 8,
      trendSlope: 0,
      safetyStock: 35,
      batches: [
        { qty: 140, expiresInDays: 24 },
        { qty: 220, expiresInDays: 130 },
      ],
    },

    // === SCENARIO 4: Epinephrine 1mg/mL critical emergency low stock at Uppal; Gachibowli has healthy surplus ===
    'FAC-07:MED-02': {
      avgDaily: 9,
      trendSlope: 0.08,
      safetyStock: 30,
      batches: [{ qty: 34, expiresInDays: 80 }],
    },
    'FAC-03:MED-02': {
      avgDaily: 7,
      trendSlope: 0,
      safetyStock: 30,
      batches: [
        { qty: 95, expiresInDays: 26 },
        { qty: 260, expiresInDays: 190 },
      ],
    },

    // === SCENARIO 5: Anti-Rabies Vaccine near-expiry wastage risk at Begumpet + deficit at Charminar ===
    'FAC-01:MED-09': {
      avgDaily: 6,
      trendSlope: 0.06,
      safetyStock: 22,
      batches: [{ qty: 26, expiresInDays: 45 }],
    },
    'FAC-06:MED-09': {
      avgDaily: 3,
      trendSlope: 0,
      safetyStock: 18,
      batches: [
        { qty: 85, expiresInDays: 20 },
        { qty: 110, expiresInDays: 115 },
      ],
    },

    // === SCENARIO 6: Meropenem 1g IV shortage at Charminar requiring procurement after partial redistribution ===
    'FAC-01:MED-06': {
      avgDaily: 11,
      trendSlope: 0.1,
      safetyStock: 38,
      batches: [{ qty: 38, expiresInDays: 90 }],
    },
    'FAC-09:MED-06': {
      avgDaily: 3,
      trendSlope: 0,
      safetyStock: 25,
      batches: [{ qty: 95, expiresInDays: 70 }],
    },

    // === SCENARIO 7: Approaching 7-day expiry alert (Amoxicillin at Gachibowli & Salbutamol at Secunderabad) ===
    'FAC-03:MED-12': {
      avgDaily: 8,
      trendSlope: 0,
      safetyStock: 30,
      batches: [
        { qty: 95, expiresInDays: 6 }, // Only ~48 consumed in 6 days -> wastage risk!
        { qty: 210, expiresInDays: 150 },
      ],
    },
    'FAC-02:MED-11': {
      avgDaily: 5,
      trendSlope: 0,
      safetyStock: 25,
      batches: [
        { qty: 120, expiresInDays: 13 }, // Expiring in 13d -> high wastage if not redistributed
        { qty: 140, expiresInDays: 165 },
      ],
    },
    'FAC-10:MED-11': {
      avgDaily: 6,
      trendSlope: 0.05,
      safetyStock: 20,
      batches: [{ qty: 22, expiresInDays: 95 }],
    },

    // === SCENARIO 8: Medchal Outpost Clinic (NO Cold Chain) low on Heparin (Ambient - transferable) & Ringer's Lactate ===
    'FAC-10:MED-05': {
      avgDaily: 4,
      trendSlope: 0.04,
      safetyStock: 16,
      batches: [{ qty: 18, expiresInDays: 88 }],
    },
    'FAC-09:MED-05': {
      avgDaily: 2,
      trendSlope: 0,
      safetyStock: 20,
      batches: [
        { qty: 80, expiresInDays: 28 },
        { qty: 140, expiresInDays: 170 },
      ],
    },
    // Expired batch (1 small batch) to verify Safety Validation Agent ALWAYS rejects expired stock
    'FAC-06:MED-15': {
      avgDaily: 6,
      trendSlope: 0,
      safetyStock: 25,
      batches: [
        { qty: 18, expiresInDays: -4 }, // Already expired
        { qty: 140, expiresInDays: 110 },
      ],
    },
  };

  let batchCounter = 1;
  let poCounter = 1;

  for (const fac of facilities) {
    const scaleFactor =
      fac.type === 'Central Pharmacy'
        ? 0.55
        : Math.max(0.28, Math.min(1.6, fac.bedCapacity / 280));

    for (const med of medicines) {
      // Skip stocking ColdChain items at FAC-10 (Medchal has no cold chain) except ambient/controlled
      if (!fac.coldChainCapable && med.storageRequirement === 'ColdChain_2_8C') {
        continue;
      }

      const key = `${fac.id}:${med.id}`;
      const curated = curatedScenarios[key];

      const baseDaily = curated
        ? curated.avgDaily
        : Math.max(
            2,
            Math.round(
              (med.criticality === 'Standard' ? 14 : med.criticality === 'High' ? 9 : 6) *
                scaleFactor *
                (0.7 + rng() * 0.65)
            )
          );

      const trendSlope = curated ? curated.trendSlope : (rng() - 0.48) * 0.04;
      const dailyValues: number[] = [];

      for (let d = 0; d < 90; d++) {
        // For the exact crisis scenario pair, keep consumption tightly centered at 5 units/day so forecasting engines cleanly compute ~5.0/day
        if (key === 'FAC-08:MED-01' || key === 'FAC-09:MED-01') {
          const exactPattern = [5, 5, 5, 5, 5, 5, 5];
          dailyValues.push(exactPattern[d % 7]);
        } else {
          const weekdayWave = 1 + 0.12 * Math.sin(((d % 7) / 7) * Math.PI * 2);
          const trend = Math.max(0.4, 1 + trendSlope * ((d - 45) / 10));
          const noise = 0.86 + rng() * 0.28;
          dailyValues.push(Math.max(1, Math.round(baseDaily * weekdayWave * trend * noise)));
        }
      }

      const minSafetyStock = curated
        ? curated.safetyStock
        : Math.max(12, Math.round(baseDaily * (med.criticality === 'Critical' ? 5 : 3.5)));

      consumption.push({
        facilityId: fac.id,
        medicineId: med.id,
        dailyValues,
        minSafetyStock,
      });

      if (curated) {
        for (const bSpec of curated.batches) {
          const bId = bSpec.id ?? `BAT-${String(batchCounter++).padStart(4, '0')}`;
          batches.push({
            id: bId,
            facilityId: fac.id,
            medicineId: med.id,
            batchNumber: `${med.code.slice(0, 3)}-${fac.code.slice(4)}-${String(batchCounter).padStart(3, '0')}`,
            quantity: bSpec.qty,
            reservedQuantity: 0,
            manufacturingDate: addDaysIso(referenceDate, -(bSpec.mfgAgoDays ?? 140)),
            expiryDate: addDaysIso(referenceDate, bSpec.expiresInDays),
            unitCostInr: med.unitCostInr,
          });
        }
        if (curated.po) {
          const expectedArrivalDate = addDaysIso(referenceDate, curated.po.arrivalInDays);
          const delayDays = curated.po.delayDays ?? 0;
          purchaseOrders.push({
            id: `PO-${String(poCounter++).padStart(4, '0')}`,
            facilityId: fac.id,
            medicineId: med.id,
            supplierId: med.supplierId,
            quantity: curated.po.qty,
            orderDate: addDaysIso(referenceDate, -Math.max(2, med.leadTimeDays - curated.po.arrivalInDays + delayDays)),
            expectedArrivalDate,
            originalArrivalDate: addDaysIso(expectedArrivalDate, -delayDays),
            delayDays,
            status: curated.po.status ?? 'Confirmed',
            unitCostInr: med.unitCostInr,
            totalCostInr: curated.po.qty * med.unitCostInr,
            urgency: curated.po.status === 'Delayed' ? 'Critical' : 'High',
            createdBy: 'District Procurement Desk',
            reasoning:
              key === 'FAC-08:MED-01'
                ? 'Scheduled cold-chain replenishment arriving in 10 days'
                : 'Scheduled replenishment order',
          });
        }
      } else {
        // Generate 2 realistic batches per facility-medicine pair
        const coverageDays =
          fac.type === 'Central Pharmacy'
            ? 38 + Math.round(rng() * 35)
            : 18 + Math.round(rng() * 28);
        const totalQty = Math.max(minSafetyStock + 10, Math.round(baseDaily * coverageDays));
        const splitRatio = 0.35 + rng() * 0.25;
        const q1 = Math.round(totalQty * splitRatio);
        const q2 = Math.max(5, totalQty - q1);

        // Occasionally create 25-55 day approaching-expiry batches at well-stocked facilities
        const nearExpiryRoll = rng();
        const exp1 =
          nearExpiryRoll < 0.09
            ? 25 + Math.round(rng() * 28)
            : nearExpiryRoll < 0.22
            ? 45 + Math.round(rng() * 30)
            : 95 + Math.round(rng() * 140);
        const exp2 = exp1 + 90 + Math.round(rng() * 160);

        batches.push({
          id: `BAT-${String(batchCounter++).padStart(4, '0')}`,
          facilityId: fac.id,
          medicineId: med.id,
          batchNumber: `${med.code.slice(0, 3)}-${fac.code.slice(4)}-${String(batchCounter).padStart(3, '0')}`,
          quantity: q1,
          reservedQuantity: 0,
          manufacturingDate: addDaysIso(referenceDate, -120 - Math.round(rng() * 90)),
          expiryDate: addDaysIso(referenceDate, exp1),
          unitCostInr: med.unitCostInr,
        });
        batches.push({
          id: `BAT-${String(batchCounter++).padStart(4, '0')}`,
          facilityId: fac.id,
          medicineId: med.id,
          batchNumber: `${med.code.slice(0, 3)}-${fac.code.slice(4)}-${String(batchCounter).padStart(3, '0')}`,
          quantity: q2,
          reservedQuantity: 0,
          manufacturingDate: addDaysIso(referenceDate, -45 - Math.round(rng() * 60)),
          expiryDate: addDaysIso(referenceDate, exp2),
          unitCostInr: med.unitCostInr,
        });

        // Add occasional healthy pending POs
        if (rng() < 0.08) {
          const poQty = Math.round(baseDaily * 20);
          const arrDays = 3 + Math.round(rng() * 8);
          const arrIso = addDaysIso(referenceDate, arrDays);
          purchaseOrders.push({
            id: `PO-${String(poCounter++).padStart(4, '0')}`,
            facilityId: fac.id,
            medicineId: med.id,
            supplierId: med.supplierId,
            quantity: poQty,
            orderDate: addDaysIso(referenceDate, -3),
            expectedArrivalDate: arrIso,
            originalArrivalDate: arrIso,
            delayDays: 0,
            status: 'Confirmed',
            unitCostInr: med.unitCostInr,
            totalCostInr: poQty * med.unitCostInr,
            urgency: 'Low',
            createdBy: 'Automated Replenishment Cycle',
          });
        }
      }
    }
  }

  return {
    referenceDate,
    facilities,
    suppliers,
    medicines,
    batches,
    consumption,
    purchaseOrders,
    routes,
    transferProposals: [],
    procurementProposals: [],
    riskThresholds: {
      criticalStockoutDays: 5,
      highStockoutDays: 14,
      mediumStockoutDays: 30,
      criticalMedMultiplier: 1.4,
    },
    workflowRuns: [],
    auditLog: [
      {
        id: 'AUD-INIT',
        timestamp: new Date().toISOString(),
        actor: 'System Seed Generator',
        action: 'DATASET_INITIALIZED',
        entityType: 'dataset',
        entityId: `SEED-${seed}`,
        details: `Initialized simulated Hyderabad District Network (${facilities.length} facilities, ${medicines.length} essential medicines, ${batches.length} batches, 90-day consumption history).`,
      },
    ],
  };
}

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  OperatorAuthService,
  hashPasswordScrypt,
  verifyPasswordScrypt,
} from '../server/security/auth.ts';
import { MediFlowStore, sanitizeText } from '../server/store.ts';
import { CRISIS_SCENARIO_IDS } from '../server/seedData.ts';

describe('OperatorAuthService (Scrypt, Setup-Secret Protection & RBAC)', () => {
  const originalSetupSecret = process.env.ADMIN_SETUP_SECRET;
  const originalAdminPasscode = process.env.ADMIN_PASSCODE;

  beforeEach(() => {
    delete process.env.ADMIN_SETUP_SECRET;
    delete process.env.ADMIN_PASSCODE;
  });

  afterEach(() => {
    if (originalSetupSecret !== undefined) process.env.ADMIN_SETUP_SECRET = originalSetupSecret;
    else delete process.env.ADMIN_SETUP_SECRET;
    if (originalAdminPasscode !== undefined) process.env.ADMIN_PASSCODE = originalAdminPasscode;
    else delete process.env.ADMIN_PASSCODE;
  });

  it('hashes passwords with unique per-user scrypt salts and verifies in constant time', () => {
    const h1 = hashPasswordScrypt('StrongPass!2026');
    const h2 = hashPasswordScrypt('StrongPass!2026');
    expect(h1.salt).not.toBe(h2.salt);
    expect(h1.hash).not.toBe(h2.hash);
    expect(verifyPasswordScrypt('StrongPass!2026', h1.salt, h1.hash)).toBe(true);
    expect(verifyPasswordScrypt('WrongPass!2026', h1.salt, h1.hash)).toBe(false);
  });

  it('blocks public admin bootstrap when ADMIN_SETUP_SECRET is unset or incorrect, and locks after first admin', () => {
    const svc = new OperatorAuthService({ persistToDisk: false });

    // 1. Missing server secret -> 503 locked
    const noSecret = svc.bootstrapAdmin({
      username: 'rootadmin',
      password: 'Password123!',
      displayName: 'Unauthorized Claim',
      setupSecret: 'some-random-secret-1234',
    });
    expect(noSecret.ok).toBe(false);
    if (!noSecret.ok) expect(noSecret.status).toBe(503);

    // 2. Wrong secret -> 403 forbidden
    process.env.ADMIN_SETUP_SECRET = 'verified-server-bootstrap-key-2026';
    const wrongSecret = svc.bootstrapAdmin({
      username: 'rootadmin',
      password: 'Password123!',
      displayName: 'Attacker',
      setupSecret: 'wrong-server-bootstrap-key-9999',
    });
    expect(wrongSecret.ok).toBe(false);
    if (!wrongSecret.ok) expect(wrongSecret.status).toBe(403);

    // 3. Valid secret -> succeeds and creates admin
    const valid = svc.bootstrapAdmin({
      username: 'chiefadmin',
      password: 'Password123!',
      displayName: 'Dr. Meera Nair',
      setupSecret: 'verified-server-bootstrap-key-2026',
    });
    expect(valid.ok).toBe(true);

    // 4. Second bootstrap attempt -> 409 conflict (permanently locked)
    const second = svc.bootstrapAdmin({
      username: 'secondadmin',
      password: 'Password123!',
      displayName: 'Second Claim',
      setupSecret: 'verified-server-bootstrap-key-2026',
    });
    expect(second.ok).toBe(false);
    if (!second.ok) expect(second.status).toBe(409);
  });

  it('issues HMAC-signed tokens with server-assigned roles and supports tampering rejection + revocation', () => {
    const svc = new OperatorAuthService({ persistToDisk: false });
    const created = svc.createUserInternal({
      username: 'analyst1',
      password: 'AnalystPassword!1',
      displayName: 'Priya Sharma',
      role: 'analyst',
    });
    expect(created.ok).toBe(true);

    const login = svc.authenticate('analyst1', 'AnalystPassword!1');
    expect(login.ok).toBe(true);
    if (!login.ok) return;
    expect(login.session.role).toBe('analyst');

    // Valid token verifies
    expect(svc.verifyToken(login.token)?.username).toBe('analyst1');

    // Tampering with payload invalidates HMAC signature
    const [, sig] = login.token.split('.');
    const forgedPayload = Buffer.from(
      JSON.stringify({ ...login.session, role: 'admin' }),
      'utf8'
    ).toString('base64url');
    expect(svc.verifyToken(`${forgedPayload}.${sig}`)).toBeNull();

    // Revocation invalidates token immediately
    expect(svc.revokeToken(login.token)).toBe(true);
    expect(svc.verifyToken(login.token)).toBeNull();
  });

  it('supports server-side ADMIN_PASSCODE override for username "admin"', () => {
    process.env.ADMIN_PASSCODE = 'ServerEnvPass!99';
    const svc = new OperatorAuthService({ persistToDisk: false });
    expect(svc.authenticate('admin', 'wrongpass123').ok).toBe(false);
    const okAuth = svc.authenticate('admin', 'ServerEnvPass!99');
    expect(okAuth.ok).toBe(true);
    if (okAuth.ok) expect(okAuth.session.role).toBe('admin');
  });
});

describe('MediFlowStore Transactional Safety, Idempotency & Non-Dropping Auto-Analysis Queue', () => {
  it('enforces stock reservation, duplicate approval blocking, dispatch/completion integrity, and duplicate completion idempotency', () => {
    const localStore = new MediFlowStore({ persistEnabled: false });
    const ds = localStore.getDataset();
    const crisisProposal = ds.transferProposals.find(
      (tp) =>
        tp.destinationFacilityId === CRISIS_SCENARIO_IDS.recipientFacilityId &&
        tp.medicineId === CRISIS_SCENARIO_IDS.medicineId
    )!;
    expect(crisisProposal).toBeDefined();

    const donorBatchBefore = ds.batches.find((b) => b.id === crisisProposal.batchId)!;
    const donorInitialQty = donorBatchBefore.quantity;
    const recipInitialTotal = ds.batches
      .filter((b) => b.facilityId === crisisProposal.destinationFacilityId && b.medicineId === crisisProposal.medicineId)
      .reduce((s, b) => s + b.quantity, 0);

    // 1. Approve -> reserves stock on donor batch
    const approve1 = localStore.approveTransferProposal(crisisProposal.id, 'Dr. Meera Nair');
    expect(approve1.ok).toBe(true);
    expect(donorBatchBefore.reservedQuantity).toBe(crisisProposal.quantity);

    // 2. Duplicate approval -> MUST fail
    const approve2 = localStore.approveTransferProposal(crisisProposal.id, 'Dr. Meera Nair');
    expect(approve2.ok).toBe(false);

    // 3. Dispatch -> transitions to InTransit
    const disp = localStore.dispatchTransferProposal(crisisProposal.id, 'Dr. Meera Nair');
    expect(disp.ok).toBe(true);

    // 4. Complete -> deducts donor, clears reservation, credits recipient
    const comp1 = localStore.completeTransferProposal(crisisProposal.id, 'Dr. Meera Nair');
    expect(comp1.ok).toBe(true);
    expect(donorBatchBefore.quantity).toBe(donorInitialQty - crisisProposal.quantity);
    expect(donorBatchBefore.reservedQuantity).toBe(0);
    const recipAfterTotal = ds.batches
      .filter((b) => b.facilityId === crisisProposal.destinationFacilityId && b.medicineId === crisisProposal.medicineId)
      .reduce((s, b) => s + b.quantity, 0);
    expect(recipAfterTotal).toBe(recipInitialTotal + crisisProposal.quantity);

    // 5. Duplicate completion -> MUST fail (idempotent, no double-credit)
    const comp2 = localStore.completeTransferProposal(crisisProposal.id, 'Dr. Meera Nair');
    expect(comp2.ok).toBe(false);
    const recipAfterDup = ds.batches
      .filter((b) => b.facilityId === crisisProposal.destinationFacilityId && b.medicineId === crisisProposal.medicineId)
      .reduce((s, b) => s + b.quantity, 0);
    expect(recipAfterDup).toBe(recipAfterTotal);
  });

  it('revalidates modified transfer quantities and releases reservations on cancellation', () => {
    const localStore = new MediFlowStore({ persistEnabled: false });
    const ds = localStore.getDataset();
    const proposal = ds.transferProposals.find((tp) => tp.status === 'Proposed')!;

    // Unsafe increase above batch quantity rejected
    const badMod = localStore.modifyTransferProposal(proposal.id, 99999, 'Approver');
    expect(badMod.ok).toBe(false);

    // Safe reduction accepted
    const reducedQty = Math.max(1, Math.floor(proposal.quantity / 2));
    const goodMod = localStore.modifyTransferProposal(proposal.id, reducedQty, 'Approver');
    expect(goodMod.ok).toBe(true);

    // Approve then cancel -> reserved stock released
    expect(localStore.approveTransferProposal(proposal.id, 'Approver').ok).toBe(true);
    const batch = ds.batches.find((b) => b.id === proposal.batchId)!;
    expect(batch.reservedQuantity).toBe(reducedQty);

    const cancel = localStore.rejectOrCancelTransfer(proposal.id, 'Cancelled', 'Approver', 'Manual override');
    expect(cancel.ok).toBe(true);
    expect(batch.reservedQuantity).toBe(0);
  });

  it('handles supplier delays, CSV injection sanitization, and non-dropping deferred auto-analysis queue', async () => {
    const localStore = new MediFlowStore({ persistEnabled: false });
    const ds = localStore.getDataset();

    // Formula-injection sanitization
    expect(sanitizeText('=CMD|"/C calc"!A0')).toBe('CMD|"/C calc"!A0');
    expect(sanitizeText('<script>alert(1)</script>')).toBe('scriptalert(1)/script');

    // Supplier delay updates status & expectedArrivalDate
    const po = ds.purchaseOrders[0]!;
    const origDate = po.expectedArrivalDate;
    const delayed = localStore.delayPurchaseOrder(po.id, 5, 'Approver');
    expect(delayed.ok).toBe(true);
    expect(po.status).toBe('Delayed');
    expect(po.expectedArrivalDate).not.toBe(origDate);

    // CSV import rejects negative quantity & invalid facility IDs cleanly
    const csvRes = localStore.importInventoryCsv(
      'facility_id,medicine_id,batch_number,quantity,expiry_date\nFAC-08,MED-03,TEST-B1,30,2027-08-01\nFAC-99,MED-03,BAD-F,-5,2027-08-01',
      'Approver'
    );
    expect(csvRes.ok).toBe(true);
    expect(csvRes.importedCount).toBe(1);
    expect(csvRes.errors.length).toBeGreaterThanOrEqual(1);

    // Non-dropping deferred auto-analysis queue: simulate busy workflow returning false, then flush!
    const receivedBatches: string[][] = [];
    let isBusy = true;
    localStore.registerAutoAnalysisHandler((reasons) => {
      if (isBusy) return false;
      receivedBatches.push(reasons);
      return true;
    });

    localStore.queueAutoAnalysis('Inventory dropped at FAC-08', 15);
    await new Promise((r) => setTimeout(r, 40));
    expect(receivedBatches).toHaveLength(0);
    expect(localStore.getPendingAutoTriggers()).toContain('Inventory dropped at FAC-08');

    // Workflow finishes -> flushDeferredAutoTriggers dispatches all preserved triggers!
    isBusy = false;
    const flushed = localStore.flushDeferredAutoTriggers();
    expect(flushed).toContain('Inventory dropped at FAC-08');
    expect(receivedBatches).toHaveLength(1);
    expect(receivedBatches[0]).toContain('Inventory dropped at FAC-08');
  });
});

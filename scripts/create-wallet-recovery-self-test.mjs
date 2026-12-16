// SPDX-License-Identifier: Apache-2.0
import fs from 'node:fs';
import path from 'node:path';
import { digest, hashJson } from '../src/json.mjs';
import { recoveryProfile, RECOVERY_ORACLE_HASH, evaluateWalletRecovery } from '../src/wallet-recovery.mjs';

// Synthetic fixtures only. The transaction spends an invented outpoint.
// The receipt was signed for this exact fixture using disposable test identities.
export function createRecoverySelfTest(directory, ump = true) {
  if (fs.existsSync(directory)) throw new Error('Self-test directory already exists');
  fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
  const profile = recoveryProfile();
  const claim = 'LAB_SELF_TEST_ONLY';
  const plan = {
    schema: 'tpnil-recovery-plan@0.1.0', claim, profileHash: hashJson(profile), oracleHash: RECOVERY_ORACLE_HASH,
    senderSha256: digest('synthetic sender'), receiverSha256: digest('synthetic receiver'),
    observerSha256: digest('synthetic observer'), environmentSha256: digest('synthetic environment'),
    platform: 'synthetic', network: 'main', publicBroadcast: false, ump,
    sender: '02311091dd9860e8e20ee13473c1155f5f69635e394704eaa74009452246cfa9b3',
    recipient: '023049f7ffc71d744bd9bed6f42dc6a28974e3a1b9d30671f800e5d46389103c7e',
    receiptKey: '02e6c9a290646bbb34bcc9b18d3b0458499cc3454860703d1d6f9aa09860781100',
    intent: 'wallet-payment-v1-26cebee5-2660-4f74-a271-130df769217f', amount: 25, order: 'fixture-order',
    origin: 'https://app.example', profile: 'fixture-profile'
  };
  const txid = '202525e15663bd6d647b3e5944c1e0d1112cac7033005e174e760c257aa513bd';
  const originalHex = '010000000111111111111111111111111111111111111111111111111111111111111111110000000000ffffffff0319000000000000000151030000000000000001514500000000000000015100000000';
  const session = {
    scope: { origin: plan.origin, profile: plan.profile, peer: plan.recipient, access: 'session' },
    requests: ['protocol-one', 'protocol-two'], accessPrompts: 1, successfulReads: 2, reusedAfter: [],
    probes: ['other-origin', 'other-peer', 'other-profile', 'expiry', 'revocation', 'session-end']
  };
  const token = digest('synthetic original token');
  const parent = digest('synthetic parent');
  const revisions = [digest('r001'), digest('r002')];
  const proof = digest('original purchase proof'), outcome = digest('original purchase outcome');
  const checkpoint = digest('prior checkpoint') + '.1';
  const rotation = digest('credential rotation') + '.2', candidate = digest('profile creation') + '.0';
  const unresolved = { retained: checkpoint, writes: [], status: 'unresolved' };
  const values = {
    sender: {
      events: ['prepared', 'approved', 'submitting', 'reply-lost', 'restarted', 'pending', 'reconciled'],
      abortedAfterSigning: [], inputsReleasedWhilePending: false, intent: plan.intent, attempts: [plan.intent], approvals: 1,
      invalidActionsRemaining: [], sharedReservation: 'retained',
      heldRetry: { proofReads: 1, posts: [], provenTxid: txid, pushEnabled: false },
      unsignedCancel: 'cancelled', unsignedActivity: [], beforeProof: 'pending', finalStatus: 'mined', retainedHex: originalHex, txid,
      quote: { reference: 'payment', amount: 25, locked: 0, service: 3, mining: 3, recovered: 0, debit: 31 }
    },
    settlement: {
      rejectedGroupSubmissions: [], rejectedGroup: [digest('first queued payment'), digest('stale second member')],
      intent: plan.intent, unsignedSubmissions: [], cancelledDebits: [], provenTxid: txid, originalHex, submissions: [originalHex], debits: [txid], vout: 0,
      cost: { reference: 'payment', inputs: 100, outputs: 97, service: 3, recovered: 0, balanceDelta: -31 }
    },
    consent: {
      basket: { insert: 'allowed', list: 'prompt' }, lateDecisions: [], revokedBeforeDialogClosed: true,
      unrelatedAfterFailedRevoke: 'retained', timedSpend: { outcome: 'refused', reloadedExpiry: null },
      empty: session, funded: { ...session, spendPrompt: 'declined' }, persistedScopes: ['saved', 'removed'], staleQuote: 'rejected',
      save: { reference: 'grant', amount: 0, locked: 2, service: 3, mining: 1, recovered: 0, debit: 6 },
      revoke: { reference: 'remove', amount: 0, locked: 0, service: 3, mining: 1, recovered: 2, debit: 2 }
    },
    ledger: {
      empty: { accessDebits: [], storedTokens: [] }, funded: { accessDebits: [], storedTokens: [] },
      timedSpendTokens: 0, declinedDebits: [], unreviewedDebits: [], staleQuoteSubmissions: [], savedTokenValues: [1, 1], removedTokenValues: [1, 1],
      save: { reference: 'grant', inputs: 20, outputs: 19, service: 3, recovered: 0, balanceDelta: -6 },
      revoke: { reference: 'remove', inputs: 18, outputs: 17, service: 3, recovered: 2, balanceDelta: -2 }
    },
    relay: {
      oversize: { limit: 4194304, wireBytes: 4194305, signatures: 0, queued: 0 },
      minedTxid: txid, minedParentsEmbedded: false, originalToken: token, attempts: [token, token], afterStoreTimeout: 'pending',
      paymentWrites: ['stored-reply-lost', 'duplicate-refused'], receiptWrites: ['stored-reply-lost', 'duplicate-refused'],
      storedPayments: 1, storedReceipts: 1 },
    receiver: { invalidProofCredits: 0, token, events: ['internalize', 'durable-read', 'receipt-reply-lost', 'duplicate-refused',
      'sender-readback-verified', 'receipt-saved', 'ack-failed', 'reopened', 'durable-read', 'acknowledge'],
      ackAfterDuplicate: false, postsAfterRestart: 0, savedReceiptId: 'd019c04666c47a2b9e7b1bb68e91ba794cc08091e3da41789337b36e492a9001',
      credits: 1, restoredCredits: 1, amount: 25, identity: plan.recipient, txid, vout: 0 },
    receipt: {
      paymentDebits: [], senderDecision: 'verified', alteredDecision: 'rejected',
      envelope: {
        inbox: 'wallet-payment-receipts-v1', sender: plan.recipient, recipient: plan.sender, keyID: 'v1',
        protocolID: [1, 'wallet payment receipt'], messageId: 'd019c04666c47a2b9e7b1bb68e91ba794cc08091e3da41789337b36e492a9001',
        signature: '3045022100db5395fd827ecf68014fc17c2e4b8df5b68199b45a4d74625cee76babcaba23c022066e276d666ed6ba64d9623178322aeadb4f29086b5ea946a8eafa40e5935a52e'
      }
    },
    legacySender: { messageId: digest('legacy'), txid: digest('different payment'), receiptsRequired: false, creditInferredFromRelay: false },
    legacyReceiver: { credits: [{ txid: digest('different payment'), amount: 25, recipient: plan.recipient }], receiptsSent: [] },
    application: { events: ['authorized', 'response-lost', 'reopened', 'status', 'restored'], proof, outcome },
    merchant: { order: plan.order, principal: plan.sender, denied: ['other-principal', 'other-order'], debits: [proof], statusProof: proof, outcome },
    storage: {
      commitMilliseconds: [1655, 1811], schedule: ['same-second-update', 'page-interrupted', 'resume', 'completed'], revisions, available: 69,
      inactive: digest('inactive transaction'), independent: txid, parent
    },
    replica: {
      revisions, available: 69, deferred: [digest('inactive transaction')], submitted: [txid],
      proofWrites: [], proofBroadcasts: [], missingParent: 'unresolved', parent
    },
    lineage: { checkpoint, changes: ['credential-rotation', 'profile-added'], candidate, edges: [
      { spends: checkpoint, creates: rotation, owner: plan.sender, proven: true },
      { spends: rotation, creates: candidate, owner: plan.sender, proven: true }
    ] },
    device: {
      indexChecks: [
        { presentation: checkpoint, recovery: candidate, chosen: candidate },
        { presentation: candidate, recovery: checkpoint, chosen: candidate }
      ], conflict: unresolved, matches: [candidate], committed: candidate, selection: plan.profile, staleSigning: 'refused',
      deletedSelection: 'unavailable', automaticSwitches: [], unrelated: unresolved, missingProof: unresolved, rollback: unresolved }
  };
  const write = (file, data) => {
    const bytes = Buffer.from(JSON.stringify(data, null, 2) + '\n');
    fs.writeFileSync(path.join(directory, file), bytes, { flag: 'wx', mode: 0o600 });
    return { path: file, sha256: digest(bytes), size: bytes.length };
  };
  const planHash = hashJson(plan), observations = [];
  for (const { id: vector, roles } of profile.vectors) {
    if (vector === 'REC-07' && !ump) continue;
    for (const role of roles) {
      const source = write(role + '.raw', { claim, planHash, observerHash: plan.observerSha256, vector, role, synthetic: true, observedHash: hashJson(values[role]), data: values[role] });
      const projection = write(role + '.json', {
        claim, planHash, vector, role, observerHash: plan.observerSha256, sourceHash: source.sha256, values: values[role]
      });
      observations.push({ vector, role, source, projection });
    }
  }
  const record = { schema: 'tpnil-recovery-record@0.1.0', planHash, observations };
  write('plan.json', plan);
  write('record.json', record);
  return { plan, record, directory };
}

if (import.meta.main) {
  if (process.argv.length !== 3) throw new Error('Usage: node scripts/create-wallet-recovery-self-test.mjs <new-output-directory>');
  const f = createRecoverySelfTest(process.argv[2]);
  console.log(JSON.stringify(evaluateWalletRecovery(f.plan, f.record, f.directory), null, 2));
}

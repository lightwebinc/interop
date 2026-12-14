// SPDX-License-Identifier: Apache-2.0
import fs from 'node:fs';
import path from 'node:path';
import { createPublicKey, verify } from 'node:crypto';
import { ROOT, artifactBytes, readJson, unique } from './core.mjs';
import { digest, equal, hashJson, parseJson, validate } from './json.mjs';

export const RECOVERY_PROFILE = 'programs/ISI-4/proposals/wallet-recovery/0.1.0/profile.json';
export const RECOVERY_ORACLE_HASH = digest(fs.readFileSync(import.meta.filename));
const hash = { type: 'string', pattern: '^[0-9a-f]{64}$' };
const key = { type: 'string', pattern: '^0[23][0-9a-f]{64}$' };
const id = { type: 'string', minLength: 1 };
const amount = { type: 'integer', minimum: 1 };
const object = properties => ({ type: 'object', additionalProperties: false, required: Object.keys(properties), properties });
const artifact = object({ path: id, size: { type: 'integer', minimum: 1, maximum: 16777216 }, sha256: hash });
const planSchema = object({
  schema: { const: 'tpnil-recovery-plan@0.1.0' },
  claim: { enum: ['LAB_SELF_TEST_ONLY', 'ENGINEERING_OBSERVATION_ONLY'] },
  profileHash: hash, oracleHash: hash, senderSha256: hash, receiverSha256: hash,
  observerSha256: hash, environmentSha256: hash, platform: id, publicBroadcast: { const: false },
  network: { enum: ['main', 'test', 'ttn'] }, ump: { type: 'boolean' },
  sender: key, recipient: key, receiptKey: key,
  intent: { type: 'string', pattern: '^wallet-payment-v1-[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$' },
  amount, order: id, origin: id, profile: id
});
const recordSchema = object({
  schema: { const: 'tpnil-recovery-record@0.1.0' }, planHash: hash,
  observations: { type: 'array', items: object({ vector: id, role: id, source: artifact, projection: artifact }) }
});

function publicKey(hex) {
  // X.509 SubjectPublicKeyInfo for a compressed secp256k1 point.
  return createPublicKey({ key: Buffer.from('3036301006072a8648ce3d020106052b8104000a032200' + hex, 'hex'), type: 'spki', format: 'der' });
}

const validHash = value => typeof value === 'string' && /^[0-9a-f]{64}$/.test(value);
const validAmount = n => Number.isSafeInteger(n) && n >= 0;
const nonempty = value => typeof value === 'string' && value.length > 0;
const outpoint = value => typeof value === 'string' && /^[0-9a-f]{64}\.(0|[1-9][0-9]*)$/.test(value);
const verdict = items => items.some(item => item.status === 'FAIL') ? 'FAIL'
  : items.some(item => item.status === 'BLOCKED') ? 'BLOCKED' : 'PASS';

// Use the exact serialized subject, independently of any wallet-supplied txid.
function subject(hex) {
  if (typeof hex !== 'string' || !hex.length || hex.length % 2 || !/^[0-9a-f]+$/.test(hex)) throw new Error('Invalid transaction bytes');
  const bytes = Buffer.from(hex, 'hex');
  return Buffer.from(digest(Buffer.from(digest(bytes), 'hex')), 'hex').reverse().toString('hex');
}

// Read the subject output independently of the receipt and normalized wallet view.
// Full script, parent value and Merkle checks stay with the controlled observer.
function outputMatches(hex, vout, expectedAmount, expectedTotal) {
  if (!validAmount(vout) || !validAmount(expectedTotal)) return false;
  const bytes = Buffer.from(hex, 'hex');
  let offset = 4;
  function count() {
    const marker = bytes.readUInt8(offset++);
    if (marker < 253) return marker;
    if (marker === 255) throw new Error('CompactSize exceeds artifact bounds');
    const n = marker === 253 ? bytes.readUInt16LE(offset) : bytes.readUInt32LE(offset);
    if (n < (marker === 253 ? 253 : 65536)) throw new Error('Non-minimal CompactSize');
    offset += marker === 253 ? 2 : 4;
    return n;
  }
  const inputs = count();
  if (inputs === 0) return false;
  for (let i = 0; i < inputs; i++) {
    offset += 36;
    const length = count();
    offset += length + 4;
  }
  const outputs = count();
  if (vout >= outputs) return false;
  let total = 0n;
  for (let i = 0; i < outputs; i++) {
    const amount = bytes.readBigUInt64LE(offset);
    if (i === vout && amount !== BigInt(expectedAmount)) return false;
    total += amount;
    offset += 8;
    const length = count();
    offset += length;
  }
  return total === BigInt(expectedTotal) && offset + 4 === bytes.length;
}

function verifyReceipt(plan, txid, vout, receipt) {
  const inbox = 'wallet-payment-receipts-v1';
  const bytes = Buffer.from(JSON.stringify([inbox, plan.network, plan.intent, plan.sender, plan.recipient, txid, vout, plan.amount]));
  return validHash(txid) && validAmount(vout) && receipt.inbox === inbox &&
    receipt.sender === plan.recipient && receipt.recipient === plan.sender &&
    receipt.messageId === digest(bytes) && equal(receipt.protocolID, [1, 'wallet payment receipt']) &&
    receipt.keyID === 'v1' && typeof receipt.signature === 'string' && /^(?:[0-9a-f]{2}){8,72}$/.test(receipt.signature) &&
    verify('sha256', bytes, publicKey(plan.receiptKey), Buffer.from(receipt.signature, 'hex'));
}

function costMatches(quote, observed, amount, locked = 0) {
  const { reference, inputs, outputs, service, recovered, balanceDelta } = observed;
  if (!nonempty(reference) || ![inputs, outputs, service, recovered].every(validAmount) || inputs < outputs) return false;
  const mining = inputs - outputs;
  const gross = amount + locked + mining + service;
  if (!Number.isSafeInteger(gross) || amount + locked + service > outputs || recovered > inputs) return false;
  const debit = gross - recovered;
  return Number.isSafeInteger(debit) && balanceDelta === -debit &&
    equal(quote, { reference, amount, locked, service, mining, recovered, debit });
}

function checkLineage(start, chain, candidate, owner) {
  if (!outpoint(start) || !Array.isArray(chain) || chain.length < 2) return false;
  const seen = new Set([start]);
  let parent = start;
  for (const edge of chain) {
    if (edge.spends !== parent || edge.owner !== owner || edge.proven !== true || !outpoint(edge.creates) || seen.has(edge.creates)) return false;
    parent = edge.creates;
    seen.add(parent);
  }
  return parent === candidate;
}

function checksFor(vector, roles, plan, assertions) {
  const check = (name, fields, predicate) => {
    const args = fields.map(field => field.split('.').reduce((o, k) => o != null && Object.hasOwn(o, k) ? o[k] : undefined, roles));
    let status = 'BLOCKED';
    if (args.every(value => value !== undefined)) {
      try { status = predicate(...args) ? 'PASS' : 'FAIL'; } catch { status = 'FAIL'; }
    }
    assertions.push({ id: vector.id + '/' + name, status });
  };
  const expect = (field, expected) => check(field, [field], value => equal(value, expected));
  switch (vector.id) {
    case 'REC-01':
      check('stale-group', ['settlement.rejectedGroup', 'settlement.rejectedGroupSubmissions'],
        (group, posts) => Array.isArray(group) && group.length === 2 && group.every(validHash) && group[0] !== group[1] && equal(posts, []));
      expect('sender.sharedReservation', 'retained');
      expect('sender.invalidActionsRemaining', []);
      check('proof-during-hold', ['sender.heldRetry.proofReads', 'sender.heldRetry.posts', 'sender.heldRetry.provenTxid',
        'sender.heldRetry.pushEnabled', 'settlement.provenTxid'], (reads, posts, proven, push, expected) =>
        validAmount(reads) && reads > 0 && equal(posts, []) && push === false && proven === expected);
      expect('sender.events', ['prepared', 'approved', 'submitting', 'reply-lost', 'restarted', 'pending', 'reconciled']);
      expect('sender.abortedAfterSigning', []);
      expect('sender.inputsReleasedWhilePending', false);
      expect('sender.intent', plan.intent);
      expect('sender.approvals', 1);
      expect('sender.unsignedActivity', []);
      expect('sender.attempts', [plan.intent]);
      expect('settlement.unsignedSubmissions', []);
      expect('settlement.intent', plan.intent);
      expect('sender.beforeProof', 'pending');
      check('mined-original', ['settlement.provenTxid', 'sender.txid', 'sender.finalStatus'],
        (proven, txid, status) => validHash(proven) && proven === txid && status === 'mined');
      check('payment-output', ['settlement.originalHex', 'settlement.vout', 'settlement.cost.outputs'],
        (hex, vout, total) => outputMatches(hex, vout, plan.amount, total));
      expect('settlement.cancelledDebits', []);
      expect('sender.unsignedCancel', 'cancelled');
      check('original-only', ['settlement.originalHex', 'sender.retainedHex', 'settlement.submissions', 'settlement.debits', 'sender.txid'],
        (original, retained, submissions, debits, txid) => original === retained && subject(original) === txid &&
          Array.isArray(submissions) && submissions.length > 0 && submissions.every(hex => hex === original) && equal(debits, [txid]));
      check('reviewed-cost', ['sender.quote', 'settlement.cost'], (quote, observed) =>
        observed.recovered === 0 && costMatches(quote, observed, plan.amount));
      break;
    case 'REC-02':
      expect('consent.basket', { insert: 'allowed', list: 'prompt' });
      expect('consent.lateDecisions', []);
      expect('consent.revokedBeforeDialogClosed', true);
      expect('consent.unrelatedAfterFailedRevoke', 'retained');
      check('spend-lifetime', ['consent.timedSpend.outcome', 'consent.timedSpend.reloadedExpiry', 'ledger.timedSpendTokens'],
        (outcome, expiry, count) => (outcome === 'refused' && expiry === null && count === 0) ||
          (outcome === 'saved' && expiry === 3600 && count === 1));
      for (const state of ['empty', 'funded']) {
        expect('consent.' + state + '.scope', { origin: plan.origin, profile: plan.profile, peer: plan.recipient, access: 'session' });
        expect('consent.' + state + '.requests', ['protocol-one', 'protocol-two']);
        expect('consent.' + state + '.accessPrompts', 1);
        expect('consent.' + state + '.successfulReads', 2);
        expect('consent.' + state + '.reusedAfter', []);
        expect('consent.' + state + '.probes', ['other-origin', 'other-peer', 'other-profile', 'expiry', 'revocation', 'session-end']);
        expect('ledger.' + state + '.accessDebits', []);
        expect('ledger.' + state + '.storedTokens', []);
      }
      expect('consent.funded.spendPrompt', 'declined');
      expect('ledger.declinedDebits', []);
      for (const action of ['save', 'revoke']) {
        check(action + '-cost', ['consent.' + action, 'ledger.' + action], (quote, observed) =>
          observed.recovered === (action === 'revoke' ? 2 : 0) && costMatches(quote, observed, 0, action === 'save' ? 2 : 0));
      }
      expect('consent.persistedScopes', ['saved', 'removed']);
      expect('ledger.savedTokenValues', [1, 1]);
      expect('ledger.removedTokenValues', [1, 1]);
      expect('consent.staleQuote', 'rejected');
      expect('ledger.staleQuoteSubmissions', []);
      check('distinct-reviews', ['consent.save.reference', 'consent.revoke.reference'], (a, b) => a !== b);
      expect('ledger.unreviewedDebits', []);
      break;
    case 'REC-03':
      check('oversize-admission', ['relay.oversize.limit', 'relay.oversize.wireBytes', 'relay.oversize.signatures', 'relay.oversize.queued'],
        (limit, size, signatures, queued) => validAmount(limit) && limit > 0 && validAmount(size) && size === limit + 1 &&
          signatures === 0 && queued === 0);
      check('mined-original', ['relay.minedTxid', 'relay.minedParentsEmbedded', 'settlement.provenTxid'],
        (recovered, parents, proven) => validHash(proven) && recovered === proven && parents === false);
      expect('receiver.invalidProofCredits', 0);
      check('exact-token-retry', ['relay.originalToken', 'relay.attempts', 'receiver.token'],
        (token, attempts, accepted) => validHash(token) && accepted === token && equal(attempts, [token, token]));
      expect('relay.afterStoreTimeout', 'pending');
      expect('relay.paymentWrites', ['stored-reply-lost', 'duplicate-refused']);
      expect('relay.receiptWrites', ['stored-reply-lost', 'duplicate-refused']);
      expect('relay.storedPayments', 1);
      expect('relay.storedReceipts', 1);
      expect('receiver.events', ['internalize', 'durable-read', 'receipt-reply-lost', 'duplicate-refused',
        'sender-readback-verified', 'receipt-saved', 'ack-failed', 'reopened', 'durable-read', 'acknowledge']);
      expect('receiver.ackAfterDuplicate', false);
      expect('receiver.postsAfterRestart', 0);
      check('same-receipt', ['receiver.savedReceiptId', 'receipt.envelope'], (id, value) =>
        validHash(id) && id === value.messageId);
      expect('receiver.credits', 1);
      expect('receiver.restoredCredits', 1);
      expect('receiver.amount', plan.amount);
      expect('receiver.identity', plan.recipient);
      expect('receipt.paymentDebits', []);
      expect('receipt.senderDecision', 'verified');
      expect('receipt.alteredDecision', 'rejected');
      check('recipient-signature', ['receiver.txid', 'receiver.vout', 'receipt.envelope'], (txid, vout, receipt) => verifyReceipt(plan, txid, vout, receipt));
      check('original-outpoint', ['settlement.originalHex', 'settlement.vout', 'receiver.txid', 'receiver.vout'],
        (hex, vout, txid, index) => subject(hex) === txid && index === vout && validAmount(index));
      break;
    case 'REC-04':
      check('legacy-credit', ['legacySender.messageId', 'legacySender.txid', 'legacyReceiver.credits'],
        (id, txid, credits) => validHash(id) && validHash(txid) && equal(credits, [{ txid, amount: plan.amount, recipient: plan.recipient }]));
      expect('legacySender.receiptsRequired', false);
      expect('legacySender.creditInferredFromRelay', false);
      expect('legacyReceiver.receiptsSent', []);
      break;
    case 'REC-05':
      expect('application.events', ['authorized', 'response-lost', 'reopened', 'status', 'restored']);
      expect('merchant.order', plan.order);
      expect('merchant.principal', plan.sender);
      expect('merchant.denied', ['other-principal', 'other-order']);
      check('same-proof', ['application.proof', 'merchant.debits', 'merchant.statusProof'], (proof, debits, lookup) =>
        validHash(proof) && equal(debits, [proof]) && lookup === proof);
      check('same-result', ['merchant.outcome', 'application.outcome'], (a, b) => validHash(a) && a === b);
      break;
    case 'REC-06':
      expect('storage.schedule', ['same-second-update', 'page-interrupted', 'resume', 'completed']);
      check('subsecond-edits', ['storage.commitMilliseconds'], times =>
        Array.isArray(times) && times.length === 2 && times.every(validAmount) &&
        times[0] < times[1] && Math.floor(times[0] / 1000) === Math.floor(times[1] / 1000));
      check('no-skipped-revisions', ['storage.revisions', 'replica.revisions'], (source, restored) =>
        Array.isArray(source) && source.length === 2 && source.every(validHash) && new Set(source).size === source.length && equal(source, restored));
      check('available-balance', ['storage.available', 'replica.available'], (source, restored) => validAmount(source) && source === restored);
      check('queue-progress', ['storage.inactive', 'storage.independent', 'replica.deferred', 'replica.submitted'],
        (a, b, deferred, submitted) => validHash(a) && validHash(b) && a !== b && equal(deferred, [a]) && equal(submitted, [b]));
      expect('replica.proofWrites', []);
      expect('replica.proofBroadcasts', []);
      expect('replica.missingParent', 'unresolved');
      check('verified-parent', ['storage.parent', 'replica.parent'], (a, b) => validHash(a) && a === b);
      break;
    case 'REC-07':
      check('rotated-index', ['lineage.checkpoint', 'lineage.candidate', 'device.indexChecks'], (start, tip, observed) =>
        equal(observed, [
          { presentation: start, recovery: tip, chosen: tip },
          { presentation: tip, recovery: start, chosen: tip }
        ]));
      expect('lineage.changes', ['credential-rotation', 'profile-added']);
      check('single-successor', ['lineage.checkpoint', 'lineage.edges', 'lineage.candidate', 'device.matches', 'device.committed'],
        (start, edges, tip, matches, committed) => checkLineage(start, edges, tip, plan.sender) && equal(matches, [tip]) && tip === committed);
      expect('device.selection', plan.profile);
      expect('device.staleSigning', 'refused');
      expect('device.deletedSelection', 'unavailable');
      expect('device.automaticSwitches', []);
      for (const fault of ['unrelated', 'missingProof', 'rollback', 'conflict']) {
        check(fault, ['lineage.checkpoint', 'device.' + fault], (checkpoint, state) =>
          equal(state, { retained: checkpoint, writes: [], status: 'unresolved' }));
      }
      break;
    default: throw new Error('Unknown recovery vector');
  }
}

export function recoveryProfile() {
  const profile = readJson(path.join(ROOT, RECOVERY_PROFILE));
  if (profile.id !== 'ISI-4-wallet-recovery@0.1.0' || profile.status !== 'PROPOSED' ||
      !equal(profile.vectors.map(v => v.id), ['REC-01', 'REC-02', 'REC-03', 'REC-04', 'REC-05', 'REC-06', 'REC-07'])) {
    throw new Error('Invalid recovery profile');
  }
  unique(profile.vectors.map(v => v.id), 'recovery vector');
  unique(profile.vectors.flatMap(v => v.roles), 'recovery role');
  return profile;
}

function observationsByRole(plan, record, vectors, root) {
  unique(record.observations.map(item => item.role), 'recovery observation');
  unique(record.observations.flatMap(item => [item.source.path, item.projection.path]), 'recovery evidence path');
  const roles = Object.create(null);
  for (const item of record.observations) {
    if (!vectors.some(v => v.id === item.vector && v.roles.includes(item.role))) throw new Error('Unselected recovery vector or role');
    let available = true, observedHash;
    for (const descriptor of [item.projection, item.source]) {
      let bytes;
      try { bytes = artifactBytes(root, descriptor); }
      catch (error) {
        if (error.code !== 'ENOENT') throw error;
        available = false;
        continue;
      }
      if (descriptor === item.source) {
        const raw = parseJson(bytes);
        if ((raw.synthetic === true && plan.claim !== 'LAB_SELF_TEST_ONLY') || raw.claim !== plan.claim || raw.planHash !== record.planHash || raw.vector !== item.vector ||
            raw.role !== item.role || raw.observerHash !== plan.observerSha256 ||
            !raw.data || typeof raw.data !== 'object' || !Object.keys(raw.data).length || !validHash(raw.observedHash)) {
          throw new Error('Recovery source binding mismatch');
        }
        observedHash = raw.observedHash;
      } else {
        const p = parseJson(bytes);
        if (p.planHash !== record.planHash || p.role !== item.role || p.vector !== item.vector || p.claim !== plan.claim ||
            p.sourceHash !== item.source.sha256 || p.observerHash !== plan.observerSha256) {
          throw new Error('Projection does not bind the plan, claim, role, source and observer');
        }
        if (p.values == null || typeof p.values !== 'object' || Array.isArray(p.values)) throw new Error('Invalid recovery projection');
        roles[item.role] = p.values;
      }
    }
    if (!available) delete roles[item.role];
    else if (observedHash !== hashJson(roles[item.role])) throw new Error('Recovery observation differs from source');
  }
  return roles;
}

export function evaluateWalletRecovery(plan, record, root) {
  validate(planSchema, plan);
  validate(recordSchema, record);
  const profile = recoveryProfile();
  if (plan.profileHash !== hashJson(profile) || plan.oracleHash !== RECOVERY_ORACLE_HASH || record.planHash !== hashJson(plan)) {
    throw new Error('Recovery plan, profile or oracle digest mismatch');
  }
  if (plan.claim === 'ENGINEERING_OBSERVATION_ONLY' && plan.platform === 'synthetic') {
    throw new Error('Synthetic observation cannot be promoted');
  }
  const keys = [plan.sender, plan.recipient, plan.receiptKey];
  unique(keys, 'recovery identity');
  for (const key of keys) publicKey(key);
  const vectors = profile.vectors.filter(vector => vector.id !== 'REC-07' || plan.ump);
  const roles = observationsByRole(plan, record, vectors, root);
  const outcomes = vectors.map(vector => {
    const assertions = vector.roles.map(role => ({ id: vector.id + '/evidence/' + role, status: roles[role] ? 'PASS' : 'BLOCKED' }));
    checksFor(vector, roles, plan, assertions);
    return { id: vector.id, status: verdict(assertions), assertions };
  });
  return {
    schema: 'tpnil-recovery-result@0.1.0', claim: plan.claim, profile: profile.id,
    planHash: record.planHash, recordHash: hashJson(record), profileHash: plan.profileHash, oracleHash: plan.oracleHash,
    senderSha256: plan.senderSha256, receiverSha256: plan.receiverSha256, environmentSha256: plan.environmentSha256,
    observerSha256: plan.observerSha256, platform: plan.platform, network: plan.network,
    excluded: plan.ump ? [] : [{ id: 'REC-07', reason: 'Optional UMP profile not selected in frozen plan' }],
    overall: verdict(outcomes), outcomes
  };
}

export function evaluateWalletRecoveryFiles(planFile, recordFile, root) {
  return evaluateWalletRecovery(readJson(planFile), readJson(recordFile), root);
}

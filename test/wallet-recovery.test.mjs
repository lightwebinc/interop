// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { ROOT, readJson } from '../src/core.mjs';
import { digest, hashJson } from '../src/json.mjs';
import { evaluateWalletRecovery } from '../src/wallet-recovery.mjs';
import { createRecoverySelfTest } from '../scripts/create-wallet-recovery-self-test.mjs';

function fixture(t, ump = true) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'tpnil-recovery-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return createRecoverySelfTest(path.join(root, 'evidence'), ump);
}
const evaluate = f => evaluateWalletRecovery(f.plan, f.record, f.directory);
const observation = (f, role) => f.record.observations.find(item => item.role === role);
const filename = (f, descriptor) => path.join(f.directory, descriptor.path);

function rewrite(f, descriptor, mutate) {
  const file = filename(f, descriptor);
  const projection = readJson(file);
  mutate(projection);
  const bytes = Buffer.from(JSON.stringify(projection));
  fs.writeFileSync(file, bytes);
  Object.assign(descriptor, { size: bytes.length, sha256: digest(bytes) });
}
function mutate(f, role, change) {
  const { projection, source } = observation(f, role);
  rewrite(f, source, p => { change(p.data); p.observedHash = hashJson(p.data); });
  rewrite(f, projection, p => { change(p.values); p.sourceHash = source.sha256; });
}
function rebind(f) {
  f.record.planHash = hashJson(f.plan);
  for (const { projection, source } of f.record.observations) {
    rewrite(f, source, p => { p.planHash = f.record.planHash; });
    rewrite(f, projection, p => { p.planHash = f.record.planHash; p.sourceHash = source.sha256; });
  }
}

test('seven independent projection checks, exact transaction output and signed v1 receipt pass as synthetic evidence only', t => {
  const f = fixture(t);
  const result = evaluate(f);
  assert.equal(result.claim, 'LAB_SELF_TEST_ONLY');
  assert.equal(result.overall, 'PASS');
  assert.equal(result.outcomes.length, 7);
  assert.ok(result.outcomes.every(item => item.assertions.length >= 6));
  assert.deepEqual(result, evaluate(f));
  assert.throws(() => createRecoverySelfTest(f.directory), /already exists/);
});

test('a supported one-hour grant must enforce the same lifetime on reload', t => {
  const f = fixture(t);
  mutate(f, 'consent', o => { o.timedSpend = { outcome: 'saved', reloadedExpiry: 3600 }; });
  mutate(f, 'ledger', o => { o.timedSpendTokens = 1; });
  assert.equal(evaluate(f).overall, 'PASS');
  mutate(f, 'consent', o => { o.timedSpend.reloadedExpiry = 0; });
  assert.equal(evaluate(f).overall, 'FAIL');
});

test('an unavailable wire-size trace blocks admission evidence', t => {
  const f = fixture(t);
  mutate(f, 'relay', o => { delete o.oversize.wireBytes; });
  assert.equal(evaluate(f).overall, 'BLOCKED');
});

test('optional UMP is explicitly excluded before collection, never a hidden PASS', t => {
  const f = fixture(t, false), result = evaluate(f);
  assert.equal(result.overall, 'PASS');
  assert.equal(result.outcomes.length, 6);
  assert.deepEqual(result.excluded.map(item => item.id), ['REC-07']);
  f.record.observations[0].vector = 'REC-07';
  assert.throws(() => evaluate(f), /Unselected/);
});

const faults = [
  ['settlement', 'a rejected group posted its first member', o => o.rejectedGroupSubmissions.push(o.provenTxid)],
  ['sender', 'an old decision released shared funds', o => { o.sharedReservation = 'released'; }],
  ['sender', 'a retry hold also stopped proof polling', o => { o.heldRetry.proofReads = 0; }],
  ['sender', 'a held retry posted again', o => o.heldRetry.posts.push(o.txid)],
  ['sender', 'an unsubmitted invalid action was retained', o => o.invalidActionsRemaining.push('invalid')],
  ['consent', 'basket insert permission widened to listing', o => { o.basket.list = 'allowed'; }],
  ['consent', 'replaced prompt accepted stale approval', o => o.lateDecisions.push('approve')],
  ['consent', 'replaced prompt accepted stale denial', o => o.lateDecisions.push('deny')],
  ['consent', 'unrelated session lost', o => { o.unrelatedAfterFailedRevoke = 'revoked'; }],
  ['consent', 'spending grant outlived review', o => { o.timedSpend.reloadedExpiry = 0; }],
  ['ledger', 'unsupported spending lifetime persisted', o => { o.timedSpendTokens = 1; }],
  ['relay', 'oversize payment signed', o => { o.oversize.signatures = 1; }],
  ['relay', 'payload size omitted encryption', o => { o.oversize.wireBytes = o.oversize.limit; }],
  ['relay', 'mined recovery switched subjects', o => { o.minedTxid = digest('different'); }],
  ['receiver', 'unproven mined payment credited', o => { o.invalidProofCredits = 1; }],
  ['device', 'stale presentation index won after rotation', o => { o.indexChecks[0].chosen = o.indexChecks[0].presentation; }],
  ['device', 'only one direction of index rotation tested', o => o.indexChecks.pop()],
  ['device', 'two distinct successors led to a write', o => o.conflict.writes.push('update')],
  ['sender', 'post-sign abort', o => o.abortedAfterSigning.push(o.txid)],
  ['sender', 'early input release', o => { o.inputsReleasedWhilePending = true; }],
  ['sender', 'duplicate approval', o => { o.approvals++; }],
  ['sender', 'missing restart', o => { o.events.splice(4, 1); }],
  ['sender', 'early success', o => { o.beforeProof = 'mined'; }],
  ['sender', 'swapped review reference', o => { o.quote.reference = 'other'; }],
  ['settlement', 'new transaction', o => o.submissions.push('00')],
  ['settlement', 'two debits', o => o.debits.push(o.debits[0])],
  ['settlement', 'cancelled debit', o => o.cancelledDebits.push('debit')],
  ['settlement', 'out-of-range vout', o => { o.vout = 3; }],
  ['settlement', 'altered serialized payment', o => { o.originalHex = o.originalHex.replace('1900', '1800'); }],
  ['settlement', 'truncated transaction', o => { o.originalHex = o.originalHex.slice(0, -4); }],
  ['settlement', 'wrong proof', o => { o.provenTxid = digest('other'); }],
  ['consent', 'repeat prompt', o => { o.empty.accessPrompts++; }],
  ['consent', 'new identity reuse', o => o.funded.reusedAfter.push('other-profile')],
  ['consent', 'silent spend', o => { o.funded.spendPrompt = 'approved'; }],
  ['consent', 'changed storage charge', o => { o.revoke.service++; }],
  ['consent', 'negative fee', o => { o.save.mining = -1; }],
  ['ledger', 'stored session token', o => o.empty.storedTokens.push('persisted')],
  ['ledger', 'charged for access', o => o.funded.accessDebits.push('payment')],
  ['consent', 'locked value omitted', o => { o.save.locked = 0; }],
  ['ledger', 'one PAT remains', o => o.removedTokenValues.pop()],
  ['ledger', 'recovered value lost', o => { o.revoke.recovered = 0; }],
  ['ledger', 'stale quote signed', o => o.staleQuoteSubmissions.push('stale')],
  ['relay', 'token replaced', o => { o.attempts[1] = digest('other'); }],
  ['relay', 'relay treated as credit', o => { o.afterStoreTimeout = 'credited'; }],
  ['receiver', 'acknowledgement before durable read', o => { o.events.reverse(); }],
  ['relay', 'second stored payment', o => { o.storedPayments++; }],
  ['relay', 'second stored receipt', o => { o.storedReceipts++; }],
  ['relay', 'receipt replay accepted', o => { o.receiptWrites[1] = 'stored'; }],
  ['receiver', 'ack on duplicate alone', o => { o.ackAfterDuplicate = true; }],
  ['receiver', 'receipt sent again after reopen', o => { o.postsAfterRestart++; }],
  ['receiver', 'saved another receipt', o => { o.savedReceiptId = digest('different'); }],
  ['receiver', 'ack before verified readback', o => { o.events.splice(4, 1); }],
  ['receiver', 'second credit', o => { o.credits++; }],
  ['receiver', 'wrong credited amount', o => { o.amount++; }],
  ['receiver', 'other outpoint', o => { o.vout++; }],
  ['receipt', 'bad DER signature', o => { o.envelope.signature = o.envelope.signature.slice(0, -2) + '00'; }],
  ['receipt', 'wrong counterparty', o => { o.envelope.sender = o.envelope.recipient; }],
  ['receipt', 'unsigned acknowledgement', o => { o.envelope.signature = ''; }],
  ['receipt', 'other protocol', o => { o.envelope.protocolID[0] = 2; }],
  ['receipt', 'wrong key ID', o => { o.envelope.keyID = 'v2'; }],
  ['receipt', 'wrong envelope digest', o => { o.envelope.messageId = digest('other'); }],
  ['receipt', 'wallet accepted tampering', o => { o.alteredDecision = 'verified'; }],
  ['legacySender', 'forced upgrade', o => { o.receiptsRequired = true; }],
  ['legacySender', 'false credit confirmation', o => { o.creditInferredFromRelay = true; }],
  ['legacyReceiver', 'legacy debit not credited', o => o.credits.pop()],
  ['application', 'different outcome', o => { o.outcome = digest('other'); }],
  ['merchant', 'second debit', o => o.debits.push(digest('retry'))],
  ['merchant', 'wrong proof', o => { o.statusProof = digest('other'); }],
  ['merchant', 'wrong principal accepted', o => o.denied.shift()],
  ['storage', 'unexercised same-second boundary', o => { o.commitMilliseconds[1] = 2222; }],
  ['replica', 'skipped same-second update', o => o.revisions.pop()],
  ['replica', 'stale balance', o => { o.available--; }],
  ['replica', 'inactive owner blocked queue', o => o.submitted.pop()],
  ['replica', 'proof fetch broadcast', o => o.proofBroadcasts.push('tx')],
  ['replica', 'incomplete proof accepted', o => { o.missingParent = 'verified'; }],
  ['lineage', 'unrelated singleton', o => { o.edges[1].spends = digest('other') + '.0'; }],
  ['lineage', 'unproved predecessor', o => { o.edges[0].proven = false; }],
  ['lineage', 'wrong owner', o => { o.edges[1].owner = 'wrong'; }],
  ['lineage', 'lineage cycle', o => { o.edges[1].creates = o.checkpoint; }],
  ['device', 'missing history leads to write', o => o.missingProof.writes.push('update')],
  ['device', 'stale signer', o => { o.staleSigning = 'allowed'; }],
  ['device', 'deleted selection auto-switch', o => o.automaticSwitches.push('default')]
];
for (const [role, name, change] of faults) {
  test(role + ' rejects ' + name, t => {
    const f = fixture(t);
    mutate(f, role, change);
    const result = evaluate(f);
    assert.equal(result.overall, 'FAIL');
    assert.equal(result.outcomes.find(o => o.id === observation(f, role).vector).status, 'FAIL');
  });
}

for (const network of ['test', 'ttn']) test(network + ' receipt is bound to the network even if the envelope ID is recomputed', t => {
  const f = fixture(t);
  f.plan.network = network;
  rebind(f);
  const { sender, recipient, intent, amount } = f.plan;
  const { txid, vout } = readJson(filename(f, observation(f, 'receiver').projection)).values;
  mutate(f, 'receipt', o => {
    o.envelope.messageId = digest(JSON.stringify([o.envelope.inbox, network, intent, sender, recipient, txid, vout, amount]));
  });
  const receipt = evaluate(f).outcomes.find(o => o.id === 'REC-03');
  assert.equal(receipt.assertions.find(a => a.id.endsWith('recipient-signature')).status, 'FAIL');
});

test('absent roles, files and facts stay blocked, an observed contradiction still fails', t => {
  const f = fixture(t);
  f.record.observations = f.record.observations.filter(item => item.role !== 'legacyReceiver');
  fs.unlinkSync(filename(f, observation(f, 'settlement').source));
  mutate(f, 'merchant', o => { delete o.statusProof; });
  const result = evaluate(f);
  assert.equal(result.overall, 'BLOCKED');
  assert.deepEqual(result.outcomes.filter(o => o.status === 'BLOCKED').map(o => o.id), ['REC-01', 'REC-03', 'REC-04', 'REC-05']);
  mutate(f, 'sender', o => { o.inputsReleasedWhilePending = true; });
  assert.equal(evaluate(f).overall, 'FAIL');
});

test('a plan change cannot promote a synthetic source, even with newly bound projections', t => {
  const f = fixture(t);
  f.plan.claim = 'ENGINEERING_OBSERVATION_ONLY';
  f.plan.platform = 'headless';
  rebind(f);
  assert.throws(() => evaluate(f), /source binding|Projection/);
});

test('rehashed projection cannot contradict its independent source', t => {
  const f = fixture(t);
  rewrite(f, observation(f, 'sender').projection, p => { p.values.approvals = 99; });
  assert.throws(() => evaluate(f), /differs from source/);
});

test('unfrozen or unsafe inputs fail before evaluation', t => {
  const f = fixture(t);
  for (const change of [ { publicBroadcast: true }, { sender: f.plan.recipient }, { oracleHash: digest('other') }, { profileHash: digest('other') } ]) {
    const plan = { ...f.plan, ...change };
    assert.throws(() => evaluateWalletRecovery(plan, { ...f.record, planHash: hashJson(plan) }, f.directory));
  }
  const item = f.record.observations[0];
  f.record.observations.push(item);
  assert.throws(() => evaluate(f), /Duplicate/);
  f.record.observations.pop();
  item.source.path = '../elsewhere';
  assert.throws(() => evaluate(f), /Unsafe/);
  item.source.path = 'symlink';
  fs.symlinkSync('sender.raw', path.join(f.directory, 'symlink'));
  assert.throws(() => evaluate(f), /Symlink/);
});

test('the CLI distinguishes valid FAIL/BLOCKED data from evidence errors', t => {
  const f = fixture(t);
  const run = () => {
    fs.writeFileSync(path.join(f.directory, 'record.json'), JSON.stringify(f.record));
    return spawnSync(process.execPath, ['bin/tpnil.mjs', 'evaluate-wallet-recovery', path.join(f.directory, 'plan.json'),
      path.join(f.directory, 'record.json'), f.directory], { cwd: ROOT, encoding: 'utf8' });
  };
  const file = filename(f, observation(f, 'receiver').source);
  fs.unlinkSync(file);
  const blocked = run();
  assert.equal(blocked.status, 0);
  assert.equal(JSON.parse(blocked.stdout).overall, 'BLOCKED');
  mutate(f, 'sender', o => { o.approvals++; });
  const failed = run();
  assert.equal(failed.status, 0);
  assert.equal(JSON.parse(failed.stdout).overall, 'FAIL');
  fs.writeFileSync(file, 'tampered');
  assert.equal(run().status, 2);
});

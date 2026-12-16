import assert from 'node:assert/strict';
import { generateKeyPairSync, sign } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { ROOT } from '../src/core.mjs';
import { digest, hashJson } from '../src/json.mjs';
import { requiredEpicCases } from '../src/epic-cases.mjs';
import { BRC_REVISION, assessEpicEvidence, createEpicReview, loadDocument } from '../src/epic-evidence.mjs';
import { issueEpicRegister } from '../src/epic-publication.mjs';
import { ISI, assessEpicEnvelope, makeEpicEnvelope, trustFromPublicKey } from '../src/epic-register.mjs';

const vector = loadDocument(path.join(ROOT, 'fixtures/epic/register-vector.json'));
const time = vector.now;
const scope = { ...vector.scope };

test('ISI-7 catalog, assessment and publication use the same merged BRC-265 revision', t => {
  const catalog = loadDocument(path.join(ROOT, 'programs/ISI-7/0.1.0/catalog.json'));
  assert.equal(`${catalog.id}@${catalog.version}`, ISI);
  assert.equal(catalog.vectors.length, 6);
  for (const { reference } of catalog.vectors) {
    assert.equal(reference.split('#')[0],
      `https://github.com/bsv-blockchain/BRCs/blob/${BRC_REVISION}/payments/0265.md`);
  }
  const directory = buildEvidence(t, 'LAB_SELF_TEST_ONLY');
  const file = path.join(directory, 'plan.json');
  fs.writeFileSync(file, JSON.stringify({ ...loadDocument(file), brcRevision: '1'.repeat(40) }));
  assert.throws(() => assessEpicEvidence(directory), /BRC-265 revision/);
});

function keys(epoch) {
  const { privateKey, publicKey } = generateKeyPairSync('ed25519');
  return {
    privateKey: privateKey.export({ format: 'pem', type: 'pkcs8' }),
    anchor: trustFromPublicKey(publicKey.export({ format: 'pem', type: 'spki' }), epoch)
  };
}

const snapshot = (epoch, decisions = []) => ({
  schema: 'tpnil-epic-register@1', epoch, notBefore: time - 1, nextUpdate: time + 3600, decisions
});
const decision = (epoch, evidenceDigest, status = 'active') => ({
  product: scope.product, artifactDigest: scope.artifactDigest, role: scope.role, profile: scope.profile, modes: [scope.mode],
  isi: ISI, epoch, status, notBefore: time - 2, notAfter: time + 100_000, nextUpdate: time + 3600, evidenceDigest
});

test('EPIC register fixture binds bytes, exact scope, freshness, withdrawal and cross-restart checkpoint', () => {
  const active = Buffer.from(vector.active.envelope);
  const withdrawn = Buffer.from(vector.withdrawn.envelope);
  const first = assessEpicEnvelope(active, vector.anchor, null, time);
  assert.deepEqual(first.authorized, [scope]);
  assert.deepEqual(first.checkpoint, { ...vector.active.checkpoint });
  const second = assessEpicEnvelope(withdrawn, vector.anchor, first.checkpoint, time);
  assert.deepEqual(second.authorized, []);
  assert.deepEqual(second.checkpoint, { ...vector.withdrawn.checkpoint });
  assert.throws(() => assessEpicEnvelope(active, vector.anchor, second.checkpoint, time), /rollback/);
  assert.throws(() => assessEpicEnvelope(active, { ...vector.anchor, minimumEpoch: 42 }, null, time), /anchor epoch/);
  assert.throws(() => assessEpicEnvelope(active, keys(41).anchor, null, time), /signature/);
  assert.throws(() => assessEpicEnvelope(active, vector.anchor, null, time + 86_399), /stale/);
  assert.throws(() => assessEpicEnvelope(active, vector.anchor, null, time - 2), /future/);
  assert.throws(() => assessEpicEnvelope(Buffer.concat([active, Buffer.from('\n')]), vector.anchor, null, time), /Noncanonical/);
});

test('an authenticated same-epoch fork or malformed signed document is rejected', () => {
  const { anchor, privateKey } = keys(1);
  const genesis = makeEpicEnvelope(snapshot(1), privateKey, anchor);
  const first = assessEpicEnvelope(genesis, anchor, null, time);
  const fork = makeEpicEnvelope({ ...snapshot(1), nextUpdate: time + 21 }, privateKey, anchor);
  assert.throws(() => assessEpicEnvelope(fork, anchor, first.checkpoint, time), /same-epoch/);
  const payload = Buffer.from(JSON.stringify(snapshot(1)).replace('"epoch":1', '"epoch":0,"epoch":1'));
  const signedMalformed = Buffer.from(JSON.stringify({
    payload: payload.toString('base64url'), signature: sign(null, payload, privateKey).toString('base64url')
  }));
  assert.throws(() => assessEpicEnvelope(signedMalformed, anchor, null, time), /Duplicate JSON member|Duplicate JSON key/);
});

function buildEvidence(test, claim, mutateCase = null, target = scope) {
  // Temporary, synthetic wire data exercises both assessment branches. No SUT ran.
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'tpnil-epic-self-test-'));
  test.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const plan = {
    schema: 'tpnil-epic-plan@1', isi: ISI, claim, brcRevision: BRC_REVISION, scope: target, frozenAt: time - 30,
    environment: { network: 'isolated-regtest', scheme: 'epic-unsafe', publicBroadcast: false, digest: digest('environment') },
    oracle: { organization: 'oracle', artifactDigest: digest('oracle') },
    components: {}, implementations: []
  };
  ['subject', 'counterpart'].forEach((group, index) => {
    plan.implementations.push({
      artifactDigest: index === 0 ? target.artifactDigest : digest('counterpart'),
      sourceFamily: group, organization: group, platform: 'backend', device: 'isolated-service',
      runtimeDigest: digest(group + ' runtime'), collectorDigest: digest(group + ' collector')
    });
    plan.components[group] = Object.fromEntries(
      ['wallet', 'receiver', 'processor', 'chainTracker', 'overlay', 'journal'].map(k => [k, digest(group + k)])
    );
  });
  fs.writeFileSync(path.join(directory, 'plan.json'), JSON.stringify(plan));
  plan.implementations.forEach((implementation, index) => {
    const name = implementation.organization;
    const root = path.join(directory, name);
    fs.mkdirSync(root);
    const put = (name, contents) => {
      const bytes = Buffer.from(contents);
      fs.writeFileSync(path.join(root, name), bytes);
      return { path: name, sha256: digest(bytes), size: bytes.length };
    };
    const cases = {};
    for (const [id, predicates] of Object.entries(requiredEpicCases(target))) {
      const observed = Object.fromEntries(predicates.map(predicate => [predicate, true]));
      const comparable = ['encoding', 'settlement', 'addressedInvoice', 'disclosure'].includes(id);
      cases[id] = {
        observed,
        input: put(id + '-input', id + ' deterministic inputs'),
        wire: put(id + '-wire', id + name + ' wire'),
        state: put(id + '-state', id + name + ' state'),
        oracle: put(id + '-oracle', id + name + ' independent evidence'),
        comparable: comparable ? put(id + '-comparison', id + ' deterministic wire') : null
      };
    }
    if (mutateCase) mutateCase(cases, index);
    const transcript = {
      schema: 'tpnil-epic-transcript@1', planDigest: hashJson(plan), implementation,
      startedAt: time - 20, finishedAt: time - 10, cases
    };
    fs.writeFileSync(path.join(root, 'transcript.json'), JSON.stringify(transcript));
  });
  return directory;
}

test('EPIC requires independent observations for introduction, disclosure and swap recovery', t => {
  const checks = [
    ['bsv-invoice', 'payer', 'public', 'addressedInvoice', 'changedTermsInvalidatePublicConsent'],
    ['1color-invoice', 'payer', 'sealed', 'addressedInvoice', 'wrongIntroductionViewingKeyRejected'],
    ['bsv-pay', 'verifier', 'disclosure', 'disclosure', 'changedDisclosureJsonWhitespaceRejected'],
    ['swap-offer', 'taker', 'direct', 'swap', 'substitutedReservationDeadlineRejected'],
    ['swap-offer', 'facilitator', 'facilitated', 'facilitatedSwap', 'bothInboxIdsFromFinalBeef']
  ];
  for (const [name, role, mode, group, predicate] of checks) {
    const target = { ...scope, role, mode, profile: 'https://brc.dev/epic/v1/' + name };
    const directory = buildEvidence(t, 'LAB_SELF_TEST_ONLY', (cases, index) => {
      if (name === 'swap-offer') {
        assert.equal(Object.hasOwn(cases, 'facilitatedSwap'), mode === 'facilitated');
        assert.ok(cases.swap.observed.deliveryCapBeforeSignature && cases.swap.observed.exactTwoDeliveryBodies);
      }
      assert.ok(cases[group].observed[predicate]);
      if (index === 1) cases[group].observed[predicate] = null;
    }, target);
    const report = assessEpicEvidence(directory);
    assert.equal(report.overall, 'BLOCKED');
    assert.deepEqual(report.outcomes.filter(row => row.status === 'BLOCKED').map(row => row.predicate), [predicate]);
  }
});

test('EPIC assessment verifies independent transcripts and detects a missing durability assertion or changed raw file', t => {
  const blocked = buildEvidence(t, 'LAB_SELF_TEST_ONLY', (cases, index) => {
    if (index === 1) cases.crashRecovery.observed.zeroClientRequestsAfterCrash = null;
  });
  assert.equal(assessEpicEvidence(blocked).overall, 'BLOCKED');
  const failed = buildEvidence(t, 'LAB_SELF_TEST_ONLY', (cases, index) => {
    if (index === 1) cases.crashRecovery.observed.zeroDuplicateCredits = false;
  });
  assert.equal(assessEpicEvidence(failed).overall, 'FAIL');
  fs.appendFileSync(path.join(failed, 'subject', 'encoding-wire'), 'changed evidence');
  assert.throws(() => assessEpicEvidence(failed), /Artifact size\/type mismatch/);
  const synthetic = buildEvidence(t, 'LAB_SELF_TEST_ONLY');
  assert.equal(assessEpicEvidence(synthetic).overall, 'PASS');
  assert.throws(() => createEpicReview(synthetic, 'reviewer', keys(1).privateKey), /requires passing SUT evidence/);
});

test('EPIC issuance is serialized, requires independent exact evidence, preserves tombstones and rotates roots', t => {
  const directory = buildEvidence(t, 'SUT_EVALUATION');
  const assessment = assessEpicEvidence(directory);
  const reportDigest = hashJson(assessment);
  const root = keys(1);
  const reviewers = [keys(1), keys(1)].map((key, index) => ({
    id: 'reviewer-' + index, organization: 'review-org-' + index, publicKey: key.anchor.publicKey, privateKey: key.privateKey
  }));
  const approvals = reviewers.map(r => createEpicReview(directory, r.id, r.privateKey));
  const state = fs.mkdtempSync(path.join(os.tmpdir(), 'tpnil-epic-issuer-self-test-'));
  t.after(() => fs.rmSync(state, { recursive: true, force: true }));
  const evidenceRoot = path.join(state, 'evidence');
  const evidencePath = path.join(evidenceRoot, reportDigest);
  fs.cpSync(directory, evidencePath, { recursive: true });
  const approvalFile = path.join(evidencePath, 'approvals.json');
  fs.writeFileSync(approvalFile, JSON.stringify(approvals));
  const policy = {
    schema: 'tpnil-epic-publication-policy@1', isi: ISI, approvedBrcRevision: BRC_REVISION,
    reviewers: reviewers.map(({ privateKey, ...reviewer }) => reviewer)
  };
  let independentCheckpoint = null;
  const issue = (candidate, signer = root, prior = null, rules = policy, checkpoint = independentCheckpoint) => {
    const issued = issueEpicRegister(state, rules, signer.anchor, prior, checkpoint, signer.privateKey, candidate, evidenceRoot, time);
    independentCheckpoint = issued.checkpoint;
    return issued;
  };

  assert.throws(() => issue(snapshot(1), root, null, { ...policy, approvedBrcRevision: '1'.repeat(40) }),
    /publication policy/);
  fs.mkdirSync(path.join(state, '.publication.lock'));
  assert.throws(() => issue(snapshot(1)), /EEXIST/);
  fs.rmdirSync(path.join(state, '.publication.lock'));
  assert.throws(() => issue(snapshot(1, [decision(1, reportDigest)])), /genesis/);
  const genesis = issue(snapshot(1));
  const candidate = snapshot(2, [decision(2, reportDigest)]);
  assert.throws(() => issue({ ...candidate, epoch: 3 }), /authenticated predecessor/);

  const conflicted = { ...policy, reviewers: [{ ...policy.reviewers[0], organization: 'subject' }, policy.reviewers[1]] };
  assert.throws(() => issue(candidate, root, null, conflicted), /conflicted/);
  assert.throws(() => issue({ ...candidate, decisions: [{ ...candidate.decisions[0], role: 'issuer' }] }), /exact, approved/);
  const active = issue(candidate);
  assert.deepEqual(assessEpicEnvelope(fs.readFileSync(active.file), root.anchor, genesis.checkpoint, time).authorized, [scope]);
  assert.throws(() => issue(snapshot(3), root, null, policy, genesis.checkpoint), /independent checkpoint/);
  assert.throws(() => issue({ ...candidate, nextUpdate: time + 3_700 }), /authenticated predecessor/);
  assert.throws(() => issue(snapshot(3)), /Carry forward/);
  assert.throws(() => issue(snapshot(3, [decision(2, reportDigest, 'withdrawn')])), /new epoch/);

  const rotated = keys(3);
  const withdrawal = issue(snapshot(3, [decision(3, reportDigest, 'withdrawn')]), rotated, root.anchor);
  assert.deepEqual(assessEpicEnvelope(fs.readFileSync(withdrawal.file), rotated.anchor, active.checkpoint, time).authorized, []);
  assert.throws(() => issue(snapshot(4, [decision(4, reportDigest)]), rotated), /withdrawn/);
  assert.throws(() => assessEpicEnvelope(fs.readFileSync(active.file), rotated.anchor, withdrawal.checkpoint, time), /signature/);
});

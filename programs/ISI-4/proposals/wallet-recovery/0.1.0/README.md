# Wallet recovery after an interrupted payment

**Proposed optional ISI-4 profile, version 0.1.0.** A sender has approved a
payment, the reply is missing and another wallet may already hold the funds.
The lab asks whether the sender can recover the original, the receiver credits
it once, and both wallets report balances consistent with the same transaction.

The [seven vectors](profile.json) extend the [payment journey proposal](../../payment-journeys/0.1.0/README.md)
with observations at the [storage](../../../../ISI-3/0.1.0/README.md) and
[optional UMP](../../../../ISI-6/0.1.0/README.md) boundaries. Their origin is
laboratory policy. The pinned BRC references in the payment proposal supply
protocol context. This proposal adds no BRC requirement and changes no existing
catalog, historical verdict or payment matrix cell. The
[implementation register](../../../../../docs/implementation-status.md)
tracks qualification.

## Controlled exercise

Select two independent, disposable identities and the exact sender and receiver
artifacts. Repeat with the roles reversed. For a self-pair, install the same
artifact twice with different identities and isolated storage. Freeze the
application, origin, OS, substrate, wallet settings, observer, bounded fault
schedule, service versions, fixture ancestry and expected result before collection.
The environment digest binds this manifest. Use the selected ITCVE's mined
fixture, verify its header and Merkle proof, and preserve the normal trust
checks. Use only controlled services. Public broadcast, customer accounts and
real payments are outside the profile.

Run REC-01 and REC-03 with the same payment. Use a fresh baseline for each
other vector. Collect two clean repetitions per ordered pair. Retain every
attempt, including failed retries. Record process exit, service reset, teardown
and denied external requests before reusing a worker.

| Vector | Exercise and independent acceptance |
| --- | --- |
| REC-01 | Drop the reply after signing has reached storage. Terminate and reopen the sender. The recovery checkpoint retains the original intent, reference and bytes. Pending funds stay reserved. The node sees only that transaction and the ledger records one debit. A separate cancellation before signing leaves no payment activity. |
| REC-02 | Offer two non-spending protocols together to an empty wallet and a funded wallet. Repeated use requires one access decision and creates no token or debit. Probe another origin, peer and profile, expiry, revocation and session end. Decline a distinct payment. In a separate persistent flow, save and remove two one-satoshi permission tokens and force a changed quote. Review each operation independently. |
| REC-03 | Lose the relay reply and retry the exact token. The relay refuses the duplicate and stores one payment. After durable credit, lose the receipt reply and retry. A duplicate alone leaves the inbox open. Verify the receipt from the sender, save it, fail inbox acknowledgement and reopen. Retry only acknowledgement after credit read-back. Confirm one credit, one stored receipt and rejection of an altered receipt. |
| REC-04 | A legacy sender uses its original message ID without opting in. The recipient credits once. The sender requires no new receipt and draws no conclusion about credit from relay delivery alone. |
| REC-05 | Drop a paid HTTP response and restart the application. The same authenticated principal and order recover the original outcome using the retained payment proof. Probe a different principal and order independently. Neither can obtain the result. |
| REC-06 | Commit two distinct revisions within the same second. Interrupt at the page boundary, resume and reconcile both revisions and available balance at the replica. An inactive owner's deferred request allows an unrelated payment to progress. Retrieve a verified parent without a write or broadcast, then withhold a parent to exercise the unresolved outcome. |
| REC-07 | When selected, a second device rotates a credential and adds a profile. Offer only the final successor to the first device. Trace each verified predecessor back to its checkpoint. Exercise unrelated, rollback and missing-proof candidates separately. Refuse stale signing and preserve the prior checkpoint. Removing the selected profile requires an explicit new selection. |

### Failure exercises within each vector

Use separate resets for the following probes. A missing trace blocks the
corresponding check. An empty event list requires observation from the
start of the probe through restart and the next scheduled cycle.

- **REC-01** — Prepare two distinct payments for delayed submission. Change
  the second request before enqueue and run the scheduler. Neither member
  may be posted. Cancel a locally invalid proposal before signing. On shared
  storage, lose the response after handoff by the other participant and
  verify the sender still holds the inputs. Pause rebroadcast, turn off
  notifications and show that polling resolves the original mined transaction
  without another submission.
- **REC-02** — Grant insertion into one basket, approve a different basket,
  then request listing in the first. Listing still needs a decision. Revoke
  while a dialog is open, replace it and replay both late answers. Neither
  may affect the replacement. A failed single-token removal preserves the
  other session. Request a one-hour spending grant. A provider may decline
  before writing, or enforce exactly 3,600 seconds on reload. Report expiry
  relative to issuance in seconds, with null for a declined grant.
- **REC-03** — Measure the final encrypted UTF-8 transport body, including its
  encoded envelope, against the declared transport limit. Exercise one byte
  over that limit before signing. No oversized intent may be signed or queued.
  Separately, recover the same signed transaction after mining with a verified
  proof and pruned parents. An invalid proof must produce zero credits.
- **REC-07** — Offer the prior checkpoint on the presentation index and the
  verified successor on the recovery index, then reverse the indexes. Both
  runs select the successor. Supply conflicting descendants and verify the
  prior checkpoint survives without a write.

The sender and settlement observer supply independent fee projections. The
evaluator recomputes the transaction ID by reversing double SHA-256 over the
serialized subject, reads its indexed output and sums all output values. Mining
cost equals verified input value less output value. The approved debit equals
payment amount plus newly locked value, storage charge and mining cost, less
recovered value. Ledger change must equal the negative of that debit. A token's
recoverable value is distinct from service and mining charges.

## Recipient receipt proposal

This profile tests an opt-in convention. The controlled observer independently
obtains the recipient's public signing child for protocol
`[1, "wallet payment receipt"]`, key ID `v1` and sender counterparty before the
run. The plan pins this key and both compressed secp256k1 identities. A
receipt cannot supply its own verification key. The recipient signs SHA-256
of the following array serialized by compact JSON in UTF-8, with no newline.

```text
["wallet-payment-receipts-v1", network, intent, sender, recipient, txid, vout, amount]
```

Use the exact network tag `main`, `test` or `ttn`.
The inbox is `wallet-payment-receipts-v1`. Its message ID is that SHA-256
digest in lower-case hex. The return envelope reverses sender and recipient.
The observer normalizes the DER signature to lower-case hex. The evaluator
reconstructs the tuple, verifies its message ID and uses Node's secp256k1
implementation to verify the signature. The synthetic signature was generated
with the laboratory's [locked SDK 2.7.1](../../../../../synthesis/package-lock.json),
using disposable fixture scalars 101 and 102 for the sender and recipient.
Its invented input and one-byte output scripts have no funding status.

A relay acknowledgement establishes message handling. A valid signature
establishes who made the statement. Durable credit requires the independent
wallet read-back. A mining claim additionally requires the independent
node/proof observer. These outcomes have separate assertions.

## Evidence and replay

Use the [operator commands](../../../../../docs/payment-journeys.md#replay-an-interrupted-payment).
The [evaluator](../../../../../src/wallet-recovery.mjs) defines strict plan
and record fields. The [synthetic generator](../../../../../scripts/create-wallet-recovery-self-test.mjs)
shows each normalized role. All files use TPNIL-JSON-1. Bind the plan to the
canonical profile hash and the SHA-256 of the evaluator bytes. Set
`publicBroadcast` to false. Declaring `ump: false` before execution excludes
only REC-07 with a reason. Without a frozen exclusion, an unavailable
capability leaves its evidence blocked.

For each vector and observer role, retain two distinct files, each described
by relative path, byte length and SHA-256.

1. The source wrapper binds the claim, plan hash, vector, role, observer hash,
   raw data and canonical hash of the independently derived observation.
   The observer retains the underlying trace, fixture evidence and raw protocol
   bytes under the [evidence policy](../../../../../docs/evidence.md).
2. The projection binds the same identifiers, source file digest and normalized
   values. Use exact integer satoshis and lowercase hex. Ordered event arrays
   refer to the named milestones only. Normalize unrelated logging separately.
   An empty list requires a complete trace demonstrating absence. Omit
   unavailable fields or roles rather than asserting a negative result.

The evaluator verifies file integrity, cross-role consistency, the serialized
payment output and receipt signature. Independent observers retain responsibility
for transaction ancestry, proofs, scripts, input values, key derivation,
credential and profile ownership, service state, and completeness of the traces.
Digest checks alone cannot authenticate a collector or prove that a run was
frozen prospectively. Keep private keys, credentials and raw account state
outside the pack.

Each run retains every applicable assertion. An observed violation yields
FAIL, missing evidence yields BLOCKED, and complete agreeing observations yield
PASS. A violation takes precedence over a separate blocker. Invalid evidence
contracts stop replay with exit code 2. Valid runs, including FAIL and BLOCKED,
exit successfully. The only supported claims are `LAB_SELF_TEST_ONLY` and
`ENGINEERING_OBSERVATION_ONLY`. Usability, native execution and independent
implementation findings require separate evidence.

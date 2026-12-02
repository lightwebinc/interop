# ISI-5 V008 independent transaction-lane observation

Claim: `INFRASTRUCTURE_QUALIFICATION_ONLY`. TPNIL executed the transaction-lane
byte-identity assertion twice on fresh GitHub-hosted Linux/amd64 workers. Each
worker started the ITCVE-2 processor, Broadcaster and fabric from the pinned
`lightwebinc/multicast-test` revision `4b150b526236b5ad2ad7e80e1c3efdb9ea67683b`
with Docker Engine 28.5.2. The plans record the laboratory revision, running
component identities, verifier digest, frozen fixture byte count and SHA-256.

| Run | Repetition | Result | Observed data |
| --- | --- | --- | --- |
| [46812291752](https://github.com/p2ppsr/interop/actions/runs/46812291752) | [1](run-46812291752/attempt-1-repetition-1/result.json) | PASS | One 232-byte delivery matching `676f683639557c2d1a47e127e195c85130ba9ddf2a3d15cd321fb14f7df605cf` |
| [46812291752](https://github.com/p2ppsr/interop/actions/runs/46812291752) | [2](run-46812291752/attempt-1-repetition-2/result.json) | PASS | One 232-byte delivery matching `4689b79c4c0ad46dd547a4564259a35f68ccf3149ed694cad7c37e15245d4a17` |

Both 60-second passive captures had zero kernel drops. TShark and the TPNIL
verifier independently reconstructed the TCP payload from the host capture.
The offline controls rejected changed bytes and a duplicate delivery, and
classified an absent observation as `BLOCKED`. Both runs replayed to the same
per-run report and confirmed container teardown. The full V008 verdict remains
draft, along with the separate independent assertions for V009 through V011.

The GitHub artifact ZIP digests were verified before extraction. Each retained
repetition contains the original PCAP, submitted and decoded payloads, frozen
plan, runtime profile, HTTP response, cleanup and observer reports, artifact
provenance, and a SHA-256 file inventory. From the repository root, with Python
3 and TShark available:

```sh
case_dir=journals/component-qualification/2026-12-02/isi5-v008-independent/run-46812291752
for repetition in "$case_dir"/attempt-1-repetition-*; do
  (cd "$repetition" && shasum -a 256 -c SHA256SUMS)
  python3 infra/isi5/v008/verify.py "$repetition" | diff - "$repetition/result.json"
done
```

## Earlier attempts

| Run | Recorded state | Cause |
| --- | --- | --- |
| [46810754486](https://github.com/p2ppsr/interop/actions/runs/46810754486) | [Repetition 1](run-46810754486/attempt-1-repetition-1/cleanup.txt) stopped in preparation. Repetition 2 was cancelled during setup | The worker supplied Docker 28.0.4. The fabric requires 28.1 or later for interface naming |
| [46811161066](https://github.com/p2ppsr/interop/actions/runs/46811161066) | [Repetition 1](run-46811161066/attempt-1-repetition-1/cleanup.txt) and [repetition 2](run-46811161066/attempt-1-repetition-2/cleanup.txt) stopped before submission | The fixture tool emits a single transaction document for `-count 1`. The wrapper expected a fixture collection |

## Repository validation

With pinned Node 24.22.1 and the locked synthesis dependencies, local checks
passed 279 core tests, 1,862 synthesis tests, five Python packaging tests, all
six program catalogs, typecheck, standards qualification, and retained journal
and semantic replays. The synthesis suite recorded 95 skips.
The journal check verified 36 component qualifications and 26 integration
archives. Existing journal entries were preserved.

The hosted [Foundation rerun for the observation source](https://github.com/p2ppsr/interop/actions/runs/46812291812)
reaches the synthesis dependency audit, which reports
[GHSA-37g9-w4hg-h9qr](https://github.com/advisories/GHSA-37g9-w4hg-h9qr) and
[GHSA-w73w-hhm4-q25p](https://github.com/advisories/GHSA-w73w-hhm4-q25p).
The same audit reproduced against the exact `main` package and lockfile at
`5e0881ebf7717eb696773aefecd129f9315ce7e6`. The upstream and candidate locks
both hash to `14b17cdddc06c8d10788d32ea6ba9938e64631e533160f731fc55aa77b0a5790`.
A local two-dependency update cleared the audit but failed historical replay
and native admission checks that bind the original lock. The local validation
above used the original pinned closure.

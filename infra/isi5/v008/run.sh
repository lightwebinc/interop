#!/usr/bin/env bash
# Run only on a fresh, disposable Linux/amd64 Docker host.
set -euo pipefail

here=$(cd -- "$(dirname -- "$0")" && pwd)
lab=$(git -C "$here" rev-parse --show-toplevel)
work=$1
evidence=$2
multicast_commit=4b150b526236b5ad2ad7e80e1c3efdb9ea67683b
rpc=http://127.0.0.1:9292
export TPNIL_RPC_USER=tpnil TPNIL_RPC_PASSWORD=tpnil-regtest-only
export GOTOOLCHAIN=local GOWORK=off

[[ $(uname -s)/$(uname -m) == Linux/x86_64 ]]
[[ $(go version) == 'go version go1.27.3 linux/amd64' ]]
[[ ! -e $work && ! -e $evidence ]]
[[ -z $(sudo -n docker ps -aq) ]]
mkdir -p "$work" "$evidence"
work=$(cd "$work" && pwd)
evidence=$(cd "$evidence" && pwd)
status=PREPARATION

cleanup() {
  local code=$? ids
  trap - EXIT
  {
    printf 'stage=%s\nexit=%s\nfinishedUtc=%s\n' "$status" "$code" "$(date -u +%FT%TZ)"
    for project in tpnil-fabric broadcaster teranode-quickstart; do
      ids=$(sudo -n docker ps -aq --filter "label=com.docker.compose.project=$project") || code=1
      if [[ -n $ids ]]; then
        mapfile -t containers <<< "$ids"
        sudo -n docker rm -fv "${containers[@]}" || code=1
      fi
    done
    printf 'remaining=%s\n' "$(sudo -n docker ps -aq | wc -l | tr -d ' ')"
    [[ -z $(sudo -n docker ps -aq) ]] || code=1
  } > "$evidence/cleanup.txt" 2>&1
  exit "$code"
}
trap cleanup EXIT

{
  printf 'runner=%s\nrun=%s\nattempt=%s\n' "${RUNNER_NAME:-local}" "${GITHUB_RUN_ID:-local}" "${GITHUB_RUN_ATTEMPT:-1}"
  uname -smr
  go version
  tcpdump --version
  tshark --version
  sudo -n docker version --format '{{.Server.Version}} {{.Server.Arch}}'
  sudo -n docker compose version
} > "$evidence/environment.txt"

docker_api=$(sudo -n docker version --format '{{.Server.APIVersion}}')
if [[ $(printf '%s\n' 1.49 "$docker_api" | sort -V | head -1) != 1.49 ]]; then
  printf 'The pinned fabric requires Docker Engine 28.1 or later (API 1.49)\n' >&2
  exit 1
fi

git init -q "$work/multicast"
git -C "$work/multicast" fetch -q --depth=1 https://github.com/lightwebinc/multicast-test.git "$multicast_commit"
git -C "$work/multicast" checkout -q --detach FETCH_HEAD
[[ $(git -C "$work/multicast" rev-parse HEAD) == "$multicast_commit" ]]
multicast=$work/multicast/tpnil/joined
"$multicast/processor/up.sh" "$work"
"$multicast/broadcaster/up.sh" standing "$work"
"$multicast/fabric/up.sh" "$work"

gateway=$(ip -4 -o addr show docker0 | awk '{split($4, addr, "/"); print addr[1]}')
[[ -n $gateway ]]
(cd "$work/multicast" && go build -trimpath -buildvcs=false -o "$work/fixture-tool" ./tpnil/cmd/fixture)
umask 077
"$work/fixture-tool" keygen -out "$work/fixture-key.json" >/dev/null
"$work/fixture-tool" fund -key "$work/fixture-key.json" -rpc "$rpc" -blocks 102 | tail -1
"$work/fixture-tool" ef -key "$work/fixture-key.json" -rpc "$rpc" -asset "http://$gateway:8090" \
  -count 1 -out "$work/fixture.json" | tail -1
"$multicast/broadcaster/up.sh" fabric-only "$work"
python3 "$multicast/record-profile.py" "$evidence/profile.json" "$work"

receiver=$(sudo -n docker ps -q --filter label=com.docker.compose.project=tpnil-fabric \
  --filter label=com.docker.compose.service=teranode-bridge)
[[ $receiver =~ ^[0-9a-f]+$ ]]
addresses=$(sudo -n docker inspect -f '{{with index .NetworkSettings.Networks "tpnil-fabric"}}{{.IPAddress}} {{.GlobalIPv6Address}}{{end}}' "$receiver")
interface=$(sudo -n docker network inspect -f '{{index .Options "com.docker.network.bridge.name"}}' tpnil-fabric)
[[ $interface == brtpnil0 ]]

status=FREEZE_PLAN
python3 - "$work" "$evidence" "$multicast_commit" "$(git -C "$lab" rev-parse HEAD)" "$addresses" "$interface" "$here" <<'PY'
from datetime import datetime, timezone
from hashlib import sha256
from ipaddress import ip_address
from pathlib import Path
import json
import sys

work, evidence, toolchain, lab, addresses, interface, method = sys.argv[1:]
work, evidence, method = Path(work), Path(evidence), Path(method)
fixture = json.loads((work / 'fixture.json').read_bytes())
if fixture['schema'] != 'tpnil-arcade-teranode-fixture@1.0.0':
    raise ValueError('unexpected single Extended Format fixture schema')
payload = bytes.fromhex(fixture['efHex'])
profile_bytes = (evidence / 'profile.json').read_bytes()
arcade = json.loads(profile_bytes)['arcade']
if arcade['datahubDiscovery'] or arcade['p2pClientRunning'] or arcade['datahubURLs'] != ['http://arcade-bridge:9166']:
    raise ValueError('Broadcaster is not configured for the fabric-only path')
receivers = [str(ip_address(value)) for value in addresses.split()]
if not receivers or not payload:
    raise ValueError('receiver or fixture missing')
(evidence / 'fixture.ef').write_bytes(payload)
plan = {
    'schema': 'tpnil-isi5-v008-lane-plan@1.0.0',
    'claim': 'INFRASTRUCTURE_QUALIFICATION_ONLY',
    'labRevision': lab,
    'multicastTestRevision': toolchain,
    'oracleSha256': sha256((method / 'verify.py').read_bytes()).hexdigest(),
    'frozenUtc': datetime.now(timezone.utc).isoformat(),
    'fixtureBytes': len(payload), 'fixtureSha256': sha256(payload).hexdigest(),
    'fixtureTxid': fixture['txid'], 'profileSha256': sha256(profile_bytes).hexdigest(),
    'receiverAddresses': receivers, 'interface': interface, 'port': 8725,
    'captureSeconds': 60, 'expectedDeliveries': 1,
}
plan_bytes = (json.dumps(plan, indent=2, sort_keys=True) + '\n').encode()
(evidence / 'plan.json').write_bytes(plan_bytes)
(evidence / 'plan.sha256').write_text(sha256(plan_bytes).hexdigest() + '\n')
PY
cat "$evidence/plan.sha256"

status=CAPTURE
read -r -a hosts <<< "$addresses"
filter="dst host ${hosts[0]}"
for host in "${hosts[@]:1}"; do filter="$filter or dst host $host"; done
sudo -n timeout --signal=INT --kill-after=5s 60s tcpdump -i "$interface" -n -U -s 0 -Z "$(id -un)" \
  -w "$evidence/lane.pcap" "tcp dst port 8725 and ($filter)" 2> "$evidence/capture.txt" &
capture=$!
for _ in {1..50}; do
  if grep -q 'listening on' "$evidence/capture.txt"; then break; fi
  kill -0 "$capture"
  sleep 0.2
done
grep -q 'listening on' "$evidence/capture.txt"

status=SUBMIT
submission_status=0
curl -fsS --max-time 35 -o "$evidence/submit-response.json" -w '%{http_code}\n' \
  -H 'Content-Type: application/octet-stream' --data-binary @"$evidence/fixture.ef" \
  http://127.0.0.1:8080/tx > "$evidence/submit-http.txt" || submission_status=$?
capture_status=0
wait "$capture" || capture_status=$?
[[ $capture_status == 124 ]]
[[ $submission_status == 0 ]]
grep -Eq '^2[0-9]{2}$' "$evidence/submit-http.txt"

status=REPLAY
python3 "$here/verify.py" "$evidence" --write-payload | tee "$evidence/result.json"
python3 "$here/verify.py" "$evidence" | diff - "$evidence/result.json"
status=COMPLETE

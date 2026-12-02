#!/usr/bin/env python3
"""Replay the independent V008 transaction lane observation using tshark."""

import hashlib
import json
from ipaddress import ip_address
from pathlib import Path
import re
import subprocess
import sys


def digest(raw):
    return hashlib.sha256(raw).hexdigest()


def payloads(pcap, addresses):
    hosts = ' || '.join(
        f'{"ip" if addr.version == 4 else "ipv6"}.dst == {addr}' for addr in addresses
    )
    fields = ('tcp.stream', 'tcp.seq_raw', 'tcp.len', 'tcp.payload')
    command = ['tshark', '-n', '-r', str(pcap), '-Y',
               f'tcp.dstport == 8725 && tcp.len > 0 && ({hosts})', '-T', 'fields']
    for field in fields:
        command.extend(['-e', field])
    capture = subprocess.run(command, check=True, capture_output=True, text=True, timeout=30)
    flows = {}
    for line in capture.stdout.splitlines():
        stream, seq, size, raw = line.split('\t')
        chunk = bytes.fromhex(raw.replace(':', ''))
        if len(chunk) != int(size):
            raise ValueError('TCP payload length does not match the capture')
        flows.setdefault(int(stream), []).append((int(seq), chunk))

    assembled = []
    for segments in flows.values():
        anchor = segments[0][0]
        offsets = [((seq - anchor + 2**31) % 2**32 - 2**31, chunk) for seq, chunk in segments]
        offsets.sort(key=lambda item: item[0])
        first_offset = offsets[0][0]
        stream = bytearray()
        for offset, chunk in offsets:
            start = offset - first_offset
            if start > len(stream):
                raise ValueError('TCP capture has a gap')
            overlap = min(len(stream) - start, len(chunk))
            if stream[start:start + overlap] != chunk[:overlap]:
                raise ValueError('TCP capture has inconsistent retransmissions')
            stream.extend(chunk[overlap:])
        assembled.append(bytes(stream))
    return assembled


def matches(items, expected):
    if not items:
        return 'BLOCKED'
    return 'PASS' if items == [expected] else 'FAIL'


def verify(directory, write_payload):
    plan_bytes = (directory / 'plan.json').read_bytes()
    if digest(plan_bytes) != (directory / 'plan.sha256').read_text().strip():
        raise ValueError('frozen plan digest differs')
    plan = json.loads(plan_bytes)
    if plan['schema'] != 'tpnil-isi5-v008-lane-plan@1.0.0' or plan['port'] != 8725:
        raise ValueError('unexpected V008 plan contract')
    fixture = (directory / 'fixture.ef').read_bytes()
    if not fixture or len(fixture) != plan['fixtureBytes'] or digest(fixture) != plan['fixtureSha256']:
        raise ValueError('submitted fixture differs from the frozen plan')
    if digest((directory / 'profile.json').read_bytes()) != plan['profileSha256']:
        raise ValueError('profile differs from the frozen plan')
    log = (directory / 'capture.txt').read_text()
    if not re.search(r'^0 packets dropped by kernel$', log, re.M):
        raise ValueError('capture did not report zero kernel drops')
    pcap = directory / 'lane.pcap'
    if pcap.stat().st_size > 4 * 1024 * 1024:
        raise ValueError('capture exceeds the declared 4 MiB evidence bound')
    items = payloads(pcap, [ip_address(value) for value in plan['receiverAddresses']])
    outcome = matches(items, fixture)
    changed = duplicate = 'BLOCKED'
    if outcome == 'PASS':
        observed = items[0]
        changed_byte = bytes([observed[0] ^ 1]) + observed[1:]
        changed = matches([changed_byte], fixture)
        duplicate = matches([observed + observed], fixture)
        if write_payload:
            (directory / 'observed.ef').write_bytes(observed)
        elif (directory / 'observed.ef').read_bytes() != observed:
            raise ValueError('retained payload differs from decoded capture')
    return {
        'claim': 'INFRASTRUCTURE_QUALIFICATION_ONLY',
        'assertion': 'ISI-5-V008 transaction-lane byte identity',
        'outcome': outcome,
        'planSha256': digest(plan_bytes),
        'captureSha256': digest(pcap.read_bytes()),
        'fixtureBytes': len(fixture),
        'fixtureSha256': digest(fixture),
        'streams': [{'bytes': len(item), 'sha256': digest(item)} for item in items],
        'controls': {'oneByteChanged': changed, 'duplicateDelivery': duplicate,
                     'missingObservation': matches([], fixture)},
    }


if __name__ == '__main__':
    directory = Path(sys.argv[1])
    write_payload = sys.argv[2:] == ['--write-payload']
    result = verify(directory, write_payload)
    print(json.dumps(result, indent=2, sort_keys=True))
    sys.exit(0 if result['outcome'] == 'PASS' and result['controls'] == {
        'oneByteChanged': 'FAIL', 'duplicateDelivery': 'FAIL', 'missingObservation': 'BLOCKED'
    } else 1)

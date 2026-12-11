#!/usr/bin/env python3
"""Build hourly GPU/CPU usage statistics from the git history of data/server_status.json.

Every commit of data/server_status.json is one 15-minute snapshot written by the collector.
This script reads all of those snapshots from one or more git repositories (for example the
original repository and this fork), removes duplicates by timestamp, and writes hourly
aggregates to data/usage_hourly.json. The dashboard's "사용률 통계" tab reads that file.

Usage:
    python scripts/build_usage.py --repo PATH_TO_GIT_DIR [--repo ANOTHER] --out data/usage_hourly.json
"""
import argparse
import json
import subprocess
import sys
from datetime import datetime, timezone

STATUS_PATH = 'data/server_status.json'
GPU_SERVER = 'ISPL'
CPU_SERVERS = ['CPU1', 'CPU2', 'CPU3', 'CPU4']
OCCUPIED_MEM_MB = 1024      # a GPU counts as "occupied" when more than 1 GB of its memory is in use


def parse_time(s):
    if not s:
        return None
    try:
        return int(datetime.strptime(s, '%Y-%m-%dT%H:%M:%SZ').replace(tzinfo=timezone.utc).timestamp())
    except ValueError:
        return None


def snapshots(git_dir):
    """Yield parsed status snapshots for every commit that touched STATUS_PATH."""
    log = subprocess.run(['git', '-C', git_dir, 'log', '--format=%H', '--all', '--', STATUS_PATH],
                         capture_output=True, text=True, check=True).stdout.split()
    if not log:
        return
    proc = subprocess.Popen(['git', '-C', git_dir, 'cat-file', '--batch'],
                            stdin=subprocess.PIPE, stdout=subprocess.PIPE)
    data, _ = proc.communicate(''.join('%s:%s\n' % (h, STATUS_PATH) for h in log).encode())
    pos = 0
    while pos < len(data):
        nl = data.index(b'\n', pos)
        header = data[pos:nl].split()
        pos = nl + 1
        if len(header) < 3 or header[1] != b'blob':
            continue                      # "missing" object
        size = int(header[2])
        blob = data[pos:pos + size]
        pos += size + 1
        try:
            yield json.loads(blob)
        except ValueError:
            continue


def sample_from(snap):
    t = parse_time(snap.get('last_updated'))
    if t is None:
        return None
    servers = {s.get('name'): s for s in snap.get('servers', []) if isinstance(s, dict)}
    g = servers.get(GPU_SERVER)
    gpu = None
    if g and g.get('status') == 'online' and g.get('gpus'):
        util, occ = [], []
        for x in sorted(g['gpus'], key=lambda x: x.get('index', 0)):
            util.append(float(x.get('utilization') or 0))
            occ.append(1 if (x.get('memory_used_mb') or 0) > OCCUPIED_MEM_MB else 0)
        gpu = (util, occ)
    cpu = []
    for name in CPU_SERVERS:
        c = servers.get(name)
        v = None
        if c and c.get('status') == 'online':
            u = (c.get('cpu') or {}).get('usage_percent')
            if isinstance(u, (int, float)):
                v = float(u)
        cpu.append(v)
    return t, gpu, cpu


def build(repos):
    samples = {}
    for repo in repos:
        for snap in snapshots(repo):
            s = sample_from(snap)
            if s:
                samples[s[0]] = s
    if not samples:
        return None
    ngpu = max((len(s[1][0]) for s in samples.values() if s[1]), default=8)
    hours = {}
    for t, gpu, cpu in samples.values():
        h = hours.setdefault(t - t % 3600, {'n': 0, 'ng': 0, 'u': [0.0] * ngpu, 'o': [0] * ngpu,
                                            'c': [0.0] * len(CPU_SERVERS), 'cn': [0] * len(CPU_SERVERS)})
        h['n'] += 1
        if gpu and len(gpu[0]) == ngpu:
            h['ng'] += 1
            for i in range(ngpu):
                h['u'][i] += gpu[0][i]
                h['o'][i] += gpu[1][i]
        for i, v in enumerate(cpu):
            if v is not None:
                h['c'][i] += v
                h['cn'][i] += 1
    rows = []
    for t in sorted(hours):
        h = hours[t]
        ng = h['ng']
        util = [round(u / ng, 1) for u in h['u']] if ng else []
        occ = [round(100.0 * o / ng, 1) for o in h['o']] if ng else []
        cpu = [round(c / n, 1) if n else None for c, n in zip(h['c'], h['cn'])]
        rows.append([t, h['n'], ng, util, occ, cpu, h['cn']])
    ts = sorted(samples)
    iso = lambda x: datetime.fromtimestamp(x, timezone.utc).strftime('%Y-%m-%dT%H:%M:%SZ')
    return {
        'generated_at': iso(int(datetime.now(timezone.utc).timestamp())),
        'gpu_server': GPU_SERVER,
        'gpu_count': ngpu,
        'cpu_servers': CPU_SERVERS,
        'occupied_mem_mb': OCCUPIED_MEM_MB,
        'interval_min': 15,
        'first_sample': iso(ts[0]),
        'last_sample': iso(ts[-1]),
        'sample_count': len(ts),
        'fields': ['hour_start_utc', 'samples', 'gpu_samples', 'gpu_util_pct', 'gpu_occupied_pct',
                   'cpu_usage_pct', 'cpu_samples'],
        'hours': rows,
    }


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--repo', action='append', required=True, help='git directory to read history from')
    ap.add_argument('--out', required=True)
    a = ap.parse_args()
    result = build(a.repo)
    if result is None:
        print('no snapshots found', file=sys.stderr)
        sys.exit(1)
    try:
        old = json.load(open(a.out))
        same = {k: v for k, v in old.items() if k != 'generated_at'} == \
               {k: v for k, v in result.items() if k != 'generated_at'}
    except (OSError, ValueError):
        same = False
    if same:
        print('usage data unchanged (%d samples)' % result['sample_count'])
        return
    with open(a.out, 'w') as f:
        json.dump(result, f, ensure_ascii=False, separators=(',', ':'))
    print('wrote %s: %d samples, %d hours, %s ~ %s' % (a.out, result['sample_count'], len(result['hours']),
                                                       result['first_sample'], result['last_sample']))


if __name__ == '__main__':
    main()

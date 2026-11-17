#!/usr/bin/env python3
"""Analisis bukti R-A (stage76) — determinisme replay 2× fresh-load + gate + kalibrasi-delta.

Membaca:
  runs/cohort-new/superlist/proof/contract.ra{1,2}.json
  runs/cohort75/pudding-ew/proof/contract.ra{1,2}.json
  runs/stage76-baseline/*.preRA.json (baseline pra-RA)
  spec baru (stdir.json) — keberadaan gate per transisi
Keluaran:
  runs/stage76-ra-summary.json + ringkasan ke stdout.

Kriteria tutup R-A (papan §3):
  1. kontrak + implementasi  (commit 88fd7d5/fa6d335)
  2. replay 2× fresh-load deterministik pada superlist & pudding-ew + bukti gate
  3. kalibrasi-delta: two26 verdict tak berubah
"""
import json, sys

def load(path):
    try:
        return json.load(open(path))
    except Exception as error:
        return {'_error': str(error)}

def interaction_signature(contract):
    checks = [c for c in contract.get('checks', []) if str(c.get('name', '')).startswith('interaction')]
    return [(c['name'], c['status']) for c in checks], checks

def summary_site(name, dir_):
    out = {'site': name}
    for run in (1, 2):
        contract = load(f'{dir_}/proof/contract.ra{run}.json')
        if '_error' in contract:
            out[f'run{run}'] = {'error': contract['_error']}
            continue
        sig, checks = interaction_signature(contract)
        out[f'run{run}'] = {
            'verdict': contract.get('summary', {}).get('verdict'),
            'pass': contract.get('summary', {}).get('pass'),
            'fail': contract.get('summary', {}).get('fail'),
            'unverified': contract.get('summary', {}).get('unverified'),
            'interaction': sig,
            'gateEvidence': [c['detail'][:90] for c in checks if 'gate' in str(c.get('detail', '')).lower()][:4],
        }
    r1, r2 = out.get('run1', {}), out.get('run2', {})
    out['deterministic'] = (
        'interaction' in r1 and 'interaction' in r2 and r1['interaction'] == r2['interaction']
    )
    return out

def main():
    result = {
        'superlist': summary_site('superlist', 'runs/cohort-new/superlist'),
        'pudding-ew': summary_site('pudding-ew', 'runs/cohort75/pudding-ew'),
    }
    # Gate masuk ke spec?
    for site, dir_ in (('superlist', 'runs/cohort-new/superlist'), ('pudding-ew', 'runs/cohort75/pudding-ew')):
        spec = load(f'{dir_}/stdir.json')
        graphs = spec.get('interactions', []) if isinstance(spec, dict) else []
        edges = len(graphs and graphs[0].get('transitions', []) or [])
        gated = sum(1 for g in graphs for t in g.get('transitions', []) if t.get('gate'))
        result[site]['spec'] = {
            'graphs': len(graphs),
            'edges': edges,
            'edgesWithGate': gated,
            'initialGate': any(g.get('initialGate') for g in graphs),
        }
    # Kalibrasi-delta two26
    pre = load('runs/stage76-baseline/ref-two26.contract.preRA.json')
    post = load('runs/demo/ref-two26/proof/contract.ra.json')
    if '_error' not in pre and '_error' not in post:
        pre_checks = [(c['name'], c['status']) for c in pre.get('checks', [])]
        post_checks = [(c['name'], c['status']) for c in post.get('checks', [])]
        result['two26-calibration'] = {
            'verdictPre': pre.get('summary', {}).get('verdict'),
            'verdictPost': post.get('summary', {}).get('verdict'),
            'identical': pre_checks == post_checks,
            'deltaChecks': [
                {'name': a[0], 'pre': a[1], 'post': b[1]}
                for a, b in zip(pre_checks, post_checks) if a != b
            ][:10],
        }
    json.dump(result, open('runs/stage76-ra-summary.json', 'w'), indent=2)
    print(json.dumps(result, indent=2)[:3000])

if __name__ == '__main__':
    sys.exit(main())

/**
 * STAGE73 — Sampling audit kohor (stratifikasi per situs/akar/alasan; seed tetap).
 * DitETAPKAN SEBELUM penilaian (disiplin lock).
 * Pemakaian: npx tsx scripts/stage73-audit-sample.ts
 * Output: runs/stage73/cohort/audit-sample.json
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { diagnoseAnchorFlow } from '../src/eval/vai-diagnostics.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const COHORT = path.join(ROOT, 'runs', 'stage73', 'cohort');
const readJson = (p: string): any => JSON.parse(fs.readFileSync(p, 'utf8'));

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function pick<T>(rng: () => number, arr: T[], n: number): T[] {
  const copy = [...arr];
  const out: T[] = [];
  while (out.length < n && copy.length > 0) out.push(copy.splice(Math.floor(rng() * copy.length), 1)[0]!);
  return out;
}

function main(): void {
  const rng = mulberry32(20261001); // seed tetap
  const cases: Array<{ caseId: string; group: 'confirmed' | 'bk'; pair: string; id: string; note: string }> = [];
  const SITES = ['locomotive', 'cuberto', 'pudding-ew', 'lume-land', 'howvideo', 'overreacted', 'brittanychiang'];

  for (const slug of SITES) {
    const refPath = path.join(COHORT, slug, 'ref-attempt-1', 'trace.json');
    const candPath = path.join(COHORT, slug, 'candidate', 'probe-1', 'trace.json');
    if (!fs.existsSync(refPath) || !fs.existsSync(candPath)) continue;

    const reference = readJson(refPath);
    const candidate = readJson(candPath);
    const pair = `cohort:${slug}`;

    // Klasifikasi per elemen (singleton; untuk STRATIFIKASI saja).
    const confirmed: string[] = [];
    const bk: string[] = [];
    for (const el of reference.elements) {
      const { coverage } = diagnoseAnchorFlow(
        { ...reference, elements: [el] },
        { ...candidate, elements: candidate.elements.filter((e: any) => e.id === el.id) },
        { confirm: true, evidence: 'pvo' },
      );
      if (coverage.relevant === 0) continue;
      if (coverage.confirmedClean > 0) confirmed.push(el.id);
      else if (coverage.evidenceInsufficient > 0) bk.push(el.id);
    }

    // Stratifikasi per akar (3 segmen pertama q-path).
    const byRoot = (ids: string[]): Map<string, string[]> => {
      const m = new Map<string, string[]>();
      for (const id of ids) {
        const root = id.split('.').slice(0, 3).join('.');
        m.set(root, [...(m.get(root) ?? []), id]);
      }
      return m;
    };

    // Sample confirmed: min 4 per situs (stratified per akar, tanpa pengembalian).
    const confRoots = byRoot(confirmed);
    const picked: string[] = [];
    const roots = [...confRoots.keys()].sort();
    for (let i = 0; picked.length < Math.min(4, confirmed.length) && i < 100; i++) {
      const root = roots[i % roots.length]!;
      const pool = (confRoots.get(root) ?? []).filter((x) => !picked.includes(x));
      if (pool.length === 0) continue;
      picked.push(...pick(rng, pool, 1));
    }
    for (const id of picked) cases.push({ caseId: `B:${slug}:${id}`, group: 'confirmed', pair, id, note: `confirmed (akar ${id.split('.').slice(0, 3).join('.')})` });

    // Sample BK: semua (biasanya sedikit) atau min 3.
    const bkPicked = pick(rng, bk, Math.min(3, bk.length));
    for (const id of bkPicked) cases.push({ caseId: `C:${slug}:${id}`, group: 'bk', pair, id, note: 'BK murni' });

    console.log(`${slug}: confirmed=${confirmed.length} (sampled ${picked.length}), bk=${bk.length} (sampled ${bkPicked.length})`);
  }

  const out = {
    generatedAt: new Date().toISOString(),
    seed: 20261001,
    noReplacement: true,
    counts: {
      confirmed: cases.filter((c) => c.group === 'confirmed').length,
      bk: cases.filter((c) => c.group === 'bk').length,
      total: cases.length,
    },
    uniquePairElements: new Set(cases.map((c) => `${c.pair}::${c.id}`)).size,
    cases,
  };
  fs.writeFileSync(path.join(COHORT, 'audit-sample.json'), JSON.stringify(out, null, 2));
  console.log(`\nTotal: ${out.counts.total} kasus (${out.counts.confirmed} confirmed + ${out.counts.bk} BK)`);
  console.log(`→ ${path.join(path.relative(ROOT, COHORT), 'audit-sample.json')}`);
}

main();

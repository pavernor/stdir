/**
 * Evaluasi END-TO-END pada data nyata:
 *   referensi = runs/demo/wearecollins-v3/trace.json (ProbeOutput, hasil bridge v3)
 *   kandidat  = /tmp/opencode/gen_trace.json (dump halaman generated :4196)
 *
 * Menjalankan: (1) evaluateSpatiotemporalV3 (metrik baru), (2) computeKVF
 * (metrik lama, pembanding), (3) DTW per-elemen untuk elemen kunci.
 */
import fs from 'fs-extra';
import {
  buildSpatialGraph,
  computeEPR,
  computeSTDTW,
  evaluateSpatiotemporalV3,
} from '../../src/eval/metrics-v3.js';
import type { KinematicVector11D, SpatialNode, TrajectorySample } from '../../src/eval/metrics-v3.js';
import { computeKVF } from '../../src/eval/metrics.js';
import type { DenseScrollSample, ProbeOutput, ScrollState } from '../../src/probe/types.js';

// PENTING: probe v2 (Playwright) menulis trace.json di direktori yang sama dan
// pernah menimpa trace bridged → pakai nama khusus + fallback eksplisit.
const REF = fs.existsSync('runs/demo/wearecollins-v3/trace-bridged.json')
  ? 'runs/demo/wearecollins-v3/trace-bridged.json'
  : 'runs/demo/wearecollins-v3/trace.json';
const GEN = process.argv[2] ?? '/tmp/opencode/gen_trace.json';

// ── dekomposisi matrix (port dari legacy_bridge.py) ─────────────────────────
function decompose(m: number[]): { t: number[]; s: number[]; r: number[] } {
  const R = [0, 1, 2, 3].map((r) => [0, 1, 2, 3].map((c) => m[c * 4 + r]!));
  if (Math.abs(R[3]![3]!) > 1e-12 && Math.abs(R[3]![3]! - 1) > 1e-12) {
    const w = R[3]![3]!;
    for (const row of R) for (let i = 0; i < 4; i++) row[i] = row[i]! / w;
  }
  const t = [R[0]![3]!, R[1]![3]!, R[2]![3]!];
  const row = [R[0]!.slice(0, 3), R[1]!.slice(0, 3), R[2]!.slice(0, 3)];
  const norm = (v: number[]) => Math.sqrt(v.reduce((a, b) => a + b * b, 0));
  let sx = norm(row[0]!) || 1;
  row[0] = row[0]!.map((v) => v / sx);
  let kxy = row[0]!.reduce((a, b, i) => a + b * row[1]![i]!, 0);
  row[1] = row[1]!.map((v, i) => v - row[0]![i]! * kxy);
  const sy = norm(row[1]!) || 1;
  row[1] = row[1]!.map((v) => v / sy);
  kxy /= sy;
  let kxz = row[0]!.reduce((a, b, i) => a + b * row[2]![i]!, 0);
  row[2] = row[2]!.map((v, i) => v - row[0]![i]! * kxz);
  let kyz = row[1]!.reduce((a, b, i) => a + b * row[2]![i]!, 0);
  row[2] = row[2]!.map((v, i) => v - row[1]![i]! * kyz);
  const sz = norm(row[2]!) || 1;
  row[2] = row[2]!.map((v) => v / sz);
  const deg = (x: number) => (x * 180) / Math.PI;
  const clamp = (x: number) => Math.max(-1, Math.min(1, x));
  let r = [deg(Math.atan2(row[2]![1]!, row[2]![2]!)), deg(Math.asin(clamp(-row[2]![0]!))), deg(Math.atan2(row[1]![0]!, row[0]![0]!))];
  let s = [sx, sy, sz];
  // Match legacy_bridge.py extraction of sx=-1, sy=-1, sz=-1, rx=-180
  if (Math.abs(Math.abs(r[0]) - 180) < 1e-3 && Math.abs(Math.abs(r[2]) - 180) < 1e-3) {
    s = [-s[0], -s[1], -s[2]];
    r = [-180, 0, 0];
  }
  return {
    t,
    s,
    r,
  };
}

function parseMatrix(value: string | null): number[] | null {
  if (!value || !value.includes('matrix')) return null;
  const body = value.slice(value.indexOf('(') + 1, value.lastIndexOf(')'));
  const nums = body.split(',').map((x) => Number.parseFloat(x.trim()));
  if (nums.length === 16) return nums;
  if (nums.length === 6) {
    const [a, b, c, d, e, f] = nums as number[];
    return [a!, b!, 0, 0, c!, d!, 0, 0, 0, 0, 1, 0, e!, f!, 0, 1];
  }
  return null;
}

function clipReveal(clip?: string | null): number | undefined {
  if (!clip) return 1;
  const m = /inset\(([^)]*)\)/.exec(clip);
  if (!m) return 1;
  // Replace calc(...) with a dummy "0px" to avoid split issues
  const cleanHead = m[1]!.split(' round ')[0]!.replace(/calc\([^)]+\)/g, '0px').trim();
  const head = cleanHead.split(/\s+/);
  const top = Number.parseFloat(head[0] ?? '0');
  const bottom = Number.parseFloat(head[2] ?? String(top));
  if (Number.isNaN(top) || Number.isNaN(bottom)) return 1;
  const closed = Math.max(Math.max(0, Math.min(1, top / 100)), Math.max(0, Math.min(1, -bottom / 100)));
  return Math.max(0, Math.min(1, 1 - closed));
}

// Interpolasi scrollLeft dari seri hx bridge pada progress sampel — sebelumnya
// di-hardcode 0 sehingga FROZEN_CONTAINER_F6 tidak mungkin terpicu.
function hxAt(hx: Record<string, [number, number][]> | undefined, progress: number): number {
  if (!hx) return 0;
  let series: [number, number][] | undefined;
  for (const s of Object.values(hx)) if (!series || s.length > series.length) series = s;
  if (!series || series.length < 2) return 0;
  const pos = Math.max(0, Math.min(1, progress)) * (series.length - 1);
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  const sl0 = series[lo]![0]!;
  const sl1 = series[hi]![0]!;
  return sl0 + (sl1 - sl0) * (pos - lo);
}

function vec(ax: { t?: number[]; s?: number[]; r?: number[] } | null | undefined, o: number, clip?: string | null, hx?: number): KinematicVector11D {
  return {
    tx: ax?.t?.[0] ?? 0, ty: ax?.t?.[1] ?? 0, tz: ax?.t?.[2] ?? 0,
    sx: ax?.s?.[0] ?? 1, sy: ax?.s?.[1] ?? 1, sz: ax?.s?.[2] ?? 1,
    rx: ax?.r?.[0] ?? 0, ry: ax?.r?.[1] ?? 0, rz: ax?.r?.[2] ?? 0,
    opacity: o, hx: hx ?? 0, clipReveal: clipReveal(clip),
  };
}

// ── muat ────────────────────────────────────────────────────────────────────
const ref = fs.readJsonSync(REF) as ProbeOutput;
const gen = fs.readJsonSync(GEN) as { docH: number; maxScroll: number; samples: Array<{ y: number; progress: number; nodes: Record<string, any> }> };

const genIds = new Set(Object.keys(gen.samples[0]!.nodes));
const refById = new Map(ref.elements.map((e) => [e.id, e]));

// subset: prioritas elemen ber-motion (ax/trig/hx) + heading/media + kartu shelf
const score = (e: ProbeOutput['elements'][number]): number => {
  const ax = e.states.some((s) => s.ax);
  return (e.ax ? 4 : 0) + (e.trig ? 3 : 0) + (e.hx ? 3 : 0) + (e.media ? 2 : 0) + (e.role === 'heading' ? 2 : 0) + (e.clip ? 1 : 0) + (ax ? 2 : 0) + (e.states.length > 50 ? 1 : 0);
};
const shared = ref.elements
  .filter((e) => genIds.has(e.id) && e.states.length >= 2)
  .sort((a, b) => score(b) - score(a));
const pick = shared.slice(0, 48);
console.log(`elemen referensi=${ref.elements.length}, kandidat=${genIds.size}, bersama=${shared.length}, dipakai=${pick.length}`);

const refNodes: SpatialNode[] = [];
const genNodes: SpatialNode[] = [];
const refTraj: TrajectorySample[] = [];
const genTraj: TrajectorySample[] = [];

for (const e of pick) {
  const first = e.states[0]!;
  refNodes.push({ id: e.id, tag: e.tag, x: e.rect[0], y: e.rect[1], w: e.rect[2], h: e.rect[3], textAlign: e.ta, clipPath: e.clip, text: e.text,
                  color: (e.style as { c?: string } | undefined)?.c, bgColor: (e.style as { bg?: string } | undefined)?.bg,
                  fontFamily: (e.style as { ff?: string } | undefined)?.ff,
                  fontSize: (e.style as { fs?: number } | undefined)?.fs !== undefined ? `${(e.style as { fs?: number }).fs}px` : undefined,
                  fontWeight: (e.style as { fw?: number } | undefined)?.fw !== undefined ? String((e.style as { fw?: number }).fw) : undefined });
  const refStates = [...e.states];
  // Konvensi halaman generated: nilai pivot pertama DITAHAN sejak progress 0.
  // Trajektori referensi dipadankan (jika state pertama mulai > 0) supaya DTW
  // membandingkan konvensi yang sama (kalau tidak: 5 sampel vs 187 sampel).
  if (refStates.length > 0 && (refStates[0]?.s ?? 0) > 1e-6) {
    refStates.unshift({ ...refStates[0]!, s: 0 } as (typeof refStates)[number]);
  }
  for (const s of refStates) {
    const ax = s.ax ?? (s.t ? (() => { const m = parseMatrix(s.t!); return m ? decompose(m) : null; })() : null);
    refTraj.push({ scrollProgress: s.s, targetId: e.id, vector: vec(ax as any, s.o ?? 1, s.clip ?? null, hxAt(e.hx, s.s)) });
  }

  const g0 = gen.samples[0]!.nodes[e.id]!;
  genNodes.push({ id: e.id, tag: e.tag, x: g0.x, y: g0.y, w: g0.w, h: g0.h, textAlign: g0.ta, clipPath: g0.clip ?? undefined, text: e.text,
                  color: g0.col ?? undefined, bgColor: g0.bg ?? undefined,
                  fontFamily: g0.ff ?? undefined,
                  fontSize: g0.fs !== undefined ? `${g0.fs}px` : undefined,
                  fontWeight: g0.fw ?? undefined });
                  
  const minProgress = e.states[0].s;
  const maxProgress = e.states[e.states.length - 1].s;
  for (const sample of gen.samples) {
    if (sample.progress < minProgress || sample.progress > maxProgress) continue;
    const n = sample.nodes[e.id];
    if (!n) continue;
    const m = parseMatrix(n.t);
    const ax = m ? decompose(m) : null;
    genTraj.push({ scrollProgress: sample.progress, targetId: e.id, vector: vec(ax, n.o ?? 1, n.clip ?? null, n.sl ?? 0) });
  }

  // h-pass dump: scroller horizontal native — trajektori hx (scrollLeft) untuk
  // elemen yang punya sweep, menutup false-fire FROZEN_CONTAINER_F6 (gen
  // scrollable tapi tak pernah discroll selama sampling vertikal).
  const hsamples = (gen as { hsamples?: Array<{ id: string; maxSl: number; frames: Array<{ sl: number; nodes: Record<string, { x: number; sl?: number }> }> }> }).hsamples ?? [];
  for (const h of hsamples) {
    if (!genIds.has(h.id) || h.maxSl <= 0) continue;
    for (const f of h.frames) {
      const own = f.nodes[h.id];
      if (!own?.sl) continue;
      genTraj.push({ scrollProgress: f.sl / h.maxSl, targetId: h.id, vector: vec(null, 1, null, own.sl) });
    }
  }
}

// ── 1. metrik v3 ────────────────────────────────────────────────────────────
const report = evaluateSpatiotemporalV3({ refNodes, genNodes, refTraj, genTraj });
console.log('\n── evaluateSpatiotemporalV3 (metrik baru)');
console.log(`   skor=${report.fidelity_score}  verdict=${report.verdict}`);
console.log(`   EPR=${report.topological_evaluation.epr} (${report.topological_evaluation.preserved_edges}/${report.topological_evaluation.total_edges} edge, rusak ${report.topological_evaluation.broken_count})`);
console.log(`   DTW cost=${report.kinematic_evaluation.dtw_cost}  corridor_exceeded=${report.kinematic_evaluation.corridor_exceeded}`);
console.log(`   appearance: color_fidelity=${report.appearance_evaluation.color_fidelity} typo_fidelity=${report.appearance_evaluation.typography_fidelity ?? 'N/A'} (violations ${report.appearance_evaluation.violations.length})`);
// Proyeksi ternormalisasi: DTW cost adalah AKUMULASI atas panjang jalur; tanpa
// normalisasi, trajektori yang sudah bagus pun tetap menghukum skor.
{
  const dtw = computeSTDTW(refTraj, genTraj);
  const meanCost = dtw.pathLength > 0 ? dtw.dtwCost / dtw.pathLength : dtw.dtwCost;
  const alpha = 0.4, beta = 0.2, lambda = 0.5;
  const scoreNorm = alpha * report.topological_evaluation.epr
    + (1 - alpha - beta) * Math.exp(-lambda * meanCost)
    + beta * report.appearance_evaluation.color_fidelity;
  console.log(`   DTW path=${dtw.pathLength} → cost/langkah=${meanCost.toFixed(6)}`);
  console.log(`   skor ternormalisasi (proyeksi) = ${Math.round(scoreNorm * 1000) / 1000}`);
}
const viol = [...report.topological_evaluation.violations, ...report.kinematic_evaluation.violations];
console.log(`   diagnosis (${viol.length}):`);
const uniq = new Map<string, number>();
for (const v of viol) uniq.set(`${v.type} | ${v.diagnosis}`, (uniq.get(`${v.type} | ${v.diagnosis}`) ?? 0) + 1);
for (const [key, n] of [...uniq].slice(0, 10)) console.log(`     ×${String(n).padStart(3)}  ${key}`);
console.log('     detail tiap jenis (1 contoh):');
const seen = new Set<string>();
for (const v of viol) {
  if (seen.has(v.type)) continue;
  seen.add(v.type);
  console.log(`       ${v.type}: target=${v.target}`);
  console.log(`         expected=${JSON.stringify(v.expected).slice(0, 110)}`);
  console.log(`         actual  =${JSON.stringify(v.actual).slice(0, 110)}`);
}

// ── 2. metrik lama (KVF) ────────────────────────────────────────────────────
const candidate: DenseScrollSample[] = gen.samples.map((s) => {
  const states: Record<string, ScrollState> = {};
  for (const [id, n] of Object.entries(s.nodes)) {
    states[id] = {
      scrollProgress: s.progress, viewportY: s.y, viewportX: 0,
      width: n.w, height: n.h, opacity: n.o, transformMatrix: n.t,
      isPinned: false, isVisible: true,
    };
  }
  return { progress: s.progress, actualY: s.y, maxScroll: gen.maxScroll, states };
});
const kvf = computeKVF(ref, candidate);
console.log('\n── computeKVF (metrik lama, proyeksi 2D)');
console.log(`   skor=${kvf.score}  sampel=${kvf.samples}  cocok=${kvf.hits}`);

// ── 3. DTW per-elemen (siapa yang menyumbang biaya) ─────────────────────────
console.log('\n── DTW per-elemen (10 terburuk):');
const perElement: Array<{ id: string; cost: number }> = [];
for (const e of pick) {
  const r = refTraj.filter((s) => s.targetId === e.id);
  const g = genTraj.filter((s) => s.targetId === e.id);
  if (r.length < 2 || g.length < 2) continue;
  const cost = computeSTDTW(r, g).dtwCost;
  console.log(`[DEBUG] ${e.id} refLen=${r.length} genLen=${g.length} cost=${cost}`);
  perElement.push({ id: e.id, cost });
}
perElement.sort((a, b) => b.cost - a.cost);
for (const p of perElement.slice(0, 10)) console.log(`   ${p.id.slice(0, 44).padEnd(46)} ${p.cost.toFixed(2)}`);
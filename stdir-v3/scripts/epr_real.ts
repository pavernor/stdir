/**
 * Uji EPR pada data NYATA: 9 kartu `.card__inner` shelf COLLINS
 * (referensi dari trace v3) vs 9 node yang sama di render playground :4196.
 * Bukan skenario sintetis — ini render rusak hasil run 2026-09-23.
 */
import fs from 'fs-extra';
import { buildSpatialGraph, computeEPR } from '../../src/eval/metrics-v3.js';
import type { SpatialNode } from '../../src/eval/metrics-v3.js';

const ref = fs.readJsonSync('/tmp/opencode/ref_cards.json') as SpatialNode[];
const gen = fs.readJsonSync('/tmp/opencode/gen_cards.json') as SpatialNode[];

const refGraph = buildSpatialGraph(ref);
const genGraph = buildSpatialGraph(gen);
const res = computeEPR(refGraph, genGraph);

const short = (id: string) => id.replace(/^q/, '').split('.').slice(-2).join('.');

console.log(`referensi : ${ref.length} node, ${res.totalRefEdges} edge`);
console.log(`generated : ${gen.length} node, ${genGraph.edges.size} edge`);
console.log(`EPR       : ${res.epr}  (edge hilang ${res.brokenEdges.length}, edge baru ${res.novelEdges.length})`);
console.log('contoh relasi referensi yang HILANG di render:');
for (const e of res.brokenEdges.slice(0, 6)) {
  console.log(`  - ${short(e.source)} --${e.relation}--> ${short(e.target)}`);
}
console.log('contoh relasi BARU (tak ada di referensi):');
for (const e of res.novelEdges.slice(0, 4)) {
  console.log(`  + ${short(e.source)} --${e.relation}--> ${short(e.target)}`);
}
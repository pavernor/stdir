/** Bandingkan rect hero (q0.1.0.0.1.0.4.x) referensi vs generated + state-nya. */
import { readFileSync } from 'node:fs';
const ref = JSON.parse(readFileSync('runs/demo/wearecollins-v3/trace.json', 'utf8'));
const gen = JSON.parse(readFileSync('/tmp/opencode/gen_trace.json', 'utf8'));
const ids = ref.elements.filter((e: any) => e.id.startsWith('q0.1.0.0.1.0.4')).map((e: any) => e.id);
for (const id of ids) {
  const e = ref.elements.find((x: any) => x.id === id);
  if (!e) continue;
  const nodes = e.states.map((s: any) => ({ s: s.s, ax: s.ax, lm: s.lm, clip: !!s.clip, sz: s.sz }));
  const withAx = nodes.filter((n: any) => n.ax).length;
  const lmLast = [...nodes].reverse().find((n: any) => n.lm)?.lm;
  const szMax = nodes.reduce((m: any, n: any) => n.sz ? [Math.max(m[0], n.sz[0]), Math.max(m[1], n.sz[1])] : m, [e.rect[2], e.rect[3]]);
  const g0 = gen.samples[0].nodes[id];
  console.log(`${id.slice(0, 36).padEnd(37)} tag=${e.tag.padEnd(7)} ta=${String(e.ta).padEnd(6)} refRect=${JSON.stringify(e.rect)}`);
  console.log(`   states=${e.states.length} ber-ax=${withAx} lmTerakhir=${JSON.stringify(lmLast)} szMax=${JSON.stringify(szMax)}`);
  console.log(`   gen(0) x=${g0?.x} y=${g0?.y} w=${g0?.w} h=${g0?.h}`);
}

/** Bandingkan trajektori ref vs gen untuk elemen yang paling bermasalah. */
import { readFileSync } from 'node:fs';
const ref = JSON.parse(readFileSync('runs/demo/wearecollins-v3/trace.json', 'utf8'));
const gen = JSON.parse(readFileSync('/tmp/opencode/gen_trace.json', 'utf8'));
for (const id of ['q0.1.0.0.1.0.4.0.0.1', 'q0.1.0.0.1.0.1.0.0.1']) {
  const e = ref.elements.find((x: any) => x.id === id);
  console.log(`\n== ${id} (tag ${e?.tag}) states=${e?.states.length} span=${e?.states[0]?.s?.toFixed(3)}..${e?.states[e.states.length-1]?.s?.toFixed(3)}`);
  console.log('  progress | ref: ax(sx) o clip | gen: sx o clip');
  for (const p of [0.10, 0.12, 0.14, 0.32, 0.34, 0.36, 0.40]) {
    const rs = e?.states.find((s: any) => Math.abs(s.s - p) < 0.006);
    const gs = gen.samples.find((x: any) => Math.abs(x.progress - p) < 0.006)?.nodes[id];
    const rsx = rs?.ax?.s?.[0] ?? 1;
    const rc = rs?.clip ? 'closed' : 'open';
    const gsx = gs?.t && gs.t.includes('matrix3d') ? Number(gs.t.slice(gs.t.indexOf('(')+1, gs.t.indexOf(')')).split(',')[5]) : (gs?.t?.includes('matrix') ? 1 : 1);
    const gc = gs?.clip ? 'closed' : 'open';
    console.log(`  ${p.toFixed(2)}     | ${String(rsx?.toFixed(4)).padStart(8)} ${String(rs?.o ?? 1).padStart(6)} ${rc.padEnd(7)} | ${String((gsx||1).toFixed(4)).padStart(8)} ${String(gs?.o ?? 1).padStart(6)} ${gc}`);
  }
}

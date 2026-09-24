/** Cek fase F4: ref rx vs gen rx untuk kartu shelf sepanjang progress. */
import { readFileSync } from 'node:fs';

const ref = JSON.parse(readFileSync('runs/demo/wearecollins-v3/trace.json', 'utf8'));
const gen = JSON.parse(readFileSync('/tmp/opencode/gen_trace.json', 'utf8'));
const ID = 'q0.1.0.0.1.0.3.1.0.0';
const e = ref.elements.find((x: any) => x.id === ID);
console.log('progress |  ref rx | clipRef | gen rx');
for (let i = 0; i < e.states.length; i += 20) {
  const s = e.states[i];
  const refRx = Math.round(s.ax?.r?.[0] ?? 0);
  const clip = s.clip ? (/inset\((-?[\d.]+)%/.exec(s.clip)?.[1] ?? '?') : 'none';
  const g = gen.samples.find((x: any) => Math.abs(x.progress - s.s) < 0.004);
  let gRx = 0;
  const n = g?.nodes?.[ID];
  if (n?.t) {
    const m = n.t.slice(n.t.indexOf('(') + 1, n.t.lastIndexOf(')')).split(',').map(Number);
    if (m.length === 16) gRx = Math.round((Math.acos(Math.max(-1, Math.min(1, m[5]))) * 180) / Math.PI);
  }
  console.log(`${s.s.toFixed(3)}    |  ${String(refRx).padStart(4)}° | ${String(clip).padStart(6)} | ${String(gRx).padStart(4)}°`);
}
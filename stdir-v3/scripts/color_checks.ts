/** Uji klaim: parser rgb berspasi (CSS Color 4) + penalti latar palsu. */
import { computeColorDistance } from '../../src/eval/metrics-v3.js';
const cases: Array<[string, string | undefined, string | undefined]> = [
  ['identik', 'rgb(20, 7, 0)', 'rgb(20, 7, 0)'],
  ['spasi (CSS4) vs koma', 'rgb(255 255 255)', 'rgb(255, 255, 255)'],
  ['beda jauh', 'rgb(20, 7, 0)', 'rgb(248, 248, 247)'],
  ['ref undefined, gen dikarang', undefined, 'rgb(0, 0, 0)'],
  ['dua-duanya undefined', undefined, undefined],
];
for (const [label, a, b] of cases) {
  console.log(`${label.padEnd(28)} d=${computeColorDistance(a, b)}`);
}

// Verifikasi cepat: elemen viewport-locked (bukti pvo) harus menjadi fixed.
import { readFileSync } from 'node:fs';
import { buildSTDIR } from '../src/dsl/build-stdir.js';

const tracePath = process.argv[2] ?? '/home/alvn/Documents/Riset/DesignAgent/runs/live-apc11/reference/trace.json';
const trace = JSON.parse(readFileSync(tracePath, 'utf8')) as Parameters<typeof buildSTDIR>[0];
const { spec } = buildSTDIR(trace);

const want = new Set(['elem_1', 'elem_3', 'elem_39', 'elem_40', 'elem_44', 'elem_45', 'elem_193', 'elem_194', 'elem_195', 'elem_196', 'elem_197', 'elem_198', 'elem_199']);
const found = new Map<string, { position?: string; inset?: string }>();
const walk = (node: { id: string; layout?: { position?: string; inset?: string }; children?: unknown[] }): void => {
  if (want.has(node.id)) found.set(node.id, { position: node.layout?.position, inset: node.layout?.inset });
  for (const kid of (node.children ?? []) as typeof node[]) walk(kid);
};
walk(spec.root as never);
for (const id of want) {
  const got = found.get(id);
  console.log(id, got ? `${got.position} ${got.inset}` : '(not in spec)');
}

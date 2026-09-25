#!/usr/bin/env node
/**
 * Tahap 7.4-dev — turunkan spec legacy dari spec kanonik.
 *
 * Arm legacy = jalur P0 generator: field media kanonik dilepas dari setiap
 * node visual (`mediaHost`, `mediaLifecycle`, `mediaPhases`, `mediaLayerIds`)
 * sehingga `react-generator` kembali ke heuristik lama (isMuxPlayerNode /
 * videoPoster). Dipakai scripts/stage74-dev-rerecord.sh untuk mem-build arm
 * legacy dari referensi yang sama (paritas pengukuran antar arm).
 *
 * Pemakaian: node scripts/strip-canonical-media.mjs <stdir.json> <stdir-legacy.json>
 */
import fs from 'node:fs';

const [, , inPath, outPath] = process.argv;
if (!inPath || !outPath) {
  console.error('pemakaian: node scripts/strip-canonical-media.mjs <stdir.json> <stdir-legacy.json>');
  process.exit(1);
}

const CANONICAL_FIELDS = ['mediaHost', 'mediaLifecycle', 'mediaPhases', 'mediaLayerIds'];
const spec = JSON.parse(fs.readFileSync(inPath, 'utf8'));
let stripped = 0;
const walk = (node) => {
  if (node?.visual) {
    for (const field of CANONICAL_FIELDS) {
      if (field in node.visual) {
        delete node.visual[field];
        stripped += 1;
      }
    }
  }
  (node?.children ?? []).forEach(walk);
};
walk(spec.root);
fs.writeFileSync(outPath, JSON.stringify(spec, null, 2));
console.log(`[legacy] ${stripped} field kanonik dilepas -> ${outPath}`);

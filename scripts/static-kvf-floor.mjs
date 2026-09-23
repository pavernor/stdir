#!/usr/bin/env node
/**
 * Nuisance-floor analysis for the direct-baseline kinematics (Fase 4.6).
 *
 * KVF compares candidate element states to reference states at the same scroll
 * progress. A candidate with NO correspondence to the reference (the direct
 * baseline) gets positional/id-collision pairs; a *static* page then matches the
 * reference wherever the reference is itself static at that progress. This
 * script computes that floor directly from the references: for a dense progress
 * grid, compare each reference element's interpolated state to its own first
 * state, and report the fraction of (element, progress) pairs within tolerance.
 *
 * Usage: node scripts/static-kvf-floor.mjs [--only slug1,slug2] [--ref-dir runs/bench]
 */
import fs from 'node:fs';
import path from 'node:path';

const args = process.argv.slice(2);
const option = (name, fallback) => {
  const index = args.indexOf(`--${name}`);
  return index >= 0 && args[index + 1] ? args[index + 1] : fallback;
};
const REF_DIR = option('ref-dir', 'runs/bench');
const only = option('only', '');
const onlySet = new Set(only.split(',').map((value) => value.trim()).filter(Boolean));

const TAU_POS = 14;
const TAU_OPACITY = 0.08;
const TAU_SCALE = 0.04;

const parseMatrix = (value) => {
  if (!value) return null;
  const match = /matrix\(([^)]+)\)/.exec(value);
  if (!match) return null;
  const parts = match[1].split(',').map((part) => Number.parseFloat(part.trim()));
  if (parts.length !== 6 || parts.some((part) => !Number.isFinite(part))) return null;
  return { a: parts[0], b: parts[1], c: parts[2], d: parts[3], e: parts[4], f: parts[5] };
};
const valueOf = (state) => {
  const matrix = parseMatrix(state.t ?? null);
  return {
    x: matrix?.e ?? 0,
    y: matrix?.f ?? 0,
    opacity: state.o ?? 1,
    scale: matrix ? (Math.hypot(matrix.a, matrix.b) + Math.hypot(matrix.c, matrix.d)) / 2 : 1,
  };
};
const valuesMatch = (a, b) =>
  Math.abs(a.y - b.y) <= TAU_POS &&
  Math.abs(a.x - b.x) <= TAU_POS &&
  Math.abs(a.opacity - b.opacity) <= TAU_OPACITY &&
  Math.abs(a.scale - b.scale) <= TAU_SCALE;
const interpolate = (states, progress) => {
  const before = [...states].reverse().find((state) => state.s <= progress);
  const after = states.find((state) => state.s >= progress);
  if (!before || !after) return valueOf(states[0] ?? after ?? before);
  if (before === after) return valueOf(before);
  const span = (after.s - before.s) || 1;
  const t = (progress - before.s) / span;
  const a = valueOf(before);
  const b = valueOf(after);
  return {
    x: a.x + (b.x - a.x) * t,
    y: a.y + (b.y - a.y) * t,
    opacity: a.opacity + (b.opacity - a.opacity) * t,
    scale: a.scale + (b.scale - a.scale) * t,
  };
};

const grid = [];
for (let index = 0; index <= 50; index += 1) grid.push(index / 50);

const slugs = fs.readdirSync(REF_DIR, { withFileTypes: true })
  .filter((entry) => entry.isDirectory() && fs.existsSync(path.join(REF_DIR, entry.name, 'trace.json')))
  .map((entry) => entry.name)
  .filter((slug) => onlySet.size === 0 || onlySet.has(slug));

let totalPairs = 0;
let staticMatches = 0;
const perSite = [];
for (const slug of slugs) {
  const trace = JSON.parse(fs.readFileSync(path.join(REF_DIR, slug, 'trace.json'), 'utf8'));
  let pairs = 0;
  let matches = 0;
  for (const element of trace.elements) {
    if (element.states.length < 2) continue;
    const first = valueOf(element.states[0]);
    for (const progress of grid) {
      pairs += 1;
      if (valuesMatch(interpolate(element.states, progress), first)) matches += 1;
    }
  }
  totalPairs += pairs;
  staticMatches += matches;
  if (pairs > 0) perSite.push({ slug, floor: matches / pairs });
}

perSite.sort((a, b) => a.floor - b.floor);
console.log(`[static-floor] sites=${perSite.length} pairs=${totalPairs} ` +
  `meanFloor=${(staticMatches / Math.max(1, totalPairs)).toFixed(3)} ` +
  `medianSiteFloor=${perSite.length ? perSite[Math.floor(perSite.length / 2)].floor.toFixed(3) : 'n/a'}`);
for (const entry of perSite.slice(0, 5)) console.log(`  lowest: ${entry.slug} ${entry.floor.toFixed(3)}`);
for (const entry of perSite.slice(-5)) console.log(`  highest: ${entry.slug} ${entry.floor.toFixed(3)}`);
const out = {
  generatedAt: new Date().toISOString(),
  definition: 'fraction of (reference element, dense progress) pairs where a static candidate matches the reference state within KVF tolerances',
  sites: perSite,
  meanFloor: Math.round((staticMatches / Math.max(1, totalPairs)) * 1000) / 1000,
};
fs.mkdirSync('runs/eval-v2', { recursive: true });
fs.writeFileSync('runs/eval-v2/static-kvf-floor.json', JSON.stringify(out, null, 2));
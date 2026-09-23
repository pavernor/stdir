#!/usr/bin/env node
/**
 * Re-derive `family` / `weight` / `style` for every captured font entry in the
 * Bench-93 asset manifests from its URL (no re-download). Needed after improving
 * the heuristics in `scripts/sweep-fonts-91.mjs` (e.g. numeric weights such as
 * `clash-display-600.woff2` -> 600) so previously swept manifests stay accurate.
 *
 * Usage: node scripts/repair-font-meta.mjs
 */
import { existsSync } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { inferFontMeta } from './sweep-fonts-91.mjs';

const BASE = 'runs/bench';

async function main() {
  const entries = await fs.readdir(BASE, { withFileTypes: true });
  let manifests = 0;
  let updated = 0;
  let fonts = 0;

  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const manifestPath = path.join(BASE, entry.name, 'assets', 'manifest.json');
    if (!existsSync(manifestPath)) continue;
    let manifest;
    try {
      manifest = JSON.parse(await fs.readFile(manifestPath, 'utf8'));
    } catch {
      continue;
    }
    if (!Array.isArray(manifest.fonts) || manifest.fonts.length === 0) continue;
    manifests += 1;
    let changed = false;
    for (const font of manifest.fonts) {
      fonts += 1;
      const meta = inferFontMeta(font.url ?? '');
      const family = font.family && font.family.trim().length > 0 ? font.family : meta.family;
      if (font.weight !== meta.weight || font.style !== meta.style || font.family !== family) {
        font.weight = meta.weight;
        font.style = meta.style;
        font.family = family;
        changed = true;
        updated += 1;
      }
    }
    if (changed) {
      manifest.repairedAt = new Date().toISOString();
      await fs.writeFile(manifestPath, JSON.stringify(manifest, null, 2));
    }
  }
  console.log(`[repair] manifests=${manifests} font entries=${fonts} updated=${updated}`);
}

void main().catch((error) => {
  console.error(`[repair] fatal: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
});
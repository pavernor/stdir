#!/usr/bin/env node
/**
 * R-B tool (stage76): remux intermediate media (HLS `.m3u8`, `.mov`) yang
 * sudah tertangkap di kohort LAMA menjadi mp4 decodable offline, tanpa
 * re-probe situs. Kebijakan: docs/STAGE76_R-B_MEDIA_DECODE.md.
 *
 *   node scripts/stage76-rb-remux.mjs --spec-dir runs/cohort75/howvideo
 *
 * Aksi:
 *   1. target = entri manifest media ber-path .m3u8/.mov + URL unresolved
 *      coverage yang cocok (idempoten: remux hasil lama dilewati);
 *   2. ffmpeg -c copy → assets/media/<hash12>_<base>.mp4 (batas 30 MiB);
 *   3. ffprobe verifikasi codec → laporan decode per aset;
 *   4. manifest: entri baru {decode:'remuxed', sourceUrl}; unresolved yang
 *      berhasil diremux dikeluarkan dari daftar; coverage membawa ringkasan
 *      decode {native, remuxed, intermediate, unsupported}.
 */
import fs from 'fs-extra';
import path from 'path';
import { remuxToMp4, probeStreams, remuxAssetName } from '../src/probe/media-remux.js';

const args = process.argv.slice(2);
const specDir = args[args.indexOf('--spec-dir') + 1];
if (!specDir) { console.error('[rb-remux] --spec-dir wajib'); process.exit(1); }

const manifestPath = path.join(specDir, 'assets', 'manifest.json');
const coveragePath = path.join(specDir, 'assets', 'coverage.json');
const manifest = await fs.pathExists(manifestPath) ? await fs.readJson(manifestPath) : { media: [] };
const coverage = await fs.pathExists(coveragePath) ? await fs.readJson(coveragePath) : {};

const intermediateRE = /\.(m3u8|mov)(?:[?#]|$)/i;
const targets = new Set();
for (const entry of manifest.media ?? []) if (intermediateRE.test(entry.path) || intermediateRE.test(entry.url ?? '')) targets.add(entry.url);
for (const unresolved of coverage.unresolved ?? []) if (intermediateRE.test(unresolved.url ?? '')) targets.add(unresolved.url);

console.log(`[rb-remux] ${specDir}: ${targets.size} target remux`);
const report = [];
const resolvedUnresolved = [];
for (const url of targets) {
  const name = remuxAssetName(url);
  const relative = path.posix.join('assets', 'media', name);
  const outAbs = path.join(specDir, relative);
  const already = (manifest.media ?? []).find((entry) => entry.decode === 'remuxed' && entry.path === relative);
  let result;
  if (already && await fs.pathExists(outAbs)) {
    result = { ok: true, bytes: already.bytes, why: 'idempotent (sudah ada)' };
  } else {
    result = await remuxToMp4(url, outAbs);
  }
  const streams = result.ok ? await probeStreams(outAbs) : {};
  report.push({ url, ok: result.ok, bytes: result.bytes ?? null, why: result.why ?? null, path: result.ok ? relative : null, streams });
  if (result.ok) {
    if (!already) (manifest.media ??= []).push({ url, path: relative, bytes: result.bytes ?? 0, decode: 'remuxed', sourceUrl: url });
    const unresolvedEntry = (coverage.unresolved ?? []).find((entry) => entry.url === url);
    if (unresolvedEntry) { resolvedUnresolved.push(url); coverage.unresolved = coverage.unresolved.filter((entry) => entry.url !== url); }
    console.log(`[rb-remux]   OK  ${url.slice(0, 90)} -> ${relative} (${streams.codecVideo ?? '?'}/${streams.codecAudio ?? '-'}, ${streams.durationSec ? streams.durationSec.toFixed(1) + 's' : '?'})`);
  } else {
    console.log(`[rb-remux]   GAGAL ${url.slice(0, 90)}: ${result.why}`);
  }
}
// Tandai intermediate .ts sebagai provenance (tidak pernah terikat halaman).
for (const entry of manifest.media ?? []) {
  if (/\.[t]s(?:$|\?)/i.test(entry.path) && !entry.decode) entry.decode = 'intermediate';
}

await fs.writeJson(manifestPath, manifest, { spaces: 2 });
coverage.decode = {
  ...coverage.decode,
  remuxedAt: new Date().toISOString(),
  summary: {
    native: (manifest.media ?? []).filter((entry) => !entry.decode && !/\.[t]s(?:$|\?)/i.test(entry.path)).length,
    remuxed: (manifest.media ?? []).filter((entry) => entry.decode === 'remuxed').length,
    intermediate: (manifest.media ?? []).filter((entry) => entry.decode === 'intermediate').length,
    unsupported: report.filter((entry) => !entry.ok).length,
    unresolvedResolvedByRemux: resolvedUnresolved.length,
  },
};
await fs.writeJson(coveragePath, coverage, { spaces: 2 });
await fs.writeJson(path.join(specDir, 'assets', 'decode-report.json'), { specDir, report }, { spaces: 2 });
console.log(`[rb-remux] selesai: ${report.filter((r) => r.ok).length}/${report.length} remux sukses — manifest+coverage diperbarui`);

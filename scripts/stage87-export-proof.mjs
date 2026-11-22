#!/usr/bin/env node
/** STAGE87 — Bukti 1-perintah `npm run export:app` + bundler media 5-kanal penuh
 *  Menguji 3 aplikasi produksi standalone (build Vite + verifikasi offline ×2):
 *  1) howvideo  : 37+ gambar + canvasFrames 5-fase + font tertangkap
 *  2) locomotive: trace kohor mentah + --auto-scene (fallback jujur band) + 200 DOM node + media
 *  3) door-dennis: hybrid DOM + 3D WebGL SceneStage live + responsive 390px
 *  Output: runs/stage87-export/proof.json
 */
import path from 'node:path';
import fs from 'fs-extra';
import { spawn } from 'node:child_process';

const OUT = path.resolve('runs/stage87-export');

const run = (cmd, args) => new Promise((resolve, reject) => {
  const child = spawn(cmd, args, { stdio: 'inherit' });
  child.on('error', reject);
  child.on('close', (code) => (code === 0 ? resolve() : reject(new Error(`${cmd} ${args.join(' ')} exit ${code}`))));
});

const CASES = [
  {
    name: 'howvideo_fullMedia',
    args: ['--spec', 'runs/cohort75/howvideo/stdir.json', '--build', '--verify-offline'],
    expectScene: null,
  },
  {
    name: 'locomotive_autoScene',
    args: ['--trace', 'runs/cohort75/locomotive/trace.json', '--auto-scene', '--build', '--verify-offline'],
    expectScene: 'band',
  },
  {
    name: 'doordennis_hybrid3D',
    args: ['--spec', 'runs/bench2/door-dennis/stdir.json', '--scene-ir', 'playground-r3f/public/scene-ir-doordennis-3d.json', '--build', '--verify-offline'],
    expectScene: '3d-mesh',
  },
];

async function main() {
  await fs.emptyDir(OUT);
  const results = {};

  for (const c of CASES) {
    console.log(`\n[s87] === ${c.name} ===`);
    const appDir = path.join(OUT, c.name);
    await run('npx', ['tsx', 'src/compiler/export-app.ts', ...c.args, '--out', appDir]);
    const manifest = await fs.readJson(path.join(appDir, 'export-manifest.json'));
    const ov = manifest.offlineVerification;
    const pass = manifest.built === true
      && manifest.mediaAudit.missing.length === 0
      && (c.expectScene === null ? manifest.scene === null : manifest.scene?.mode === c.expectScene)
      && Boolean(ov?.ok)
      && Boolean(ov?.deterministic);
    results[c.name] = {
      pass,
      mediaAudit: manifest.mediaAudit,
      fonts: manifest.fonts,
      scene: manifest.scene,
      offlineOk: ov?.ok ?? false,
      deterministic: ov?.deterministic ?? false,
      desktop: ov?.run1?.desktop ?? null,
      mobile390: ov?.run1?.mobile390 ?? null,
    };
    console.log(
      `[s87] ${c.name}: pass=${pass} media=${manifest.mediaAudit.copied}/${manifest.mediaAudit.referenced} ` +
      `(missing=${manifest.mediaAudit.missing.length}) scene=${manifest.scene?.mode ?? 'none'} ` +
      `offline=${ov?.ok} det=${ov?.deterministic} spill390=${((ov?.run1?.mobile390?.spillRate ?? 0) * 100).toFixed(1)}%`,
    );
  }

  const allPass = Object.values(results).every((r) => r.pass);
  await fs.writeJson(path.join(OUT, 'proof.json'), { generatedAt: new Date().toISOString(), allPass, results }, { spaces: 2 });
  console.log(`\n[s87] allPass=${allPass} -> runs/stage87-export/proof.json`);
  if (!allPass) process.exitCode = 1;
}

main().catch((err) => { console.error('[s87] fatal:', err); process.exitCode = 1; });

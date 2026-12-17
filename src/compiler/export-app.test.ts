import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import fs from 'fs-extra';
import { resolveBuildCacheNodeModules, viteBinPath } from './build-cache.js';
import type { STDIRSpec } from '../dsl/types.js';

console.log('[test] Starting export-app.test.ts...');

async function testBuildCacheResolution(): Promise<void> {
  const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'stdir-build-cache-test-'));
  try {
    // 1. Neither cache exists -> null
    assert.equal(await resolveBuildCacheNodeModules(tmpRoot), null, 'empty workspace returns null');

    // 2. Empty playground/node_modules (missing .bin/vite) + valid playground-demo -> falls back to playground-demo
    const pgNm = path.join(tmpRoot, 'playground', 'node_modules');
    const demoNm = path.join(tmpRoot, 'playground-demo', 'node_modules');
    await fs.ensureDir(pgNm);
    await fs.ensureFile(viteBinPath(demoNm));

    const demoOnly = await resolveBuildCacheNodeModules(tmpRoot);
    assert.ok(demoOnly, 'falls back to playground-demo when playground has no vite binary');
    assert.equal(demoOnly.source, 'playground-demo');
    assert.equal(demoOnly.nodeModulesDir, demoNm);

    // 3. Valid playground/node_modules/.bin/vite -> preferred over playground-demo
    await fs.ensureFile(viteBinPath(pgNm));
    const preferred = await resolveBuildCacheNodeModules(tmpRoot);
    assert.ok(preferred, 'resolves playground build cache');
    assert.equal(preferred.source, 'playground');
    assert.equal(preferred.nodeModulesDir, pgNm);
    assert.equal(preferred.viteBin, viteBinPath(pgNm));

    console.log('  ✓ Test 1: resolveBuildCacheNodeModules prefers playground/node_modules and falls back cleanly');
  } finally {
    await fs.remove(tmpRoot);
  }
}

async function testCleanCloneExportBuild(): Promise<void> {
  const repoRoot = process.cwd();
  const repoPgNm = path.join(repoRoot, 'playground', 'node_modules');
  assert.ok(
    await fs.pathExists(viteBinPath(repoPgNm)),
    'playground/node_modules/.bin/vite must be installed (npm --prefix playground install)',
  );

  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'stdir-export-clean-clone-'));
  try {
    // Simulate a clean clone: ONLY playground/node_modules exists; NO playground-demo/ directory.
    const cleanRoot = path.join(tmpDir, 'clean-repo');
    await fs.ensureDir(path.join(cleanRoot, 'playground'));
    await fs.symlink(repoPgNm, path.join(cleanRoot, 'playground', 'node_modules'), 'dir');
    assert.equal(await fs.pathExists(path.join(cleanRoot, 'playground-demo')), false);

    const spec: STDIRSpec = {
      version: '2.0',
      metadata: {
        url: 'https://example.test/clean-clone',
        title: 'Clean Clone Export Smoke',
        viewport: [1440, 900],
      },
      theme: {
        colors: { ground: '#ffffff', ink: '#111111', accent: '#0055ff' },
        typography: { displayFamily: 'Inter', bodyFamily: 'Inter', typeScale: [48, 16] },
        scaleRange: 3,
      },
      root: {
        id: 'root',
        tag: 'main',
        kind: 'container',
        role: 'section',
        children: [
          {
            id: 'hero_title',
            tag: 'h1',
            kind: 'leaf',
            role: 'text',
            layout: { position: 'absolute', inset: 'top-[80px] left-[64px]', zIndex: 10 },
            sizing: { width: '640px' },
            content: 'ST-DIR Clean Clone Build Test',
            children: [],
          },
        ],
      },
      kinetics: [],
    };

    const specPath = path.join(tmpDir, 'stdir.json');
    const outDir = path.join(tmpDir, 'exported-app');
    await fs.writeJson(specPath, spec, { spaces: 2 });

    const tsxBin = path.join(repoRoot, 'node_modules', '.bin', process.platform === 'win32' ? 'tsx.cmd' : 'tsx');
    const exportScript = path.join(repoRoot, 'src', 'compiler', 'export-app.ts');
    const res = spawnSync(
      tsxBin,
      [exportScript, '--spec', specPath, '--out', outDir, '--build', '--portable'],
      { cwd: cleanRoot, encoding: 'utf8', timeout: 120_000 },
    );

    assert.equal(
      res.status,
      0,
      `export-app --build must succeed without playground-demo (exit=${res.status})\nstdout:\n${res.stdout}\nstderr:\n${res.stderr}`,
    );
    assert.ok(await fs.pathExists(path.join(outDir, 'dist', 'index.html')), 'dist/index.html must be produced by vite build');

    const manifest = await fs.readJson(path.join(outDir, 'export-manifest.json'));
    assert.equal(manifest.built, true, 'manifest.built must be true');
    assert.equal(manifest.portable, true, 'manifest.portable must be true');
    assert.equal(
      await fs.pathExists(path.join(outDir, 'node_modules')),
      false,
      '--portable must remove temporary node_modules symlink after build',
    );

    console.log('  ✓ Test 2: export-app --spec ... --build --portable succeeds in clean clone without playground-demo');
  } finally {
    await fs.remove(tmpDir);
  }
}

await testBuildCacheResolution();
await testCleanCloneExportBuild();
console.log('[test] export-app.test.ts PASS');

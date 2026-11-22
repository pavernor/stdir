import assert from 'node:assert/strict';
import path from 'node:path';
import fs from 'fs-extra';
import { isBandModeSceneIR, validateSceneIR } from './validate.js';
import { censusDistance, selectDistinctAnchors } from './producer.js';
import { glbUsesDraco, resolveLocalDracoDecoderDir } from './draco.js';
import { compileReact } from '../compiler/react-generator.js';
import { validateSTDIR } from '../dsl/validate.js';
import type { CanvasFrameCandidate, SceneIR } from './types.js';
import type { STDIRSpec } from '../dsl/types.js';

console.log('[test] Starting src/scene/scene.test.ts...');

// 1. Semua 5 IR tersertifikasi di playground-r3f/public/ wajib valid terhadap disk
{
  const publicDir = path.resolve('playground-r3f/public');
  const files = [
    'scene-ir.json',
    'scene-ir-zacamil.json',
    'scene-ir-honda.json',
    'scene-ir-doordennis-band.json',
    'scene-ir-doordennis-3d.json',
  ];
  for (const file of files) {
    const ir = await fs.readJson(path.join(publicDir, file));
    const check = validateSceneIR(ir, publicDir);
    assert.equal(check.valid, true, `${file} harus valid: ${check.errors.join('; ')}`);
  }
  console.log('  ✓ Test 1: 5/5 IR tersertifikasi lulus validateSceneIR terhadap aset di disk');
}

// 2. Kasus negatif validator: versi salah, anchor tak urut, rotationZ non-number, frame hilang
{
  const bad: unknown = {
    version: 'scene-ir/9.9',
    stage: { id: 's', kind: 'webgl', model: 'models/missing.glb' },
    drivers: { scroll: 'document' },
    anchors: [
      { s: 0.5, tau: 0, state: { rotationZ: 'bad' }, frame: 'frames/missing.png' },
      { s: 0.2, tau: 0 },
    ],
  };
  const check = validateSceneIR(bad, path.resolve('playground-r3f/public'));
  assert.equal(check.valid, false);
  assert.ok(check.errors.some((e) => e.includes('version')), 'version error detected');
  assert.ok(check.errors.some((e) => e.includes('stage.model')), 'missing model detected');
  assert.ok(check.errors.some((e) => e.includes('rotationZ')), 'invalid rotationZ detected');
  assert.ok(check.errors.some((e) => e.includes('tidak urut naik')), 'unsorted anchors detected');
  assert.ok(check.errors.some((e) => e.includes('frame file tidak ada')), 'missing frame detected');
  console.log('  ✓ Test 2: validator menolak versi/urut/tipe rotationZ/file aset hilang');
}

// 3. Seleksi greedy farthest-point census (§2.6) + abstain kasus degenerat
{
  const mk = (s: number, hash: string, lum: number, ratio: number, cx: number): CanvasFrameCandidate => ({
    s,
    progress: Math.round(s * 1000),
    path: `f_${s}.png`,
    hash,
    buffer: Buffer.from(hash),
    census: { ratio, luminance: lum, centroidX: cx, centroidY: 0.5 },
  });

  // 6 stop: 2 duplikat hash, 1 se-fase, 4 bermakna berbeda
  const mixed = [
    mk(0, 'h0', 25.4, 0.149, 0.51),
    mk(0.1, 'h0', 25.4, 0.149, 0.51),
    mk(0.2, 'h1', 25.3, 0.150, 0.508), // se-fase dengan h0 (<0.5 tol)
    mk(0.3, 'h2', 19.1, 0.126, 0.534),
    mk(0.4, 'h3', 24.8, 0.155, 0.468),
    mk(0.5, 'h4', 14.1, 0.098, 0.478),
  ];
  const sel = selectDistinctAnchors(mixed, { minDistinctNorm: 0.5, maxAnchors: 4 });
  assert.equal(sel.chosen.length, 4, 'memilih 4 anchor census-distinct');
  assert.equal(sel.abstainedStops, 2, '2 stop duplikat/se-fase di-abstain');
  assert.ok(sel.minPairwiseNormDist >= 0.5, `minPairwiseNormDist=${sel.minPairwiseNormDist} >= 0.5`);

  // Kasus degenerat: semua stop se-fase → hanya 1 anchor (<3 → producer wajib abstain)
  const flat = [mk(0, 'a', 25.0, 0.15, 0.5), mk(0.5, 'b', 25.5, 0.151, 0.502), mk(1, 'c', 24.8, 0.149, 0.499)];
  const flatSel = selectDistinctAnchors(flat, { minDistinctNorm: 0.5 });
  assert.equal(flatSel.chosen.length, 1, 'stop se-fase kolaps ke 1 anchor (abstain jujur <3)');
  assert.ok(censusDistance(flat[0]!.census, flat[1]!.census) < 0.5);
  console.log('  ✓ Test 3: seleksi census-distinct §2.6 memilih 4 fase & meng-abstain kasus datar');
}

// 4. Integrasi compiler utama: nol-delta v1 DOM + lowering mode 3d-mesh & band
{
  const baseSpec: STDIRSpec = {
    version: '2.0',
    theme: {
      colors: { ground: '#ffffff', ink: '#111111', accent: '#ff4400' },
      typography: { displayFamily: 'Inter', bodyFamily: 'Inter', typeScale: [16, 48] },
      scaleRange: 12,
    },
    root: {
      id: 'root',
      tag: 'main',
      kind: 'container',
      role: 'section',
      children: [{ id: 'h1', tag: 'h1', kind: 'leaf', role: 'text', content: 'Hello', children: [] }],
    },
    kinetics: [],
  };

  // V1 DOM tanpa spec.scene tidak mengandung scene stage sama sekali
  const v1 = compileReact(baseSpec);
  assert.ok(!v1.source.includes('SceneStage'), 'v1 DOM tanpa spec.scene wajib bebas import SceneStage');
  assert.equal(v1.sceneStageSource, undefined, 'v1 DOM tanpa spec.scene tidak menerbitkan SceneStage.tsx');

  // Mode 3D mesh (SCENE_IR STAGE82/84 — vanilla Three.js live WebGL canvas)
  const ir3d: SceneIR = await fs.readJson(path.resolve('playground-r3f/public/scene-ir-doordennis-3d.json'));
  assert.equal(isBandModeSceneIR(ir3d), false);
  const spec3d: STDIRSpec = { ...baseSpec, scene: ir3d };
  assert.equal(validateSTDIR(spec3d).valid, true, 'STDIRSpec ber-scene 3D valid');
  const out3d = compileReact(spec3d);
  assert.ok(out3d.source.includes('import SceneStage from "./SceneStage"'), 'GeneratedPage mengimpor SceneStage');
  assert.ok(out3d.source.includes('<SceneStage />'), 'GeneratedPage me-mount <SceneStage /> di luar scale transform');
  assert.ok(out3d.source.includes('bg-transparent'), 'root wrapper transparan agar kanvas WebGL terlihat di bawah DOM');
  assert.ok(out3d.sceneStageSource?.includes('GLTFLoader'), 'SceneStage 3D memuat GLTFLoader');
  assert.ok(out3d.sceneStageSource?.includes('data-scene-canvas="true"'), 'SceneStage 3D menerbitkan <canvas> live');
  assert.ok(out3d.sceneStageSource?.includes('sampleSceneState'), 'SceneStage 3D menyertakan interpolator deklaratif');
  assert.ok(out3d.sceneStageSource?.includes('__SCENE_IR__'), 'SceneStage 3D mengekspor kontrak __SCENE_IR__');
  assert.ok(out3d.sceneStageSource?.includes('clockDriven'), 'SceneStage 3D menghormati kontrak drivers.clock (tidak memutar animasi saat unused)');

  // Mode band (SCENE_IR STAGE81/84 — zero Three.js import)
  const irBand: SceneIR = await fs.readJson(path.resolve('playground-r3f/public/scene-ir-doordennis-band.json'));
  assert.equal(isBandModeSceneIR(irBand), true);
  const specBand: STDIRSpec = { ...baseSpec, scene: irBand };
  assert.equal(validateSTDIR(specBand).valid, true, 'STDIRSpec ber-scene band valid');
  const outBand = compileReact(specBand);
  assert.ok(outBand.sceneStageSource?.includes('data-scene-mode="band"'), 'SceneStage mode band terdeteksi');
  assert.ok(outBand.sceneStageSource?.includes('data-scene-frame="frames/doordennis/anchor_00.png"'), 'emits band frame layers');
  assert.ok(!outBand.sceneStageSource?.includes('GLTFLoader'), 'mode band bebas ketergantungan Three.js');

  // Spec dengan scene invalid wajib ditolak validateSTDIR & compileReact
  const badSpec = { ...baseSpec, scene: { version: 'wrong' } as unknown as SceneIR };
  assert.equal(validateSTDIR(badSpec).valid, false, 'validateSTDIR menolak scene invalid');
  assert.throws(() => compileReact(badSpec), /Invalid ST-DIR/, 'compileReact menolak scene invalid');
  console.log('  ✓ Test 4: integrasi compiler nol-delta v1 + lowering valid 3d-mesh & band + guard invalid');

  // 5. STAGE92: Deteksi GLB Draco (KHR_draco_mesh_compression), decoder lokal offline,
  //    nol-delta non-Draco, dan lowering DRACOLoader offline untuk stage.draco=true
  {
    const nonDracoModel = path.resolve('playground-r3f/public', ir3d.stage.model);
    assert.equal(glbUsesDraco(nonDracoModel), false, 'model uncompressed terdeteksi non-Draco');
    assert.equal(glbUsesDraco(Buffer.from('not a glb')), false, 'buffer non-GLB aman mengembalikan false');

    // Bangun GLB sintetis dengan KHR_draco_mesh_compression di JSON chunk 0
    const jsonBytes = Buffer.from(
      JSON.stringify({
        asset: { version: '2.0' },
        extensionsUsed: ['KHR_draco_mesh_compression'],
        extensionsRequired: ['KHR_draco_mesh_compression'],
      }),
      'utf8',
    );
    const padLen = (4 - (jsonBytes.length % 4)) % 4;
    const paddedJson = Buffer.concat([jsonBytes, Buffer.alloc(padLen, 0x20)]);
    const glbBuf = Buffer.alloc(20 + paddedJson.length);
    glbBuf.writeUInt32LE(0x46546c67, 0); // 'glTF'
    glbBuf.writeUInt32LE(2, 4);
    glbBuf.writeUInt32LE(glbBuf.length, 8);
    glbBuf.writeUInt32LE(paddedJson.length, 12);
    glbBuf.writeUInt32LE(0x4e4f534a, 16); // 'JSON'
    paddedJson.copy(glbBuf, 20);
    assert.equal(glbUsesDraco(glbBuf), true, 'GLB ber-KHR_draco_mesh_compression terdeteksi Draco');

    const locoRing = path.resolve('runs/cohort75/locomotive/assets/models/33b115d8b7f5_ring.compressed.glb');
    const locoXavier = path.resolve('runs/cohort75/locomotive/assets/models/976d3c3b0c80_xavier-rigged.compressed.glb');
    if (await fs.pathExists(locoRing)) {
      assert.equal(glbUsesDraco(locoRing), true, 'locomotive ring.compressed.glb terdeteksi Draco');
    }
    if (await fs.pathExists(locoXavier)) {
      assert.equal(glbUsesDraco(locoXavier), true, 'locomotive xavier-rigged.compressed.glb terdeteksi Draco');
    }

    assert.ok(resolveLocalDracoDecoderDir(), 'local offline Draco decoder dir tersedia di three');

    // Non-Draco SceneStage wajib nol-delta (tanpa import DRACOLoader)
    assert.ok(!out3d.sceneStageSource?.includes('DRACOLoader'), 'non-Draco 3D SceneStage nol-delta tanpa DRACOLoader');

    // Draco SceneStage wajib memasang DRACOLoader ke path lokal ./assets/scene/draco/ (tanpa CDN)
    const irDraco: SceneIR = {
      ...ir3d,
      stage: { ...ir3d.stage, draco: true },
    };
    assert.equal(validateSceneIR(irDraco, path.resolve('playground-r3f/public')).valid, true);
    const outDraco = compileReact({ ...baseSpec, scene: irDraco });
    assert.ok(outDraco.sceneStageSource?.includes('DRACOLoader'), 'Draco SceneStage mengimpor DRACOLoader');
    assert.ok(outDraco.sceneStageSource?.includes('./assets/scene/draco/'), 'Draco SceneStage memakai decoder lokal offline');
    assert.ok(!outDraco.sceneStageSource?.includes('gstatic.com'), 'Draco SceneStage bebas CDN eksternal');
    assert.ok(outDraco.sceneStageSource?.includes('dracoLoader.dispose()'), 'Draco SceneStage melepas worker saat unmount');
    assert.ok(outDraco.sceneStageSource?.includes('data-scene-draco="true"'), 'Draco SceneStage menandai atribut data-scene-draco');

    // Validator menolak stage.draco non-boolean
    const badDraco = { ...ir3d, stage: { ...ir3d.stage, draco: 'yes' } } as unknown as SceneIR;
    assert.equal(validateSceneIR(badDraco).valid, false, 'validator menolak stage.draco non-boolean');
    console.log('  ✓ Test 5: STAGE92 deteksi Draco GLB + decoder offline + nol-delta non-Draco + DRACOLoader lowering');
  }
}

console.log('[test] All src/scene/scene.test.ts tests passed successfully!');

#!/usr/bin/env node
import path from 'node:path';
import { createHash } from 'node:crypto';
import fs from 'fs-extra';
import { Command } from 'commander';
import { compileReact } from './react-generator.js';
import { buildFontScaffold } from './font-scaffold.js';
import { bundleLocalizedMedia } from './media-bundle.js';
import { isBandModeSceneIR, validateSceneIR } from '../scene/validate.js';
import { copyLocalDracoDecoders, glbUsesDraco } from '../scene/draco.js';
import type { SceneIR } from '../scene/types.js';
import type { STDIRSpec } from '../dsl/types.js';

interface CliOptions {
  spec?: string;
  out?: string;
  sceneIr?: string;
  publicDir?: string;
}

const program = new Command()
  .name('lower')
  .description('Lower an ST-DIR v2 spec into a React 19 + Tailwind + GSAP ScrollTrigger component')
  .option('--spec <path>', 'ST-DIR v2 spec JSON (stdir.json)')
  .option('--out <dir>', 'output directory for the generated component', 'src/generated/page')
  .option('--scene-ir <path>', 'optional Scene IR (scene-ir/0.1) to bind and bundle into assets/scene/')
  .option('--public-dir <dir>', 'optional Vite public directory to also mirror assets/scene/ for serving')
  .option('--no-responsive', 'disable mobile responsive reflow (<768px) and emit desktop-only layout')
  .option('--no-fonts', 'skip font scaffolding (captured @font-face + metric fallback)');

program.parse(process.argv);
const options = program.opts<CliOptions & { fonts: boolean; responsive: boolean }>();

async function main(): Promise<void> {
  if (!options.spec) {
    program.help({ error: true });
    return;
  }

  const spec: STDIRSpec = await fs.readJson(options.spec);
  let sceneIrSourceDir: string | null = null;
  let sceneIrRaw: string | null = null;
  if (options.sceneIr) {
    const absScene = path.resolve(options.sceneIr);
    sceneIrSourceDir = path.dirname(absScene);
    sceneIrRaw = await fs.readFile(absScene, 'utf8');
    const loadedScene = JSON.parse(sceneIrRaw) as SceneIR;
    const check = validateSceneIR(loadedScene, sceneIrSourceDir);
    if (!check.valid) {
      throw new Error(`Invalid Scene IR (${options.sceneIr}): ${check.errors.join('; ')}`);
    }
    if (loadedScene.stage.draco === undefined) {
      const modelAbs = path.resolve(sceneIrSourceDir, loadedScene.stage.model);
      if (glbUsesDraco(modelAbs)) loadedScene.stage.draco = true;
    }
    spec.scene = loadedScene;
  }

  const result = compileReact(spec, { responsive: options.responsive });

  const outDir = options.out ?? 'src/generated/page';
  await fs.ensureDir(outDir);
  const componentPath = path.join(outDir, 'GeneratedPage.tsx');
  await fs.writeFile(componentPath, result.source, 'utf8');
  // C5: payload motion terpisah dari komponen
  const kineticsPath = path.join(outDir, 'kinetics.json');
  await fs.writeFile(kineticsPath, result.kineticsJson, 'utf8');

  // STAGE83/84: tulis SceneStage.tsx + bundel self-contained aset Scene IR
  let sceneAssetsCopied = 0;
  let sceneMode: '3d-mesh' | 'band' | undefined;
  if (spec.scene) {
    sceneMode = isBandModeSceneIR(spec.scene) ? 'band' : '3d-mesh';
    if (result.sceneStageSource) {
      await fs.writeFile(path.join(outDir, 'SceneStage.tsx'), result.sceneStageSource, 'utf8');
    }
    const targetRoots = [path.join(outDir, 'assets', 'scene')];
    if (options.publicDir) targetRoots.push(path.join(path.resolve(options.publicDir), 'assets', 'scene'));
    const baseDir = sceneIrSourceDir ?? path.dirname(path.resolve(options.spec));
    const toCopy = new Set<string>([spec.scene.stage.model]);
    for (const inv of spec.scene.modelsInventory ?? []) toCopy.add(inv);
    for (const anchor of spec.scene.anchors) {
      if (anchor.frame) toCopy.add(anchor.frame);
    }
    for (const sceneOutDir of targetRoots) {
      await fs.ensureDir(sceneOutDir);
      await fs.writeJson(path.join(sceneOutDir, 'scene-ir.json'), spec.scene, { spaces: 2 });
      for (const rel of toCopy) {
        const src = path.resolve(baseDir, rel);
        if (await fs.pathExists(src)) {
          const dst = path.join(sceneOutDir, rel);
          await fs.ensureDir(path.dirname(dst));
          await fs.copyFile(src, dst);
          if (sceneOutDir === targetRoots[0]) sceneAssetsCopied += 1;
        }
      }
      if (sceneMode === '3d-mesh' && spec.scene.stage.draco) {
        const copiedDraco = await copyLocalDracoDecoders(path.join(sceneOutDir, 'draco'), {
          sourceDracoDir: path.join(baseDir, 'draco'),
        });
        if (sceneOutDir === targetRoots[0]) sceneAssetsCopied += copiedDraco.length;
      }
    }
  }

  // Aset media ter-lokalisasi (/assets/media/… dari seluruh 5 kanal: src,
  // poster, canvasFrames, svgInline, backgroundImage) disalin ke outDir dan
  // dimirror ke --public-dir bila tersedia agar benar-benar self-contained offline.
  const mediaAudit = await bundleLocalizedMedia({
    root: spec.root,
    sourceRoot: path.dirname(path.resolve(options.spec)),
    targetRoots: [outDir, ...(options.publicDir ? [path.resolve(options.publicDir)] : [])],
  });

  const sha256 = (content: string) => createHash('sha256').update(content).digest('hex');
  await fs.writeJson(path.join(outDir, 'artifact.json'), {
    kind: 'generated-pipeline', specSha256: sha256(await fs.readFile(options.spec, 'utf8')),
    componentSha256: sha256(result.source), kineticsSha256: sha256(result.kineticsJson),
    responsive: options.responsive,
    mediaAudit,
    ...(spec.scene ? { sceneMode, sceneIrSha256: sha256(sceneIrRaw ?? JSON.stringify(spec.scene)) } : {}),
  }, { spaces: 2 });

  // Fase 4.5 Tahap 2: the generated artifact is self-contained - captured web
  // fonts are copied next to the component and bound to the theme families.
  let fonts = { fontCount: 0, fallbackCount: 0, families: [] as string[], css: '' };
  if (options.fonts) {
    fonts = await buildFontScaffold({
      spec,
      slugDir: path.dirname(path.resolve(options.spec)),
      publicDir: path.join(outDir, 'assets', 'fonts'),
      urlPrefix: './assets/fonts',
      clean: true,
    });
    if (fonts.css.length > 0) {
      await fs.writeFile(path.join(outDir, 'fonts.css'), fonts.css, 'utf8');
    }
  }

  console.log(`[lower] spec    : ${options.spec}`);
  console.log(`[lower] wrote   : ${componentPath}`);
  console.log(
    `[lower] media   : ${mediaAudit.copied}/${mediaAudit.referenced} localized asset(s) copied` +
      (mediaAudit.missing.length > 0 ? ` (MISSING: ${mediaAudit.missing.length})` : '') +
      ` [src=${mediaAudit.channels.src} poster=${mediaAudit.channels.poster} frames=${mediaAudit.channels.canvasFrames} svg=${mediaAudit.channels.svgInline} bg=${mediaAudit.channels.backgroundImage}]`,
  );
  if (spec.scene) {
    console.log(`[lower] scene   : mode=${sceneMode} anchors=${spec.scene.anchors.length} assets=${sceneAssetsCopied} → assets/scene/`);
  }
  console.log(`[lower] motion  : ${kineticsPath} (${(result.kineticsJson.length / 1e6).toFixed(1)} MB)`);
  console.log(
    `[lower] tree    : nodes=${result.nodeCount} wrappers=${result.wrapperCount} timelines=${result.timelineCount} tracks=${result.trackCount}`,
  );
  console.log(
    `[lower] fonts   : captured=${fonts.fontCount} metric-fallbacks=${fonts.fallbackCount} ` +
      `families=[${fonts.families.join(', ')}]`,
  );
  console.log('[lower] stack   : React 19 + Tailwind (arbitrary values) + GSAP ScrollTrigger (transform/opacity only)');
}

void main().catch((error) => {
  console.error(`[lower] fatal: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
});

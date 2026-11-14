#!/usr/bin/env node
import path from 'node:path';
import { createHash } from 'node:crypto';
import fs from 'fs-extra';
import { Command } from 'commander';
import { compileReact } from './react-generator.js';
import { buildFontScaffold } from './font-scaffold.js';
import type { STDIRSpec } from '../dsl/types.js';

interface CliOptions {
  spec?: string;
  out?: string;
}

const program = new Command()
  .name('lower')
  .description('Lower an ST-DIR v2 spec into a React 19 + Tailwind + GSAP ScrollTrigger component')
  .option('--spec <path>', 'ST-DIR v2 spec JSON (stdir.json)')
  .option('--out <dir>', 'output directory for the generated component', 'src/generated/page')
  .option('--no-fonts', 'skip font scaffolding (captured @font-face + metric fallback)');

program.parse(process.argv);
const options = program.opts<CliOptions & { fonts: boolean }>();

async function main(): Promise<void> {
  if (!options.spec) {
    program.help({ error: true });
    return;
  }

  const spec: STDIRSpec = await fs.readJson(options.spec);
  const result = compileReact(spec);

  const outDir = options.out ?? 'src/generated/page';
  await fs.ensureDir(outDir);
  const componentPath = path.join(outDir, 'GeneratedPage.tsx');
  await fs.writeFile(componentPath, result.source, 'utf8');
  // C5: payload motion terpisah dari komponen
  const kineticsPath = path.join(outDir, 'kinetics.json');
  await fs.writeFile(kineticsPath, result.kineticsJson, 'utf8');
  const sha256 = (content: string) => createHash('sha256').update(content).digest('hex');
  await fs.writeJson(path.join(outDir, 'artifact.json'), {
    kind: 'generated-pipeline', specSha256: sha256(await fs.readFile(options.spec, 'utf8')),
    componentSha256: sha256(result.source), kineticsSha256: sha256(result.kineticsJson),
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

  // Aset media ter-lokalisasi (/assets/media/… dari snapshot canvas/poster
  // atau manifest) disalin ke komponen agar self-contained offline.
  let mediaCount = 0;
  {
    const slugDir = path.dirname(path.resolve(options.spec));
    const seen = new Set<string>();
    const collect = (node: { visual?: { src?: string; poster?: string }; children?: unknown[] }): void => {
      for (const key of ['src', 'poster'] as const) {
        const value = node.visual?.[key];
        if (typeof value === 'string' && value.startsWith('/assets/media/')) seen.add(value);
      }
      for (const child of (node.children ?? []) as Array<{ visual?: { src?: string; poster?: string }; children?: unknown[] }>) {
        collect(child);
      }
    };
    collect(spec.root as { visual?: { src?: string; poster?: string }; children?: unknown[] });
    for (const url of seen) {
      const relative = url.replace(/^\//, '');
      const source = path.join(slugDir, relative);
      if (await fs.pathExists(source)) {
        const target = path.join(outDir, relative);
        await fs.ensureDir(path.dirname(target));
        await fs.copyFile(source, target);
        mediaCount += 1;
      }
    }
  }

  console.log(`[lower] spec    : ${options.spec}`);
  console.log(`[lower] wrote   : ${componentPath}`);
  console.log(`[lower] media   : ${mediaCount} localized asset(s) copied`);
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

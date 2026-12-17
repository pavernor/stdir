#!/usr/bin/env node
/**
 * STAGE87 — One-command production React + Vite app exporter.
 *
 * Bridges probe/trace → ST-DIR v2 → optional Scene IR (3d-mesh / honest band)
 * → React 19 + Tailwind v4 + GSAP (+ optional Three.js) + 5-channel offline
 * media bundle + captured web fonts + mobile responsive reflow (<768px)
 * → optional `vite build` & offline Chromium verification (desktop + 390px).
 *
 * Examples:
 *   npm run export:app -- --trace runs/cohort75/howvideo/trace.json --out runs/apps/howvideo --build --verify-offline
 *   npm run export:app -- --trace runs/cohort75/locomotive/trace.json --auto-scene --out runs/apps/locomotive --build --verify-offline
 *   npm run export:app -- --spec runs/bench2/door-dennis/stdir.json --scene-ir playground-r3f/public/scene-ir-doordennis-3d.json --out runs/apps/doordennis --build --verify-offline
 */
import path from 'node:path';
import os from 'node:os';
import { createHash } from 'node:crypto';
import { spawn } from 'node:child_process';
import net from 'node:net';
import fs from 'fs-extra';
import { Command } from 'commander';
import { chromium } from 'playwright';
import { buildSTDIR } from '../dsl/build-stdir.js';
import { resolveGpuAngleArgs } from '../probe/extractor.js';
import type { STDIRSpec } from '../dsl/types.js';
import type { ProbeOutput } from '../probe/types.js';
import { compileReact } from './react-generator.js';
import { buildFontScaffold } from './font-scaffold.js';
import { bundleLocalizedMedia } from './media-bundle.js';
import { resolveSourceIdentity } from './source-url.js';
import { resolveBuildCacheNodeModules, viteBinPath } from './build-cache.js';
import { produceSceneIR } from '../scene/producer.js';
import { isBandModeSceneIR, validateSceneIR } from '../scene/validate.js';
import { copyLocalDracoDecoders, glbUsesDraco, resolveLocalThreeDir } from '../scene/draco.js';
import type { SceneIR } from '../scene/types.js';

interface ExportOptions {
  url?: string;
  trace?: string;
  spec?: string;
  sceneIr?: string;
  autoScene: boolean;
  out: string;
  responsive: boolean;
  fonts: boolean;
  build: boolean;
  verifyOffline: boolean;
  verifyVisual: boolean;
  portable: boolean;
  profile: 'strict' | 'fast';
  channel?: string;
}

const runCmd = (cmd: string, args: string[], cwd?: string, env?: NodeJS.ProcessEnv): Promise<void> =>
  new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { cwd, stdio: 'inherit', env: env ? { ...process.env, ...env } : process.env });
    child.on('error', reject);
    child.on('close', (code) => (code === 0 ? resolve() : reject(new Error(`${cmd} ${args.join(' ')} exited ${code}`))));
  });

/** STAGE102: probe profile presets. `strict` = parameter teruji STAGE95–101 (identik runner stage). */
const PROBE_PROFILES: Record<ExportOptions['profile'], string[]> = {
  strict: [
    '--viewport', '1440x900',
    '--max-elements', '600',
    '--max-keyframes', '80',
    '--max-text-length', '0',
    '--dense-step', '25',
    '--time-window', '6000',
    '--time-runs', '2',
    '--interaction-discover',
  ],
  fast: [
    '--viewport', '1440x900',
    '--max-elements', '300',
    '--max-keyframes', '60',
    '--max-text-length', '0',
    '--dense-step', '50',
    '--time-window', '2000',
    '--time-runs', '1',
    '--interaction-discover',
  ],
};

const findFreePort = (): Promise<number> =>
  new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      const port = typeof addr === 'object' && addr ? addr.port : 0;
      srv.close(() => resolve(port));
    });
  });

const waitServer = async (url: string): Promise<void> => {
  for (let i = 0; i < 60; i += 1) {
    try {
      const res = await fetch(url);
      if (res.ok) return;
    } catch { /* retry */ }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`Preview server timeout at ${url}`);
};

const DEAD_UPSTREAM_RE = /\bHTTP\s+(403|404|410|451)\b/i;
const TRANSPARENT_SVG_PLACEHOLDER =
  "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 1 1'%3E%3C/svg%3E";

async function sanitizeDeadUpstreamMedia(
  spec: STDIRSpec,
  slugDir: string,
): Promise<Array<{ nodeId: string; field: 'src' | 'poster'; url: string; reason: string }>> {
  const coveragePath = path.join(slugDir, 'assets', 'coverage.json');
  if (!(await fs.pathExists(coveragePath))) return [];
  let unresolved: Array<{ url?: string; reason?: string }> = [];
  try {
    const cov = (await fs.readJson(coveragePath)) as { unresolved?: Array<{ url?: string; reason?: string }> };
    unresolved = Array.isArray(cov.unresolved) ? cov.unresolved : [];
  } catch {
    return [];
  }
  const deadReasons = new Map<string, string>();
  for (const item of unresolved) {
    if (item.url && item.reason && DEAD_UPSTREAM_RE.test(item.reason)) {
      deadReasons.set(item.url, item.reason);
    }
  }
  if (deadReasons.size === 0) return [];

  const sanitized: Array<{ nodeId: string; field: 'src' | 'poster'; url: string; reason: string }> = [];
  const walk = (node: STDIRSpec['root']): void => {
    if (node.visual?.src && deadReasons.has(node.visual.src)) {
      const url = node.visual.src;
      sanitized.push({ nodeId: node.id, field: 'src', url, reason: deadReasons.get(url)! });
      node.visual.src = TRANSPARENT_SVG_PLACEHOLDER;
    }
    if (node.visual?.poster && deadReasons.has(node.visual.poster)) {
      const url = node.visual.poster;
      sanitized.push({ nodeId: node.id, field: 'poster', url, reason: deadReasons.get(url)! });
      node.visual.poster = TRANSPARENT_SVG_PLACEHOLDER;
    }
    for (const child of node.children ?? []) walk(child);
  };
  walk(spec.root);
  return sanitized;
}

function traceHasSceneAssets(tracePath: string, trace: ProbeOutput): boolean {
  const maxFrames = Math.max(0, ...(trace.elements ?? []).map((e) => e.canvasFrames?.length ?? 0));
  if (maxFrames < 3) return false;
  const traceDir = path.dirname(tracePath);
  const modelsDir = path.join(traceDir, 'assets', 'models');
  if (fs.existsSync(modelsDir)) {
    const glbs = fs.readdirSync(modelsDir).filter((f) => /\.glb$/i.test(f));
    if (glbs.length > 0) return true;
  }
  const traceModels = (trace as unknown as { assets?: { models?: Array<{ path?: string }> } }).assets?.models ?? [];
  return traceModels.length > 0;
}

async function verifyOfflineApp(options: {
  appDir: string;
  viteBin: string;
  desktopViewport: { width: number; height: number };
  hasScene: boolean;
}) {
  const port = await findFreePort();
  const baseUrl = `http://127.0.0.1:${port}`;
  const server = spawn(options.viteBin, ['preview', '--port', String(port), '--strictPort', '--host', '127.0.0.1'], {
    cwd: options.appDir,
    stdio: 'ignore',
  });
  const angleArgs = resolveGpuAngleArgs();
  const browser = await chromium.launch({ headless: true, ...(angleArgs.length > 0 ? { args: angleArgs } : {}) });
  try {
    await waitServer(baseUrl);

    const runOnce = async () => {
      const checkViewport = async (vp: { width: number; height: number }) => {
        const ctx = await browser.newContext({ viewport: vp, serviceWorkers: 'block' });
        const blockedExternal: string[] = [];
        const badResponses: string[] = [];
        const consoleErrors: string[] = [];
        await ctx.route('**/*', (route) => {
          const url = route.request().url();
          if (/^https?:/.test(url) && new URL(url).origin !== baseUrl) {
            blockedExternal.push(url);
            return route.abort();
          }
          return route.continue();
        });
        const page = await ctx.newPage();
        page.on('response', (res) => {
          const rtype = res.request().resourceType();
          const ctype = res.headers()['content-type'] ?? '';
          if (res.status() >= 400 || (['image', 'media', 'font', 'script', 'stylesheet'].includes(rtype) && /text\/html/i.test(ctype))) {
            badResponses.push(`${res.status()} ${ctype} ${res.url()}`);
          }
        });
        page.on('console', (m) => { if (m.type() === 'error') consoleErrors.push(m.text().slice(0, 200)); });
        page.on('pageerror', (e) => consoleErrors.push(String(e).slice(0, 200)));

        await page.goto(baseUrl, { waitUntil: 'load', timeout: 45000 });
        if (options.hasScene) {
          await page.waitForFunction(() => Boolean((window as unknown as { __proof?: { loaded?: boolean } }).__proof?.loaded), undefined, { timeout: 30000 }).catch(() => {});
        }
        await page.waitForFunction(() => [...document.images].every((img) => img.complete), { timeout: 8000 }).catch(() => {});
        await page.waitForTimeout(1000);

        const metrics = await page.evaluate((vw) => {
          const brokenImages = Array.from(document.images)
            .filter((img) => {
              const src = img.getAttribute('src') ?? '';
              if (src.startsWith('data:image/svg+xml')) return false;
              return !img.complete || img.naturalWidth === 0;
            })
            .map((img) => img.getAttribute('src') ?? img.currentSrc);
          const visible = Array.from(document.querySelectorAll<HTMLElement>('[data-node]'))
            .filter((el) => !(el.dataset.node ?? '').endsWith('__wrap'))
            .map((el) => {
              const r = el.getBoundingClientRect();
              const cs = getComputedStyle(el);
              const textLen = (el.innerText ?? '').trim().length;
              const fontPx = Number.parseFloat(cs.fontSize);
              return {
                x: r.x,
                w: r.width,
                h: r.height,
                textLen,
                fontPx: Number.isFinite(fontPx) ? fontPx : 0,
                vis: cs.display !== 'none' && cs.visibility !== 'hidden' && Number.parseFloat(cs.opacity) > 0.01 && r.width >= 4 && r.height >= 4,
              };
            })
            .filter((n) => n.vis);
          const spill = visible.filter((n) => n.x + n.w > vw + 2 || n.x < -2).length;
          const fontSizes = visible.filter((n) => n.textLen > 0 && n.fontPx > 0).map((n) => n.fontPx).sort((a, b) => a - b);
          const medianFontPx = fontSizes.length === 0 ? null : Number(fontSizes[Math.floor(fontSizes.length / 2)]!.toFixed(1));
          const rootEl = document.querySelector<HTMLElement>('[data-stdir-root="true"]');
          return {
            viewportMode: rootEl?.dataset.stdirViewportMode ?? null,
            rootTransform: rootEl ? getComputedStyle(rootEl).transform : null,
            domNodes: document.querySelectorAll('[data-node]').length,
            imagesTotal: document.images.length,
            brokenImages,
            scrollWidth: document.documentElement.scrollWidth,
            spillRate: visible.length === 0 ? 0 : Math.round((spill / visible.length) * 10000) / 10000,
            medianFontPx,
            sceneProof: (window as unknown as { __proof?: Record<string, unknown> }).__proof ?? null,
          };
        }, vp.width);
        await ctx.close();
        return { ...metrics, blockedExternal, badResponses, consoleErrors };
      };

      const desktop = await checkViewport(options.desktopViewport);
      const tablet768 = options.desktopViewport.width > 768
        ? await checkViewport({ width: 768, height: 1024 })
        : null;
      const tablet1024 = options.desktopViewport.width >= 1280
        ? await checkViewport({ width: 1024, height: 768 })
        : null;
      const mobile390 = await checkViewport({ width: 390, height: 844 });
      return { desktop, tablet768, tablet1024, mobile390 };
    };

    const run1 = await runOnce();
    const run2 = await runOnce();
    const sig = (r: typeof run1) => JSON.stringify({
      dBroken: r.desktop.brokenImages.length,
      dBad: r.desktop.badResponses.length,
      dNodes: r.desktop.domNodes,
      t768Spill: r.tablet768?.spillRate ?? null,
      t768ScrollW: r.tablet768?.scrollWidth ?? null,
      t1024Spill: r.tablet1024?.spillRate ?? null,
      t1024ScrollW: r.tablet1024?.scrollWidth ?? null,
      mSpill: r.mobile390.spillRate,
      mScrollW: r.mobile390.scrollWidth,
    });
    const deterministic = sig(run1) === sig(run2);
    const checkFlow = (r: typeof run1.mobile390 | null, maxScrollW: number) =>
      !r || (
        r.brokenImages.length === 0
        && r.badResponses.length === 0
        && r.consoleErrors.length === 0
        && r.scrollWidth <= maxScrollW
        && r.spillRate < 0.05
      );
    const ok = deterministic
      && run1.desktop.brokenImages.length === 0
      && run1.desktop.badResponses.length === 0
      && run1.desktop.consoleErrors.length === 0
      && checkFlow(run1.tablet768, 770)
      && checkFlow(run1.tablet1024, 1026)
      && checkFlow(run1.mobile390, 392);

    return { ok, deterministic, run1, run2 };
  } finally {
    await browser.close();
    server.kill();
  }
}

interface VisualVerificationSummary {
  ok: boolean;
  skipped?: boolean;
  reason?: string;
  verdict?: string;
  traceConsistent?: unknown;
  referenceFaithful?: unknown;
  pass?: number;
  fail?: number;
  unverified?: number;
  vacuous?: number;
  fails?: string[];
  vacuousChecks?: string[];
  visuals?: Record<string, { status: string; score: number | null; lift: number | null }>;
}

/**
 * STAGE102 --verify-visual: kontrak visual scroll offline penuh (sama dengan
 * runner stage) pada trace + screenshots referensi di direktori yang sama.
 * Dijalankan di direktori temporer terisolasi; serverPid selalu dimatikan di
 * finally dan temp dir selalu dibersihkan.
 */
async function verifyVisualContract(tracePath: string, channel: string): Promise<VisualVerificationSummary> {
  const traceDir = path.dirname(tracePath);
  const refShots = path.join(traceDir, 'screenshots');
  if (!(await fs.pathExists(tracePath)) || !(await fs.pathExists(refShots))) {
    return { ok: false, skipped: true, reason: `trace atau screenshots referensi tidak ada di ${traceDir}` };
  }
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'stdir-verify-visual-'));
  const workSpec = path.join(tmp, 'spec');
  const workGen = path.join(tmp, 'gen');
  const workPlay = path.join(tmp, 'play');
  await fs.ensureDir(workSpec);
  try {
    await fs.copyFile(tracePath, path.join(workSpec, 'trace.json'));
    const disc = path.join(traceDir, 'discovery.json');
    if (await fs.pathExists(disc)) await fs.copyFile(disc, path.join(workSpec, 'discovery.json'));
    for (const d of ['assets', 'screenshots']) {
      const p = path.join(traceDir, d);
      if (await fs.pathExists(p)) await fs.symlink(p, path.join(workSpec, d), 'dir');
    }
    await runCmd('npx', ['tsx', 'src/dsl/run.ts', '--trace', path.join(workSpec, 'trace.json'), '--out', path.join(workSpec, 'stdir.json')]);
    await runCmd('npx', ['tsx', 'src/compiler/run.ts', '--spec', path.join(workSpec, 'stdir.json'), '--out', workGen]);
    const port = await findFreePort();
    let demoErr: string | undefined;
    try {
      await runCmd('npx', [
        'tsx', 'scripts/demo-run.ts',
        '--slug', 'export-verify',
        '--spec-dir', workSpec,
        '--generated-dir', workGen,
        '--playground', workPlay,
        '--port', String(port),
        '--offline',
        '--channel', channel,
      ]);
    } catch (err) {
      // Kontrak gagal → demo-run bisa exit 1; contract.json tetap dibaca jujur.
      demoErr = err instanceof Error ? err.message.slice(0, 300) : String(err);
    } finally {
      const artPath = path.join(workSpec, 'proof', 'artifact.json');
      if (await fs.pathExists(artPath)) {
        try {
          const art = await fs.readJson(artPath);
          const pid = art.serverPid;
          if (Number.isFinite(pid)) {
            try { process.kill(-pid, 'SIGTERM'); } catch { try { process.kill(pid, 'SIGTERM'); } catch { /* dead */ } }
          }
        } catch { /* best effort */ }
      }
    }
    const contractPath = path.join(workSpec, 'proof', 'contract.json');
    if (!(await fs.pathExists(contractPath))) {
      return { ok: false, skipped: true, reason: `contract.json tidak dihasilkan${demoErr ? ` (${demoErr})` : ''}` };
    }
    const contract = await fs.readJson(contractPath);
    const visuals: NonNullable<VisualVerificationSummary['visuals']> = {};
    for (const c of contract.checks ?? []) {
      if (typeof c.name === 'string' && c.name.startsWith('visual:')) {
        const m = /lift=(-?[\d.]+)/.exec(c.detail ?? '');
        const sm = /score=([\d.]+)/.exec(c.detail ?? '');
        visuals[c.name] = { status: c.status, score: sm ? Number(sm[1]) : null, lift: m ? Number(m[1]) : null };
      }
    }
    const s = contract.summary ?? {};
    return {
      ok: s.verdict === 'pass',
      verdict: s.verdict,
      traceConsistent: s.traceConsistent,
      referenceFaithful: s.referenceFaithful,
      pass: s.pass,
      fail: s.fail,
      unverified: s.unverified,
      vacuous: s.vacuous ?? 0,
      fails: (contract.checks ?? []).filter((c: { status: string }) => c.status === 'fail').map((c: { name: string }) => c.name),
      vacuousChecks: (contract.checks ?? []).filter((c: { status: string }) => c.status === 'vacuous').map((c: { name: string }) => c.name),
      visuals,
    };
  } finally {
    await fs.remove(tmp);
  }
}

const program = new Command()
  .name('export-app')
  .description('Export a standalone, offline-ready, responsive Vite + React production app in one command')
  .option('--url <url>', 'live URL to probe first (writes probe artifacts into <out>/.probe)')
  .option('--trace <path>', 'existing probe trace.json to build from')
  .option('--spec <path>', 'existing ST-DIR v2 stdir.json to compile from')
  .option('--scene-ir <path>', 'explicit Scene IR (scene-ir/0.1) JSON to bind as <SceneStage />')
  .option('--auto-scene', 'automatically produce Scene IR (3d-mesh or honest band) when trace has canvasFrames + .glb', false)
  .requiredOption('--out <dir>', 'output directory for the standalone Vite + React project')
  .option('--no-responsive', 'disable mobile reflow (<768px)')
  .option('--no-fonts', 'skip captured web font scaffolding')
  .option('--build', 'run production `vite build` after generating files', false)
  .option('--verify-offline', 'verify built app in headless Chromium with all external requests blocked (implies --build)', false)
  .option('--verify-visual', 'run full offline visual scroll contract (demo-run.ts --offline) from the sibling trace screenshots (implies --build)', false)
  .option('--portable', 'emit a portable app: vite.config.ts without host-absolute paths, temp node_modules symlink removed after build/verify', false)
  .option('--profile <name>', 'probe profile used with --url: strict (default, stage-tested) or fast', 'strict')
  .option('--channel <name>', 'browser channel when probing --url (e.g. chrome; falls back to bundled Chromium if unavailable)');

program.parse(process.argv);
const opts = program.opts<ExportOptions>();

async function main(): Promise<void> {
  if (!opts.url && !opts.trace && !opts.spec) {
    throw new Error('Provide one of --url, --trace, or --spec');
  }

  const outDir = path.resolve(opts.out);
  const srcDir = path.join(outDir, 'src');
  const publicDir = path.join(outDir, 'public');
  await fs.emptyDir(outDir);
  await fs.ensureDir(srcDir);
  await fs.ensureDir(publicDir);

  let tracePath = opts.trace ? path.resolve(opts.trace) : undefined;
  let specPath = opts.spec ? path.resolve(opts.spec) : undefined;

  if (opts.url) {
    const probeDir = path.join(outDir, '.probe');
    const profile = opts.profile === 'fast' ? 'fast' : 'strict';
    const probeArgs = [
      'tsx', 'src/probe/run.ts',
      '--url', opts.url,
      '--out', probeDir,
      ...PROBE_PROFILES[profile],
      '--channel', opts.channel ?? 'chrome',
    ];
    // STAGE102: probe --url mewarisi heap Node yang sama dengan runner stage.
    await runCmd('npx', probeArgs, undefined, { NODE_OPTIONS: `${process.env.NODE_OPTIONS ?? ''} --max-old-space-size=8192`.trim() });
    tracePath = path.join(probeDir, 'trace.json');
  }

  let spec: STDIRSpec;
  let slugDir: string;
  let traceObj: ProbeOutput | undefined;
  let builtInvariants: ReturnType<typeof buildSTDIR>['report']['invariants'];
  if (specPath) {
    spec = await fs.readJson(specPath);
    slugDir = path.dirname(specPath);
    const siblingTrace = path.join(slugDir, 'trace.json');
    if (!tracePath && (await fs.pathExists(siblingTrace))) tracePath = siblingTrace;
  } else {
    traceObj = await fs.readJson(tracePath!);
    slugDir = path.dirname(tracePath!);
    const built = buildSTDIR(traceObj!, { slugDir, layoutMode: 'measured' });
    if (!built.report.validation.valid) {
      throw new Error(`Invalid ST-DIR built from trace: ${built.report.validation.errors.join('; ')}`);
    }
    spec = built.spec;
    builtInvariants = built.report.invariants;
    specPath = path.join(outDir, '.stdir.json');
    await fs.writeJson(specPath, spec, { spaces: 2 });
  }

  // Optional Scene IR binding (explicit --scene-ir or --auto-scene)
  let sceneSourceDir: string | undefined;
  let sceneMode: '3d-mesh' | 'band' | undefined;
  let sceneFallbackReason: string | undefined;
  if (opts.sceneIr) {
    const absScene = path.resolve(opts.sceneIr);
    sceneSourceDir = path.dirname(absScene);
    const loadedScene = (await fs.readJson(absScene)) as SceneIR;
    const check = validateSceneIR(loadedScene, sceneSourceDir);
    if (!check.valid) throw new Error(`Invalid Scene IR: ${check.errors.join('; ')}`);
    if (loadedScene.stage.draco === undefined) {
      const modelAbs = path.resolve(sceneSourceDir, loadedScene.stage.model);
      if (glbUsesDraco(modelAbs)) loadedScene.stage.draco = true;
    }
    spec.scene = loadedScene;
    sceneMode = isBandModeSceneIR(loadedScene) ? 'band' : '3d-mesh';
    sceneFallbackReason = typeof loadedScene.reference?.fallbackReason === 'string'
      ? loadedScene.reference.fallbackReason
      : undefined;
  } else if (opts.autoScene && tracePath) {
    traceObj = traceObj ?? (await fs.readJson(tracePath));
    if (traceHasSceneAssets(tracePath, traceObj!)) {
      const sceneTmp = path.join(outDir, '.scene-ir');
      const produced = await produceSceneIR({ tracePath, outDir: sceneTmp, mode: 'auto' });
      spec.scene = produced.ir;
      sceneSourceDir = sceneTmp;
      sceneMode = produced.resolvedMode;
      sceneFallbackReason = produced.fallbackReason;
    }
  }

  // Sanitize provably dead upstream external media (HTTP 403/404/410/451 recorded
  // in assets/coverage.json) for standalone offline export, reporting them transparently.
  const deadUpstreamMedia = await sanitizeDeadUpstreamMedia(spec, slugDir);

  // Compile React + Kinetics + optional SceneStage
  const compiled = compileReact(spec, { responsive: opts.responsive });
  await fs.writeFile(path.join(srcDir, 'GeneratedPage.tsx'), compiled.source, 'utf8');
  await fs.writeFile(path.join(srcDir, 'kinetics.json'), compiled.kineticsJson, 'utf8');

  let sceneAssetsCopied = 0;
  if (spec.scene && compiled.sceneStageSource && sceneSourceDir) {
    await fs.writeFile(path.join(srcDir, 'SceneStage.tsx'), compiled.sceneStageSource, 'utf8');
    const scenePublicDir = path.join(publicDir, 'assets', 'scene');
    await fs.ensureDir(scenePublicDir);
    await fs.writeJson(path.join(scenePublicDir, 'scene-ir.json'), spec.scene, { spaces: 2 });
    const toCopy = new Set<string>([spec.scene.stage.model]);
    for (const inv of spec.scene.modelsInventory ?? []) toCopy.add(inv);
    for (const anchor of spec.scene.anchors) {
      if (anchor.frame) toCopy.add(anchor.frame);
    }
    for (const rel of toCopy) {
      const src = path.resolve(sceneSourceDir, rel);
      if (await fs.pathExists(src)) {
        const dst = path.join(scenePublicDir, rel);
        await fs.ensureDir(path.dirname(dst));
        await fs.copyFile(src, dst);
        sceneAssetsCopied += 1;
      }
    }
    if (sceneMode === '3d-mesh' && spec.scene.stage.draco) {
      const copiedDraco = await copyLocalDracoDecoders(path.join(scenePublicDir, 'draco'), {
        sourceDracoDir: path.join(sceneSourceDir, 'draco'),
      });
      sceneAssetsCopied += copiedDraco.length;
    }
  }

  // Full 5-channel localized media bundle into public/assets/media/
  const mediaAudit = await bundleLocalizedMedia({
    root: spec.root,
    sourceRoot: slugDir,
    targetRoots: [publicDir],
  });

  // Captured web fonts into public/fonts/ + src/fonts.css
  let fontResult = { fontCount: 0, fallbackCount: 0, families: [] as string[], css: '', files: [] as string[] };
  if (opts.fonts) {
    fontResult = await buildFontScaffold({
      spec,
      slugDir,
      publicDir: path.join(publicDir, 'fonts'),
      urlPrefix: '/fonts',
      clean: true,
    });
  }
  await fs.writeFile(path.join(srcDir, 'fonts.css'), fontResult.css || '/* no captured fonts */\n', 'utf8');

  // Optional local hls.min.js if HLS streams are present
  const hlsSrc = path.resolve('playground/public/hls.min.js');
  const needsHls = compiled.source.includes('data-hls=');
  if (needsHls && (await fs.pathExists(hlsSrc))) {
    await fs.copyFile(hlsSrc, path.join(publicDir, 'hls.min.js'));
  }

  const needsThree = sceneMode === '3d-mesh';
  const r3fThree = resolveLocalThreeDir() ?? path.resolve('playground-r3f/node_modules/three');
  const hasLocalThree = await fs.pathExists(r3fThree);

  await fs.writeJson(
    path.join(outDir, 'package.json'),
    {
      name: path.basename(outDir).toLowerCase().replace(/[^a-z0-9-]/g, '-') || 'stdir-app',
      private: true,
      version: '0.1.0',
      type: 'module',
      scripts: { dev: 'vite', build: 'vite build', preview: 'vite preview' },
      dependencies: {
        gsap: '^3.15.0',
        react: '^19.1.0',
        'react-dom': '^19.1.0',
        ...(needsThree ? { three: '^0.180.0' } : {}),
      },
      devDependencies: {
        '@tailwindcss/vite': '^4.1.0',
        '@vitejs/plugin-react': '^4.4.0',
        tailwindcss: '^4.1.0',
        vite: '^6.3.0',
      },
    },
    { spaces: 2 },
  );

  const title = (spec.metadata?.title ?? path.basename(outDir)).replace(/[<>]/g, '');
  await fs.writeFile(
    path.join(outDir, 'index.html'),
    [
      '<!doctype html>',
      '<html lang="en">',
      '  <head>',
      '    <meta charset="UTF-8" />',
      '    <meta name="viewport" content="width=device-width, initial-scale=1.0" />',
      `    <title>${title}</title>`,
      '  </head>',
      '  <body>',
      '    <div id="root"></div>',
      ...(needsHls && (await fs.pathExists(path.join(publicDir, 'hls.min.js')))
        ? ['    <script src="/hls.min.js"></script>']
        : []),
      '    <script type="module" src="/src/main.tsx"></script>',
      '  </body>',
      '</html>',
      '',
    ].join('\n'),
  );

  await fs.writeFile(
    path.join(srcDir, 'index.css'),
    '@import "tailwindcss";\nhtml, body { margin: 0; padding: 0; }\n',
  );
  await fs.writeFile(
    path.join(srcDir, 'main.tsx'),
    [
      'import { StrictMode } from "react";',
      'import { createRoot } from "react-dom/client";',
      'import GeneratedPage from "./GeneratedPage";',
      'import "./index.css";',
      'import "./fonts.css";',
      'createRoot(document.getElementById("root")!).render(<StrictMode><GeneratedPage /></StrictMode>);',
      '',
    ].join('\n'),
  );

  // STAGE102 --portable: tanpa path absolut host — alias three & fs.allow
  // dihilangkan; dependensi `three` di package.json yang dipakai saat build.
  const viteResolve = !opts.portable && needsThree && hasLocalThree
    ? `  resolve: { alias: { three: ${JSON.stringify(r3fThree)} } },\n  server: { fs: { allow: [${JSON.stringify(process.cwd())}, ${JSON.stringify(outDir)}] } },\n`
    : '';
  await fs.writeFile(
    path.join(outDir, 'vite.config.ts'),
    [
      'import { defineConfig } from "vite";',
      'import react from "@vitejs/plugin-react";',
      'import tailwindcss from "@tailwindcss/vite";',
      'export default defineConfig({',
      '  plugins: [react(), tailwindcss()],',
      viteResolve + '  build: { outDir: "dist", assetsInlineLimit: 0 },',
      '});',
      '',
    ].join('\n'),
  );

  // STAGE102: --verify-visual mengimplikasikan --build.
  const shouldBuild = opts.build || opts.verifyOffline || opts.verifyVisual;
  let nmSymlinked = false;
  let viteBin = '';
  let offlineVerification: Awaited<ReturnType<typeof verifyOfflineApp>> | undefined;
  let visualVerification: VisualVerificationSummary | undefined;
  try {
    if (shouldBuild) {
      const outNm = path.join(outDir, 'node_modules');
      const localVite = viteBinPath(outNm);
      if (await fs.pathExists(localVite)) {
        viteBin = localVite;
      } else {
        const cache = await resolveBuildCacheNodeModules();
        if (cache) {
          if (!(await fs.pathExists(outNm))) {
            await fs.symlink(cache.nodeModulesDir, outNm, 'dir');
            nmSymlinked = true;
          }
          viteBin = cache.viteBin;
        } else {
          console.log('[export] build cache not found (playground/node_modules); running npm install in output directory...');
          const npmCmd = process.platform === 'win32' ? 'npm.cmd' : 'npm';
          await runCmd(npmCmd, ['install', '--no-audit', '--no-fund'], outDir);
          viteBin = localVite;
        }
      }
      await runCmd(viteBin, ['build'], outDir);
    }

    if (opts.verifyOffline) {
      const desktopViewport = {
        width: spec.metadata?.viewport?.[0] ?? 1440,
        height: spec.metadata?.viewport?.[1] ?? 900,
      };
      offlineVerification = await verifyOfflineApp({
        appDir: outDir,
        viteBin,
        desktopViewport,
        hasScene: Boolean(spec.scene),
      });
    }

    // STAGE102 --verify-visual: kontrak visual scroll penuh dari trace referensi.
    if (opts.verifyVisual) {
      visualVerification = tracePath
        ? await verifyVisualContract(tracePath, opts.channel ?? 'chrome')
        : { ok: false, skipped: true, reason: 'tidak ada tracePath (pakai --trace atau --url)' };
      console.log(
        `[export] visual  : ok=${visualVerification.ok}` +
          (visualVerification.verdict ? ` verdict=${visualVerification.verdict}` : '') +
          ` (${visualVerification.pass ?? '-'}/${visualVerification.fail ?? '-'}/${visualVerification.unverified ?? '-'}/${visualVerification.vacuous ?? '-'})` +
          (visualVerification.skipped ? ` skipped: ${visualVerification.reason}` : ''),
      );
      if (visualVerification.verdict !== 'pass') process.exitCode = 1;
    }
  } finally {
    // STAGE102 --portable: symlink node_modules sementara dihapus SETELAH
    // --build, --verify-offline, dan --verify-visual selesai (hanya bila ia
    // memang symlink ke cache build playground/node_modules).
    if (opts.portable && nmSymlinked) {
      try {
        const nmPath = path.join(outDir, 'node_modules');
        if ((await fs.lstat(nmPath)).isSymbolicLink()) await fs.remove(nmPath);
      } catch { /* best effort */ }
    }
  }

  const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');
  // STAGE102: hitung denseRaster dari trace bila tersedia (untuk REPORT.md).
  let denseRasterCount: number | null = null;
  try {
    const t = traceObj ?? (tracePath && (await fs.pathExists(tracePath)) ? ((await fs.readJson(tracePath)) as ProbeOutput) : undefined);
    if (t) denseRasterCount = (t.elements ?? []).filter((e) => e.denseRaster).length;
  } catch { /* best effort */ }
  const manifest = {
    generatedAt: new Date().toISOString(),
    // STAGE112A: `source.url` = URL ASLI (--url > spec.metadata.url >
    // trace.metadata.url); judul halaman dicatat terpisah di `source.title`.
    // Sebelumnya `opts.url ?? spec.metadata?.title` → REPORT.md mencetak
    // judul pada baris `Source URL` untuk setiap ekspor dari trace beku.
    source: {
      ...resolveSourceIdentity({
        url: opts.url,
        specUrl: spec.metadata?.url,
        traceUrl: traceObj?.metadata?.url,
        title: spec.metadata?.title,
        traceTitle: traceObj?.metadata?.title,
      }),
      trace: tracePath ?? null,
      spec: specPath ?? null,
    },
    profile: opts.profile,
    portable: opts.portable,
    responsive: opts.responsive,
    scene: spec.scene
      ? { mode: sceneMode, anchors: spec.scene.anchors.length, assetsCopied: sceneAssetsCopied, fallbackReason: sceneFallbackReason ?? null }
      : null,
    denseRaster: denseRasterCount,
    invariants: builtInvariants ?? null,
    mediaAudit,
    deadUpstreamMedia,
    fonts: { captured: fontResult.fontCount, fallbacks: fontResult.fallbackCount, families: fontResult.families },
    hashes: {
      componentSha256: sha256(compiled.source),
      kineticsSha256: sha256(compiled.kineticsJson),
    },
    built: shouldBuild,
    offlineVerification: offlineVerification ?? null,
    visualVerification: visualVerification ?? null,
  };
  await fs.writeJson(path.join(outDir, 'export-manifest.json'), manifest, { spaces: 2 });

  console.log(`[export] out     : ${outDir}`);
  console.log(`[export] media   : ${mediaAudit.copied}/${mediaAudit.referenced} copied (missing=${mediaAudit.missing.length})`);
  console.log(`[export] fonts   : captured=${fontResult.fontCount} fallbacks=${fontResult.fallbackCount}`);
  console.log(`[export] scene   : ${sceneMode ? `${sceneMode} (assets=${sceneAssetsCopied}${sceneFallbackReason ? `, fallback=${sceneFallbackReason}` : ''})` : 'none'}`);
  if (builtInvariants) {
    console.log(
      `[export] invar   : repairs=${builtInvariants.repairs.length} warnings=${builtInvariants.warnings.length} ` +
      `dupText=${builtInvariants.duplicateTextNodes.length} lockedComp=${builtInvariants.lockedCompensationTracks.length}`,
    );
  }
  console.log(`[export] mobile  : responsive=${opts.responsive}`);
  if (offlineVerification) {
    const t768 = offlineVerification.run1.tablet768;
    const t1024 = offlineVerification.run1.tablet1024;
    console.log(
      `[export] offline : ok=${offlineVerification.ok} det=${offlineVerification.deterministic} ` +
      `desktop(broken=${offlineVerification.run1.desktop.brokenImages.length}, badHttp=${offlineVerification.run1.desktop.badResponses.length}, err=${offlineVerification.run1.desktop.consoleErrors.length}) ` +
      (t768 ? `tablet768(spill=${(t768.spillRate * 100).toFixed(1)}%, scrollW=${t768.scrollWidth}, fs=${t768.medianFontPx}px) ` : '') +
      (t1024 ? `tablet1024(spill=${(t1024.spillRate * 100).toFixed(1)}%, scrollW=${t1024.scrollWidth}, fs=${t1024.medianFontPx}px) ` : '') +
      `mobile390(spill=${(offlineVerification.run1.mobile390.spillRate * 100).toFixed(1)}%, scrollW=${offlineVerification.run1.mobile390.scrollWidth}, fs=${offlineVerification.run1.mobile390.medianFontPx}px)`,
    );
    if (!offlineVerification.ok) process.exitCode = 1;
  }
}

main().catch((err) => {
  console.error(`[export] fatal: ${err instanceof Error ? err.message : String(err)}`);
  process.exitCode = 1;
});

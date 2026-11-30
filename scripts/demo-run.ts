#!/usr/bin/env node
/**
 * Demo runner: build one generated page with its font scaffold, serve it with
 * vite preview (detached, so it keeps running), and verify it in a real browser
 * (console errors + screenshots at three scroll positions).
 *
 * Usage:
 *   npx tsx scripts/demo-run.ts --spec-dir runs/demo/14islands --slug 14islands
 *                               [--suffix -det] [--playground playground-demo] [--port 4190]
 */
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import net from 'node:net';
import fs from 'fs-extra';
import path from 'node:path';
import { chromium } from 'playwright';
import { buildFontScaffold } from '../src/compiler/font-scaffold.js';
import { resolveGpuAngleArgs } from '../src/probe/extractor.js';
import type { STDIRSpec } from '../src/dsl/types.js';
import type { ProbeOutput } from '../src/probe/types.js';
import { evaluateCandidateArmParity, evaluatePinContract, verifyBehavior, type DemoCheck, type PinStopBoxes } from '../src/eval/demo-contract.js';
import { verifyForegroundOcclusion, verifyLayout } from '../src/eval/layout-contract.js';
import { evaluateVisualDiff, maskDataUrlPairOnPage, summarizeSettledFrames } from '../src/eval/visual-diff.js';
import { summarizeContract } from '../src/eval/verdict.js';

interface Options {
  slug: string;
  specDir: string;
  suffix: string;
  playground: string;
  port: number;
  offline?: boolean;
  generatedDir?: string;
  channel?: string;
}

function parseArgs(argv: string[]): Options {
  const options: Options = { slug: '14islands', specDir: 'runs/demo/14islands', suffix: '-det', playground: 'playground-demo', port: 4190 };
  for (let index = 2; index < argv.length; index += 1) {
    const flag = argv[index];
    const value = argv[index + 1];
    if (flag === '--slug' && value) options.slug = value;
    else if (flag === '--spec-dir' && value) options.specDir = value;
    else if (flag === '--suffix' && value !== undefined) options.suffix = value;
    else if (flag === '--playground' && value) options.playground = value;
    else if (flag === '--port' && value) options.port = Number.parseInt(value, 10);
    else if (flag === '--offline') options.offline = true;
    else if (flag === '--generated-dir' && value) options.generatedDir = value;
    else if (flag === '--channel' && value) options.channel = value;
  }
  return options;
}

function runSync(command: string, args: string[], cwd?: string): void {
  const result = spawnSync(command, args, { cwd, stdio: 'inherit' });
  if (result.status !== 0) throw new Error(`${command} ${args.join(' ')} exited ${result.status}`);
}

async function waitForServer(url: string, timeoutMs = 30000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(url);
      if (response.ok) return;
    } catch {
      /* retry */
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error(`preview server did not start at ${url}`);
}

async function main(): Promise<void> {
  const options = parseArgs(process.argv);
  const BASE = `http://127.0.0.1:${options.port}`;
  const playground = options.playground;
  const specPath = path.join(options.specDir, 'stdir.json');
  const stdir: STDIRSpec = await fs.readJson(specPath);
  const trace: ProbeOutput = await fs.readJson(path.join(options.specDir, 'trace.json'));
  const generatedDir = options.generatedDir ?? path.join('src/generated', `${options.slug}${options.suffix}`);
  const artifact = await fs.readJson(path.join(generatedDir, 'artifact.json'));
  const sha256 = (value: string) => createHash('sha256').update(value).digest('hex');
  for (const [file, expected] of [[specPath, artifact.specSha256], [path.join(generatedDir, 'GeneratedPage.tsx'), artifact.componentSha256], [path.join(generatedDir, 'kinetics.json'), artifact.kineticsSha256]]) {
    if (!expected || sha256(await fs.readFile(file, 'utf8')) !== expected) throw new Error(`Stale or mismatched artifact: ${file}. Re-run trace → spec → compiler.`);
  }
  // Never overwrite a manual playground or silently attach to a stale server.
  if (await fs.pathExists(playground)) throw new Error(`Playground already exists: ${playground}. Use a fresh path.`);
  await new Promise<void>((resolve, reject) => {
    const probe = net.createServer();
    probe.once('error', reject);
    probe.listen(options.port, '127.0.0.1', () => probe.close(error => error ? reject(error) : resolve()));
  });

  // 1. Prepare a dedicated playground (fresh copy, shared node_modules).
  await fs.ensureDir(path.join(playground, 'src'));
  for (const file of ['vite.config.ts', 'index.html', 'package.json']) {
    await fs.copy(path.join('playground', file), path.join(playground, file));
  }
  for (const file of ['main.tsx', 'index.css']) {
    await fs.copy(path.join('playground', 'src', file), path.join(playground, 'src', file));
  }
  await fs.symlink(path.resolve('playground/node_modules'), path.join(playground, 'node_modules'), 'dir');

  // 2. Copy the generated component and scaffold the captured fonts.
  await fs.copy(path.join(generatedDir, 'GeneratedPage.tsx'), path.join(playground, 'src', 'GeneratedPage.tsx'));
  // C5/STAGE74: kinetics.json ikut disalin — GeneratedPage.tsx mengimpornya;
  // tanpa file ini build gagal ("Could not resolve ./kinetics.json").
  const kineticsSrc = path.join(generatedDir, 'kinetics.json');
  const kineticsDst = path.join(playground, 'src', 'kinetics.json');
  await fs.copy(kineticsSrc, kineticsDst);
  // STAGE84/87: salin SceneStage.tsx + assets/scene/ + alias three bila artefak membawa scene hybrid.
  const sceneStageSrc = path.join(generatedDir, 'SceneStage.tsx');
  if (await fs.pathExists(sceneStageSrc)) {
    await fs.copy(sceneStageSrc, path.join(playground, 'src', 'SceneStage.tsx'));
    const sceneAssetsSrc = path.join(generatedDir, 'assets', 'scene');
    if (await fs.pathExists(sceneAssetsSrc)) {
      await fs.copy(sceneAssetsSrc, path.join(playground, 'public', 'assets', 'scene'));
    }
    const r3fThree = path.resolve('playground-r3f/node_modules/three');
    if (await fs.pathExists(r3fThree)) {
      await fs.writeFile(
        path.join(playground, 'vite.config.ts'),
        `import { defineConfig } from 'vite';\nimport react from '@vitejs/plugin-react';\nimport tailwindcss from '@tailwindcss/vite';\nexport default defineConfig({ plugins: [react(), tailwindcss()], resolve: { alias: { three: ${JSON.stringify(r3fThree)} } }, server: { fs: { allow: [${JSON.stringify(process.cwd())}] } } });\n`,
      );
    }
  }
  // Aset tertangkap (media/models/fonts) → public/assets: URL
  // `/assets/media/…` hasil canonicalization harus resolve offline; tanpa ini
  // gambar jatuh ke SPA-fallback (text/html) dan tampak rusak.
  for (const dir of ['media', 'models', 'fonts']) {
    const src = path.join(options.specDir, 'assets', dir);
    if (await fs.pathExists(src)) {
      await fs.copy(src, path.join(playground, 'public', 'assets', dir));
    }
  }
  // Harness index.html mereferensikan /hls.min.js — salin agar tak 404.
  const hlsSrc = path.join('playground', 'public', 'hls.min.js');
  if (await fs.pathExists(hlsSrc)) {
    await fs.copy(hlsSrc, path.join(playground, 'public', 'hls.min.js'));
  }
  const scaffold = await buildFontScaffold({
    spec: (await fs.readJson(specPath)) as STDIRSpec,
    slugDir: options.specDir,
    publicDir: path.join(playground, 'public', 'fonts'),
    clean: true,
  });
  await fs.writeFile(path.join(playground, 'src', 'fonts.css'), scaffold.css.length > 0 ? scaffold.css : '/* no captured fonts */\n');
  console.log(`[demo] fonts: ${scaffold.fontCount} captured + ${scaffold.fallbackCount} metric fallback(s) [${scaffold.families.join(', ')}]`);

  // 3. Build and serve (detached so the server outlives this process).
  runSync('npm', ['run', 'build'], playground);
  const server = spawn('npx', ['vite', 'preview', '--port', String(options.port), '--strictPort', '--host', '127.0.0.1'], {
    cwd: playground,
    stdio: 'ignore',
    detached: true,
  });
  server.unref();
  await waitForServer(BASE);
  console.log(`[demo] serving ${BASE}`);

  // 4. Verify in a real browser: console errors + scroll screenshots.
  //    Channel harus SENADA dengan probe: referensi direkam di Chrome for
  //    Testing (`--channel chrome`), dan subset font dengan family/weight sama
  //    bisa berbeda metrik antara binary (terukur: teks yang sama 328px di
  //    Chrome vs 312px di chromium bawaan → Δx −20 pada anchor inline
  //    Brittany). Verifikasi di binary lain mengukur halaman melawan font
  //    yang berbeda dari referensinya sendiri.
  const angleArgs = resolveGpuAngleArgs();
  const angleLaunch = angleArgs.length > 0 ? { args: angleArgs } : {};
  let browser;
  try {
    browser = await chromium.launch({ headless: true, ...(options.channel ? { channel: options.channel } : {}), ...angleLaunch });
  } catch (error) {
    if (!options.channel) throw error;
    console.warn(`[demo] channel "${options.channel}" unavailable (${error instanceof Error ? error.message.slice(0, 120) : String(error)}); falling back to bundled chromium — visual/layout deltas may shift against a chrome-channel reference`);
    browser = await chromium.launch({ headless: true, ...angleLaunch });
  }
  const viewport = { width: stdir.metadata?.viewport?.[0] ?? 1440, height: stdir.metadata?.viewport?.[1] ?? 900 };
  const context = await browser.newContext({ viewport, serviceWorkers: 'block' });
  const blocked: string[] = [], badResponses: string[] = [], requestFailures: string[] = [];
  if (options.offline) await context.route('**/*', route => {
    const url = route.request().url();
    if (/^https?:/.test(url) && new URL(url).origin !== BASE) { blocked.push(url); return route.abort(); }
    return route.continue();
  });
  const page = await context.newPage();
  page.on('requestfailed', request => requestFailures.push(`${request.url()}: ${request.failure()?.errorText}`));
  page.on('response', response => {
    const resource = response.request().resourceType();
    const type = response.headers()['content-type'] ?? '';
    if (response.status() >= 400 || (['image', 'media', 'font', 'script', 'stylesheet'].includes(resource) && /text\/html/.test(type))) badResponses.push(`${response.status()} ${type} ${response.url()}`);
  });
  const errors: string[] = [];
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(message.text().slice(0, 200));
  });
  page.on('pageerror', (error) => errors.push(String(error).slice(0, 200)));
  await page.goto(BASE, { waitUntil: 'networkidle', timeout: 30000 });
  await page.waitForTimeout(1500);
  await page.evaluate(() => document.fonts.ready);
  // Layout diukur pada keadaan DIAM: entrance/interlude (timeTracks) harus
  // selesai — mengukur saat replay masih berjalan menangkap offset transient
  // (pil hero dua26 +21px saat intro headline berjalan).
  const settleTail = Math.max(0, ...(stdir.timeTracks ?? []).map(t => t.delayMs + t.durationMs));
  await page.waitForTimeout(2500 + settleTail);
  const layoutChecks = await verifyLayout(page, stdir, trace);
  // STAGE126: paritas lengan pada kandidat (keadaan diam s=0) — kotak elemen terlihat
  // harus sama dengan lengan referensi; diukur sebelum halaman digulir.
  const candidateArmParity = await evaluateCandidateArmParity(page, trace);

  const proofDir = path.join(options.specDir, 'proof');
  await fs.ensureDir(proofDir);
  const maxScroll = await page.evaluate(() => document.documentElement.scrollHeight - window.innerHeight);
  // KOORDINAT KANONIK (§12): piksel scroll aktual. Stop kandidat mengikuti
  // offset TERCATAT lengan referensi — dokumen yang tumbuh saat scroll
  // (lazy render) membuat fraksi 0.25×maxScroll-final ≠ stop 0.25 referensi
  // (pudding: 8563 vs 8167px — batas chapter ada di dalam selisih itu).
  const refFramesByProgress = new Map(
    (trace.metadata?.referenceFrames ?? []).map((frame) => [frame.progress, frame]),
  );
  const settledGeomByProgress = new Map(
    (trace.metadata?.settledGeometry ?? []).map((sample) => [sample.progress, sample.scrollY]),
  );
  const traceSteps = (trace.screenshots ?? []).map((s) => s.progress).filter((p) => Number.isFinite(p));
  const positions = traceSteps.length >= 3 ? Array.from(new Set([0, ...traceSteps, 1])).sort((a, b) => a - b) : [0, 0.5, 1];
  const capturedShots: Array<{ progress: number; path: string }> = [];
  const scrollOcclusionChecks: DemoCheck[] = [];
  // STAGE113: kotak viewport elemen ber-pin (p:1 di semua state) pada tiap stop —
  // bukti perilaku bagi kontrak pin (lihat evaluatePinContract).
  const pinnedIds = trace.elements.filter((el) => el.states.length > 1 && el.states.every((s) => s.p === 1)).map((el) => el.id);
  const pinStops: PinStopBoxes[] = [];
  // STAGE119: bila tinggi dokumen antara lengan referensi bersih (`referenceFrames`)
  // dan pasca-sweep (`settledGeometry`) terbukti menyimpang di ujung halaman (>10px
  // atau `offsetAdjusted`), koordinat kandidat berada pada ruang pasca-sweep —
  // selaraskan stop tengah yang menyimpang >2px ke `settledScrollY` agar tidak
  // menggeser seluruh viewport sebesar delta tinggi lazy (lume-land s=0.50: Δ=11px).
  // Situs bertinggi stabil (|ref - sg| <= 1px) tidak tersentuh (0px delta).
  const terminalRefFrame =
    refFramesByProgress.get(1) ??
    [...refFramesByProgress.entries()].find(([p]) => p >= 0.999)?.[1];
  const terminalSettledY =
    settledGeomByProgress.get(1) ??
    [...settledGeomByProgress.entries()].find(([p]) => p >= 0.999)?.[1];
  const pageHeightDiverged =
    Boolean(terminalRefFrame?.offsetAdjusted) ||
    (terminalRefFrame?.offsetY !== undefined &&
      terminalSettledY !== undefined &&
      Math.abs(terminalRefFrame.offsetY - terminalSettledY) > 10);
  for (const progress of positions) {
    const refFrame = refFramesByProgress.get(progress);
    const settledScrollY = settledGeomByProgress.get(progress);
    // Coordinate-system parity (STAGE89/STAGE91/STAGE119):
    // Candidate DOM coordinates come from the post-sweep (`settledGeometry`) pass.
    // 1. At terminal stop (progress >= 0.999), if the reference arm clamped
    //    (`offsetAdjusted`) or lazy DOM growth shifted document end between
    //    clean-load `referenceFrames` and post-sweep `settledGeometry` (> 10px),
    //    align to `settledScrollY ?? maxScroll` (without overshooting on
    //    height-stable sites where refFrame.offsetY === settledScrollY).
    // 2. At intermediate stops, align to `settledScrollY` when lazy DOM growth
    //    shifted a stop by > half a viewport OR when terminal height already
    //    proved clean-load vs post-sweep divergence (`pageHeightDiverged`) and
    //    this stop diverged by > 2px.
    const terminalDiverged =
      progress >= 0.999 &&
      (Boolean(refFrame?.offsetAdjusted) ||
        (refFrame?.offsetY !== undefined &&
          settledScrollY !== undefined &&
          Math.abs(refFrame.offsetY - settledScrollY) > 10));
    const intermediateDiverged =
      progress < 0.999 &&
      refFrame?.offsetY !== undefined &&
      settledScrollY !== undefined &&
      (Math.abs(refFrame.offsetY - settledScrollY) > viewport.height * 0.5 ||
        (pageHeightDiverged && Math.abs(refFrame.offsetY - settledScrollY) > 2));
    const scrollTarget = terminalDiverged
      ? (settledScrollY ?? maxScroll)
      : intermediateDiverged
        ? settledScrollY!
        : (refFrame?.offsetY ?? Math.round(maxScroll * progress));
    await page.evaluate((value) => window.scrollTo(0, value), scrollTarget);
    // Masa tenam kandidat = rezim lengan referensi: frame referensi direkam
    // SETELAH halaman diam (waypoint + tunggu stabil + tenam ~2,2 dtk).
    // Kandidat yang difoto mid-flight (scrub 0.8, lerp marquee, entrance
    // berjalan) membandingkan dua fase berbeda — skor pupus bukan karena
    // salah gambar, tetapi karena salah waktu (two26 stop 0.5/0.25).
    const timeTrackTail = Math.max(0, ...(stdir.timeTracks ?? []).map(t => t.delayMs + t.durationMs));
    await page.waitForTimeout(2500 + timeTrackTail);
    if (pinnedIds.length > 0) {
      const boxes = await page.evaluate((ids) =>
        Object.fromEntries(
          ids.map((id) => {
            const el = document.querySelector(`[data-node="${CSS.escape(id)}"]`);
            if (!el) return [id, null];
            const r = el.getBoundingClientRect();
            return [id, [r.x, r.y, r.width, r.height]];
          }),
        ) as Record<string, [number, number, number, number] | null>,
        pinnedIds,
      );
      pinStops.push({ progress, boxes });
    }
    const shotPath = path.join(proofDir, `scroll_${progress.toFixed(2)}.png`);
    // Tunggu gambar selesai dimuat sebelum screenshot stop: cover malas yang
    // dimuat saat scroll dalam menghasilkan tangkapan hitam bila dicapture
    // sebelum termuat (cuberto stop 0,50). Batas 8 dtk, gagal → lanjut jujur.
    await page
      .waitForFunction(
        () => [...document.images].every((image) => image.complete),
        { timeout: 8000 },
      )
      .catch(() => undefined);
    await page.screenshot({ path: shotPath });
    capturedShots.push({ progress, path: shotPath });
    if (progress > 0 && (progress === 0.5 || progress === 1)) {
      const occ = await verifyForegroundOcclusion(page, trace, progress.toFixed(2));
      if (occ.status !== 'not-applicable') scrollOcclusionChecks.push(occ);
    }
    console.log(`[demo] screenshot scroll=${progress} -> runs/demo/${options.slug}/proof/scroll_${progress.toFixed(2)}.png`);
  }
  const metrics = await page.evaluate(() => {
    const fixed = Array.from(document.querySelectorAll<HTMLElement>('[data-node]'))
      .filter((el) => ['fixed', 'sticky'].includes(getComputedStyle(el).position))
      .map((el) => ({
        node: el.dataset.node ?? '',
        height: Math.round(el.getBoundingClientRect().height),
        position: getComputedStyle(el).position,
      }));
    // STAGE113: keadaan SETIAP simpul + leluhur terkunci-viewport terdekat —
    // kontrak pin menerima pin lewat induk fixed/sticky (lihat evaluatePinContract).
    const lockedSet = new Set(fixed.map((entry) => entry.node));
    const pinNodes = Object.fromEntries(
      Array.from(document.querySelectorAll<HTMLElement>('[data-node]')).map((el) => {
        let lockedAncestor: string | null = null;
        for (let cursor = el.parentElement; cursor; cursor = cursor.parentElement) {
          const id = cursor.dataset?.node;
          if (id && lockedSet.has(id)) {
            lockedAncestor = id;
            break;
          }
        }
        return [el.dataset.node ?? '', { height: Math.round(el.getBoundingClientRect().height), position: getComputedStyle(el).position, lockedAncestor }];
      }),
    );
    const brokenImages = Array.from(document.images)
      .filter((img) => !img.complete || img.naturalWidth === 0)
      .map((img) => img.currentSrc || img.src);
    const hooks = (window as unknown as { __probeHooks?: { ScrollTrigger?: { getAll?: () => unknown[] } } }).__probeHooks;
    const scrollTriggers = hooks?.ScrollTrigger?.getAll?.().length ?? null;
    return {
      documentHeight: document.documentElement.scrollHeight,
      dataNodes: document.querySelectorAll('[data-node]').length,
      fonts: Array.from(document.fonts).filter((face) => face.status === 'loaded').map((face) => face.family),
      canvasCount: document.querySelectorAll('canvas').length,
      fixed,
      pinNodes,
      brokenImages,
      scrollTriggers,
    };
  });
  // Bukti kanal interaksi: field trace (probe baru) atau artefak discovery
  // di dir fixture (trace lama yang sudah menjalankan --interaction-discover).
  let interactionEvidence: { graphs: number; edges: number; skipped: string[] } | null =
    trace.interactionDiscovery ?? null;
  if (!interactionEvidence) {
    const discoveryPath = path.join(options.specDir, 'discovery.json');
    if (await fs.pathExists(discoveryPath)) {
      const plan = await fs.readJson(discoveryPath).catch(() => null);
      if (plan && typeof plan.graphs === 'number') {
        interactionEvidence = {
          graphs: plan.graphs,
          edges: 0,
          skipped: Array.isArray(plan.skipped) ? plan.skipped.slice(0, 8) : [],
        };
      }
    }
  }
  const behaviorChecks = await verifyBehavior(page, stdir, trace, interactionEvidence);
  // Mask ambient terukur: bbox `<video>` pada keadaan settle tiap stop
  // (settledGeometry) — piksel video loop tidak mungkin cocok frame-per-frame
  // dengan kandidat, dan scorer harus menilai konten statis yang direkonstruksi.
  const settledSamplesForMask = (trace.metadata.settledGeometry ?? [])
    .slice()
    .sort((a, b) => a.progress - b.progress);
  const videoFreezeSynced = trace.metadata.videoFreeze?.synchronized === true;
  const videoEls = trace.elements.filter(el => el.tag === 'video');
  const videoIds = new Set(
    videoEls
      .filter((el) => !(videoFreezeSynced && (el.canvasFrames?.length ?? 0) >= 2))
      .map((el) => el.id),
  );
  const viewportArea = Math.max(1, viewport.width * viewport.height);
  const ambientMaskFor = (progress: number): Array<[number, number, number, number]> => {
    if (settledSamplesForMask.length === 0 || videoIds.size === 0) return [];
    const sample = settledSamplesForMask
      .slice()
      .sort((a, b) => Math.abs(a.progress - progress) - Math.abs(b.progress - progress))[0]!;
    const rects: Array<[number, number, number, number]> = [];
    for (const id of videoIds) {
      const box = sample.boxes[id];
      if (box && box.rendered[2] > 0 && box.rendered[3] > 0) {
        const rx = Math.max(0, box.rendered[0]);
        const ry = Math.max(0, box.rendered[1]);
        const rw = Math.max(0, Math.min(viewport.width, box.rendered[0] + box.rendered[2]) - rx);
        const rh = Math.max(0, Math.min(viewport.height, box.rendered[1] + box.rendered[3]) - ry);
        // STAGE94: when videoFreeze is synchronized across arms, never black out
        // >= 90% of the viewport (which destroys all foreground text & forces VACUOUS).
        if (videoFreezeSynced && rw * rh >= viewportArea * 0.9) continue;
        rects.push([box.rendered[0], box.rendered[1], box.rendered[2], box.rendered[3]]);
      }
    }
    return rects;
  };
  const visualDiff = await evaluateVisualDiff(browser, options.specDir, trace, capturedShots, ambientMaskFor);
  if (visualDiff.report) {
    await fs.writeJson(path.join(proofDir, 'visual-diff.json'), visualDiff.report, { spaces: 2 });
  }
  // ── Validitas REFERENSI — diperiksa sebelum kontrak lain dibaca. Kontrak
  //    layout/visual hanya membandingkan halaman dengan trace; bila trace
  //    direkam dengan pemilik scroll yang salah, semua "pass" di bawahnya
  //    adalah konsistensi-diri, bukan fidelitas terhadap situs. ─────────────
  const referenceChecks: DemoCheck[] = [];
  const driver = trace.metadata.scrollDriver;
  referenceChecks.push({
    name: 'reference: scroll driver',
    status: driver?.method === 'wheel-verified' ? 'pass' : 'unverified',
    detail: !driver
      ? 'trace has no scroll-driver evidence (recorded before wheel calibration) — re-probe before trusting scroll-dependent checks'
      : `${driver.driver}${driver.selector ? ` ${driver.selector}` : ''} via ${driver.method}; ready after ${driver.readyAfterMs}ms; locked attempts=${driver.lockedAttempts}${driver.note ? `; ${driver.note}` : ''}`,
  });
  const settle = trace.metadata.scrollSettle;
  if (settle) {
    const unconverged = settle.samples - settle.converged;
    const offTarget = settle.offTarget ?? 0;
    // STAGE113: alasan tidak konvergen ikut dilaporkan — `moving` adalah bukti
    // gerak sejati; dua alasan lain adalah kegagalan pembacaan, bukan gerak.
    const reasons = settle.unconvergedReasons
      ? `; reasons moving=${settle.unconvergedReasons.moving ?? 0} settling=${settle.unconvergedReasons.settling ?? 0} signature=${settle.unconvergedReasons['signature-length'] ?? 0} poll-starved=${settle.unconvergedReasons['poll-starved'] ?? 0}`
      : '';
    referenceChecks.push({
      name: 'reference: scroll settle',
      status: offTarget > 0 ? 'fail' : unconverged === 0 ? 'pass' : unconverged / settle.samples <= 0.05 ? 'pass' : 'unverified',
      detail: `converged ${settle.converged}/${settle.samples}; off-target=${offTarget}; max residual=${settle.maxResidualPx}px/poll; max wait=${settle.maxWaitMs}ms; masked time-animated slots=${settle.maskedSlots}${reasons}`,
    });
  }
  const frames = trace.metadata.referenceFrames;
  referenceChecks.push(summarizeSettledFrames(frames ?? []));
  // Cakupan kontrak layout dilaporkan apa adanya: ia hanya mengukur viewport
  // awal, bukan seluruh dokumen.
  const layoutMeasured = layoutChecks.filter((check) => check.name.startsWith('layout:')).length;
  referenceChecks.push({
    name: 'coverage: layout contract',
    status: 'not-applicable',
    detail: `${layoutMeasured}/${trace.elements.length} trace elements measured (initial viewport only); elements below the fold are covered by visual stops only`,
  });
  const checks: DemoCheck[] = [...referenceChecks, ...layoutChecks, ...scrollOcclusionChecks, ...behaviorChecks, ...visualDiff.checks];
  // R-B: state video diukur SEBELUM browser ditutup (kontrak decode offline).
  const videoStates = await page.evaluate(() => Array.from(document.querySelectorAll('video')).map(video => ({
    src: (video.currentSrc || video.getAttribute('src') || '').slice(0, 120),
    readyState: video.readyState,
    errorCode: video.error ? video.error.code : null,
    poster: video.getAttribute('poster') || '',
    unsupported: video.getAttribute('data-media-decode') === 'unsupported',
  })));
  await browser.close();
  await fs.writeJson(path.join(proofDir, 'verify.json'), { url: BASE, metrics, consoleErrors: errors, screenshots: positions, visualMeanScore: visualDiff.report?.meanScore ?? null }, { spaces: 2 });

  // ── Kontrak pasca-build (Fase 4.7) — kelas error lapangan dijaga di sini:
  //    media lokal rusak (SPA-fallback), elemen fixed men-stretch, bukti pin
  //    yang hilang di halaman, dan timeTracks tanpa trigger runtime. ────────
  checks.push({
    name: 'media: decoded images + HTTP/MIME',
    status: metrics.brokenImages.length + badResponses.length + requestFailures.filter(entry => entry.startsWith(BASE)).length === 0 ? 'pass' : 'fail',
    detail: [...metrics.brokenImages, ...badResponses, ...requestFailures.filter(entry => entry.startsWith(BASE))].join(', ') || 'all requested resources loaded',
  });
  // R-B: video decode readiness — setiap <video> harus readyState ≥ 2
  // (HAVE_CURRENT_DATA) ATAU ber-tanda data-media-decode="unsupported"
  // dengan poster (abstain eksplisit, keluar dari denominator). Decode-fail
  // (src gagal dimuat/didakwa decodable) ≠ render-fail (milik visual-diff).
  {
    const videos = videoStates;
    const decoded = videos.filter(video => video.readyState >= 2).length;
    const abstain = videos.filter(video => video.unsupported && video.readyState < 2);
    const decodeFail = videos.filter(video => !video.unsupported && video.readyState < 2);
    const status = decodeFail.length === 0 ? (videos.length === 0 ? 'not-applicable' : 'pass') : 'fail';
    const why = decodeFail.map(video => `${video.src || '(tanpa src)'} readyState=${video.readyState} error=${video.errorCode ?? 'none'}`).join(' | ');
    checks.push({
      name: 'media: video decode readiness (offline)',
      status,
      detail: videos.length === 0
        ? 'no <video> elements bound (frame-band media is image-based)'
        : `decoded=${decoded}/${videos.length}; unsupported-abstain=${abstain.length} (poster shown); decode-fail=${decodeFail.length}${why ? `: ${why.slice(0, 600)}` : ''}`,
    });
  }
  checks.push({
    name: 'offline: no external network dependencies',
    status: options.offline ? blocked.length === 0 ? 'pass' : 'fail' : 'unverified',
    detail: options.offline ? blocked.join(', ') || 'external requests blocked; none needed' : 'run with --offline to verify',
  });
  // STAGE113: kontrak pin = terkunci (sendiri / lewat leluhur fixed) + tinggi terukur
  // + paritas posisi viewport antar stop (lihat evaluatePinContract).
  checks.push(evaluatePinContract(trace, metrics.pinNodes, pinStops));
  checks.push(candidateArmParity);
  checks.push({
    name: 'runtime errors', status: errors.length ? 'fail' : 'pass', detail: errors.join(' | ') || 'none',
  });
  const contractFailures = checks.filter(check => check.status === 'fail');
  const unverified = checks.filter(check => check.status === 'unverified');
  const vacuous = checks.filter(check => check.status === 'vacuous');
  // Satu verdict tidak cukup: "cocok dengan trace" dan "terbukti mirip situs
  // hidup" adalah dua klaim berbeda (lihat src/eval/verdict.ts).
  const summary = summarizeContract(checks);
  const verdict = summary.verdict;
  await fs.writeJson(path.join(proofDir, 'contract.json'), { generatedAt: new Date().toISOString(), summary, checks }, { spaces: 2 });
  for (const check of checks) {
    console.log(`[demo] contract ${check.status.toUpperCase()}: ${check.name} (${check.detail})`);
  }
  console.log(
    `[demo] VERDICT ${verdict.toUpperCase()}: ${summary.pass} pass, ${summary.fail} fail, ${summary.unverified} unverified` +
      (summary.vacuous ? `, ${summary.vacuous} vacuous` : '') +
      (unverified.length ? ` [${summary.unverifiedChecks.join(', ')}]` : '') +
      (verdict === 'incomplete' ? ' — do not report this run as PASS' : ''),
  );
  console.log(
    `[demo] TRACE-CONSISTENT ${summary.traceConsistent.toUpperCase()} · ` +
      `REFERENCE-FAITHFUL ${summary.referenceFaithful.toUpperCase()} (${summary.referenceFaithfulReason})`,
  );
  if (summary.vacuousChecks.length) {
    console.log(`[demo] vacuous (bukan lulus, bukan gagal): ${summary.vacuousChecks.join(', ')}`);
  }
  if (contractFailures.length > 0) process.exitCode = 1;
  console.log(`[demo] documentHeight=${metrics.documentHeight}px dataNodes=${metrics.dataNodes} loadedFonts=[${metrics.fonts.join(', ')}] canvases=${metrics.canvasCount}`);
  console.log(`[demo] console errors: ${errors.length === 0 ? 'none' : errors.join(' | ')}`);
  await fs.writeJson(path.join(proofDir, 'artifact.json'), { ...artifact, url: BASE, serverPid: server.pid, viewport }, { spaces: 2 });
  console.log(`[demo] generated pipeline: ${BASE} (server process group ${server.pid})`);
}

await main().catch((error) => {
  console.error(`[demo] fatal: ${error instanceof Error ? error.stack ?? error.message : String(error)}`);
  process.exitCode = 1;
});

#!/usr/bin/env node
/** STAGE88 — Bukti live sensor Playwright (`cb`/`sc`) + builder `cb`-aware keluar dari shadow-mode.
 *  Menjalankan `runProbe` ×2 fresh-load pada ground-truth `fixtures/vai/d-anchor-controls.html`
 *  dan memverifikasi:
 *  1) `observability.containingBlock === 'explicit'` & `scrollport === 'explicit'`
 *  2) `#ctl-parent-t-inner` (`q0.1.2.0`, fixed dalam leluhur `translateZ(0)`) → sensor merekam `cb === 'q0.1.2'`,
 *     builder meng-emisi `absolute` (TIDAK pernah dipromosi viewport-fixed, Invarian I3)
 *  3) `#ctl-fade` (`q0.1.0`, fixed + fade) → `cb` absen → builder meng-emisi `fixed`
 *  4) `#ctl-slide` (`q0.1.1`, fixed + transform slide -90→0px) → `cb` absen →
 *     builder default (`cb`-aware) meng-emisi `fixed` (dengan inset pra-transform `top-[96px]`),
 *     vs guard `strict` lama yang menolaknya
 *  5) `#ctl-parallax` (`q0.1.3`) & `#flow` (`q0.1.5`) → tetap `absolute` (bukan fixed)
 *  Output: runs/stage88-sensor-cb/proof.json
 */
import http from 'node:http';
import path from 'node:path';
import fs from 'fs-extra';
import { closeAllBrowsers, createConfig, runProbe } from '../src/probe/extractor.js';
import { buildSTDIR } from '../src/dsl/build-stdir.js';
import type { STDIRNode } from '../src/dsl/types.js';

const OUT = path.resolve('runs/stage88-sensor-cb');
const FIXTURE = path.resolve('fixtures/vai/d-anchor-controls.html');

const findNode = (root: STDIRNode, id: string): STDIRNode | undefined => {
  if (root.id === id) return root;
  for (const child of root.children ?? []) {
    const hit = findNode(child, id);
    if (hit) return hit;
  }
  return undefined;
};

async function main() {
  await fs.emptyDir(OUT);
  const html = await fs.readFile(FIXTURE, 'utf8');
  const server = http.createServer((_req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(html);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const addr = server.address();
  const port = typeof addr === 'object' && addr ? addr.port : 0;
  const url = `http://127.0.0.1:${port}/`;

  try {
    const runs = [];
    for (let r = 1; r <= 2; r += 1) {
      const outDir = path.join(OUT, `run${r}`);
      const trace = await runProbe(createConfig({
        url,
        outDir,
        viewport: { width: 1280, height: 800 },
        denseScan: true,
        denseStepPx: 50,
        denseSettleMs: 30,
        settleMs: 100,
        warmupMs: 200,
        captureScreenshots: false,
        headless: true,
        dismissCookies: false,
      }));
      const byEl = new Map(trace.elements.map((e) => [e.id, e]));
      const cbAware = buildSTDIR(trace, { slugDir: outDir, layoutMode: 'measured' }).spec;
      const strictOptOut = buildSTDIR(trace, { slugDir: outDir, layoutMode: 'measured', fixedGuard: 'strict' }).spec;

      const checkIds = ['q0.1.0', 'q0.1.1', 'q0.1.2', 'q0.1.2.0', 'q0.1.3', 'q0.1.5'];
      const summary = Object.fromEntries(
        checkIds.map((id) => {
          const el = byEl.get(id);
          const node = findNode(cbAware.root, id);
          const strictNode = findNode(strictOptOut.root, id);
          return [id, {
            sensorPos: el?.style?.pos ?? null,
            sensorCb: el?.cb ?? null,
            sensorSc: el?.sc ?? null,
            pvcCount: el?.pvc?.length ?? 0,
            pfcCount: el?.pfc?.length ?? 0,
            cbAwarePosition: node?.layout?.position ?? null,
            cbAwareInset: node?.layout?.inset ?? null,
            strictPosition: strictNode?.layout?.position ?? null,
          }];
        }),
      );

      const pass =
        trace.metadata.observability?.containingBlock === 'explicit' &&
        trace.metadata.observability?.scrollport === 'explicit' &&
        summary['q0.1.0'].sensorPos === 'fixed' &&
        summary['q0.1.0'].sensorCb === null &&
        summary['q0.1.0'].cbAwarePosition === 'fixed' &&
        summary['q0.1.1'].sensorPos === 'fixed' &&
        summary['q0.1.1'].sensorCb === null &&
        summary['q0.1.1'].cbAwarePosition === 'fixed' &&
        Boolean(summary['q0.1.1'].cbAwareInset?.includes('top-[96px]')) &&
        summary['q0.1.2.0'].sensorPos === 'fixed' &&
        summary['q0.1.2.0'].sensorCb === 'q0.1.2' &&
        summary['q0.1.2.0'].cbAwarePosition !== 'fixed' &&
        summary['q0.1.3'].cbAwarePosition !== 'fixed' &&
        summary['q0.1.5'].cbAwarePosition !== 'fixed';

      runs.push({
        run: r,
        observability: trace.metadata.observability,
        elementsWithCb: trace.elements.filter((e) => Boolean(e.cb)).length,
        summary,
        pass,
      });
      console.log(`[s88] run${r}: pass=${pass} elementsWithCb=${trace.elements.filter((e) => Boolean(e.cb)).length}`);
      console.log(JSON.stringify(summary, null, 2));
    }

    const deterministic = JSON.stringify(runs[0]!.summary) === JSON.stringify(runs[1]!.summary);
    const allPass = deterministic && runs.every((r) => r.pass);
    await fs.writeJson(path.join(OUT, 'proof.json'), { generatedAt: new Date().toISOString(), allPass, deterministic, runs }, { spaces: 2 });
    console.log(`\n[s88] allPass=${allPass} deterministic=${deterministic} -> runs/stage88-sensor-cb/proof.json`);
    if (!allPass) process.exitCode = 1;
  } finally {
    await closeAllBrowsers();
    server.close();
  }
}

main().catch((err) => { console.error('[s88] fatal:', err); process.exitCode = 1; });

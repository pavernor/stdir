/**
 * Asset capture e2e (offline, local HTTP server): media streaming dengan
 * Range request harus tetap tertangkap.
 *
 * Sejarah (2026-11-11, APC / BunnyCDN): 4 video hero direquest browser dengan
 * `Range: bytes=0-` → respons 206 → listener menolaknya ("partial bodies are
 * not standalone files"), lalu semua fallback juga gagal (`credentials:
 * 'include'` + `Access-Control-Allow-Origin: *` adalah kombinasi CORS yang
 * diharamkan; error terakhir menimpa semua alasan sebelumnya). Akibatnya
 * <source src> di halaman hasil tetap menunjuk CDN remote → offline FAIL.
 *
 * Jalankan: tsx src/probe/assets.test.ts
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'fs-extra';
import { createHash } from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { chromium } from 'playwright';
import { captureAssets } from './assets.js';

console.log('[assets] Starting assets.test.ts...');

/** MP4-ish bytes (content-type is what matters; the MIME gate checks video/). */
const VIDEO_BYTES = Buffer.from(
  Array.from({ length: 96 * 1024 }, (_, i) => (i * 7 + 13) & 0xff),
);
const OTHER_VIDEO = Buffer.from(
  Array.from({ length: 64 * 1024 }, (_, i) => (i * 11 + 5) & 0xff),
);

/** Range-aware static server: `bytes=0-` → 206 with the FULL body. */
function startServer(): Promise<{ port: number; close: () => Promise<void>; rangeHits: Map<string, number> }> {
  const rangeHits = new Map<string, number>();
  const server = http.createServer((req, res) => {
    const name = (req.url ?? '').replace(/^\/+/, '').split('?')[0]!;
    const body = name === 'clip.mp4' ? VIDEO_BYTES : name === 'other.mp4' ? OTHER_VIDEO : Buffer.from('<html><body>hi</body></html>');
    const range = String(req.headers.range ?? '');
    if (/^bytes=0-\s*$/i.test(range)) {
      rangeHits.set(name, (rangeHits.get(name) ?? 0) + 1);
      res.writeHead(206, {
        'content-type': 'video/mp4',
        'content-length': String(body.length),
        'content-range': `bytes 0-${body.length - 1}/${body.length}`,
        'accept-ranges': 'bytes',
        'access-control-allow-origin': '*',
      });
      res.end(body);
      return;
    }
    res.writeHead(200, { 'content-type': name.endsWith('.mp4') ? 'video/mp4' : 'text/html', 'access-control-allow-origin': '*' });
    res.end(body);
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', async () => {
      const port = (server.address() as { port: number }).port;
      resolve({
        port,
        rangeHits,
        close: async () => new Promise<void>((done) => server.close(() => done())),
      });
    });
  });
}

const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'assets-test-'));
const { port, close, rangeHits } = await startServer();
const browser = await chromium.launch({ headless: true });
try {
  // ── 1. Listener path: <video autoplay> issues Range bytes=0- → 206 → saved.
  const html = `<!doctype html><html><body style="margin:0">
    <video src="http://127.0.0.1:${port}/clip.mp4" autoplay muted loop playsinline></video>
  </body></html>`;
  await fs.writeFile(path.join(dir, 'page.html'), html);
  const outDir = path.join(dir, 'run');
  const capture = captureAssets(outDir);
  const context = await browser.newContext({ viewport: { width: 640, height: 400 } });
  const page = await context.newPage();
  capture.attach(page);
  await page.goto(`file://${path.join(dir, 'page.html')}`);
  await page.waitForTimeout(2500);
  await capture.flush();

  const clipAsset = capture.media.find((asset) => asset.url.endsWith('/clip.mp4'));
  assert.ok(clipAsset, `video Range/206 harus tertangkap oleh listener (media=${JSON.stringify(capture.media.map((a) => a.url))})`);
  assert.ok(rangeHits.get('clip.mp4'), 'fixture precondition: request datang dengan Range bytes=0-');
  const savedBytes = (await fs.stat(path.join(outDir, clipAsset!.path))).size;
  assert.equal(savedBytes, VIDEO_BYTES.length, 'isi 206 bytes=0- adalah file utuh');
  assert.match(await fs.readFile(path.join(outDir, clipAsset!.path)).then((b) => createHash('sha256').update(b).digest('hex')), /.{64}/);
  console.log('  ✓ listener: media 206 dengan Range bytes=0- tertangkap utuh');

  // ── 2. Fallback path: URL yang tidak pernah muncul di trafik → complete().
  //     Sebelum perbaikan: fetchViaRequest menolak 206, lalu in-page include +
  //     ACAO:* gagal CORS dan MENIMPA semua alasan sebelumnya.
  const report = await capture.complete(page, [`http://127.0.0.1:${port}/other.mp4`]);
  assert.equal(report.captured, 1, `fallback harus menangkap via request+Range (report=${JSON.stringify(report)})`);
  const otherAsset = capture.media.find((asset) => asset.url.endsWith('/other.mp4'))!;
  assert.equal((await fs.stat(path.join(outDir, otherAsset.path))).size, OTHER_VIDEO.length);
  console.log('  ✓ fallback: fetchViaRequest menerima 206 bytes=0-; referensi terekam terlokal');

  // ── 3. Range parsial TETAP ditolak (menulisnya = file korup).
  const partial = http.createServer((_req, res) => {
    res.writeHead(206, {
      'content-type': 'video/mp4',
      'content-length': '1024',
      'content-range': `bytes 4096-5119/${VIDEO_BYTES.length}`,
    });
    res.end(VIDEO_BYTES.subarray(4096, 5120));
  });
  await new Promise<void>((done) => partial.listen(0, '127.0.0.1', done));
  const pport = (partial.address() as { port: number }).port;
  const partialReport = await capture.complete(page, [`http://127.0.0.1:${pport}/partial.mp4`]);
  assert.equal(partialReport.captured, 0, 'range parsial tidak boleh ditulis sebagai file');
  assert.match(partialReport.unresolved[0]!.reason, /not a full-tail|partial range/);
  console.log('  ✓ guard: 206 range parsial ditolak dengan alasan yang jujur');
  partial.close();
  await context.close();
} finally {
  await browser.close();
  await close();
  await fs.remove(dir);
}

// ── 4. build-side kontrak: video yang TERTANGKAP dilokalkan (regresi APC). ──
{
  const buildCheck = spawnSync('npx', ['tsx', 'src/dsl/media-canonical.test.ts'], { encoding: 'utf8' });
  assert.equal(buildCheck.status, 0, `media-canonical.test.ts harus tetap lulus:\n${buildCheck.stdout}\n${buildCheck.stderr}`);
  console.log('  ✓ build-side media localization regression masih lulus');
}

console.log('[assets] All asset-capture guards passed.');

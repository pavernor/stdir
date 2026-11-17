import { createHash } from 'node:crypto';
import path from 'node:path';
import fs from 'fs-extra';
import type { Page } from 'playwright';
import { remuxAssetName, remuxToMp4 } from './media-remux.js';

export interface CapturedAsset { url: string; path: string; bytes: number; family?: string; style?: string; weight?: string; decode?: 'native' | 'remuxed' | 'intermediate' | 'unsupported'; sourceUrl?: string }
const LIMIT = 30 * 1024 * 1024;
const fontRE = /\.(woff2?|otf|ttf)(?:[?#]|$)/i;
const modelRE = /\.(glb|gltf|splat|obj|fbx)(?:[?#]|$)/i;
const mediaRE = /\.(png|jpe?g|webp|gif|svg|avif|mp4|webm|m4v|ogv|mov|ts|m3u8)(?:[?#]|$)/i;
/** Intermediate R-B: JANGAN pernah terikat halaman — wajib remux (m3u8/mov) atau hanya provenance (ts). */
const remuxRE = /\.(m3u8|mov)(?:[?#]|$)/i;
const intermediateMimeRE = /(vnd\.apple\.mpegurl|video\/mp2t|video\/quicktime|x-mpegurl)/i;

/** Awaitable collection. A URL is captured only after a validated body is written. */
export function captureAssets(outDir: string) {
  /**
   * A 206 is writable as a standalone file ONLY when it is a full-tail range:
   * `content-range: bytes 0-(n-1)/n` and the body length equals n. Anything
   * else (partial chunk, misbehaving server that ignores Range) would produce
   * a truncated, corrupt asset.
   */
  const isWritable206 = (status: number, headers: Record<string, string | undefined>, bodyLength?: number): boolean => {
    if (status !== 206) return false;
    const contentRange = headers['content-range'] ?? '';
    const match = /^bytes\s+0-(\d+)\/(\d+)$/i.exec(contentRange.trim());
    if (!match) return false;
    const total = Number(match[2]);
    if (Number(match[1]) + 1 !== total) return false;
    return bodyLength === undefined || bodyLength === total;
  };
  const fonts: CapturedAsset[] = [], models: CapturedAsset[] = [], media: CapturedAsset[] = [];
  const pending = new Set<Promise<void>>();
  const busy = new Set<string>(), saved = new Set<string>();
  const failures = new Map<string, string>();
  async function save(url: string, type: string, body: Buffer, kind: 'fonts' | 'models' | 'media') {
    if (body.length === 0 || body.length > LIMIT) throw new Error('empty asset or asset exceeds 30 MiB');
    if (/text\/html/i.test(type) || /^\s*(<!doctype html|<html[\s>])/i.test(body.subarray(0, 200).toString())) throw new Error('HTML response instead of media');
    // R-B: intermediate (playlist HLS / MPEG-TS / quicktime) diterima sebagai
    // provenance — remux menuju mp4 dijalankan di complete(); media final
    // non-decodable lain tetap ditolak.
    if (kind === 'media' && type && !/^(image|video|audio)\//i.test(type) && !/octet-stream/i.test(type) && !intermediateMimeRE.test(type)) throw new Error(`unsupported media MIME: ${type}`);
    let basename = path.basename(new URL(url).pathname).replace(/[^\w.-]/g, '_').slice(0, 80) || 'asset';
    if (!path.extname(basename)) {
      const ext = ({ 'image/svg+xml': '.svg', 'image/webp': '.webp', 'image/png': '.png', 'image/jpeg': '.jpg', 'font/woff2': '.woff2', 'video/mp4': '.mp4' } as Record<string, string>)[type.split(';')[0]!] ?? '.bin';
      basename += ext;
    }
    const name = `${createHash('sha256').update(url).digest('hex').slice(0, 12)}_${basename}`;
    const relative = path.posix.join('assets', kind, name);
    await fs.outputFile(path.join(outDir, relative), body);
    (kind === 'fonts' ? fonts : kind === 'models' ? models : media).push({ url, path: relative, bytes: body.length });
    saved.add(url);
    failures.delete(url);
  }
  function attach(page: Page) {
    page.on('response', response => {
      const url = response.url(), type = response.headers()['content-type'] ?? '', resource = response.request().resourceType();
      const kind = resource === 'font' || fontRE.test(url) ? 'fonts' : modelRE.test(url) ? 'models' : resource === 'image' || resource === 'media' || /^(image|video)\//.test(type) || mediaRE.test(url) ? 'media' : null;
      if (!kind || saved.has(url) || busy.has(url) || !/^https?:/.test(url)) return;
      // Media streaming (video autoplay) dibuka browser dengan Range. Satu-satunya
      // range yang aman ditulis sebagai file utuh adalah `bytes=0-` (isi =
      // seluruh sisa file, APC/BunnyCDN: 4 video hero gagal tertangkap karena
      // ditolak di sini, lalu semua fallback-nya juga gagal). Range parsial
      // lain tetap ditolak — menulisnya akan menghasilkan file korup.
      const range = response.request().headers()['range'] ?? '';
      const fullTailRange = /^bytes=0-\s*$/i.test(range);
      busy.add(url);
      const task = (async () => {
        try {
          const headers = response.headers();
          if (response.status() === 206) {
            if (!fullTailRange) throw new Error(`HTTP 206 with partial range (${range}) is not a standalone file`);
            if (!isWritable206(206, headers)) throw new Error(`HTTP 206 content-range is not a full tail (${headers['content-range']})`);
          } else if (response.status() !== 200) throw new Error(`HTTP ${response.status()}`);
          if (Number(headers['content-length']) > LIMIT) throw new Error('asset exceeds 30 MiB');
          let timer: ReturnType<typeof setTimeout> | undefined;
          const body = await Promise.race([response.body(), new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error('body timeout')), 15000); })]).finally(() => clearTimeout(timer));
          await save(url, type, body, kind);
        } catch (error) { failures.set(url, String(error)); }
        finally { busy.delete(url); }
      })();
      pending.add(task);
      void task.finally(() => pending.delete(task));
    });
  }
  async function flush() { while (pending.size) await Promise.all([...pending]); }
  async function complete(page: Page, references: string[]) {
    await flush();
    const urls = [...new Set(references.filter(raw => raw && !/^(data:|assets\/|\/assets\/)/.test(raw)).map(raw => {
      try { return new URL(raw, page.url()).href; } catch { return raw; }
    }))];
    const fetchViaRequest = async (url: string, headers: Record<string, string>): Promise<void> => {
      // `Range: bytes=0-` untuk media streaming: sebagian CDN (BunnyCDN dgn
      // video besar) mengalirkan lewat 206; dengan range tail-penuh, isi 206 =
      // file utuh. Status 200 tetap diterima. 206 hanya ditulis bila
      // content-range membuktikan ini file penuh (server nakal yang mengabaikan
      // Range menghasilkan potongan — ditolak).
      const response = await page.context().request.get(url, { timeout: 15000, headers: { ...headers, range: 'bytes=0-' } });
      try {
        const responseHeaders = response.headers();
        const body = await response.body();
        if (response.status() === 206) {
          if (!isWritable206(206, responseHeaders, body.length)) {
            throw new Error(`HTTP 206 is not a full-tail body (content-range=${responseHeaders['content-range'] ?? '-'}, got ${body.length}B)`);
          }
        } else if (response.status() !== 200) {
          throw new Error(`HTTP ${response.status()}`);
        }
        if (Number(responseHeaders['content-length']) > LIMIT) throw new Error('asset exceeds 30 MiB');
        await save(url, responseHeaders['content-type'] ?? '', body, modelRE.test(url) ? 'models' : 'media');
      } finally { await response.dispose(); }
    };
    // Rantai fallback terakhir: fetch dari KONTEKS HALAMAN (cookie/anti-bot
    // cohort, blob:/MSE URL yang hanya hidup di sana). Base64 melewati
    // serialisasi evaluate; batas ukuran sama. `credentials:'include'` +
    // `Access-Control-Allow-Origin: *` adalah kombinasi CORS yang DIHARAMKAN
    // (fetch gagal "Failed to fetch" walau CDN terbuka — kasus 4 video hero
    // APC) — mode omit dicoba sebagai upaya kedua untuk CDN publik itu.
    const fetchInPage = async (url: string): Promise<void> => {
      const attempt = (credentials: 'include' | 'omit') =>
        page.evaluate(async ({ target, mode }: { target: string; mode: 'include' | 'omit' }) => {
          try {
            const response = await fetch(target, { credentials: mode });
            if (!response.ok) return { error: `HTTP ${response.status}` };
            const buffer = await response.arrayBuffer();
            if (buffer.byteLength === 0 || buffer.byteLength > 30 * 1024 * 1024) return { error: 'empty or too large' };
            const bytes = new Uint8Array(buffer);
            let binary = '';
            for (let index = 0; index < bytes.length; index += 32768) binary += String.fromCharCode(...bytes.subarray(index, index + 32768));
            return { type: response.headers.get('content-type') ?? '', b64: btoa(binary), error: '' };
          } catch (error) { return { error: String(error) }; }
        }, { target: url, mode: credentials });
      let result = await attempt('include');
      if (result.error && /failed to fetch|cors/i.test(result.error)) {
        result = await attempt('omit');
      }
      if (result.error) throw new Error(result.error);
      await save(url, result.type ?? '', Buffer.from(result.b64 ?? '', 'base64'), modelRE.test(url) ? 'models' : 'media');
    };
    let cursor = 0;
    await Promise.all(Array.from({ length: Math.min(4, urls.length) }, async () => {
      while (cursor < urls.length) {
        const url = urls[cursor++]!;
        if (saved.has(url)) continue;
        const attempts: Array<[string, () => Promise<void>]> = /^https?:/.test(url)
          ? [
              ['direct+referer', () => fetchViaRequest(url, { referer: page.url() })],
              ['direct', () => fetchViaRequest(url, {})],
              ['in-page', () => fetchInPage(url)],
            ]
          : [['in-page', () => fetchInPage(url)]];
        for (const [label, attempt] of attempts) {
          if (saved.has(url)) break;
          try { await attempt(); break; }
          catch (error) {
            // Akumulasi, jangan timpa: alasan upaya pertama (mis. "HTTP 206 …")
            // sering jadi diagnosis sebenarnya; timpa menyembunyikannya.
            const previous = failures.get(url);
            failures.set(url, previous ? `${previous} | ${label}: ${String(error)}` : `${label}: ${String(error)}`);
          }
        }
      }
    }));
    // R-B: remux intermediate (m3u8/mov) → mp4 decodable offline. Input = URL
    // asli (ffmpeg mengambil playlist + segmen sendiri), jadi tetap jalan
    // meski raw m3u8 gagal tersimpan. Gagal = decode:'unsupported' (jujur).
    const decode: Record<string, { verdict: 'native' | 'remuxed' | 'intermediate' | 'unsupported'; assetPath?: string; why?: string }> = {};
    const remuxTargets = new Set<string>([
      ...media.filter(entry => remuxRE.test(entry.url)).map(entry => entry.url),
      ...urls.filter(url => remuxRE.test(url)),
    ]);
    for (const entry of media) {
      if (remuxRE.test(entry.url)) continue;
      decode[entry.url] = { verdict: /\.ts(?:[?#]|$)/i.test(entry.path) ? 'intermediate' : 'native' };
    }
    for (const url of remuxTargets) {
      const name = remuxAssetName(url);
      const relative = path.posix.join('assets', 'media', name);
      const result = await remuxToMp4(url, path.join(outDir, relative));
      if (result.ok) {
        media.push({ url, path: relative, bytes: result.bytes ?? 0, decode: 'remuxed', sourceUrl: url });
        decode[url] = { verdict: 'remuxed', assetPath: relative };
      } else {
        decode[url] = { verdict: 'unsupported', why: result.why };
      }
    }
    return { required: urls.length, captured: urls.filter(url => saved.has(url)).length, unresolved: urls.filter(url => !saved.has(url)).map(url => ({ url, reason: failures.get(url) ?? 'not captured' })), decode };
  }
  return { fonts, models, media, attach, flush, complete };
}

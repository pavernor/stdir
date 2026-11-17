import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import path from 'node:path';

/**
 * Remux media (R-B, `docs/STAGE76_R-B_MEDIA_DECODE.md`): ubah intermediate
 * (HLS `.m3u8`, `.mov`) menjadi mp4 yang decodable Chromium secara offline.
 * `-c copy` tanpa re-encode; batas 30 MiB sejajar LIMIT aset; timeout 120 dtk.
 * Gagal = `decode:'unsupported'` (poster), bukan diam-diam.
 */
export const REMUX_LIMIT_BYTES = 30 * 1024 * 1024;
export const REMUX_TIMEOUT_MS = 120_000;

export interface RemuxResult { ok: boolean; bytes?: number; why?: string }

function runFfmpeg(args: string[]): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn('ffmpeg', ['-hide_banner', '-loglevel', 'error', ...args], { timeout: REMUX_TIMEOUT_MS });
    let stderr = '';
    child.stderr?.on('data', (chunk: Buffer) => { stderr = (stderr + chunk.toString()).slice(-400); });
    child.on('error', reject);
    child.on('close', (code) => (code === 0 ? resolve() : reject(new Error(`ffmpeg exit ${code}: ${stderr.trim() || '(no stderr)'}`))));
  });
}

/** Remux URL/file ke mp4 di outPath. Dua upaya: copy polos, lalu dengan
 *  filter bitstream AAC (segmen MPEG-TS → fMP4). */
export async function remuxToMp4(input: string, outPath: string): Promise<RemuxResult> {
  if (!input) return { ok: false, why: 'input kosong' };
  const attempts: string[][] = [
    ['-i', input, '-c', 'copy', '-movflags', '+faststart', '-y', outPath],
    ['-i', input, '-c', 'copy', '-bsf:a', 'aac_adtstoasc', '-movflags', '+faststart', '-y', outPath],
  ];
  let lastError = '';
  for (const args of attempts) {
    try {
      await runFfmpeg(args);
      const { stat } = await import('node:fs/promises');
      const bytes = (await stat(outPath)).size;
      if (bytes === 0) { lastError = 'remux menghasilkan 0 byte'; continue; }
      if (bytes > REMUX_LIMIT_BYTES) { lastError = `remux ${bytes} B melebihi 30 MiB`; continue; }
      return { ok: true, bytes };
    } catch (error) {
      lastError = String(error).slice(0, 300);
    }
  }
  return { ok: false, why: lastError };
}

/** Verifikasi decodability (codec/streams) — dipakai bukti R-B. */
export async function probeStreams(file: string): Promise<{ codecVideo?: string; codecAudio?: string; durationSec?: number }> {
  return new Promise((resolve) => {
    const child = spawn('ffprobe', ['-v', 'error', '-show_entries', 'stream=codec_name,codec_type:format=duration', '-of', 'json', file]);
    let stdout = '';
    child.stdout?.on('data', (chunk: Buffer) => { stdout += chunk.toString(); });
    child.on('error', () => resolve({}));
    child.on('close', () => {
      try {
        const parsed = JSON.parse(stdout) as { streams?: Array<{ codec_name?: string; codec_type?: string }>; format?: { duration?: string } };
        const video = parsed.streams?.find((stream) => stream.codec_type === 'video');
        const audio = parsed.streams?.find((stream) => stream.codec_type === 'audio');
        resolve({
          codecVideo: video?.codec_name,
          codecAudio: audio?.codec_name,
          durationSec: parsed.format?.duration ? Number(parsed.format.duration) : undefined,
        });
      } catch { resolve({}); }
    });
  });
}

/** Nama aset remux deterministik dari URL sumber (hash pendek + basename). */
export function remuxAssetName(sourceUrl: string): string {
  const base = path.basename(new URL(sourceUrl).pathname).replace(/\.(m3u8|mov|ts)(\?.*)?$/i, '').replace(/[^\w.-]/g, '_').slice(0, 60) || 'media';
  return `${createHash('sha256').update(sourceUrl).digest('hex').slice(0, 12)}_${base}.mp4`;
}

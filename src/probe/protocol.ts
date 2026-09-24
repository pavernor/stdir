/**
 * Protokol pengukuran bersama (P0): kedua arm (referensi sensor v3 dan
 * kandidat Playwright) menunggu font dan media dengan predikat yang SAMA
 * sebelum sampel pertama, lalu merekam kondisi lingkungan yang teramati.
 *
 * Predikat media di sini adalah cermin `mediaState()` di
 * `stdir-v3/extension/content/01-sensor.js` — ubah keduanya bersamaan.
 */
import type { Page } from 'playwright';
import type { EvaluationEnvironment } from './types.js';

export interface MediaState {
  videos: number;
  videosReady: number;
  images: number;
  imagesComplete: number;
  settled: boolean;
}

/**
 * Berjalan di browser. Video (termasuk di shadow root terbuka) yang punya
 * sumber harus readyState ≥ 2 (HAVE_CURRENT_DATA); <img> yang memotong
 * viewport awal harus `complete`. Gambar lazy di luar viewport diabaikan
 * (belum pernah diminta browser, jadi `complete` selalu false).
 */
export function browserMediaState(): MediaState {
  const videos: HTMLVideoElement[] = [];
  const visit = (root: Document | ShadowRoot): void => {
    for (const el of Array.from(root.querySelectorAll('*'))) {
      if (el.tagName === 'VIDEO') videos.push(el as HTMLVideoElement);
      if (el.shadowRoot) visit(el.shadowRoot);
    }
  };
  visit(document);
  const withSource = videos.filter(
    (video) => Boolean(video.currentSrc || video.getAttribute('src') || video.querySelector('source')),
  );
  const videosReady = withSource.filter((video) => video.readyState >= 2).length;
  const images = Array.from(document.images).filter((img) => {
    const r = img.getBoundingClientRect();
    return r.width > 0 && r.height > 0 && r.bottom > 0 && r.top < window.innerHeight && r.right > 0 && r.left < window.innerWidth;
  });
  const imagesComplete = images.filter((img) => img.complete).length;
  return {
    videos: withSource.length,
    videosReady,
    images: images.length,
    imagesComplete,
    settled: videosReady === withSource.length && imagesComplete === images.length,
  };
}

export interface ProtocolResult {
  fonts: NonNullable<EvaluationEnvironment['fonts']>;
  media: NonNullable<EvaluationEnvironment['media']>;
}

/** document.fonts.ready + predikat media, keduanya dengan batas waktu. */
export async function waitForMeasurementProtocol(
  page: Page,
  options: { mediaTimeoutMs: number; fontTimeoutMs?: number },
): Promise<ProtocolResult> {
  const fontTimeoutMs = options.fontTimeoutMs ?? 10000;
  await page
    .evaluate(
      (timeout) =>
        Promise.race([
          document.fonts.ready.then(() => undefined),
          new Promise<void>((resolve) => setTimeout(resolve, timeout)),
        ]),
      fontTimeoutMs,
    )
    .catch(() => undefined);

  const deadline = Date.now() + Math.max(0, options.mediaTimeoutMs);
  let state = await page.evaluate(browserMediaState).catch(() => null);
  while (state && !state.settled && Date.now() < deadline) {
    await page.waitForTimeout(250);
    state = await page.evaluate(browserMediaState).catch(() => null);
  }

  const fonts = await page
    .evaluate(() => {
      const loaded = Array.from(document.fonts).filter((face) => face.status === 'loaded');
      return {
        status: document.fonts.status,
        loaded: loaded.length,
        families: [...new Set(loaded.map((face) => face.family.replace(/["']/g, '').trim()))].sort(),
      };
    })
    .catch(() => ({ status: 'unknown', loaded: 0, families: [] as string[] }));

  return {
    fonts: { waited: true, ...fonts },
    media: {
      waited: true,
      timedOut: !(state?.settled ?? false),
      videos: state?.videos ?? 0,
      videosReady: state?.videosReady ?? 0,
      images: state?.images ?? 0,
      imagesComplete: state?.imagesComplete ?? 0,
    },
  };
}

/** Kondisi lingkungan yang benar-benar teramati di halaman (bukan konfigurasi). */
export async function captureEnvironment(page: Page, protocol: ProtocolResult): Promise<EvaluationEnvironment> {
  const observed = await page.evaluate(() => ({
    viewport: [window.innerWidth, window.innerHeight] as [number, number],
    layoutWidth: document.documentElement.clientWidth,
    deviceScaleFactor: window.devicePixelRatio,
    userAgent: navigator.userAgent,
    locale: navigator.language,
    colorScheme: (window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light') as 'light' | 'dark',
    reducedMotion: (window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'reduce' : 'no-preference') as
      | 'reduce'
      | 'no-preference',
  }));
  return { ...observed, fonts: protocol.fonts, media: protocol.media };
}

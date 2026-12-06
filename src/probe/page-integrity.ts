/**
 * STAGE127 — Integritas halaman: bukti bahwa dokumen yang direkam MASIH dokumen
 * yang diukur.
 *
 * Insiden (2026-12-03, contentarchitecture.dev): error boundary akar Next.js
 * mengganti seluruh halaman dengan "This page couldn't load" — HTTP **200** — di
 * tengah pre-sweep. Penjaga HTTP (402/403/5xx) tidak menyala, kontrak P1–P7
 * meloloskan trace 6 elemen sebagai VALID, lengan referensi melapor "5/5
 * settled" (halaman error memang diam), dan bridge menulis `status: completed`.
 * Trace halaman error lolos sampai `GeneratedPage.tsx`.
 *
 * Tiga lapis, semuanya berbasis sinyal umum (tanpa hardcoding per situs):
 *   1. `INSTALL_PAGE_INTEGRITY_SCRIPT` — perekam in-page: `window` error +
 *      unhandledrejection. Murni listener; nol perubahan perilaku.
 *   2. `assessPageIntegrity` — aturan murni (tanpa DOM): baseline sehat vs
 *      keadaan kini. Gagal hanya dengan bukti kuat / saling menguatkan.
 *   3. Titik periksa di `runProbe` — sebelum prune, setelah sweep, sebelum
 *      trace ditulis. Runtuh → `PageIntegrityError` (exit ≠ 0) + berkas bukti.
 */
import type { Page } from 'playwright';
import type { PageIntegrityBaseline, PageIntegritySnapshot } from './types.js';

/**
 * Penanda DOM ui error bawaan kerangka kerja. Hanya yang TERVERIFIKASI dari
 * source kerangka kerja yang didaftarkan — jangan menebak.
 *
 * - `#__next_error__`: fallback bawaan error boundary akar Next.js
 *   (`<html id="__next_error__">` … "This page couldn't load", tombol
 *   Reload/Back) saat aplikasi tidak punya `error.tsx` — terverifikasi dari chunk
 *   produksi contentarchitecture.dev (`0ulv75iw_at16.js`, 2026-12-04).
 */
export const KNOWN_ERROR_PAGE_MARKERS = ['#__next_error__'] as const;

/** Teks singkat tubuh dokumen yang khas halaman error (dikorelasikan, tidak berdiri sendiri). */
const ERROR_TEXT_RE =
  /couldn[’']t (load|be found)|could not (load|be found|be rendered)|application error|internal server error|something went wrong|page not found|halaman (tidak|gagal) (dapat )?(dimuat|ditemukan)|terjadi kesalahan/i;

/** Ambang: rentang gulir dianggap runtuh bila ≤ 50% baseline (penyusutan lazy yang sah jauh lebih kecil — lihat STAGE126). */
export const RANGE_COLLAPSE_RATIO = 0.5;
/** Ambang: jumlah node DOM dianggap runtuh bila ≤ 30% baseline. */
export const NODE_COLLAPSE_RATIO = 0.3;

export const INSTALL_PAGE_INTEGRITY_SCRIPT = `
(() => {
  if (globalThis.__probeIntegrity) return;
  const S = (globalThis.__probeIntegrity = { errors: [], rejections: 0 });
  const text = (value) => {
    try {
      const e = value;
      return String((e && typeof e === 'object' && (e.stack || e.message)) || e || '').slice(0, 400);
    } catch (err) { return '[unstringifiable]'; }
  };
  // Error eksekusi (bukan kegagalan muat resource: event itu tidak membawa message/error).
  window.addEventListener('error', (e) => {
    if (!e.message && !e.error) return;
    if (S.errors.length < 12) S.errors.push(text(e.error || e.message));
  }, true);
  window.addEventListener('unhandledrejection', () => { S.rejections += 1; });
})();
`;

export interface PageIntegrityAssessment {
  /** True = dokumen yang direkam bukan lagi dokumen yang diukur. */
  collapsed: boolean;
  /** Sinyal teramati, berlabel — masuk ke pesan kegagalan dan metadata. */
  signals: string[];
}

export interface PageIntegrityFailureEvidence {
  phase: string;
  url: string;
  baseline: PageIntegrityBaseline;
  current: PageIntegritySnapshot;
  assessment: PageIntegrityAssessment;
  at: string;
}

export class PageIntegrityError extends Error {
  readonly assessment: PageIntegrityAssessment;
  readonly evidence: PageIntegrityFailureEvidence;
  /** Jalur `integrity-failure.json` (bukti lengkap ditulis sebelum lempar). */
  readonly evidencePath?: string;
  constructor(message: string, assessment: PageIntegrityAssessment, evidence: PageIntegrityFailureEvidence, evidencePath?: string) {
    super(message);
    this.name = 'PageIntegrityError';
    this.assessment = assessment;
    this.evidence = evidence;
    this.evidencePath = evidencePath;
  }
}

/** Keadaan dokumen saat ini — satu evaluate, tanpa efek samping. */
export async function readPageIntegrity(page: Page): Promise<PageIntegritySnapshot> {
  await page.evaluate('globalThis.__name ||= (f) => f').catch(() => undefined);
  return page.evaluate((markers: string[]) => {
    const text = (value: unknown): string => {
      const e = value as { stack?: unknown; message?: unknown } | null | undefined;
      return String((e && typeof e === 'object' && (e.stack || e.message)) || e || '').slice(0, 400);
    };
    const recorder = (window as unknown as { __probeIntegrity?: { errors: unknown[]; rejections: number } }).__probeIntegrity;
    return {
      href: location.href.split('#')[0] ?? location.href,
      title: document.title,
      nodeCount: document.querySelectorAll('*').length,
      scrollRange: Math.max(0, document.documentElement.scrollHeight - window.innerHeight),
      bodyTextHead: (document.body?.innerText || '').replace(/\s+/g, ' ').trim().slice(0, 400),
      errorMarkers: markers.filter((selector) => document.querySelector(selector) !== null),
      pageErrors: (recorder?.errors ?? []).map(text),
      unhandledRejections: recorder?.rejections ?? 0,
    };
  }, [...KNOWN_ERROR_PAGE_MARKERS]);
}

/**
 * Aturan integritas — murni, tanpa DOM, mudah diuji.
 *
 * Runtuh (gagal) bila:
 *   - penanda error page terverifikasi ada di DOM, ATAU
 *   - tiga sinyal saling menguatkan: rentang gulir runtuh DAN node DOM runtuh
 *     DAN (judul berubah ATAU teks error terlihat), ATAU
 *   - error tak tertangkap tercatat DAN teks error terlihat DAN (rentang ATAU
 *     node runtuh) — error boundary bersarang yang hanya mengganti sebagian halaman.
 *
 * Sinyal tunggal (mis. hanya unhandledrejection, hanya penyusutan node karena
 * preloader dibongkar) TIDAK cukup — probe dipakai di situs yang sangat beragam,
 * positif palsu yang fatal lebih mahal daripada satu peringatan.
 *
 * `extraRanges` — rentang lain yang sudah terukur di fase yang sama (mis. tinggi
 * hasil sweep): runtuh pada salah satunya sudah dihitung.
 *
 * Aturan 2 dan 3 hanya berlaku bila dokumen TIDAK berpindah URL (tanpa hash): halaman
 * antar-alamat yang digantikan aplikasi, atau SPA yang berpindah rute saat digulir,
 * bukan keruntuhan. Penanda (aturan 1) berlaku selalu.
 *
 * `earlyWindow` (titik pemeriksa `load`, acuan = dokumen yang baru di-parse): perubahan
 * judul SAJA tidak cukup — perlu teks error, atau judul berubah disertai error tak
 * tertangkap. Dokumen yang sah pun bisa berganti judul saat hidrasi.
 */
export function assessPageIntegrity(
  baseline: PageIntegrityBaseline,
  current: PageIntegritySnapshot,
  options: { viewportHeight: number; extraRanges?: number[]; earlyWindow?: boolean },
): PageIntegrityAssessment {
  const signals: string[] = [];
  for (const marker of current.errorMarkers) signals.push(`error-marker:${marker}`);

  // Rentang hanya bermakna bila baseline menggulir minimal satu viewport.
  const scrollableAtBaseline = baseline.scrollRange >= options.viewportHeight;
  const observed = [current.scrollRange, ...(options.extraRanges ?? [])];
  const smallest = observed.length > 0 ? Math.min(...observed) : current.scrollRange;
  const rangeCollapse =
    scrollableAtBaseline && observed.some((range) => range <= baseline.scrollRange * RANGE_COLLAPSE_RATIO);
  // Jumlah node hanya bermakna bila baseline bukan halaman kosong.
  const nodeCollapse = baseline.nodeCount >= 50 && current.nodeCount <= baseline.nodeCount * NODE_COLLAPSE_RATIO;
  const titleChanged = current.title.trim() !== baseline.title.trim();
  const errorText = ERROR_TEXT_RE.test(current.bodyTextHead);

  if (rangeCollapse) signals.push(`scroll-range ${Math.round(baseline.scrollRange)}→${Math.round(smallest)}px`);
  if (nodeCollapse) signals.push(`dom-nodes ${baseline.nodeCount}→${current.nodeCount}`);
  if (titleChanged) signals.push(`title "${baseline.title.slice(0, 60)}"→"${current.title.slice(0, 60)}"`);
  if (errorText) signals.push('error-page text');

  const marker = current.errorMarkers.length > 0;
  const sameDocument = baseline.href === current.href;
  const third = options.earlyWindow
    ? errorText || (titleChanged && current.pageErrors.length > 0)
    : titleChanged || errorText;
  const replaced =
    sameDocument &&
    ((rangeCollapse && nodeCollapse && third) ||
      (current.pageErrors.length > 0 && errorText && (rangeCollapse || nodeCollapse)));
  if (!sameDocument) signals.push(`document navigated ${baseline.href} → ${current.href}`);
  return { collapsed: marker || replaced, signals };
}

/** Pesan kegagalan satu baris — masuk ke stderr dan `integrity-failure.json`. */
export function describePageIntegrityFailure(
  phase: string,
  assessment: PageIntegrityAssessment,
  current: PageIntegritySnapshot,
): string {
  const first = current.pageErrors[0];
  return (
    `dokumen diganti oleh error page sisi klien (HTTP 200) saat ${phase}: ${assessment.signals.join('; ')}` +
    `${first ? `; uncaught: ${(first.split('\n')[0] ?? first).slice(0, 160)}` : ''}` +
    ' — menolak merekam halaman error sebagai referensi'
  );
}

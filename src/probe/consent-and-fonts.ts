import type { Page } from 'playwright';
import type { RenderingParadigm } from './types.js';

const CONSENT_SELECTORS = [
  '#onetrust-accept-btn-handler',
  '#CybotCookiebotDialogBodyLevelButtonLevelOptinAllowAll',
  '#CybotCookiebotDialogBodyButtonAccept',
  '.cky-btn-accept',
  '#hs-eu-confirmation-button',
  '#axeptio_btn_acceptAll',
  '#accept-cookie-notification',
  '#cookie-accept',
  '.cookie-accept',
  '.js-cookie-consent-accept',
  '[data-testid="cookie-policy-manage-dialog-accept-button"]',
  '[data-testid="uc-accept-all-button"]',
  '[aria-label="Accept cookies"]',
  '[aria-label="Accept all"]',
  '#cookiescript_accept',
  '.cc-btn.cc-allow',
  '#didomi-notice-agree-button',
  '#truste-consent-button',
  '.osano-cm-accept-all',
  '.qc-cmp2-summary-buttons button[mode="primary"]',
];

const STRONG_CONSENT_SOURCE =
  '(accept all|accept cookies|accept and close|allow all|agree to all|agree and close|i agree|i accept|allow cookies|got it|i understand|setuju|terima semua|izinkan semua|mengerti|accepteer alles|alles accepteren|accepteren|alle akzeptieren|akzeptieren|tout accepter|accepter tout|aceptar todo|aceptar todas|accetta tutto|acetta tutto|todos los cookies|aceitar tudo|aceitar todos)';

const WEAK_CONSENT_SOURCE = '^(accept|agree|allow|ok|okay|close|dismiss|tutup|setuju|terima)$';


export async function dismissConsent(page: Page): Promise<{ label: string; reason: string } | null> {
  const result = await page.evaluate(
    ({ selectors, strongSource, weakSource }) => {
      const strong = new RegExp(strongSource, 'i');
      const weak = new RegExp(weakSource, 'i');
      const labelOf = (el: HTMLElement): string => {
        const input = el as HTMLInputElement;
        const raw = el.innerText || el.getAttribute('aria-label') || input.value || '';
        return String(raw).replace(/\s+/g, ' ').trim();
      };
      const isVisible = (el: HTMLElement): boolean => {
        const r = el.getBoundingClientRect();
        if (r.width < 2 || r.height < 2) return false;
        const cs = getComputedStyle(el);
        if (cs.display === 'none' || cs.visibility === 'hidden') return false;
        return parseFloat(cs.opacity) > 0.05;
      };
      const click = (el: HTMLElement, reason: string): { label: string; reason: string } => {
        el.click();
        return { label: labelOf(el).slice(0, 60) || el.tagName.toLowerCase(), reason };
      };
      const inConsentSurface = (el: HTMLElement): boolean => {
        if (
          el.closest(
            '[class*="cookie" i], [id*="cookie" i], [class*="consent" i], [id*="consent" i], [class*="gdpr" i], [id*="gdpr" i], [class*="cmp" i], [id*="cmp" i]',
          )
        ) {
          return true;
        }
        // STAGE115: `dialog` / `[role="dialog"]` generik (mis. lightbox cerita/galeri
        // `aria-label="Story"` dengan tombol `Close`) BUKAN banner consent kecuali
        // permukaan dialog itu sendiri membawa kata kunci cookie/consent/GDPR/privasi.
        const dlg = el.closest('dialog, [role="dialog"]') as HTMLElement | null;
        if (!dlg) return false;
        const meta = `${dlg.id} ${dlg.className?.toString?.() ?? ''} ${dlg.getAttribute('aria-label') ?? ''} ${(dlg.innerText || '').slice(0, 1200)}`;
        return /(cookie|consent|gdpr|privacy|persetujuan|privasi|cmp|onetrust|didomi|axeptio|cookiebot)/i.test(meta);
      };

      for (const selector of selectors) {
        const el = document.querySelector<HTMLElement>(selector);
        if (el && isVisible(el)) return click(el, `selector:${selector}`);
      }

      const candidates = Array.from(
        document.querySelectorAll<HTMLElement>(
          'button, a, [role="button"], input[type="button"], input[type="submit"]',
        ),
      );

      for (const el of candidates) {
        if (!isVisible(el)) continue;
        const label = labelOf(el);
        if (strong.test(label) && inConsentSurface(el)) return click(el, 'strong-in-surface');
      }
      for (const el of candidates) {
        if (!isVisible(el)) continue;
        const label = labelOf(el);
        if (strong.test(label)) return click(el, 'strong');
      }
      for (const el of candidates) {
        if (!isVisible(el)) continue;
        const label = labelOf(el);
        if (weak.test(label) && inConsentSurface(el)) return click(el, 'weak-in-surface');
      }
      return null;
    },
    {
      selectors: CONSENT_SELECTORS,
      strongSource: STRONG_CONSENT_SOURCE,
      weakSource: WEAK_CONSENT_SOURCE,
    },
  );
  if (result) await page.waitForTimeout(600);
  return result;
}

/**
 * Pindai aturan @font-face di CSSOM → peta URL binary ke {family, style,
 * weight}. Tanpa ini file italic ikut ter-bind sebagai 'normal' dan seluruh
 * teks tampil miring (ditemukan lewat audit piksel/vision pada fixture).
 */
export async function captureFontDescriptors(
  page: Page,
  userAgent: string,
): Promise<Map<string, { family?: string; style?: string; weight?: string }>> {
  const map = new Map<string, { family?: string; style?: string; weight?: string }>();
  // 1) Aturan inline/same-origin via CSSOM (best effort — cross-origin throws).
  const entries = await page
    .evaluate(() => {
      const out: Array<{ url: string; family: string; style: string; weight: string }> = [];
      for (const sheet of Array.from(document.styleSheets)) {
        let rules: CSSRuleList | null = null;
        try {
          rules = sheet.cssRules;
        } catch {
          continue;
        }
        if (!rules) continue;
        for (const rule of Array.from(rules)) {
          if (!(rule instanceof CSSFontFaceRule)) continue;
          const family = rule.style.getPropertyValue('font-family').replace(/["']/g, '').trim();
          const style = rule.style.getPropertyValue('font-style').trim() || 'normal';
          const weight = rule.style.getPropertyValue('font-weight').trim() || '400';
          const src = rule.style.getPropertyValue('src');
          for (const match of src.matchAll(/url\((["']?)([^"')]+)\1\)/gi)) {
            const url = match[2] ?? '';
            if (url) out.push({ url, family, style, weight });
          }
        }
      }
      return out;
    })
    .catch(() => []);
  for (const entry of entries) map.set(entry.url, { family: entry.family, style: entry.style, weight: entry.weight });

  // 2) Stylesheet lintas-origin (Google Fonts dll): cssRules diblokir di
  // browser, jadi ambil teks CSS-nya dari sisi Node dan parse @font-face.
  const hrefs = await page
    .evaluate(() =>
      Array.from(document.styleSheets)
        .map((sheet) => sheet.href)
        .filter((href): href is string => typeof href === 'string' && href.length > 0),
    )
    .catch(() => [] as string[]);
  for (const href of hrefs) {
    try {
      // UA penting: Google Fonts menyajikan blok woff2 hanya untuk UA browser
      // modern; fetch Node default mendapat fallback TTF (URL tak pernah match).
      const response = await fetch(href, {
        headers: { 'user-agent': userAgent },
        signal: AbortSignal.timeout(10000),
      });
      if (!response.ok) continue;
      const css = await response.text();
      for (const block of css.split('@font-face').slice(1)) {
        const body = block.slice(0, block.indexOf('}'));
        const family = /font-family:\s*([^;]+);/.exec(body)?.[1]?.replace(/["']/g, '').trim();
        const style = /font-style:\s*([^;]+);/.exec(body)?.[1]?.trim();
        const weight = /font-weight:\s*([^;]+);/.exec(body)?.[1]?.trim();
        const src = /src:\s*([^;]+);/.exec(body)?.[1] ?? '';
        for (const match of src.matchAll(/url\((["']?)([^"')]+)\1\)/gi)) {
          const url = match[2] ?? '';
          if (url && !map.has(url)) {
            map.set(url, {
              ...(family ? { family } : {}),
              ...(style ? { style } : {}),
              ...(weight ? { weight } : {}),
            });
          }
        }
      }
    } catch {
      /* descriptor stylesheet opsional — jangan gagalkan probe */
    }
  }
  return map;
}

/** Statistik piksel sebuah PNG (didekode di dalam halaman probe). */

/**
 * Klasifikasi paradigma render dari luas kanvas WebGL di viewport.
 *
 * STAGE127: MEMBACA registri konteks (`__probeCanvasContexts`, diisi patch
 * `getContext` di init script) — tidak memanggil `getContext` pada canvas aplikasi.
 * Versi lama (`canvas.getContext('webgl2') || …`) MEMBUAT konteks WebGL2 dengan
 * atribut probe pada setiap canvas yang belum diinisialisasi efek situs; renderer
 * situs lalu mewarisi konteks dengan atribut yang salah (terukur: 15 konteks dibuat
 * dalam satu loop sinkron 70 ms di contentarchitecture.dev; total 30 vs 15 tanpa
 * probe). Canvas yang belum punya konteks = belum WebGL (klasifikasi sama seperti
 * bila canvas itu belum ada di DOM).
 */
export async function detectRenderingParadigm(page: Page): Promise<RenderingParadigm> {
  await page.evaluate('globalThis.__name ||= (f) => f').catch(() => undefined);
  const measured = await page.evaluate(() => {
    const viewportArea = window.innerWidth * window.innerHeight;
    const known = (window as unknown as { __probeCanvasContexts?: WeakMap<HTMLCanvasElement, string> }).__probeCanvasContexts;
    let webglArea = 0;
    for (const canvas of Array.from(document.querySelectorAll('canvas'))) {
      const rect = canvas.getBoundingClientRect();
      if (rect.width < 2 || rect.height < 2) continue;
      if (!known || !/^webgl/.test(known.get(canvas) ?? '')) continue;
      webglArea += rect.width * rect.height;
    }
    return { ratio: viewportArea === 0 ? 0 : Math.min(1, webglArea / viewportArea), registry: known !== undefined };
  });
  if (!measured.registry) {
    console.warn('[probe] rendering paradigm: canvas context registry missing (probe init script not installed) — assuming dom');
  }
  if (measured.ratio < 0.2) return 'dom';
  if (measured.ratio >= 0.9) return 'webgl-canvas';
  return 'hybrid';
}

/**
 * Interaction policy (Fase 4.7): klik satu kandidat kontrol carousel/tab yang
 * terlihat di viewport — daftar 2–8 saudara seinduk (pola tab-list klasik),
 * di luar nav/header/footer, bukan tautan (jangan menavigasi). Mengembalikan
 * deskriptor klik, atau null bila tak ada kandidat.
 */
export async function clickCarouselCandidate(page: Page): Promise<{ label: string } | null> {
  return page.evaluate(() => {
    const controls = Array.from(
      document.querySelectorAll<HTMLElement>(
        'button, [role="tab"], [role="button"], a[href^="#"], a:not([href])',
      ),
    ).filter((el) => {
      if (el.closest('nav, header, footer')) return false;
      const r = el.getBoundingClientRect();
      if (r.width < 8 || r.height < 8) return false;
      if (r.bottom < 80 || r.top > window.innerHeight - 80 || r.right < 8 || r.left > window.innerWidth - 8) return false;
      const cs = getComputedStyle(el);
      return cs.visibility !== 'hidden' && cs.pointerEvents !== 'none';
    });
    const groups = new Map<Element, HTMLElement[]>();
    for (const el of controls) {
      const key = el.parentElement ?? el;
      groups.set(key, [...(groups.get(key) ?? []), el]);
    }
    const ranked = [...groups.entries()]
      .filter(([, list]) => list.length >= 2 && list.length <= 8)
      .sort((a, b) => b[1].length - a[1].length);
    for (const [, list] of ranked) {
      const ordered = [...list].sort(
        (a, b) => a.getBoundingClientRect().top - b.getBoundingClientRect().top,
      );
      const target =
        ordered.find((el) => el.getAttribute('aria-selected') === 'false') ??
        ordered[Math.min(1, ordered.length - 1)]!;
      const label =
        (target.textContent ?? '').trim().slice(0, 40) ||
        target.getAttribute('aria-label')?.slice(0, 40) ||
        target.tagName.toLowerCase();
      target.click();
      return { label };
    }
    return null;
  });
}

export async function hideConsentResidue(page: Page): Promise<number> {
  return page.evaluate(() => {
    let hidden = 0;
    for (const el of Array.from(document.querySelectorAll<HTMLElement>('body *'))) {
      const cs = getComputedStyle(el);
      if (cs.position !== 'fixed' && cs.position !== 'sticky') continue;
      // STAGE115: jangan pernah menyembunyikan kontainer gulir utama aplikasi
      // (mis. <section id="matrix" style="position:fixed; overflow:auto; scrollHeight:4160">
      // yang kebetulan memiliki tautan "Privacy" di footer-nya) atau <main>.
      if (el.tagName === 'MAIN') continue;
      if (el.scrollHeight > window.innerHeight * 1.35 && /(auto|scroll|overlay)/.test(cs.overflowY)) continue;
      const r = el.getBoundingClientRect();
      const area = r.width * r.height;
      const viewportArea = window.innerWidth * window.innerHeight;
      const text = (el.innerText || '').slice(0, 4000).toLowerCase();
      const consentText = /(cookie|consent|privacy|gdpr|persetujuan|kebijakan privasi|here are our cookies|review your cookies)/.test(text);
      if (!consentText) continue;
      const z = Number.parseInt(cs.zIndex, 10);
      const explicitConsentPhrase = /(cookie|consent|gdpr|persetujuan|here are our cookies|review your cookies|continuing to use|agree to (?:our|the) (?:privacy|terms|cookie))/.test(text);
      const consentMarked =
        el.getAttribute('role') === 'dialog' ||
        el.tagName === 'DIALOG' ||
        /(cookie|consent|gdpr|cmp|privacy-banner|onetrust|didomi|axeptio|cookiebot)/i.test(
          `${el.id} ${el.className?.toString?.() ?? ''} ${el.getAttribute('aria-label') ?? ''}`,
        );
      // STAGE115: overlay besar hanya dianggap residu consent bila membawa frasa
      // persetujuan eksplisit atau atribut dialog/consent (bukan kata "privacy"
      // tunggal di dalam shell halaman penuh).
      const bigOverlay =
        area >= viewportArea * 0.35 &&
        (!Number.isFinite(z) || z >= 50) &&
        (explicitConsentPhrase || consentMarked);
      // Dialog consent modern (axeptio) sering KECIL: fixed + teks cookie +
      // punya tombol. Tanpa kelas ini dialog ikut ter-bake ke trace dan
      // menjadi overlay statis di halaman rekonstruksi.
      // STAGE114 Wave 4: dialog consent Webflow/kustom kerap memakai <a> (bukan
      // <button>) dengan frasa persetujuan eksplisit ("continuing to use", "agree to",
      // "cookie", "consent", "gdpr"); syarat frasa persetujuan melindungi navbar/footer
      // biasa yang hanya membawa tautan "Privacy Policy".
      const smallDialog = area >= viewportArea * 0.04 && area <= viewportArea * 0.9 &&
        (
          ((explicitConsentPhrase || consentMarked) && el.querySelector('button, [role="button"]') !== null) ||
          /here are our cookies/i.test(text) ||
          (explicitConsentPhrase && el.querySelector('a') !== null)
        );
      if (!bigOverlay && !smallDialog) continue;
      el.style.setProperty('display', 'none', 'important');
      hidden += 1;
    }
    return hidden;
  });
}


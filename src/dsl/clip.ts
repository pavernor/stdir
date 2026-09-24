/**
 * Utilitas clip-path kanonik (Pilar 3).
 *
 * Bridge menormalkan inset() ke 4-sisi persen; modul ini adalah satu-satunya
 * penafsir yang dipakai builder (kanal kinetika) dan evaluator (kanal reveal),
 * sehingga kedua sisi mengukur besaran yang sama. Murni — tanpa impor Node —
 * agar aman dipakai adapter evaluator dan konteks bundling.
 */

/** inset() → [top, right, bottom, left] dalam persen; null bila bukan inset. */
export function parseInsetSides(clip: string | undefined): [number, number, number, number] | null {
  if (!clip || !clip.startsWith('inset(')) return null;
  const body = clip.slice(clip.indexOf('(') + 1, clip.lastIndexOf(')'));
  const head = body.split(' round ')[0]?.trim().split(/\s+/) ?? [];
  if (head.length === 0) return null;
  const raw = head.map((token) => Number.parseFloat(token));
  if (raw.some((value) => Number.isNaN(value))) return null;
  // Shorthand CSS 1..3 sisi (computed style browser belum tentu 4-sisi).
  const top = raw[0]!;
  const right = raw[1] ?? top;
  const bottom = raw[2] ?? top;
  const left = raw[3] ?? raw[1] ?? top;
  return [top, right, bottom, left];
}

const clamp01 = (value: number): number => Math.max(0, Math.min(1, value));

/**
 * Fraksi area kotak yang masih terlihat setelah inset, ∈ [0,1] (1 = terbuka).
 * Generalisasi 2D dari parameter reveal 1D: mempertimbangkan keempat sisi,
 * termasuk pola mask yang menggeser band terlihat keluar kotak
 * (inset(100% 0% -100% 0%) → 0).
 */
export function clipRevealScalar(clip: string | undefined): number | null {
  const sides = parseInsetSides(clip);
  if (!sides) return null;
  const [top, right, bottom, left] = sides;
  const startY = clamp01(top / 100);
  const endY = clamp01(1 - bottom / 100);
  const startX = clamp01(left / 100);
  const endX = clamp01(1 - right / 100);
  const visibleY = Math.max(0, endY - startY);
  const visibleX = Math.max(0, endX - startX);
  return visibleX * visibleY;
}
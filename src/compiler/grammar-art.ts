/**
 * Compositional Design Grammars — palette-derived artwork (shared by the HTML renderer and the
 * React/Tailwind export so both draw the identical motif).
 *
 * Pure inline SVG, offline-safe, every colour taken from the blueprint tokens. Each grammar
 * provides 4 distinct motifs so pages within the same grammar and multiple sections on the same
 * page do not repeat an identical graphic.
 */
import { escHtml, safeHex } from './blueprint-compiler.js';
import { type G, hashStr } from './page-model.js';
import type { PlateModel } from './page-model-types.js';

/** dev: 4 distinct technical schematic motifs — topology, layered stack, waveform, sharded matrix. */
export function renderDiagramSvg(g: G, seed: number, w = 800, h = 540): string {
  const brandHash = hashStr(g.brand || g.shortBrand);
  const variant = (brandHash + seed) % 4;
  const uid = `dg${seed}_${variant}`;
  const s = safeHex(g.surface, '#f3f4f6');
  const acc = g.accent;
  const ink = g.ink;
  const gridDef = `<defs><pattern id="${uid}_g" width="40" height="40" patternUnits="userSpaceOnUse"><path d="M 40 0 L 0 0 0 40" fill="none" stroke="${ink}" stroke-opacity="0.07"/></pattern></defs><rect width="${w}" height="${h}" fill="${g.ground}"/><rect width="${w}" height="${h}" fill="url(#${uid}_g)"/>`;

  if (variant === 1) {
    // Layered service / protocol architecture tiers
    const tiers = 4;
    const padX = Math.round(w * 0.12);
    const padY = Math.round(h * 0.14);
    const usableH = h - padY * 2;
    const rowH = Math.round(usableH / tiers) - 14;
    const hotTier = (brandHash + seed) % tiers;
    const bars = Array.from({ length: tiers }, (_, i) => {
      const y = padY + i * (rowH + 14);
      const frac = 0.58 + (((seed * 13 + i * 7) % 5) * 0.08);
      const bw = Math.round((w - padX * 2) * Math.min(1, frac));
      const hot = i === hotTier;
      return `<rect x="${padX}" y="${y}" width="${w - padX * 2}" height="${rowH}" rx="8" fill="${s}" fill-opacity="0.45" stroke="${ink}" stroke-opacity="0.18"/>`
        + `<rect x="${padX}" y="${y}" width="${bw}" height="${rowH}" rx="8" fill="${hot ? acc : ink}" fill-opacity="${hot ? 0.24 : 0.08}" stroke="${hot ? acc : ink}" stroke-opacity="${hot ? 0.85 : 0.22}" stroke-width="1.5"/>`
        + `<circle cx="${padX + 20}" cy="${y + rowH / 2}" r="5" fill="${hot ? acc : ink}" fill-opacity="${hot ? 1 : 0.35}"/>`
        + `<line x1="${padX + 38}" y1="${y + rowH / 2}" x2="${padX + Math.max(80, bw - 24)}" y2="${y + rowH / 2}" stroke="${hot ? acc : ink}" stroke-opacity="${hot ? 0.7 : 0.25}" stroke-width="2" stroke-linecap="round"/>`;
    }).join('');
    return `<svg class="art-svg" viewBox="0 0 ${w} ${h}" preserveAspectRatio="xMidYMid slice" aria-hidden="true">${gridDef}${bars}</svg>`;
  }

  if (variant === 2) {
    // Signal / telemetry waveform with axis ticks and peak markers
    const padX = Math.round(w * 0.08);
    const midY = Math.round(h * 0.56);
    const pts = 9;
    const step = (w - padX * 2) / (pts - 1);
    const coords = Array.from({ length: pts }, (_, i) => {
      const x = Math.round(padX + i * step);
      const phase = ((brandHash % 17) + seed * 3 + i * 5) % 9;
      const amp = ((phase - 4) / 4) * (h * 0.28);
      return { x, y: Math.round(midY - amp) };
    });
    const curve = coords.reduce((accPath, p, i) => {
      if (i === 0) return `M ${p.x} ${p.y}`;
      const prev = coords[i - 1]!;
      const mx = Math.round((prev.x + p.x) / 2);
      return `${accPath} C ${mx} ${prev.y}, ${mx} ${p.y}, ${p.x} ${p.y}`;
    }, '');
    const area = `${curve} L ${coords[coords.length - 1]!.x} ${h - 48} L ${coords[0]!.x} ${h - 48} Z`;
    const peak = coords.reduce((best, p) => (p.y < best.y ? p : best), coords[0]!);
    const markers = coords
      .map((p) => {
        const isPeak = p === peak;
        return `<circle cx="${p.x}" cy="${p.y}" r="${isPeak ? 9 : 4.5}" fill="${isPeak ? acc : g.ground}" stroke="${isPeak ? acc : ink}" stroke-opacity="${isPeak ? 1 : 0.45}" stroke-width="2"/>`;
      })
      .join('');
    return `<svg class="art-svg" viewBox="0 0 ${w} ${h}" preserveAspectRatio="xMidYMid slice" aria-hidden="true">${gridDef}<line x1="${padX}" y1="${h - 48}" x2="${w - padX}" y2="${h - 48}" stroke="${ink}" stroke-opacity="0.22"/><line x1="${peak.x}" y1="36" x2="${peak.x}" y2="${h - 48}" stroke="${acc}" stroke-opacity="0.4" stroke-dasharray="4 5"/><path d="${area}" fill="${acc}" fill-opacity="0.14"/><path d="${curve}" fill="none" stroke="${acc}" stroke-width="2.5"/>${markers}</svg>`;
  }

  if (variant === 3) {
    // Modular sharded matrix grid with active cells and bus trace
    const cols = 6;
    const rows = 3;
    const gap = 14;
    const padX = Math.round(w * 0.1);
    const padY = Math.round(h * 0.16);
    const cw = Math.round((w - padX * 2 - gap * (cols - 1)) / cols);
    const ch = Math.round((h - padY * 2 - gap * (rows - 1)) / rows);
    const hotA = (brandHash + seed) % (cols * rows);
    const hotB = (brandHash + seed * 3 + 5) % (cols * rows);
    const cells = Array.from({ length: cols * rows }, (_, i) => {
      const c = i % cols;
      const r = Math.floor(i / cols);
      const x = padX + c * (cw + gap);
      const y = padY + r * (ch + gap);
      const hot = i === hotA || i === hotB;
      const mid = (i + seed) % 4 === 0;
      return `<rect x="${x}" y="${y}" width="${cw}" height="${ch}" rx="6" fill="${hot ? acc : mid ? s : g.ground}" fill-opacity="${hot ? 0.85 : mid ? 0.8 : 0.5}" stroke="${hot ? acc : ink}" stroke-opacity="${hot ? 1 : 0.22}" stroke-width="1.5"/>`;
    }).join('');
    return `<svg class="art-svg" viewBox="0 0 ${w} ${h}" preserveAspectRatio="xMidYMid slice" aria-hidden="true">${gridDef}${cells}</svg>`;
  }

  // Variant 0: Node-and-wire distributed topology graph
  const nodes = Array.from({ length: 6 }, (_, i) => {
    const col = i % 3;
    const row = Math.floor(i / 3);
    const x = Math.round(w * (0.18 + col * 0.32) + ((seed * 7 + i * 13) % 32) - 16);
    const y = Math.round(h * (0.3 + row * 0.4) + ((seed * 11 + i * 5) % 26) - 13);
    return { x, y, r: i === (brandHash + seed) % 6 ? 24 : 14, hot: i === (brandHash + seed) % 6 };
  });
  const wirePairs: Array<[number, number]> = [
    [0, 1],
    [1, 2],
    [3, 4],
    [4, 5],
    [1, 4],
    [0, 3],
    [2, 5],
  ];
  const wires = wirePairs
    .map(([a, b]) => {
      const A = nodes[a]!;
      const B = nodes[b]!;
      const mx = (A.x + B.x) / 2;
      return `<path d="M ${A.x} ${A.y} C ${mx} ${A.y}, ${mx} ${B.y}, ${B.x} ${B.y}" fill="none" stroke="${ink}" stroke-opacity="0.24" stroke-width="1.5"/>`;
    })
    .join('');
  const dots = nodes
    .map(
      (n) =>
        `<circle cx="${n.x}" cy="${n.y}" r="${n.r}" fill="${n.hot ? acc : s}" stroke="${n.hot ? acc : ink}" stroke-opacity="${n.hot ? 1 : 0.4}" stroke-width="1.5"/>${
          n.hot ? `<circle cx="${n.x}" cy="${n.y}" r="${n.r + 18}" fill="none" stroke="${acc}" stroke-opacity="0.38" stroke-dasharray="4 6"/>` : ''
        }`,
    )
    .join('');
  return `<svg class="art-svg" viewBox="0 0 ${w} ${h}" preserveAspectRatio="xMidYMid slice" aria-hidden="true">${gridDef}${wires}${dots}</svg>`;
}

/** brutalist: 4 distinct constructivist / Swiss poster motifs (never one repeated graphic). */
export function renderPosterSvg(g: G, seed: number, bg: string, w = 800, h = 600): string {
  const brandHash = hashStr(g.brand || g.shortBrand);
  const variant = (brandHash + seed) % 4;
  const uid = `ps${seed}_${variant}`;
  const acc = g.accent;
  const ink = g.ink;
  const ground = g.ground;
  const second = ground === bg ? acc : ground;

  if (variant === 1) {
    // Constructivist diagonal split wedges + crisp framing square
    const split = 260 + ((seed * 41) % 240);
    return `<svg class="art-svg" viewBox="0 0 ${w} ${h}" preserveAspectRatio="xMidYMid slice" aria-hidden="true"><rect width="${w}" height="${h}" fill="${bg}"/><polygon points="0,0 ${split},0 ${split - 120},${h} 0,${h}" fill="${ink}"/><polygon points="${split},0 ${w},0 ${w},${h * 0.55} ${split - 60},${h * 0.55}" fill="${acc}"/><rect x="${split - 90}" y="${Math.round(h * 0.34)}" width="190" height="190" fill="${second}" stroke="${ink}" stroke-width="10"/><line x1="0" y1="${Math.round(h * 0.55)}" x2="${w}" y2="${Math.round(h * 0.55)}" stroke="${ink}" stroke-width="8"/></svg>`;
  }

  if (variant === 2) {
    // High-contrast Swiss modular grid + intersecting bold rings
    const cols = 4;
    const cw = w / cols;
    const stripes = Array.from({ length: cols }, (_, i) =>
      i % 2 === 0 ? `<rect x="${i * cw}" y="0" width="${cw}" height="${h}" fill="${i === 0 ? acc : bg}"/>` : `<rect x="${i * cw}" y="0" width="${cw}" height="${h}" fill="${second}"/>`,
    ).join('');
    const rx = 240 + ((seed * 31) % 260);
    return `<svg class="art-svg" viewBox="0 0 ${w} ${h}" preserveAspectRatio="xMidYMid slice" aria-hidden="true">${stripes}<line x1="${cw}" y1="0" x2="${cw}" y2="${h}" stroke="${ink}" stroke-width="6"/><line x1="${cw * 2}" y1="0" x2="${cw * 2}" y2="${h}" stroke="${ink}" stroke-width="6"/><line x1="${cw * 3}" y1="0" x2="${cw * 3}" y2="${h}" stroke="${ink}" stroke-width="6"/><circle cx="${rx}" cy="${Math.round(h * 0.5)}" r="170" fill="none" stroke="${ink}" stroke-width="18"/><circle cx="${rx + 120}" cy="${Math.round(h * 0.5)}" r="95" fill="${acc}" stroke="${ink}" stroke-width="10"/></svg>`;
  }

  if (variant === 3) {
    // Stepped architectural monolith bars + bold slash
    const bars = Array.from({ length: 5 }, (_, i) => {
      const bw = 96;
      const bh = 160 + ((i + seed) % 5) * 76;
      const bx = 76 + i * 136;
      const by = h - bh;
      const fill = i === (seed % 5) ? acc : i % 2 === 0 ? ink : second;
      return `<rect x="${bx}" y="${by}" width="${bw}" height="${bh}" fill="${fill}" stroke="${ink}" stroke-width="8"/>`;
    }).join('');
    return `<svg class="art-svg" viewBox="0 0 ${w} ${h}" preserveAspectRatio="xMidYMid slice" aria-hidden="true"><rect width="${w}" height="${h}" fill="${bg}"/>${bars}<line x1="0" y1="${Math.round(h * 0.22)}" x2="${w}" y2="${Math.round(h * 0.78)}" stroke="${acc}" stroke-width="24"/><line x1="0" y1="${Math.round(h * 0.22)}" x2="${w}" y2="${Math.round(h * 0.78)}" stroke="${ink}" stroke-width="4"/></svg>`;
  }

  // Variant 0: Flat duotone poster — one big form, one bar, halftone corner
  const cx = 300 + ((seed * 53) % 220);
  const cy = 250 + ((seed * 29) % 120);
  const r = 150 + ((seed * 17) % 60);
  const tilt = ((seed * 37) % 40) - 20;
  return `<svg class="art-svg" viewBox="0 0 ${w} ${h}" preserveAspectRatio="xMidYMid slice" aria-hidden="true"><defs><pattern id="${uid}_d" width="16" height="16" patternUnits="userSpaceOnUse"><circle cx="8" cy="8" r="3.2" fill="${ink}" fill-opacity="0.55"/></pattern></defs><rect width="${w}" height="${h}" fill="${bg}"/><rect x="${w - 230}" y="0" width="230" height="${h}" fill="url(#${uid}_d)"/><g transform="rotate(${tilt} ${cx} ${cy})"><circle cx="${cx}" cy="${cy}" r="${r}" fill="${second}"/><circle cx="${cx}" cy="${cy}" r="${r}" fill="none" stroke="${ink}" stroke-width="10"/><rect x="${cx - r * 1.6}" y="${cy + r * 0.55}" width="${r * 3.2}" height="46" fill="${acc}"/></g><circle cx="${cx + r * 0.55}" cy="${cy - r * 0.45}" r="${r * 0.28}" fill="${bg}" stroke="${ink}" stroke-width="6"/></svg>`;
}

/** commerce: abstract product still — respects aspect ratio (never crops portrait into 21:9!). */
export function renderStillSvg(g: G, seed: number, w = 800, h = 1000): string {
  const uid = `st${seed}_${w}x${h}`;
  const s = safeHex(g.surface, '#eeeeee');
  const acc = g.accent;
  const ink = g.ink;
  const wide = w > h * 1.3;
  const bgDef = `<defs><linearGradient id="${uid}_b" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${s}"/><stop offset="1" stop-color="${g.ground}"/></linearGradient><radialGradient id="${uid}_h" cx="50%" cy="42%" r="55%"><stop offset="0" stop-color="${g.ground}" stop-opacity="0.9"/><stop offset="1" stop-color="${g.ground}" stop-opacity="0"/></radialGradient></defs><rect width="${w}" height="${h}" fill="url(#${uid}_b)"/><rect width="${w}" height="${h}" fill="url(#${uid}_h)"/>`;

  if (wide) {
    // Wide campaign showcase pedestal (for span12 21:9 cards)
    const baseY = Math.round(h * 0.76);
    const items = [0, 1, 2].map((i) => {
      const cx = Math.round(w * (0.28 + i * 0.22));
      const bw = i === 1 ? 150 : 108;
      const bh = i === 1 ? Math.round(h * 0.48) : Math.round(h * 0.34);
      const rad = i === 1 ? 75 : 14;
      return `<rect x="${cx - bw / 2}" y="${baseY - bh}" width="${bw}" height="${bh}" rx="${rad}" fill="${i === 1 ? g.ground : s}" stroke="${ink}" stroke-opacity="0.55" stroke-width="2"/>`;
    }).join('');
    return `<svg class="art-svg" viewBox="0 0 ${w} ${h}" preserveAspectRatio="xMidYMid slice" aria-hidden="true">${bgDef}<ellipse cx="${w / 2}" cy="${baseY + 8}" rx="${Math.round(w * 0.36)}" ry="18" fill="${ink}" fill-opacity="0.12"/><rect x="${Math.round(w * 0.16)}" y="${baseY}" width="${Math.round(w * 0.68)}" height="22" rx="4" fill="${s}" stroke="${ink}" stroke-opacity="0.24"/>${items}<circle cx="${Math.round(w * 0.61)}" cy="${Math.round(h * 0.24)}" r="20" fill="${acc}" stroke="${ink}" stroke-width="2"/></svg>`;
  }

  const variant = seed % 3;
  const cx = Math.round(w / 2);
  const baseY = Math.round(h * 0.62);
  const bw = variant === 0 ? 170 : variant === 1 ? 270 : 230;
  const bh = variant === 0 ? 360 : variant === 1 ? 230 : 290;
  const x = cx - bw / 2;
  const y = baseY - bh;
  const rad = variant === 0 ? 18 : variant === 1 ? 115 : 8;
  return `<svg class="art-svg" viewBox="0 0 ${w} ${h}" preserveAspectRatio="xMidYMid slice" aria-hidden="true">${bgDef}<ellipse cx="${cx}" cy="${baseY + 12}" rx="230" ry="30" fill="${ink}" fill-opacity="0.14"/><rect x="${cx - 170}" y="${baseY + 6}" width="340" height="30" rx="4" fill="${s}" stroke="${ink}" stroke-opacity="0.25"/><rect x="${x}" y="${y}" width="${bw}" height="${bh}" rx="${rad}" fill="${s}" stroke="${ink}" stroke-opacity="0.6" stroke-width="2"/><rect x="${x + bw * 0.14}" y="${y + bh * 0.14}" width="${bw * 0.72}" height="${bh * 0.24}" rx="${Math.min(28, rad / 2)}" fill="${ink}" fill-opacity="0.08"/><circle cx="${x + bw + 24}" cy="${y + 28}" r="24" fill="${acc}" stroke="${ink}" stroke-width="2"/></svg>`;
}

/** magazine: photographic plate as a framed halftone-free tonal field with a caption rule. */
export function renderPlateSvg(g: G, seed: number, w = 800, h = 600): string {
  const uid = `pl${seed}`;
  const s = safeHex(g.surface, '#eeeeee');
  const acc = g.accent;
  const ink = g.ink;
  const k = (seed * 37) % 5;
  const bx = 60 + k * 70;
  const by = 70 + ((seed * 53) % 160);
  const bw = w * (0.3 + ((seed * 7) % 4) * 0.06);
  const cx = w * (0.3 + ((seed * 11) % 6) * 0.1);
  const cy = h * (0.3 + ((seed * 13) % 5) * 0.1);
  const rr = 60 + ((seed * 17) % 5) * 22;
  return `<svg class="art-svg" viewBox="0 0 ${w} ${h}" preserveAspectRatio="xMidYMid slice" aria-hidden="true"><defs><linearGradient id="${uid}_a" x1="${k % 2}" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${s}"/><stop offset="${Math.min(0.9, 0.35 + k * 0.1)}" stop-color="${g.ground}"/><stop offset="1" stop-color="${s}"/></linearGradient></defs><rect width="${w}" height="${h}" fill="url(#${uid}_a)"/><rect x="${bx}" y="${by}" width="${bw}" height="${h * 0.5}" fill="${ink}" fill-opacity="0.08"/><rect x="${bx}" y="${by}" width="${bw}" height="${h * 0.5}" fill="none" stroke="${ink}" stroke-opacity="0.35"/><circle cx="${cx}" cy="${cy}" r="${rr}" fill="${acc}" fill-opacity="${k % 2 ? 0.85 : 0.55}"/><rect x="60" y="${h - 70}" width="${w - 120}" height="2" fill="${ink}" fill-opacity="0.5"/></svg>`;
}

export function plateModel(
  g: G,
  sec: { imageUrl?: string; imageAlt?: string },
  seed: number,
  alt: string,
  w?: number,
  h?: number,
): PlateModel {
  const src = String(sec.imageUrl ?? '').trim();
  if (src) return { image: { src, alt: sec.imageAlt || alt } };
  switch (g.grammar) {
    case 'dev_bento_spec':
      return { svg: renderDiagramSvg(g, seed, w, h) };
    case 'brutalist_poster':
      return { svg: renderPosterSvg(g, seed, g.surface, w, h) };
    case 'commerce_lookbook':
      return { svg: renderStillSvg(g, seed, w, h) };
    default:
      return { svg: renderPlateSvg(g, seed, w, h) };
  }
}

export function plate(g: G, sec: { imageUrl?: string; imageAlt?: string }, seed: number, alt: string, w?: number, h?: number): string {
  const m = plateModel(g, sec, seed, alt, w, h);
  if (m.image) {
    return `<img class="art-svg art-photo" src="${escHtml(m.image.src)}" alt="${escHtml(m.image.alt)}" loading="eager" decoding="sync" />`;
  }
  return m.svg ?? '';
}

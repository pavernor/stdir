#!/usr/bin/env tsx
/**
 * Build the Tahap A evidence page: legacy renderer vs grammar compiler, same blueprints.
 *
 * For each domain it shows the hero (1440×900) under both compilers, the grammar decision and
 * every compiler override, the per-page DINOv2 hero distance (how much the page changed), and
 * the 8-Gate QA result of both. Headline numbers come from `eval_diversity.ts`.
 *
 * Usage:
 *   npx tsx experiments/design-lora-03/build_compare_page.ts \
 *     --legacy-arm v31_dpo_brief=rendered/ablation_v31/v31_dpo_brief_7b \
 *     --grammar-arm v31_dpo_brief=rendered/ablation_v31_grammar/v31_dpo_brief_7b \
 *     --domains supabase.com,reapi.ai,nightkidz.shop,wearecollins.com,vercel.com,mimosaagency.com \
 *     --legacy-emb results_v31/embeddings_legacy_compiler.json \
 *     --grammar-emb results_v31/embeddings_grammar_compiler.json \
 *     --diversity results_v31/diversity_tahap_a.json --out rendered/compare_tahap_a
 */
import fs from 'node:fs';
import path from 'node:path';
import { cosineDistance } from '../../src/eval/design-diversity.js';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..', '..');
const EXP = path.join(ROOT, 'experiments', 'design-lora-03');

interface PageEmb {
  domain: string;
  hero: { dino: number[]; siglip: number[] };
}
interface EmbFile {
  pages: Record<string, PageEmb>;
}
interface CompileMeta {
  [k: string]: string | number | { grammar?: string; score?: number } | undefined;
}

interface DiversityFile {
  arms: Array<{ tag: string; dir: string; nBlueprints: number; nEmbedded: number; blueprint: { meanPairwiseDistance: number; twinPairCount: number; pairs: number }; pixel: { heroDino: { meanPairwiseDistance: number; twinPairCount: number; pairs: number; p10: number } } }>;
}

function parseArgs() {
  const argv = process.argv.slice(2);
  const a: { legacyArm: string; grammarArm: string; domains: string[]; legacyEmb: string; grammarEmb: string; diversity: string; out: string; title: string } = {
    legacyArm: 'v31_dpo_brief=rendered/ablation_v31/v31_dpo_brief_7b',
    grammarArm: 'v31_dpo_brief=rendered/ablation_v31_grammar/v31_dpo_brief_7b',
    domains: ['supabase.com', 'reapi.ai', 'nightkidz.shop', 'wearecollins.com', 'vercel.com', 'mimosaagency.com'],
    legacyEmb: 'results_v31/embeddings_legacy_compiler.json',
    grammarEmb: 'results_v31/embeddings_grammar_compiler.json',
    diversity: 'results_v31/diversity_tahap_a.json',
    out: 'rendered/compare_tahap_a',
    title: 'Tahap A — legacy renderer vs grammar compiler (same v3.1 blueprints)',
  };
  for (let i = 0; i < argv.length; i++) {
    const k = argv[i]!;
    const v = (): string => argv[++i]!;
    if (k === '--legacy-arm') a.legacyArm = v();
    else if (k === '--grammar-arm') a.grammarArm = v();
    else if (k === '--domains') a.domains = v().split(',').map((s) => s.trim()).filter(Boolean);
    else if (k === '--legacy-emb') a.legacyEmb = v();
    else if (k === '--grammar-emb') a.grammarEmb = v();
    else if (k === '--diversity') a.diversity = v();
    else if (k === '--out') a.out = v();
    else if (k === '--title') a.title = v();
  }
  return a;
}

const esc = (s: unknown): string => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const f3 = (v: number): string => v.toFixed(3);
const pct = (v: number): string => `${Math.round(v * 100)}%`;

function readJson<T>(p: string): T | null {
  return fs.existsSync(p) ? (JSON.parse(fs.readFileSync(p, 'utf-8')) as T) : null;
}

function qaOf(dir: string): { passed: boolean; failed: string[] } | null {
  const q = readJson<{ passed: boolean; failedChecks: string[] }>(path.join(dir, 'qa', 'qa-report.json'));
  return q ? { passed: q.passed, failed: q.failedChecks } : null;
}

function armDir(spec: string): { tag: string; dir: string } {
  const [tag, dir] = spec.split('=');
  return { tag: tag!, dir: path.resolve(EXP, dir!) };
}

function embFor(file: EmbFile | null, dir: string, domain: string): PageEmb | null {
  if (!file) return null;
  for (const [abs, page] of Object.entries(file.pages)) if (path.dirname(abs) === dir && page.domain === domain && page.hero.dino.length) return page;
  return null;
}

function main(): void {
  const args = parseArgs();
  const legacy = armDir(args.legacyArm);
  const grammar = armDir(args.grammarArm);
  const legacyEmb = readJson<EmbFile>(path.resolve(EXP, args.legacyEmb));
  const grammarEmb = readJson<EmbFile>(path.resolve(EXP, args.grammarEmb));
  const diversity = readJson<DiversityFile>(path.resolve(EXP, args.diversity));
  const outDir = path.resolve(EXP, args.out);
  const assets = path.join(outDir, 'assets');
  fs.mkdirSync(assets, { recursive: true });

  const copy = (src: string, name: string): string | null => {
    if (!fs.existsSync(src)) return null;
    fs.copyFileSync(src, path.join(assets, name));
    return `assets/${name}`;
  };

  const rows = args.domains
    .map((domain, i) => {
      const L = path.join(legacy.dir, domain);
      const Gr = path.join(grammar.dir, domain);
      if (!fs.existsSync(path.join(L, 'index.html')) || !fs.existsSync(path.join(Gr, 'index.html'))) return null;
      const bp = readJson<{ archetype: string; brandName?: string; theme: { typography: { displayFamily: string }; colors: { accent: string } } }>(path.join(L, 'blueprint.json'));
      const meta: CompileMeta = readJson<CompileMeta>(path.join(Gr, 'compile-meta.json')) ?? {};
      const le = embFor(legacyEmb, legacy.dir, domain);
      const ge = embFor(grammarEmb, grammar.dir, domain);
      const dino = le && ge ? cosineDistance(le.hero.dino, ge.hero.dino) : null;
      const sig = le && ge ? cosineDistance(le.hero.siglip, ge.hero.siglip) : null;
      const lq = qaOf(L);
      const gq = qaOf(Gr);
      const slug = domain.replace(/[^a-z0-9.-]/gi, '_');
      const heroL = copy(path.join(L, 'screenshots', 'step_0.0.png'), `${slug}-legacy-hero.png`);
      const heroG = copy(path.join(Gr, 'screenshots', 'step_0.0.png'), `${slug}-grammar-hero.png`);
      const fullL = copy(path.join(L, 'qa', 'desktop-full.png'), `${slug}-legacy-full.png`);
      const fullG = copy(path.join(Gr, 'qa', 'desktop-full.png'), `${slug}-grammar-full.png`);
      const mobG = copy(path.join(Gr, 'qa', 'mobile-full.png'), `${slug}-grammar-mobile.png`);
      const mobL = copy(path.join(L, 'qa', 'mobile-full.png'), `${slug}-legacy-mobile.png`);
      const overrides: string[] = [];
      if (meta.ctaSource === 'grammar_default') overrides.push(`CTA "${esc(meta.ctaLabel)}"`);
      if (meta.accentSource === 'grammar_default') overrides.push(`accent <code>${esc(meta.accent)}</code>`);
      if (meta.typographySource === 'grammar_constraint') overrides.push(`display <code>${esc(meta.displayFamily)}</code>`);
      return { i, domain, slug, bp, meta, dino, sig, lq, gq, heroL, heroG, fullL, fullG, mobG, mobL, overrides };
    })
    .filter((r): r is NonNullable<typeof r> => r !== null);

  const div = (suffix: string) => diversity?.arms.find((a) => a.tag === suffix);
  const dl = div('v31_dpo_legacy');
  const dg = div('v31_dpo_grammar');
  const num = (v: number | undefined, d = 3): string => (v === undefined ? '—' : v.toFixed(d));

  const html = `<!doctype html>
<html lang="id">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>${esc(args.title)}</title>
<link rel="preconnect" href="https://fonts.googleapis.com" />
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin />
<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Space+Grotesk:wght@400;500;600&family=Work+Sans:wght@400;500;600&family=Geist+Mono:wght@400;500&display=swap" />
<style>
  *, *::before, *::after { box-sizing: border-box; }
  html, body { margin: 0; background: #f6f5f2; color: #141414; font-family: 'Work Sans', 'Adwaita Sans', 'Liberation Sans', sans-serif; font-size: 15px; line-height: 1.55; -webkit-font-smoothing: antialiased; }
  a { color: inherit; }
  code { font-family: 'Geist Mono', 'Liberation Mono', monospace; font-size: 0.9em; }
  .wrap { max-width: 1560px; margin: 0 auto; padding: 40px clamp(20px, 3vw, 48px) 96px; }
  header.top { display: grid; grid-template-columns: minmax(0, 1.4fr) minmax(0, 1fr); gap: 32px 64px; align-items: end; padding-bottom: 28px; border-bottom: 3px solid #141414; margin-bottom: 36px; }
  .eyebrow { font-family: 'Geist Mono', monospace; font-size: 12px; letter-spacing: 0.14em; text-transform: uppercase; color: #5d5a54; margin: 0 0 14px; }
  h1 { font-family: 'Space Grotesk', 'Adwaita Sans', sans-serif; font-weight: 500; font-size: clamp(28px, 3.6vw, 46px); line-height: 1.05; letter-spacing: -0.02em; margin: 0 0 14px; max-width: 24ch; }
  .lede { margin: 0; max-width: 60ch; color: #3c3a36; }
  .facts { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 1px; background: #d8d5cf; border: 1px solid #d8d5cf; }
  .fact { background: #fbfaf8; padding: 16px 18px 14px; }
  .fact .k { font-family: 'Geist Mono', monospace; font-size: 11px; letter-spacing: 0.1em; text-transform: uppercase; color: #5d5a54; display: block; margin-bottom: 6px; }
  .fact .v { font-family: 'Space Grotesk', sans-serif; font-size: 24px; font-weight: 500; font-variant-numeric: tabular-nums; letter-spacing: -0.01em; }
  .fact .v small { font-size: 14px; font-weight: 400; color: #5d5a54; margin-left: 6px; }
  .up { color: #0f7a5a; } .down { color: #b3261e; }
  section.row { display: grid; grid-template-columns: 320px minmax(0, 1fr); gap: 28px 36px; padding: 32px 0; border-bottom: 1px solid #d8d5cf; }
  .row h2 { font-family: 'Space Grotesk', sans-serif; font-weight: 500; font-size: 22px; letter-spacing: -0.01em; margin: 0 0 4px; line-height: 1.15; overflow-wrap: anywhere; }
  .row .meta { color: #5d5a54; font-size: 13px; margin: 0 0 16px; }
  .kv { display: grid; grid-template-columns: max-content minmax(0, 1fr); gap: 4px 14px; font-size: 13px; margin: 0; }
  .kv dt { font-family: 'Geist Mono', monospace; font-size: 11px; letter-spacing: 0.06em; text-transform: uppercase; color: #5d5a54; padding-top: 2px; }
  .kv dd { margin: 0; }
  .pill { display: inline-block; padding: 1px 8px; border: 1px solid #141414; border-radius: 999px; font-family: 'Geist Mono', monospace; font-size: 11px; letter-spacing: 0.04em; }
  .pill.ok { border-color: #0f7a5a; color: #0f7a5a; } .pill.bad { border-color: #b3261e; color: #b3261e; }
  .delta { font-family: 'Space Grotesk', sans-serif; font-size: 26px; font-weight: 500; font-variant-numeric: tabular-nums; }
  .pair { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 14px; }
  figure { margin: 0; background: #fff; border: 1px solid #d8d5cf; }
  figure img { display: block; width: 100%; height: auto; aspect-ratio: 16 / 10; object-fit: cover; object-position: top; }
  figcaption { display: flex; justify-content: space-between; gap: 12px; padding: 8px 12px; font-family: 'Geist Mono', monospace; font-size: 11px; letter-spacing: 0.06em; text-transform: uppercase; color: #5d5a54; border-top: 1px solid #d8d5cf; }
  details { grid-column: 1 / -1; margin-top: 10px; border: 1px solid #d8d5cf; background: #fbfaf8; }
  summary { cursor: pointer; padding: 10px 14px; font-family: 'Geist Mono', monospace; font-size: 12px; letter-spacing: 0.06em; text-transform: uppercase; }
  .tall { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 12px; padding: 0 14px 14px; align-items: start; }
  .tall img { width: 100%; height: auto; border: 1px solid #d8d5cf; background: #fff; }
  .tall .cap { font-family: 'Geist Mono', monospace; font-size: 11px; color: #5d5a54; margin: 6px 0 0; letter-spacing: 0.06em; text-transform: uppercase; }
  footer.note { margin-top: 36px; color: #5d5a54; font-size: 13px; max-width: 90ch; }
  @media (max-width: 1000px) { header.top, section.row { grid-template-columns: minmax(0, 1fr); } .tall { grid-template-columns: repeat(2, minmax(0, 1fr)); } }
</style>
</head>
<body>
<div class="wrap">
  <header class="top">
    <div>
      <p class="eyebrow">design-lora-03 · Tahap A · kompiler grammar vs legacy · blueprint identik</p>
      <h1>${esc(args.title)}</h1>
      <p class="lede">Model yang sama (<code>v31_dpo_brief_7b</code>, output greedy T=0 yang sama, tanpa repair), dirender dua kali: kompiler lama (satu keluarga estetika) dan kompiler dengan 5 Design System Grammar. Perbedaan di halaman ini adalah kontribusi kompiler semata — model tidak berubah.</p>
    </div>
    <div class="facts">
      <div class="fact"><span class="k">DINOv2 hero · jarak antar-halaman rata-rata</span><span class="v">${num(dl?.pixel.heroDino.meanPairwiseDistance)} <small>→</small> <span class="up">${num(dg?.pixel.heroDino.meanPairwiseDistance)}</span></span></div>
      <div class="fact"><span class="k">DINOv2 hero · pasangan kembar (&lt;0.06)</span><span class="v">${dl?.pixel.heroDino.twinPairCount ?? '—'}/${dl?.pixel.heroDino.pairs ?? '—'} <small>→</small> <span class="up">${dg?.pixel.heroDino.twinPairCount ?? '—'}/${dg?.pixel.heroDino.pairs ?? '—'}</span></span></div>
      <div class="fact"><span class="k">DINOv2 hero · persentil-10 (kembar terdekat)</span><span class="v">${num(dl?.pixel.heroDino.p10)} <small>→</small> ${num(dg?.pixel.heroDino.p10)}</span></div>
      <div class="fact"><span class="k">Blueprint-space (kontribusi model, tak berubah)</span><span class="v">${num(dl?.blueprint.meanPairwiseDistance)} <small>→</small> ${num(dg?.blueprint.meanPairwiseDistance)}</span></div>
    </div>
  </header>
  ${rows
    .map(
      (r) => `
  <section class="row" id="${esc(r.slug)}">
    <div>
      <p class="eyebrow">${String(r.i + 1).padStart(2, '0')} · archetype <code>${esc(String(r.bp?.archetype ?? '').toLowerCase().replace(/_/g, ' '))}</code></p>
      <h2>${esc(r.domain)}</h2>
      <p class="meta">${esc(r.bp?.brandName ?? '')}</p>
      <dl class="kv">
        <dt>Grammar</dt><dd><span class="pill">${esc(r.meta.grammar ?? '—')}</span> ${esc(r.meta.industryLabel ?? '')}</dd>
        <dt>Header</dt><dd>${esc(r.meta.headerStyle ?? '—')}</dd>
        <dt>Warna</dt><dd>${esc(r.meta.colorPersonality ?? '—')}</dd>
        <dt>Confidence</dt><dd>${num(Number(r.meta.grammarConfidence), 2)}${
          typeof r.meta.runnerUp === 'object' && r.meta.runnerUp
            ? ` <span style="color:#5d5a54;font-size:12px">runner-up ${esc(String((r.meta.runnerUp as { grammar?: string }).grammar))} (${esc(String((r.meta.runnerUp as { score?: number }).score))})</span>`
            : ''
        }</dd>
        ${r.overrides.length ? `<dt>Override kompiler</dt><dd>${r.overrides.join(' · ')}</dd>` : ''}
        <dt>Blueprint font / aksen</dt><dd><code>${esc(r.bp?.theme.typography.displayFamily)}</code> · <code>${esc(r.bp?.theme.colors.accent)}</code></dd>
        <dt>QA 8-Gate</dt><dd>legacy <span class="pill ${r.lq?.passed ? 'ok' : 'bad'}">${r.lq?.passed ? '8/8' : (r.lq?.failed.join(',') ?? '—')}</span> · grammar <span class="pill ${r.gq?.passed ? 'ok' : 'bad'}">${r.gq?.passed ? '8/8' : (r.gq?.failed.join(',') ?? '—')}</span></dd>
        <dt>Δ halaman (DINOv2 hero)</dt><dd><span class="delta">${r.dino === null ? '—' : f3(r.dino)}</span>${r.sig !== null ? ` <span style="color:#5d5a54;font-size:12px">(SigLIP ${f3(r.sig)})</span>` : ''}</dd>
      </dl>
    </div>
    <div class="pair">
      ${
        r.heroL
          ? `<figure><img src="${r.heroL}" alt="${esc(r.domain)} — kompiler lama" loading="lazy" /><figcaption><span>Legacy · Swiss monograph</span><span>1440×900</span></figcaption></figure>`
          : ''
      }
      ${
        r.heroG
          ? `<figure><img src="${r.heroG}" alt="${esc(r.domain)} — kompiler grammar" loading="lazy" /><figcaption><span>Grammar · ${esc(r.meta.grammar ?? '')}</span><span>1440×900</span></figcaption></figure>`
          : ''
      }
      <details>
        <summary>Halaman penuh &amp; mobile (1440 / 390)</summary>
        <div class="tall">
          ${r.fullL ? `<div><img src="${r.fullL}" alt="legacy full page" loading="lazy" /><p class="cap">Legacy · desktop penuh</p></div>` : ''}
          ${r.fullG ? `<div><img src="${r.fullG}" alt="grammar full page" loading="lazy" /><p class="cap">Grammar · desktop penuh</p></div>` : ''}
          ${r.mobL ? `<div><img src="${r.mobL}" alt="legacy mobile" loading="lazy" /><p class="cap">Legacy · 390px</p></div>` : ''}
          ${r.mobG ? `<div><img src="${r.mobG}" alt="grammar mobile" loading="lazy" /><p class="cap">Grammar · 390px</p></div>` : ''}
        </div>
      </details>
    </div>
  </section>`,
    )
    .join('')}
  <footer class="note">
    <p><strong>Cara membaca.</strong> "Δ halaman" = jarak kosinus DINOv2 (ViT-S/14@336, backbone yang sama dengan craft-verifier-v2) antara hero legacy dan hero grammar untuk domain itu; 0 = identik. Blueprint-space dihitung dari JSON blueprint saja (kompiler-independen) sehingga nilainya sama pada kedua kolom — itulah kontribusi model, dan yang berubah hanya kontribusi kompiler. Override kompiler = token yang diganti karena pilihan model generik ("Explore Work", aksen hitam/putih, serif pada platform dev) atau bertentangan dengan grammar; setiap override tercatat di <code>compile-meta.json</code> dan <code>data-*-source</code> pada <code>&lt;body&gt;</code>.</p>
  </footer>
</div>
</body>
</html>
`;
  fs.writeFileSync(path.join(outDir, 'index.html'), html);
  console.log(`compare page -> ${path.relative(ROOT, outDir)}/index.html (${rows.length} domains)`);
}

main();

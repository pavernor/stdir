/**
 * Compositional Design Grammars — stylesheet source (shared).
 *
 * The research renderer inlines these strings into `<style>`; the React/Tailwind export writes
 * the identical strings into `src/styles.css` (unlayered, so they win over Tailwind's layered
 * preflight). Every value comes from CSS custom properties declared once in `page-build.ts`.
 */
import type { GrammarDesign } from './design-grammar.js';

export const MOTION_JS = `const reduceMotion = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const motionEls = reduceMotion ? [] : Array.from(document.querySelectorAll('[data-motion]'));
    function onScroll() {
      const vh = window.innerHeight || 900;
      for (const el of motionEls) {
        const kind = el.getAttribute('data-motion');
        const rect = el.getBoundingClientRect();
        const prog = Math.max(0, Math.min(1, (vh - rect.top) / (vh + rect.height)));
        if (kind === 'parallax_scrub') {
          const target = el.querySelector('.art-svg');
          if (target) target.style.transform = 'translateY(' + ((prog - 0.5) * -32).toFixed(1) + 'px)';
        } else if (kind === 'opacity_reveal') {
          el.style.opacity = (0.72 + 0.28 * Math.min(1, prog * 2.2)).toFixed(3);
        } else if (kind === 'transform_enter') {
          el.style.transform = 'translateY(' + ((1 - Math.min(1, prog * 1.9)) * 20).toFixed(1) + 'px)';
        }
      }
    }
    if (motionEls.length > 0) {
      window.addEventListener('scroll', onScroll, { passive: true });
      onScroll();
    }`;

// ---------------------------------------------------------------------------
// ---- CSS ----
// ---------------------------------------------------------------------------

export const BASE_CSS = `*, *::before, *::after { box-sizing: border-box; }
    html { scroll-padding-top: calc(var(--hdr-h) + 16px); }
    html, body { margin: 0; padding: 0; background: var(--ground); color: var(--ink); font-family: var(--body); font-size: var(--body-px); font-weight: var(--body-w); line-height: 1.6; -webkit-font-smoothing: antialiased; overflow-x: clip; }
    img, svg, figure { max-width: 100%; }
    figure { margin: 0; }
    a { color: inherit; }
    a:focus-visible { outline: 2px solid var(--accent); outline-offset: 3px; }
    .container { width: 100%; max-width: var(--maxw); margin: 0 auto; padding-inline: clamp(20px, 4.5vw, 64px); }
    .sec { position: relative; width: 100%; overflow: clip; padding-block: clamp(64px, 8vw, 112px); }
    .sec-hero { min-height: min(88svh, 800px); padding-top: calc(var(--hdr-h) + clamp(40px, 6vh, 72px)); padding-bottom: clamp(48px, 6vw, 80px); display: flex; align-items: center; }
    .art-svg { width: 100%; height: 100%; display: block; object-fit: cover; }
    .display-hl { margin: 0 0 22px; line-height: 0.98; letter-spacing: var(--track); font-weight: var(--disp-w); overflow-wrap: break-word; word-break: normal; max-width: 18ch; }
    .sec-hl { margin: 0 0 14px; line-height: 1.06; letter-spacing: var(--track); font-weight: var(--disp-w); overflow-wrap: break-word; max-width: 22ch; }
    .hero-sub, .sec-sub { font-size: clamp(15px, 1.2vw, 19px); line-height: 1.6; max-width: 54ch; margin: 0 0 28px; overflow-wrap: break-word; }
    .actions { display: flex; flex-wrap: wrap; gap: 14px; align-items: center; }
    .btn { display: inline-flex; align-items: center; justify-content: center; padding: 13px 26px; text-decoration: none; font-size: max(14px, var(--small) + 1px); font-weight: 500; border: 1px solid transparent; border-radius: 999px; transition: transform 150ms ease, opacity 150ms ease; }
    .btn:hover { opacity: 0.9; transform: translateY(-1px); }
    .btn-primary, .btn-shop { border-radius: var(--radius); }
    .btn-ghost { background: transparent; }
    .kicker { display: inline-flex; align-items: center; gap: 10px; margin-bottom: 18px; font-size: max(12px, var(--small)); letter-spacing: 0.14em; text-transform: uppercase; }
    .kicker-idx { opacity: 0.7; }
    .kdot { width: 8px; height: 8px; border-radius: 50%; flex-shrink: 0; }
    .kicker-idx + .kdot { display: none; }
    .card-idx { font-family: var(--mono); font-size: max(12px, var(--small)); letter-spacing: 0.08em; font-variant-numeric: tabular-nums; }
    .card-meta { display: block; font-size: max(12px, var(--small)); letter-spacing: 0.04em; margin-bottom: 6px; }
    .sec-head { margin-bottom: clamp(32px, 4.5vw, 56px); }
    .sec-head-row { display: flex; justify-content: space-between; align-items: flex-end; gap: 24px; flex-wrap: wrap; }
    .sec-head-row .kicker { margin-bottom: 8px; }
    .sec-head-row .sec-hl { margin-bottom: 0; }
    .sec-head-row .sec-sub { margin-bottom: 0; }
    .gh-sec h3 { margin: 6px 0 8px; line-height: 1.2; font-size: clamp(19px, 1.9vw, 26px); font-weight: var(--disp-w); letter-spacing: calc(var(--track) * 0.5); overflow-wrap: break-word; }
    .gh-sec p { margin: 0; font-size: max(14px, var(--body-px) - 1px); line-height: 1.55; overflow-wrap: break-word; }
    .span5 { grid-column: span 5; }
    .span6 { grid-column: span 6; }
    .span7 { grid-column: span 7; }
    .span12 { grid-column: span 12; }
    .topbar { position: fixed; top: 0; left: 0; right: 0; z-index: 50; }
    .topbar nav { display: flex; align-items: center; }
    .topbar a { text-decoration: none; white-space: nowrap; }
    .topbar .brand { font-family: var(--disp); font-weight: var(--disp-w); letter-spacing: calc(var(--track) * 0.5); white-space: nowrap; }
    .gh-foot { padding-block: clamp(56px, 7vw, 96px); }
    .gh-foot .gh-colophon { margin: 0; font-size: max(12px, var(--small)); }
    .gh-foot-nav a { display: block; padding: 6px 0; text-decoration: none; opacity: 0.82; }
    .gh-foot-nav a:hover { opacity: 1; text-decoration: underline; text-underline-offset: 4px; }
    /* Mobile menu primitives. The button and panel are display:none from 641px up, so the desktop
       header layout is what it was; the QA harness measures the real header height. */
    .sr-only { position: absolute; width: 1px; height: 1px; padding: 0; margin: -1px; overflow: hidden; clip: rect(0, 0, 0, 0); white-space: nowrap; border: 0; }
    .menu-toggle { display: none; }
    .menu-panel[hidden] { display: none; }
    /* React export: wrapper that keeps the compiler's SVG a direct child of a sized frame */
    .gh-plate-fill { position: absolute; inset: 0; }
    @media (min-width: 641px) {
      .menu-panel { display: none !important; }
    }

    @media (max-width: 900px) {
      .span5, .span6, .span7 { grid-column: span 12; }
      .sec-head-row { align-items: flex-start; flex-direction: column; gap: 10px; }
    }
    @media (max-width: 640px) {
      .sec { padding-block: 52px; }
      .menu-toggle { display: inline-flex; align-items: center; justify-content: center; flex: 0 0 auto; width: 44px; height: 44px; padding: 0; border: 1px solid var(--border); border-radius: 999px; background: var(--ground); color: var(--ink); cursor: pointer; font: inherit; }
      .menu-toggle:focus-visible { outline: 2px solid var(--accent); outline-offset: 3px; }
      .menu-toggle-bars { position: relative; display: block; width: 18px; height: 2px; background: currentColor; border-radius: 2px; }
      .menu-toggle-bars::before, .menu-toggle-bars::after { content: ''; position: absolute; left: 0; width: 18px; height: 2px; background: currentColor; border-radius: 2px; transition: transform 180ms ease, top 180ms ease; }
      .menu-toggle-bars::before { top: -6px; }
      .menu-toggle-bars::after { top: 6px; }
      .menu-toggle-bars[data-open="true"] { background: transparent; }
      .menu-toggle-bars[data-open="true"]::before { top: 0; transform: rotate(45deg); }
      .menu-toggle-bars[data-open="true"]::after { top: 0; transform: rotate(-45deg); }
      .menu-panel { position: absolute; top: 100%; left: 0; right: 0; margin-top: 6px; padding: 6px clamp(20px, 4.5vw, 64px) 14px; background: var(--ground); color: var(--ink); border-bottom: 1px solid var(--border); box-shadow: 0 22px 34px -26px rgba(0, 0, 0, 0.4); }
      .menu-panel nav { display: flex; flex-direction: column; }
      .menu-panel nav a { display: block; padding: 13px 0; font-size: max(15px, var(--body-px) + 1px); text-decoration: none; border-bottom: 1px solid var(--border); }
      .menu-panel nav a:last-child { border-bottom: 0; }
      .sec-hero { min-height: auto; padding-top: calc(var(--hdr-h) + 36px); padding-bottom: 44px; }
      .display-hl, .sec-hl { max-width: 100%; }
      .actions .btn { padding: 12px 20px; }
    }
    /* Business sections (available in every grammar): pricing, faq, cta_banner */
    .gh-pricing-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(220px, 1fr)); gap: clamp(16px, 2vw, 28px); align-items: stretch; }
    .gh-plan { position: relative; display: flex; flex-direction: column; gap: 12px; padding: clamp(20px, 2.4vw, 32px); border-radius: var(--radius); }
    .gh-plan-name { font-family: var(--disp); font-weight: var(--disp-w); font-size: clamp(17px, 1.4vw, 20px); }
    .gh-plan-price { font-family: var(--mono); font-size: clamp(26px, 2.6vw, 36px); line-height: 1.1; font-variant-numeric: tabular-nums; }
    .gh-plan-meta { font-size: max(12px, var(--small)); color: var(--muted); }
    .gh-plan-desc { margin: 0; font-size: max(14px, var(--body-px) - 1px); line-height: 1.55; }
    .gh-plan-cta { margin-top: auto; display: inline-flex; justify-content: center; padding: 11px 18px; border: 1px solid; border-radius: 999px; text-decoration: none; font-size: max(14px, var(--small) + 1px); font-weight: 500; }
    .gh-plan-cta:hover { opacity: 0.85; }
    .gh-plan-flag { position: absolute; top: -12px; left: clamp(20px, 2.4vw, 32px); padding: 3px 10px; border-radius: 999px; font-size: max(11px, var(--small)); letter-spacing: 0.08em; text-transform: uppercase; }
    .gh-faq-grid { display: grid; grid-template-columns: minmax(0, 0.8fr) minmax(0, 1.2fr); gap: clamp(28px, 5vw, 80px); align-items: start; }
    .gh-faq-grid .sec-head { margin-bottom: 0; }
    .gh-faq { border-top: 1px solid var(--border); }
    .gh-faq-item { border-bottom: 1px solid var(--border); }
    .gh-faq-q { display: flex; justify-content: space-between; align-items: center; gap: 16px; width: 100%; margin: 0; padding: 18px 0; background: none; border: 0; color: inherit; font: inherit; font-family: var(--disp); font-weight: var(--disp-w); font-size: clamp(17px, 1.5vw, 22px); line-height: 1.25; text-align: left; cursor: pointer; list-style: none; }
    .gh-faq-q::-webkit-details-marker { display: none; }
    .gh-faq-q::after { content: '+'; flex: 0 0 auto; font-family: var(--body); font-weight: 400; font-size: 1.4em; line-height: 1; color: var(--accent); transition: transform 180ms ease; }
    .gh-faq-item[open] > .gh-faq-q::after, .gh-faq-q[aria-expanded="true"]::after { transform: rotate(45deg); }
    .gh-faq-q:focus-visible { outline: 2px solid var(--accent); outline-offset: 3px; }
    .gh-faq-a { margin: 0; padding: 0 0 20px; max-width: 64ch; font-size: max(14px, var(--body-px)); line-height: 1.65; }
    .gh-faq-a-wrap { display: grid; grid-template-rows: 0fr; transition: grid-template-rows 220ms ease; }
    .gh-faq-a-wrap[data-open="true"] { grid-template-rows: 1fr; }
    .gh-faq-a-wrap > div { overflow: hidden; }
    .gh-cta-inner { display: grid; grid-template-columns: minmax(0, 1.3fr) auto; gap: 24px 48px; align-items: center; }
    .gh-cta-inner .sec-hl { max-width: 20ch; margin-bottom: 14px; }
    @media (max-width: 900px) {
      .gh-faq-grid, .gh-cta-inner { grid-template-columns: minmax(0, 1fr); }
      .gh-faq-grid .sec-head { margin-bottom: 24px; }
    }

    @media (prefers-reduced-motion: reduce) {
      *, *::before, *::after { transition: none !important; animation: none !important; scroll-behavior: auto !important; }
    }`;

/** Shared by every `centered_masthead` grammar (commerce, magazine): announcement/meta row, centred brand, nav row. */
export const MASTHEAD_CSS = `
    .hdr-masthead { height: var(--hdr-h); display: flex; flex-direction: column; background: var(--ground); border-bottom: 1px solid var(--border); }
    .mast-meta { display: flex; justify-content: space-between; align-items: center; height: 32px; padding: 0 clamp(20px, 4.5vw, 64px); font-size: max(11px, var(--small) - 1px); letter-spacing: 0.12em; text-transform: uppercase; border-bottom: 1px solid var(--border); }
    .mast-meta a { text-decoration: none; border-bottom: 1px solid var(--ink); }
    .mast-brand { display: flex; align-items: center; justify-content: center; flex: 1; font-size: clamp(22px, 2.6vw, 34px); text-transform: uppercase; letter-spacing: 0.14em; }
    .mast-nav { justify-content: center; gap: clamp(18px, 2.6vw, 40px); height: 40px; font-size: max(12px, var(--small)); letter-spacing: 0.1em; text-transform: uppercase; }
    .mast-nav a { text-decoration: none; }
    .mast-nav a:hover { text-decoration: underline; text-underline-offset: 5px; }
    @media (max-width: 640px) {
      .hdr-masthead { --hdr-h: 78px; height: 78px; }
      .mast-meta { height: 32px; }
      .mast-brand { flex: none; height: 44px; }
      .hdr-masthead .mast-nav { display: none; }
    }`;

export const GRAMMAR_CSS: Record<GrammarDesign['grammar'], string> = {
  swiss_monograph: '',
  dev_bento_spec: `
    .hdr-pill { height: var(--hdr-h); padding-top: 14px; background: transparent; }
    .hdr-pill .pill { width: min(880px, calc(100% - 32px)); margin: 0 auto; height: 52px; display: flex; align-items: center; gap: 26px; padding: 0 10px 0 20px; border-radius: 999px; background: color-mix(in srgb, var(--ground) 82%, transparent); backdrop-filter: blur(14px); -webkit-backdrop-filter: blur(14px); border: 1px solid var(--border); }
    .hdr-pill .brand { display: inline-flex; align-items: center; gap: 10px; font-size: 15px; min-width: 0; overflow: hidden; text-overflow: ellipsis; }
    .brand-mark { width: 10px; height: 10px; border-radius: 3px; background: var(--accent); flex-shrink: 0; }
    .hdr-pill nav { margin-left: auto; gap: clamp(12px, 1.8vw, 26px); font-size: max(12px, var(--small)); }
    .hdr-pill nav a { opacity: 0.78; }
    .hdr-pill nav a:hover { opacity: 1; }
    .pill-cta { display: inline-flex; align-items: center; height: 38px; padding: 0 16px; border-radius: 999px; background: var(--ink); color: var(--ground); font-size: max(12px, var(--small)); font-weight: 500; }
    .gh-dev-grid { display: grid; grid-template-columns: minmax(0, 1.05fr) minmax(0, 0.95fr); gap: clamp(32px, 4.5vw, 72px); align-items: center; }
    .gh-dev-copy .display-hl { max-width: 16ch; }
    .gh-dev-centered .gh-dev-grid { grid-template-columns: minmax(0, 1fr); gap: clamp(32px, 4vw, 56px); }
    .gh-dev-centered .gh-dev-copy { text-align: center; }
    .gh-dev-centered .display-hl { margin-inline: auto; max-width: 22ch; }
    .gh-dev-centered .hero-sub { margin-inline: auto; }
    .gh-dev-centered .kicker, .gh-dev-centered .actions { justify-content: center; }
    .gh-dev-centered .gh-dev-visual { width: 100%; max-width: 1020px; margin: 0 auto; }
    .gh-dev-centered .spec-mini { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 0; padding: 0; }
    .gh-dev-centered .spec-mini .spec-row { grid-template-columns: minmax(0, 1fr); gap: 6px; padding: 16px 18px; border-top: 0; border-left: 1px solid var(--border); }
    .gh-dev-centered .spec-mini .spec-row:first-child { border-left: 0; }
    .gh-dev-centered .gh-dev-plate { max-height: 520px; overflow: hidden; border-radius: var(--radius); border: 1px solid var(--border); }
    .gh-dev-reversed .gh-dev-copy { order: 2; }
    .gh-dev-reversed .gh-dev-visual { order: 1; }
    .gh-dev-visual { position: relative; display: grid; gap: 14px; min-width: 0; }
    /* Dedicated architectural card: crisp schematic SVG in its own top slot + opaque blueprint spec
       rows underneath — zero text-over-diagram collision, zero fabricated CLI commands. */
    .spec-card { border-radius: 14px; border: 1px solid var(--border); background: color-mix(in srgb, var(--surface) 82%, var(--ground)); overflow: hidden; box-shadow: 0 18px 40px -24px rgba(0, 0, 0, 0.42); }
    .spec-chrome { display: flex; align-items: center; gap: 10px; height: 40px; padding: 0 16px; border-bottom: 1px solid var(--border); background: color-mix(in srgb, var(--surface) 92%, var(--ground)); }
    .spec-dots { display: inline-flex; align-items: center; gap: 6px; }
    .term-dot { width: 9px; height: 9px; border-radius: 50%; background: var(--ink); opacity: 0.25; }
    .spec-title { font-family: var(--mono); font-size: 12px; font-weight: 500; opacity: 0.82; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .spec-tag { margin-left: auto; font-family: var(--mono); font-size: 11px; letter-spacing: 0.08em; text-transform: uppercase; color: var(--muted); white-space: nowrap; }
    .gh-dev-diagram-slot { width: 100%; aspect-ratio: 16 / 7; overflow: hidden; border-bottom: 1px solid var(--border); background: var(--ground); }
    .gh-dev-centered .gh-dev-diagram-slot { aspect-ratio: 21 / 7; }
    .spec-mini { margin: 0; background: var(--ground); padding: 4px 18px; }
    .spec-mini .spec-row { display: grid; grid-template-columns: minmax(0, 0.85fr) minmax(0, 1.15fr); gap: 14px; padding: 13px 0; border-top: 1px solid var(--border); }
    .spec-mini .spec-row:first-child { border-top: 0; }
    .spec-mini dt { display: flex; gap: 8px; align-items: baseline; font-weight: 600; font-size: max(13px, var(--body-px) - 2px); }
    .spec-mini dt .card-idx { color: var(--accent-text); flex-shrink: 0; }
    .spec-mini dd { margin: 0; font-size: max(12px, var(--body-px) - 3px); line-height: 1.5; color: var(--muted); }
    .gh-overview { padding-block: 0; }
    .gh-overview-grid { display: grid; grid-template-columns: repeat(var(--n), minmax(0, 1fr)); }
    .ov-tile { display: flex; flex-direction: column; gap: 8px; padding: 22px 22px 24px; border-left: 1px solid var(--border); text-decoration: none; }
    .ov-tile:first-child { border-left: 0; }
    .ov-idx { font-family: var(--mono); font-size: 12px; color: var(--muted); letter-spacing: 0.08em; }
    .ov-t { font-family: var(--disp); font-weight: var(--disp-w); font-size: clamp(15px, 1.2vw, 18px); line-height: 1.25; }
    .ov-d { font-size: max(13px, var(--body-px) - 2px); line-height: 1.5; }
    .gh-dev-cards { display: grid; grid-template-columns: repeat(12, minmax(0, 1fr)); gap: clamp(16px, 2vw, 28px); }
    .gh-dev-card { display: flex; flex-direction: column; border-radius: var(--radius); overflow: hidden; min-width: 0; }
    .gh-dev-card-top { display: flex; align-items: center; justify-content: space-between; height: 36px; padding: 0 16px; }
    .card-bar { width: 44px; height: 4px; border-radius: 2px; }
    .gh-dev-media { aspect-ratio: 16 / 9; overflow: hidden; border-bottom: 1px solid var(--border); }
    .span12.gh-dev-card .gh-dev-media { aspect-ratio: 21 / 9; }
    .gh-dev-cap { padding: clamp(16px, 2vw, 24px); }
    .gh-spec-grid { display: grid; grid-template-columns: minmax(0, 0.8fr) minmax(0, 1.2fr); gap: clamp(28px, 5vw, 80px); align-items: start; }
    .gh-spec .sec-head { margin-bottom: 0; }
    .gh-spec-table { margin: 0; border-radius: var(--radius); padding: 6px 22px; }
    .gh-spec-table .spec-row { display: grid; grid-template-columns: minmax(0, 0.9fr) minmax(0, 1.1fr); gap: 18px; padding: 16px 0; align-items: start; }
    .gh-spec-table .spec-row:last-child { border-bottom: 0; }
    .gh-spec-table dt { display: flex; gap: 10px; align-items: baseline; font-weight: 600; font-size: max(14px, var(--body-px)); }
    .gh-spec-table dd { margin: 0; font-size: max(13px, var(--body-px) - 2px); line-height: 1.5; }
    .gh-statement .kicker { margin-bottom: 14px; }
    .gh-statement-hl { max-width: 20ch; margin-bottom: 16px; }
    .gh-statement .sec-sub { margin-bottom: clamp(24px, 3vw, 40px); }
    .gh-statement-plate { aspect-ratio: 21 / 9; overflow: hidden; }
    .gh-dev-foot-grid { display: grid; grid-template-columns: minmax(0, 1.3fr) minmax(0, 0.7fr) minmax(0, 1fr); gap: 40px; align-items: start; }
    .gh-dev-foot-grid .gh-foot-nav { padding-left: 24px; }
    .gh-dev-foot-grid .gh-colophon { align-self: end; text-align: right; }
    @media (max-width: 900px) {
      .gh-dev-grid, .gh-spec-grid, .gh-dev-foot-grid, .gh-dev-centered .spec-mini { grid-template-columns: minmax(0, 1fr); }
      .gh-dev-reversed .gh-dev-copy, .gh-dev-reversed .gh-dev-visual { order: initial; }
      .gh-dev-centered .spec-mini .spec-row { border-left: 0; border-top: 1px solid var(--border); }
      .gh-dev-centered .spec-mini .spec-row:first-child { border-top: 0; }
      .gh-dev-foot-grid .gh-foot-nav { padding-left: 0; border-left: 0; }
      .gh-dev-foot-grid .gh-colophon { text-align: left; }
      .gh-overview-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); }
      .ov-tile:nth-child(3) { border-left: 0; border-top: 1px solid var(--border); }
      .ov-tile:nth-child(n+3) { border-top: 1px solid var(--border); }
      .gh-spec .sec-head { margin-bottom: 28px; }
    }
    @media (max-width: 640px) {
      .hdr-pill { padding-top: 10px; }
      .hdr-pill .pill { width: calc(100% - 20px); height: 50px; gap: 12px; padding-left: 14px; }
      .hdr-pill > .pill > nav { display: none; }
      .hdr-pill .brand { max-width: none; flex: 1 1 auto; font-size: 14px; }
      .pill-cta { display: none; }
      .spec-tag { display: none; }
      .spec-mini .spec-row, .gh-spec-table .spec-row { grid-template-columns: minmax(0, 1fr); gap: 6px; }
      .ov-tile { padding: 16px 14px; }
    }`,
  brutalist_poster: `
    .hdr-grid { display: grid; grid-template-columns: auto minmax(0, 1fr) auto; height: var(--hdr-h); background: var(--ground); border-bottom: 3px solid var(--ink); }
    .hdr-grid .brand { display: flex; align-items: center; padding: 0 26px; font-size: 18px; text-transform: uppercase; letter-spacing: -0.01em; border-right: 3px solid var(--ink); max-width: 40vw; overflow: hidden; text-overflow: ellipsis; }
    .hdr-grid nav { min-width: 0; overflow: hidden; }
    .hdr-grid nav a { display: flex; align-items: center; padding: 0 24px; height: 100%; font-size: max(13px, var(--small)); font-weight: 500; text-transform: uppercase; letter-spacing: 0.06em; border-right: 3px solid var(--ink); }
    .hdr-grid nav a:hover { background: var(--accent); color: var(--on-accent); }
    .grid-cta { display: flex; align-items: center; padding: 0 26px; background: var(--accent); color: var(--on-accent); font-weight: 600; text-transform: uppercase; letter-spacing: 0.06em; font-size: max(13px, var(--small)); }
    .gh-brut-hero { display: block; }
    .gh-brut-split-grid { display: grid; grid-template-columns: minmax(0, 1.15fr) minmax(0, 0.85fr); gap: clamp(28px, 4.5vw, 64px); align-items: center; }
    .gh-brut-split-copy .actions { justify-content: flex-start; margin-top: 28px; }
    .gh-brut-split-plate { aspect-ratio: 4 / 5; max-height: min(68vh, 580px); border: 3px solid currentColor; overflow: hidden; }
    .gh-brut-top { display: flex; justify-content: space-between; gap: 20px; }
    .gh-brut-top .kicker { margin-bottom: 0; }
    .gh-brut-hl { margin: clamp(18px, 3vw, 34px) 0 clamp(24px, 3.5vw, 44px); max-width: none !important; text-transform: uppercase; line-height: 0.9; letter-spacing: -0.025em; }
    .gh-brut-grid { display: grid; grid-template-columns: minmax(0, 1.2fr) minmax(0, 0.8fr); gap: clamp(24px, 4vw, 64px); align-items: center; }
    .gh-brut-grid .hero-sub { margin: 0; font-size: clamp(16px, 1.35vw, 21px); }
    .gh-brut-plate { aspect-ratio: 21 / 9; max-height: min(46vh, 440px); border: 3px solid currentColor; margin-top: clamp(28px, 4vw, 56px); }
    .gh-brut-hero .actions { justify-content: flex-end; }
    .gh-mark { padding: 0 0.1em; line-height: 0.86; -webkit-box-decoration-break: clone; box-decoration-break: clone; }
    .btn-brut { border-radius: 999px; font-weight: 700; text-transform: uppercase; letter-spacing: 0.06em; box-shadow: 5px 5px 0 0 currentColor; }
    .btn-brut:hover { transform: translate(-1px, -1px); }
    .btn-brut-ghost { border-width: 2px; font-weight: 600; text-transform: uppercase; letter-spacing: 0.06em; }
    .gh-brut-tiles { border-top-width: 3px !important; }
    .gh-tiles { display: grid; grid-template-columns: repeat(12, minmax(0, 1fr)); gap: clamp(16px, 2vw, 28px); }
    .gh-tile { display: flex; flex-direction: column; min-width: 0; }
    .gh-tile-media { aspect-ratio: 16 / 10; overflow: hidden; }
    .span12 .gh-tile-media { aspect-ratio: 21 / 9; }
    .gh-tile-cap { padding: clamp(16px, 2vw, 24px); display: grid; grid-template-columns: 48px minmax(0, 1fr); gap: 6px 18px; }
    .gh-tile-cap .card-idx { grid-row: span 2; padding-top: 6px; }
    .gh-tile-cap h3 { margin: 0; font-size: clamp(22px, 2.4vw, 34px) !important; text-transform: uppercase; line-height: 1; }
    .gh-brut-band { padding-block: 0; overflow: hidden; }
    .marquee { overflow: hidden; padding-block: 14px; border-bottom: 3px solid var(--accent); white-space: nowrap; }
    .marquee:last-child { border-bottom: 0; border-top: 3px solid var(--accent); }
    .marquee-track { display: inline-flex; align-items: center; gap: 28px; font-weight: var(--disp-w); font-size: clamp(34px, 5vw, 72px); line-height: 1; text-transform: uppercase; letter-spacing: -0.02em; animation: mq 28s linear infinite; will-change: transform; }
    .mq-rev { animation-direction: reverse; }
    .mq-star { font-size: 0.55em; }
    @keyframes mq { from { transform: translateX(0); } to { transform: translateX(-50%); } }
    .gh-band-grid { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); gap: clamp(24px, 4vw, 64px); align-items: end; padding-block: clamp(48px, 6vw, 88px); }
    .gh-band-grid .sec-hl { margin: 0; max-width: none; }
    .gh-brut-foot { overflow: hidden; padding-top: 0; }
    .gh-brut-wordmark { font-size: clamp(72px, 16.5vw, 250px); line-height: 0.82; letter-spacing: -0.04em; white-space: nowrap; text-align: center; padding-top: clamp(28px, 4vw, 56px); margin-bottom: clamp(28px, 4vw, 56px); }
    .gh-brut-foot-grid { display: grid; grid-template-columns: minmax(0, 1.2fr) minmax(0, 0.8fr); gap: 32px 48px; align-items: end; border-top: 3px solid var(--ink); padding-top: 28px; }
    .gh-foot-nav-row { display: flex; flex-wrap: wrap; gap: 10px 26px; }
    .gh-foot-nav-row a { padding: 2px 0; }
    .gh-brut-foot-grid .gh-colophon { grid-column: 1 / -1; }
    .gh-brut-tiles .sec-hl, .gh-band-grid .sec-hl { text-transform: uppercase; max-width: none; }
    @media (max-width: 900px) {
      .gh-brut-grid, .gh-brut-split-grid, .gh-band-grid, .gh-brut-foot-grid { grid-template-columns: minmax(0, 1fr); }
      .gh-brut-hero .actions { justify-content: flex-start; }
      .gh-brut-plate, .gh-brut-split-plate { aspect-ratio: 16 / 10; max-height: none; }
    }
    @media (max-width: 640px) {
      .hdr-grid { grid-template-columns: minmax(0, 1fr) auto auto; height: 60px; --hdr-h: 60px; }
      .hdr-grid > nav { display: none; }
      .hdr-grid .brand { padding: 0 14px; font-size: 15px; max-width: 60vw; }
      .grid-cta { padding: 0 14px; font-size: 12px; }
      .gh-brut-top .kicker:last-child { display: none; }
        .gh-tile-cap { grid-template-columns: 36px minmax(0, 1fr); }
    }`,
  commerce_lookbook: `

    .gh-shop-hero { border-bottom: 1px solid var(--border); }
    .gh-shop-grid { display: grid; grid-template-columns: minmax(0, 1.1fr) minmax(0, 0.9fr); gap: clamp(32px, 5vw, 80px); align-items: center; }
    .gh-shop-copy .display-hl { max-width: 12ch; }
    .gh-shop-plate { aspect-ratio: 4 / 5; max-height: 560px; overflow: hidden; border-radius: var(--radius); }
    .gh-shop-banner { position: relative; display: block; padding: 0; min-height: min(92svh, 840px); }
    .gh-banner-media { position: absolute; inset: 0; overflow: hidden; }
    .gh-banner-card { position: relative; z-index: 2; margin-top: calc(var(--hdr-h) + clamp(32px, 5vh, 64px)); padding: clamp(24px, 3vw, 40px); max-width: 640px; border-radius: var(--radius); }
    .gh-shop-prod-grid { display: grid; grid-template-columns: repeat(12, minmax(0, 1fr)); gap: clamp(20px, 2.4vw, 32px) clamp(16px, 2vw, 28px); }
    .gh-product { display: flex; flex-direction: column; min-width: 0; }
    .gh-product-media { position: relative; aspect-ratio: 4 / 5; overflow: hidden; border-radius: var(--radius); }
    .span7 .gh-product-media { aspect-ratio: 1 / 1; }
    .span12 .gh-product-media { aspect-ratio: 21 / 9; }
    .gh-badge { position: absolute; top: 14px; left: 14px; display: inline-flex; align-items: center; height: 26px; padding: 0 10px; border-radius: 999px; font-family: var(--mono); font-size: 12px; letter-spacing: 0.08em; }
    .gh-product-cap { padding: 14px 2px 0; }
    .gh-product-row { display: flex; justify-content: space-between; align-items: baseline; gap: 16px; }
    .gh-price { font-family: var(--mono); font-size: 15px; white-space: nowrap; }
    .gh-campaign-grid { display: grid; grid-template-columns: minmax(0, 0.9fr) minmax(0, 1.1fr); gap: clamp(28px, 5vw, 80px); align-items: center; }
    .gh-campaign-plate { aspect-ratio: 4 / 5; max-height: 620px; overflow: hidden; border-radius: var(--radius); }
    .gh-link { display: inline-block; font-weight: 500; text-decoration: none; padding-bottom: 2px; }
    .gh-shop-foot-grid { display: grid; grid-template-columns: minmax(0, 1.2fr) minmax(0, 0.8fr) minmax(0, 1fr); gap: 40px; align-items: start; }
    .gh-foot-wordmark { font-size: clamp(26px, 3vw, 40px); text-decoration: none; text-transform: uppercase; letter-spacing: 0.08em; }
    .gh-foot-nav-cols { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); column-gap: 24px; border-left: 1px solid var(--border) !important; padding-left: 24px; }
    .gh-shop-foot-grid .gh-colophon { align-self: end; text-align: right; }
    @media (max-width: 900px) {
      .gh-shop-grid, .gh-campaign-grid, .gh-shop-foot-grid { grid-template-columns: minmax(0, 1fr); }
      .gh-shop-plate, .gh-campaign-plate { max-height: 420px; aspect-ratio: 16 / 11; }
      .gh-shop-foot-grid .gh-colophon { text-align: left; }
      .gh-shop-foot-grid .gh-foot-nav-cols { border-left: 0 !important; padding-left: 0; }
      .gh-shop-foot-grid .gh-foot-brand { order: 3; }
    }
    @media (max-width: 640px) {
      .hdr-masthead { --hdr-h: 78px; height: 78px; }
      .mast-meta { height: 32px; }
      .mast-brand { font-size: 18px; letter-spacing: 0.1em; flex: none; height: 44px; }
      .hdr-masthead .mast-nav { display: none; }
      .gh-banner-card { margin-top: calc(var(--hdr-h) + 24px); }
      .gh-shop-prod-grid { gap: 20px 12px; }
    }`,
  editorial_magazine: `
    .hdr-masthead { border-bottom: 3px double var(--ink); }
    .mast-meta { text-transform: none; letter-spacing: 0.08em; font-style: italic; }
    .mast-brand { text-transform: none; letter-spacing: -0.02em; font-size: clamp(30px, 3.6vw, 48px); }
    .mast-nav { text-transform: none; letter-spacing: 0.02em; font-size: max(13px, var(--small) + 1px); }
    .gh-mag-hero { align-items: center; }
    .gh-mag-grid { display: grid; grid-template-columns: minmax(0, 1.35fr) minmax(0, 1fr) minmax(0, 0.62fr); gap: clamp(24px, 3.5vw, 56px); align-items: center; }
    .gh-mag-hl { max-width: 14ch; line-height: 1.04; }
    .gh-mag-deck { font-size: clamp(16px, 1.35vw, 21px); font-style: italic; }
    .gh-mag-byline { display: inline-block; text-decoration: none; font-weight: 600; font-size: max(13px, var(--small) + 1px); letter-spacing: 0.08em; text-transform: uppercase; padding-bottom: 3px; }
    .gh-mag-plate { aspect-ratio: 4 / 3; overflow: hidden; }
    .gh-mag-rail { align-self: stretch; display: flex; align-items: center; padding-left: clamp(16px, 2vw, 28px); }
    .gh-pull { margin: 0; font-family: var(--disp); font-weight: var(--disp-w); font-size: clamp(18px, 1.7vw, 24px); line-height: 1.25; letter-spacing: -0.01em; }
    .gh-pull p { margin: 0; }
    .gh-pull-lg { padding: clamp(20px, 2.6vw, 32px) 0; margin-bottom: clamp(28px, 3.5vw, 44px); font-size: clamp(24px, 2.8vw, 40px); }
    .gh-mag-index .sec-hl, .gh-mag-cols .sec-hl { font-style: italic; }
    .gh-index-row { display: grid; grid-template-columns: 56px minmax(0, 1.4fr) minmax(0, 0.8fr); gap: clamp(16px, 3vw, 40px); align-items: center; padding-block: clamp(24px, 3vw, 36px); }
    .gh-index-row:last-child { border-bottom: 1px solid var(--border) !important; }
    .gh-index-num { font-family: var(--disp); font-size: clamp(20px, 2vw, 28px); font-style: italic; }
    .gh-index-body h3 { font-style: italic; }
    .gh-index-plate { aspect-ratio: 16 / 10; overflow: hidden; }
    .gh-mag-cols-grid { display: grid; grid-template-columns: minmax(0, 1fr); gap: 0; }
    .gh-mag-cols-grid .sec-head { margin-bottom: clamp(24px, 3vw, 40px); }
    .gh-mag-body { columns: 2; column-gap: clamp(32px, 4.5vw, 64px); column-rule: 1px solid var(--border); font-size: clamp(15px, 1.1vw, 18px); line-height: 1.7; }
    .gh-mag-body p { margin: 0 0 1em; break-inside: avoid; }
    .gh-mag-body p:first-child::first-letter { float: left; font-family: var(--disp); font-weight: var(--disp-w); font-size: 3.4em; line-height: 0.8; padding: 0.08em 0.12em 0 0; color: var(--accent); }
    .gh-mag-foot { text-align: center; }
    .gh-mag-foot .gh-foot-wordmark { display: inline-block; }
    .gh-mag-foot .gh-rule { margin: 14px auto 18px; max-width: 720px; }
    .gh-mag-foot .gh-foot-nav-row { justify-content: center; }
    .gh-mag-foot-sub { margin: 18px auto 10px; font-style: italic; }
    @media (max-width: 1100px) {
      .gh-mag-grid { grid-template-columns: minmax(0, 1.3fr) minmax(0, 1fr); }
      .gh-mag-rail { grid-column: 1 / -1; border-left: 0 !important; border-top: 3px solid var(--accent); padding: 20px 0 0; }
    }
    @media (max-width: 900px) {
      .gh-mag-grid { grid-template-columns: minmax(0, 1fr); }
      .gh-index-row { grid-template-columns: 44px minmax(0, 1fr); }
      .gh-index-plate { display: none; }
      .gh-mag-body { columns: 1; }
    }
    @media (max-width: 640px) {
      .hdr-masthead { --hdr-h: 78px; height: 78px; }
      .mast-meta { height: 32px; }
      .mast-brand { font-size: 24px; flex: none; height: 44px; }
      .hdr-masthead .mast-nav { display: none; }
    }`,
};

/** Header menu behaviour for the static HTML renderer (the React export implements the same state machine with hooks). */
export const MENU_JS = `(function () {
      var header = document.querySelector('header.topbar');
      var btn = header && header.querySelector('[data-menu-toggle]');
      var panel = document.getElementById('site-menu');
      if (!btn || !panel) return;
      var bars = btn.querySelector('.menu-toggle-bars');
      var label = btn.querySelector('.sr-only');
      function setOpen(open) {
        btn.setAttribute('aria-expanded', open ? 'true' : 'false');
        panel.hidden = open ? false : true;
        if (bars) bars.setAttribute('data-open', open ? 'true' : 'false');
        if (label) label.textContent = open ? 'Close menu' : 'Open menu';
        header.classList.toggle('is-open', open);
      }
      btn.addEventListener('click', function () { setOpen(btn.getAttribute('aria-expanded') !== 'true'); });
      document.addEventListener('keydown', function (e) {
        if (e.key === 'Escape' && btn.getAttribute('aria-expanded') === 'true') { setOpen(false); btn.focus(); }
      });
      document.addEventListener('pointerdown', function (e) { if (!header.contains(e.target)) setOpen(false); });
      Array.prototype.forEach.call(panel.querySelectorAll('a'), function (a) {
        a.addEventListener('click', function () { setOpen(false); });
      });
    })();`;

/**
 * Grammar-aware React export — three guarantees:
 *
 *   1. The generated project is well-formed (buildable layout, Tailwind tokens, the renderer's
 *      stylesheet verbatim, page data == page model, types == the compiler's type file).
 *   2. The generated TypeScript compiles under `strict` (checked with the repo's TypeScript against
 *      the repo's React types — no network).
 *   3. PARITY: server-rendered React and the research renderer's HTML produce the same DOM — same
 *      elements, classes, ids, inline styles, behavioural attributes, text and SVG artwork.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { build } from 'esbuild';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { chromium, type Browser } from 'playwright';
import ts from 'typescript';
import { compileBlueprintToHtml, type DesignBlueprint } from './blueprint-compiler.js';
import { BASE_CSS, GRAMMAR_CSS, MASTHEAD_CSS } from './grammar-css.js';
import { BUSINESS, COLLINS, MAG, SHOP, SUPA, mk } from './grammar-fixtures.js';
import { generateGrammarReactFiles, writeGrammarReactProject } from './react-grammar.js';

const HERE = path.dirname(new URL(import.meta.url).pathname);
const REPO = path.resolve(HERE, '..', '..');
const TMP = process.env.OC_TEST_TMP ?? path.join('/tmp/opencode', `react-grammar-test-${process.pid}`);

interface NormNode {
  el: string;
  text?: string;
}

// Serialized into the browser and run there as a plain string (Playwright evaluates the string, so
// no bundler helper leaks into the page). Flattens <header class="topbar"> + <main> into element
// markers (tag, sorted classes, id, behavioural attributes, link target, sorted inline style) and
// merged text tokens; SVG artwork is compared as its exact markup.
function normalize(): NormNode[] {
  const ATTRS = ['data-motion', 'hidden', 'aria-expanded', 'aria-controls', 'aria-hidden', 'aria-label', 'type', 'role'];
  const out: NormNode[] = [];
  let pendingText: string[] = [];
  const flush = (): void => {
    if (pendingText.length) out.push({ el: 'T', text: pendingText.join(' ') });
    pendingText = [];
  };
  const styleOf = (el: HTMLElement): string => {
    const st = el.style;
    const parts: string[] = [];
    for (let i = 0; i < st.length; i++) {
      const prop = st[i]!;
      parts.push(prop + ':' + st.getPropertyValue(prop).trim());
    }
    return parts.sort().join(';');
  };
  const walk = (node: Node): void => {
    if (node.nodeType === 3) {
      const t = (node.textContent ?? '').replace(/\s+/g, ' ').trim();
      if (t) pendingText.push(t);
      return;
    }
    if (node.nodeType !== 1) return;
    const el = node as HTMLElement;
    const tag = el.tagName.toLowerCase();
    if (tag === 'script' || tag === 'style') return;
    if (tag === 'svg') {
      flush();
      out.push({ el: 'SVG', text: el.outerHTML });
      return;
    }
    if (el.classList.contains('gh-plate-fill')) {
      for (const c of Array.from(el.childNodes)) walk(c);
      return;
    }
    // The FAQ list is <details>/<summary> in the HTML preview and an aria accordion in React (by
    // design); compare its questions + answers as one merged text token instead of its markup.
    if (el.classList.contains('gh-faq')) {
      flush();
      // One token per question and per answer, so inter-element whitespace is irrelevant.
      el.querySelectorAll('.gh-faq-item').forEach((item) => {
        const q = item.querySelector('.gh-faq-q')?.textContent?.replace(/\s+/g, ' ').trim() ?? '';
        const a = item.querySelector('.gh-faq-a')?.textContent?.replace(/\s+/g, ' ').trim() ?? '';
        if (q) out.push({ el: 'FAQ-Q', text: q });
        if (a) out.push({ el: 'FAQ-A', text: a });
      });
      return;
    }
    const cls = Array.from(el.classList).sort().join('.');
    const attrs = ATTRS.filter((a) => el.hasAttribute(a)).map((a) => a + '=' + (el.getAttribute(a) ?? '')).join(',');
    const target = el.getAttribute('href') ?? el.getAttribute('src') ?? '';
    flush();
    out.push({ el: tag + (cls ? '.' + cls : '') + (el.id ? '#' + el.id : '') + (attrs ? '[' + attrs + ']' : '') + (target ? '(' + target + ')' : '') + '{' + styleOf(el) + '}' });
    for (const c of Array.from(el.childNodes)) walk(c);
    flush();
  };
  document.querySelectorAll('header.topbar, main').forEach((r) => walk(r));
  return out;
}

async function domSignature(browser: Browser, html: string): Promise<NormNode[]> {
  const page = await browser.newPage();
  try {
    await page.setContent('<!doctype html><html><body></body></html>');
    const expression =
      '(() => { const __name = (t) => t; const parsed = new DOMParser().parseFromString(' +
      JSON.stringify(html) +
      ", \"text/html\"); const host = document.createElement('div'); host.innerHTML = parsed.body.innerHTML; document.body.appendChild(host); try { return (" +
      normalize.toString() +
      ')(); } finally { host.remove(); } })()';
    return (await page.evaluate(expression)) as NormNode[];
  } finally {
    await page.close();
  }
}

async function ssrHtml(projectDir: string): Promise<string> {
  const entry = path.join(projectDir, 'ssr-entry.tsx');
  fs.writeFileSync(
    entry,
    "import { createElement } from 'react';\nimport { renderToStaticMarkup } from 'react-dom/server';\nimport App from './src/App';\nexport const render = (): string => '<!doctype html><html><head></head><body>' + renderToStaticMarkup(createElement(App)) + '</body></html>';\n",
  );
  const outfile = path.join(projectDir, 'ssr.mjs');
  await build({
    entryPoints: [entry],
    outfile,
    bundle: true,
    format: 'esm',
    platform: 'node',
    jsx: 'automatic',
    nodePaths: [path.join(REPO, 'node_modules')],
    logLevel: 'silent',
    banner: { js: "import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);" },
  });
  const mod = (await import(pathToFileURL(outfile).href)) as { render: () => string };
  return mod.render();
}

function typecheckProject(projectDir: string): ts.Diagnostic[] {
  const configFile = {
    compilerOptions: {
      target: 'ES2022',
      lib: ['ES2023', 'DOM', 'DOM.Iterable'],
    module: 'ESNext',
      moduleResolution: 'bundler',
      jsx: 'react-jsx',
      strict: true,
      noUnusedLocals: true,
      noUnusedParameters: true,
      noEmit: true,
      isolatedModules: true,
      skipLibCheck: true,
      typeRoots: [path.join(REPO, 'node_modules', '@types')],
    },
    include: ['src/**/*.ts', 'src/**/*.tsx'],
  };
  const cfgPath = path.join(projectDir, 'tsconfig.test.json');
  fs.writeFileSync(cfgPath, JSON.stringify(configFile));
  // Module resolution for 'react' / 'react-dom': point at the repo's node_modules through a symlink.
  const link = path.join(projectDir, 'node_modules');
  if (!fs.existsSync(link)) fs.symlinkSync(path.join(REPO, 'node_modules'), link, 'dir');
  const parsed = ts.getParsedCommandLineOfConfigFile(cfgPath, {}, {
    ...ts.sys,
    onUnRecoverableConfigFileDiagnostic: (d) => {
      throw new Error(ts.flattenDiagnosticMessageText(d.messageText, '\n'));
    },
  })!;
  const program = ts.createProgram(parsed.fileNames, parsed.options);
  return ts.getPreEmitDiagnostics(program).filter((d) => d.category === ts.DiagnosticCategory.Error);
}

const CASES: Array<[string, DesignBlueprint, string]> = [
  ['dev (supabase-like, dark infra)', SUPA, 'supabase.com'],
  ['brutalist (agency)', COLLINS, 'wearecollins.com'],
  ['commerce (streetwear shop)', SHOP, 'nightkidz.shop'],
  ['magazine (journal)', MAG, 'explora.journal'],
  ['business sections (pricing + faq + cta_banner + metrics)', BUSINESS, 'cinder.dev'],
  [
    'dev centred (type-led heroStrategy)',
    (() => {
      const bp = mk({
        brand: 'Helios Compute',
        archetype: 'minimalist_saas',
        hero: 'Deterministic GPU fabrics for inference',
        sub: 'Run inference on deterministic clusters.',
        heads: ['Core modules', 'Reliability', 'Contact'],
        items: [
          ['Scheduler', 'Built-in', 'Deterministic scheduling across nodes.'],
          ['Mesh', 'Built-in', 'Private GPU mesh networking.'],
          ['Telemetry', 'Built-in', 'Per-kernel traces and traces export.'],
        ],
      });
      bp.composition.heroStrategy = 'monumental_type_stage';
      return bp;
    })(),
    'helios.dev',
  ],
];

async function main(): Promise<void> {
  fs.mkdirSync(TMP, { recursive: true });
  const typesSource = fs.readFileSync(path.join(HERE, 'page-model-types.ts'), 'utf-8');

  // ---- 1) well-formed project --------------------------------------------------------
  {
    const { files, page } = generateGrammarReactFiles(SUPA, { domain: 'supabase.com' });
    for (const rel of ['package.json', 'index.html', 'tsconfig.json', 'vite.config.ts', 'README.md', 'src/main.tsx', 'src/App.tsx', 'src/styles.css', 'src/page.ts', 'src/types.ts']) {
      assert.ok(files[rel] && files[rel]!.length > 0, `missing ${rel}`);
    }
    const pkg = JSON.parse(files['package.json']!) as { scripts: Record<string, string>; devDependencies: Record<string, string> };
    assert.match(pkg.scripts.build!, /vite build/);
    for (const dep of ['vite', 'tailwindcss', '@tailwindcss/vite', '@vitejs/plugin-react', 'typescript']) assert.ok(pkg.devDependencies[dep], `devDependency ${dep}`);
    assert.match(files['vite.config.ts']!, /tailwindcss\(\)/, 'Tailwind must be registered as a Vite plugin (the old exporter never did)');
    assert.match(files['tsconfig.json']!, /"jsx": "react-jsx"/);
    const css = files['src/styles.css']!;
    assert.match(css, /@import "tailwindcss";/);
    assert.match(css, /@theme \{[\s\S]*--color-accent:/, 'design tokens must be exposed as Tailwind theme colours');
    assert.match(css, /--font-display:/);
    assert.ok(css.includes(BASE_CSS.trim()) && css.includes(GRAMMAR_CSS.dev_bento_spec.trim()), 'the grammar layer must be the renderer stylesheet verbatim');
    assert.ok(!css.includes(MASTHEAD_CSS.trim()));
    const pageTs = files['src/page.ts']!;
    const pageLiteral = /export const PAGE: PageModel = (\{[\s\S]*\n\});\n/.exec(pageTs);
    assert.ok(pageLiteral, 'page.ts must declare PAGE: PageModel = {…}');
    const json = JSON.parse(pageLiteral[1]!) as unknown;
    assert.deepEqual(json, JSON.parse(JSON.stringify(page)), 'page.ts must be the page model, unchanged');
    assert.equal(files['src/types.ts'], typesSource, 'types.ts must be the compiler type file verbatim');
    assert.match(files['src/components/SiteHeader.tsx']!, /aria-controls/);
    assert.match(files['src/components/SiteHeader.tsx']!, /aria-expanded/);
    assert.match(files['src/components/SiteHeader.tsx']!, /'Escape'/);
    assert.match(files['src/main.tsx']!, /applyDocumentMeta\(PAGE\.doc\)/, 'body data-* must be applied before the first render (the QA harness reads them)');
    // masthead grammar gets the masthead CSS
    const shop = generateGrammarReactFiles(SHOP, { domain: 'nightkidz.shop' }).files;
    assert.ok(shop['src/styles.css']!.includes(MASTHEAD_CSS.trim()));
    // legacy-rendered blueprints are not this exporter's job
    const kuro = mk({ brand: 'Kuro Studio', archetype: 'editorial_studio', hero: 'Architecture of Light', sub: 'Pavilions of shadow and timber.', heads: ['Pavilions', 'Material Ethos', 'Kyoto & Tokyo'] });
    assert.throws(() => generateGrammarReactFiles(kuro, { domain: 'kuro.studio' }), /legacy renderer/);
  }

  // ---- 2) generated TypeScript compiles (strict) -------------------------------------
  for (const [ci, [label, bp, domain]] of CASES.entries()) {
    const dir = path.join(TMP, `proj-${ci}`);
    writeGrammarReactProject(bp, dir, { domain });
    const errors = typecheckProject(dir);
    assert.equal(errors.length, 0, `[${label}] generated project does not type-check:\n` + errors.slice(0, 6).map((d) => `${path.basename(d.file?.fileName ?? '?')}:${d.start ? ts.getLineAndCharacterOfPosition(d.file!, d.start).line + 1 : '?'} ${ts.flattenDiagnosticMessageText(d.messageText, ' ')}`).join('\n'));
  }

  // ---- 3) DOM parity: server-rendered React == research HTML --------------------------
  const browser = await chromium.launch({ headless: true });
  try {
    for (const [ci, [label, bp, domain]] of CASES.entries()) {
      const html = compileBlueprintToHtml(bp, { domain });
      const dir = path.join(TMP, `parity-${ci}`);
      writeGrammarReactProject(bp, dir, { domain });
      const react = await ssrHtml(dir);
      const [a, b] = [await domSignature(browser, html), await domSignature(browser, react)];
      let firstDiff = -1;
      for (let i = 0; i < Math.max(a.length, b.length); i++) {
        if (JSON.stringify(a[i]) !== JSON.stringify(b[i])) {
          firstDiff = i;
          break;
        }
      }
      assert.equal(
        firstDiff,
        -1,
        `[${label}] DOM differs at node ${firstDiff} (html ${a.length} nodes, react ${b.length})\n   html : ${firstDiff >= 0 ? JSON.stringify(a[firstDiff]) : ''}\n   react: ${firstDiff >= 0 ? JSON.stringify(b[firstDiff]) : ''}\n   before: ${firstDiff > 0 ? JSON.stringify(a[firstDiff - 1]) : ''}`,
      );
      assert.ok(a.length > 40, `[${label}] suspiciously small DOM (${a.length} nodes)`);
      assert.ok(a.some((n) => n.el.startsWith('button.menu-toggle')), `[${label}] mobile menu button missing`);
      assert.ok(a.some((n) => n.el.startsWith('div.menu-panel#site-menu[hidden=')), `[${label}] mobile menu panel missing`);
    }
  } finally {
    await browser.close();
  }

  if (!process.env.OC_TEST_TMP) fs.rmSync(TMP, { recursive: true, force: true });
  console.log(`react-grammar.test.ts: ALL 3 GUARANTEES PASSED (${CASES.length} grammars/variants, DOM parity node-for-node)`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});

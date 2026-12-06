#!/usr/bin/env tsx
/**
 * Prove a renderer refactor did not change any rendered page.
 *
 * For every rendered page directory that still has its `blueprint.json` + `compile-meta.json`,
 * re-compile with the same options (grammar source, hero-variant mode, domain hint) and compare
 * the sha256 with the `index.html` on disk. Run this after touching `page-model.ts`,
 * `grammar-art.ts` or `design-grammars.ts`.
 *
 *   npx tsx scripts/verify-render-identity.ts \
 *     --root experiments/design-lora-03/rendered/ablation_v31_grammar \
 *     --root experiments/design-lora-03/rendered/grammar_v3 \
 *     --root experiments/design-lora-03/rendered/grammar_herovar_content
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { compileBlueprintToHtml, type CompileOptions, type DesignBlueprint } from '../src/compiler/blueprint-compiler.js';

const sha = (s: string | Buffer): string => crypto.createHash('sha256').update(s).digest('hex');

function main(): void {
  const roots: string[] = [];
  const argv = process.argv.slice(2);
  for (let i = 0; i < argv.length; i++) if (argv[i] === '--root' && argv[i + 1]) roots.push(path.resolve(argv[++i]!));
  if (roots.length === 0) {
    console.error('usage: verify-render-identity.ts --root <dir with rendered pages, or a dir of such dirs> [...]');
    process.exit(2);
  }
  let ok = 0;
  let bad = 0;
  const mismatches: string[] = [];
  const visit = (dir: string, domainHint?: string): void => {
    const bpPath = path.join(dir, 'blueprint.json');
    const htmlPath = path.join(dir, 'index.html');
    const metaPath = path.join(dir, 'compile-meta.json');
    if (!fs.existsSync(bpPath) || !fs.existsSync(htmlPath)) {
      for (const name of fs.readdirSync(dir)) if (fs.statSync(path.join(dir, name)).isDirectory()) visit(path.join(dir, name), name);
      return;
    }
    const bp = JSON.parse(fs.readFileSync(bpPath, 'utf-8')) as DesignBlueprint;
    // No compile-meta.json => the page was written by the legacy renderer (published baseline):
    // it must be re-compiled with `grammar: 'legacy'`, never with the grammar-aware default.
    const meta = fs.existsSync(metaPath) ? (JSON.parse(fs.readFileSync(metaPath, 'utf-8')) as Record<string, string>) : { legacy: '1' };
    const opts: CompileOptions = meta.legacy === '1' ? { grammar: 'legacy' } : {};
    if (meta.grammarSource === 'override' && meta.inferredGrammar !== meta.grammar && meta.grammar) opts.grammar = meta.grammar as CompileOptions['grammar'];
    if (meta.heroVariants === 'content') opts.heroVariants = 'content';
    const domain = domainHint ?? path.basename(dir);
    opts.domain = domain.includes('.') ? domain : undefined;
    const fresh = compileBlueprintToHtml(bp, opts);
    if (sha(fresh) === sha(fs.readFileSync(htmlPath))) ok++;
    else {
      bad++;
      mismatches.push(path.relative(process.cwd(), htmlPath));
    }
  };
  for (const r of roots) visit(r);
  console.log(JSON.stringify({ identical: ok, mismatch: bad }));
  if (mismatches.length) console.log(mismatches.slice(0, 12).join('\n'));
  process.exit(bad === 0 ? 0 : 1);
}

main();

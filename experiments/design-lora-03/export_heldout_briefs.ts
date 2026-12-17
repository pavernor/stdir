#!/usr/bin/env tsx
/**
 * Publish the 21 held-out *briefs* (never the reference blueprints) so the released evaluation
 * scripts run on a fresh clone.
 *
 * Why this exists: `experiments/design-lora-03/data_v31/heldout_test.jsonl` is gitignored because it
 * carries `reference_blueprint` objects derived from 21 third-party websites. That made
 * `eval_brief_fit_ranker.ts` and `eval_zero_shot_baseline.ts` fail with ENOENT on a fresh clone even
 * though Appendix A listed them as reproducible.
 *
 * A held-out brief is generated *by our own builder* from a page outline; it contains a brand title,
 * a category line, section headlines/subcopy and a boilerplate design goal — no hex, no font names,
 * no pixel values, no upstream prose beyond short UI headings. It is the input side of the protocol,
 * not third-party expression. The reference blueprints stay restricted, which is why the ranker falls
 * back to the committed reference-distance-free metrics when they are absent.
 *
 * Usage: npx tsx experiments/design-lora-03/export_heldout_briefs.ts
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const SRC = path.join(ROOT, 'experiments', 'design-lora-03', 'data_v31', 'heldout_test.jsonl');
const OUT = path.join(ROOT, 'experiments', 'design-lora-03', 'heldout_briefs_v31.jsonl');

if (!fs.existsSync(SRC)) {
  console.error(`export_heldout_briefs: missing ${path.relative(ROOT, SRC)} (restricted corpus)`);
  process.exit(1);
}

const rows = fs
  .readFileSync(SRC, 'utf-8')
  .split('\n')
  .map((l) => l.trim())
  .filter(Boolean)
  .map((l) => JSON.parse(l) as { domain: string; brief: string });

rows.sort((a, b) => a.domain.localeCompare(b.domain));

// The briefs must stay zero-leakage: assert it before publishing rather than trusting the builder.
const leak = rows.filter(
  (r) => /#[0-9a-f]{3,8}\b/i.test(r.brief) || /\b\d+(?:\.\d+)?px\b/i.test(r.brief) || /\b(Gloock|Syne|Crimson Pro|Young Serif|Noto Serif Display|Big Shoulders|Space Grotesk|Work Sans|Geist Mono|DM Mono|JetBrains Mono)\b/.test(r.brief),
);
if (leak.length) {
  console.error(`export_heldout_briefs: refusing to publish, ${leak.length} brief(s) leak style tokens: ${leak.map((r) => r.domain).join(', ')}`);
  process.exit(1);
}

const payload = rows.map((r) => ({ domain: r.domain, brief: r.brief }));
fs.writeFileSync(OUT, `${payload.map((r) => JSON.stringify(r)).join('\n')}\n`, 'utf-8');

const sha = crypto.createHash('sha256').update(fs.readFileSync(OUT)).digest('hex').slice(0, 16);
console.log(`export_heldout_briefs: ${payload.length} briefs -> ${path.relative(ROOT, OUT)}`);
console.log(`  sha256[0:16]=${sha}  zero-leakage assertions: no hex, no px, no allowlisted font names`);

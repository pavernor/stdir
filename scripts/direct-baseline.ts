#!/usr/bin/env node
/**
 * Direct-to-JSX baseline (Fase 4.6, review item 1).
 *
 * The strongest reviewer objection to the ST-DIR thesis is: "a frontier vision
 * model could just translate the screenshots straight to React". This script
 * implements that baseline fairly - same five scroll screenshots, no trace, no
 * Set-of-Marks, no ST-DIR - and lets the evaluator score the result with the
 * same KTF/KVF/docH/GBP/overflow instrument as the pipeline arms.
 *
 * NOTE: in this repository the 32 baseline pages were produced through the
 * OpenCode harness's vision subagents (tool-restricted to read the five images
 * + write one file), because the raw provider keys in `model.env` are expired.
 * This script therefore also supports `--print-prompt` to export the exact
 * protocol for any vision model; with a live provider key it runs the same
 * protocol end-to-end (generation + up to `--max-repairs` build fixes).
 * Protocol and audit: docs/DIRECT_BASELINE.md, runs/direct-baseline/cohort.json.
 *
 * Outputs:
 *   src/generated/{slug}{suffix}/GeneratedPage.tsx   - model code for the evaluator
 *   runs/direct-baseline/{provider}/{slug}.json      - prompt/response/build audit
 *   runs/direct-baseline/{provider}/{slug}.tsx       - raw final model code
 *
 * Usage:
 *   npx tsx scripts/direct-baseline.ts --print-prompt --sites numa
 *   npx tsx scripts/direct-baseline.ts --provider qwen --sites numa,apc,...
 *                                     [--model qwen-vl-max-latest] [--parallel 3]
 *                                     [--suffix -direct] [--max-repairs 1]
 */
import { spawn } from 'node:child_process';
import fs from 'fs-extra';
import path from 'node:path';
import { Command } from 'commander';
import {
  PROVIDERS,
  chatCompletion,
  imageDataUrl,
  loadEnvFile,
  resolveApiKey,
  type ChatMessage,
  type ProviderId,
} from '../src/agent/providers.js';

const REF_DIR = process.env.DIRECT_REF_DIR ?? 'runs/bench';
const OUT_DIR = process.env.DIRECT_OUT_DIR ?? 'runs/direct-baseline';

interface CliOptions {
  provider: ProviderId;
  model?: string;
  sites: string;
  parallel: number;
  suffix: string;
  maxRepairs: number;
  playground: string;
  skipBuild: boolean;
  printPrompt: boolean;
}

const SYSTEM_PROMPT = [
  'You are an expert frontend engineer who converts website screenshots into production-quality React + TypeScript code.',
  'You reproduce the visual design, layout, typography, color and content of the screenshots as faithfully as you can.',
].join('\n');

function buildUserPrompt(title: string, progresses: number[]): string {
  return [
    `The attached ${progresses.length} screenshots show the same website ("${title}") at scroll positions ${progresses.map((p) => p.toFixed(2)).join(', ')} (top to bottom).`,
    '',
    'Recreate the website as a SINGLE self-contained React component in TypeScript that reproduces the design as faithfully as possible.',
    '',
    'Hard requirements:',
    '- One default-exported component named GeneratedPage.',
    '- Styling with Tailwind CSS utility classes only (Tailwind v4 is available). No external CSS files, no styled-components.',
    '- Do NOT load external images or assets (no http(s) image URLs). Use CSS gradients, solid colors or inline SVG placeholders instead.',
    '- Reproduce the visible text content from the screenshots.',
    '- Include the page sections seen across the scroll positions, in order.',
    '- Output ONLY the TSX code, with no explanations and no markdown fences.',
  ].join('\n');
}

function extractCode(text: string): string {
  const fences = [...text.matchAll(/```(?:tsx|jsx|ts|typescript|javascript)?\s*\n([\s\S]*?)```/g)]
    .map((match) => match[1] ?? '')
    .filter((block) => block.trim().length > 0);
  const body = fences.sort((a, b) => b.length - a.length)[0] ?? text;
  const start = body.indexOf('import ');
  if (start > 0 && start < 400) return body.slice(start).trim();
  return body.trim();
}

async function buildCheck(playground: string, code: string): Promise<{ ok: boolean; stderr: string }> {
  await fs.ensureDir(path.join(playground, 'src'));
  await fs.writeFile(path.join(playground, 'src', 'GeneratedPage.tsx'), code);
  await fs.writeFile(path.join(playground, 'src', 'fonts.css'), '/* direct baseline: no captured fonts */\n');
  return new Promise((resolve) => {
    const child = spawn('npm', ['run', 'build'], { cwd: playground, stdio: ['ignore', 'ignore', 'pipe'] });
    let stderr = '';
    child.stderr.on('data', (chunk: Buffer) => {
      stderr += chunk.toString();
    });
    child.on('close', (exitCode) => resolve({ ok: (exitCode ?? 1) === 0, stderr: stderr.slice(-4000) }));
  });
}

async function ensureDirectPlayground(target: string): Promise<string> {
  if (!(await fs.pathExists(path.join(target, 'node_modules')))) {
    await fs.ensureDir(path.join(target, 'src'));
    for (const file of ['vite.config.ts', 'index.html', 'package.json']) {
      await fs.copyFile(path.join('playground', file), path.join(target, file));
    }
    for (const file of ['main.tsx', 'index.css']) {
      await fs.copyFile(path.join('playground', 'src', file), path.join(target, 'src', file));
    }
    await fs.symlink(path.resolve('playground/node_modules'), path.join(target, 'node_modules'), 'dir').catch(() => undefined);
  }
  return target;
}

async function callWithRetry(options: Parameters<typeof chatCompletion>[0]): Promise<string> {
  let lastError: unknown;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      return await chatCompletion(options);
    } catch (error) {
      lastError = error;
      await new Promise((resolve) => setTimeout(resolve, 2500 * (attempt + 1)));
    }
  }
  throw lastError instanceof Error ? lastError : new Error(String(lastError));
}

async function runSite(slug: string, options: CliOptions, apiKey: string): Promise<void> {
  const siteDir = path.join(REF_DIR, slug);
  const trace = (await fs.readJson(path.join(siteDir, 'trace.json'))) as {
    metadata: { title: string; url: string };
    screenshots: Array<{ progress: number; path: string }>;
  };
  const shots = [...(trace.screenshots ?? [])].sort((a, b) => a.progress - b.progress);
  if (shots.length === 0) throw new Error(`no screenshots for ${slug}`);

  const images: ChatMessage['content'] = [{ type: 'text', text: buildUserPrompt(trace.metadata.title || trace.metadata.url, shots.map((s) => s.progress)) }];
  for (const shot of shots) {
    const absolute = path.join(siteDir, shot.path);
    if (!(await fs.pathExists(absolute))) throw new Error(`missing screenshot ${absolute}`);
    images.push({ type: 'image_url', image_url: { url: imageDataUrl(absolute) } });
  }

  const preset = PROVIDERS[options.provider];
  const model = options.model ?? preset.visionModel;
  const messages: ChatMessage[] = [
    { role: 'system', content: SYSTEM_PROMPT },
    { role: 'user', content: images },
  ];

  const started = Date.now();
  let code = extractCode(
    await callWithRetry({ provider: options.provider, model, apiKey, jsonMode: false, maxTokens: 16000, messages }),
  );
  const attempts: Array<{ attempt: number; kind: 'generate' | 'repair'; buildOk: boolean; errorTail?: string }> = [];

  const playground = options.skipBuild ? '' : await ensureDirectPlayground(options.playground);
  let build = options.skipBuild ? { ok: true, stderr: '' } : await buildCheck(playground, code);
  attempts.push({ attempt: 0, kind: 'generate', buildOk: build.ok, ...(build.ok ? {} : { errorTail: build.stderr.slice(-800) }) });

  for (let repair = 1; repair <= options.maxRepairs && !build.ok; repair += 1) {
    const repairMessages: ChatMessage[] = [
      ...messages,
      { role: 'assistant', content: code },
      {
        role: 'user',
        content: [
          'Your component failed to build with this error:',
          '```',
          build.stderr.slice(-2500),
          '```',
          'Fix the code so it builds. Reply with ONLY the corrected TSX code, no fences, no explanations.',
        ].join('\n'),
      },
    ];
    code = extractCode(
      await callWithRetry({ provider: options.provider, model, apiKey, jsonMode: false, maxTokens: 16000, messages: repairMessages }),
    );
    build = await buildCheck(playground, code);
    attempts.push({ attempt: repair, kind: 'repair', buildOk: build.ok, ...(build.ok ? {} : { errorTail: build.stderr.slice(-800) }) });
  }

  const generatedDir = path.join('src/generated', `${slug}${options.suffix}`);
  await fs.ensureDir(generatedDir);
  await fs.writeFile(path.join(generatedDir, 'GeneratedPage.tsx'), code);
  const auditDir = path.join(OUT_DIR, options.provider);
  await fs.ensureDir(auditDir);
  await fs.writeFile(path.join(auditDir, `${slug}.tsx`), code);
  await fs.writeJson(
    path.join(auditDir, `${slug}.json`),
    {
      slug,
      url: trace.metadata.url,
      title: trace.metadata.title,
      provider: options.provider,
      model,
      screenshots: shots.map((s) => s.progress),
      durationMs: Date.now() - started,
      codeBytes: Buffer.byteLength(code, 'utf8'),
      buildOk: build.ok,
      attempts,
    },
    { spaces: 2 },
  );
  console.log(`[direct] ${slug} (${options.provider}/${model}) build=${build.ok ? 'OK' : 'FAIL'} ${attempts.length} attempt(s) ${Math.round((Date.now() - started) / 1000)}s`);
}

const program = new Command()
  .name('direct-baseline')
  .description('Direct screenshot-to-JSX baseline for the ST-DIR evaluation')
  .option('--provider <id>', 'qwen | zai', 'qwen')
  .option('--model <name>', 'override the preset vision model')
  .option('--sites <csv>', 'comma separated slugs', 'numa,apc,anveril')
  .option('--parallel <n>', 'concurrent generations', (value) => Number.parseInt(value, 10), 3)
  .option('--suffix <suffix>', 'generated dir suffix', '-direct')
  .option('--max-repairs <n>', 'build-error repair rounds', (value) => Number.parseInt(value, 10), 1)
  .option('--playground <dir>', 'scratch vite playground for build checks', 'playground-direct')
  .option('--skip-build', 'generate code without a local build check', false)
  .option('--print-prompt', 'export the exact protocol prompt (screenshots + instructions) and exit', false);

program.parse(process.argv);
const options = program.opts<CliOptions & { provider: string }>();
const provider = (['qwen', 'zai', 'openai'] as const).includes(options.provider as ProviderId)
  ? (options.provider as ProviderId)
  : 'qwen';

async function main(): Promise<void> {
  const env = loadEnvFile('model.env');
  const sites = options.sites.split(',').map((slug) => slug.trim()).filter(Boolean);

  if (options.printPrompt) {
    for (const slug of sites) {
      const siteDir = path.join(REF_DIR, slug);
      const trace = (await fs.readJson(path.join(siteDir, 'trace.json'))) as {
        metadata: { title: string; url: string };
        screenshots: Array<{ progress: number; path: string }>;
      };
      const shots = [...(trace.screenshots ?? [])].sort((a, b) => a.progress - b.progress);
      const output = path.join('src/generated', `${slug}${options.suffix}`, 'GeneratedPage.tsx');
      console.log(`\n===== ${slug} =====`);
      console.log(`SYSTEM:\n${SYSTEM_PROMPT}\n`);
      console.log(`USER:\n${buildUserPrompt(trace.metadata.title || trace.metadata.url, shots.map((s) => s.progress))}\n`);
      console.log('IMAGES (read in order, attach in order):');
      for (const shot of shots) console.log(`  ${path.resolve(siteDir, shot.path)}`);
      console.log(`WRITE TO: ${path.resolve(output)}`);
    }
    return;
  }

  const apiKey = resolveApiKey(provider, env);
  if (!apiKey) throw new Error(`no API key for provider ${provider}`);
  console.log(`[direct] provider=${provider} model=${options.model ?? PROVIDERS[provider].visionModel} sites=${sites.length}`);

  let cursor = 0;
  const failures: string[] = [];
  const workers = Array.from({ length: Math.max(1, options.parallel) }, async () => {
    while (cursor < sites.length) {
      const slug = sites[cursor];
      cursor += 1;
      if (!slug) break;
      try {
        await runSite(slug, { ...options, provider }, apiKey);
      } catch (error) {
        failures.push(slug);
        console.log(`[direct] ${slug} ERROR: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
  });
  await Promise.all(workers);
  console.log(`[direct] done: ${sites.length - failures.length}/${sites.length} sites, failures=[${failures.join(', ')}]`);
}

void main().catch((error) => {
  console.error(`[direct] fatal: ${error instanceof Error ? error.stack ?? error.message : String(error)}`);
  process.exitCode = 1;
});
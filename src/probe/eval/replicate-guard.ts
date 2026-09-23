#!/usr/bin/env node
import path from 'node:path';
import fs from 'fs-extra';
import { Command } from 'commander';
import { closeAllBrowsers, createConfig, runProbe, slugifyUrl } from '../extractor.js';
import { compareRuns, DEFAULT_THRESHOLD, type ReplicateMetrics } from '../replicate.js';
import type { ProbeRunResult } from '../types.js';

interface CliOptions {
  url?: string;
  benchmark?: string;
  limit: number;
  out?: string;
  threshold: number;
  replicates: number;
  viewport: string;
  channel?: string;
  headful: boolean;
}

interface ReplicateReport extends ReplicateMetrics {
  url: string;
  slug: string;
  replicates: number;
  threshold: number;
  pass: boolean;
}

function parseViewport(raw: string): { width: number; height: number } {
  const match = /^(\d+)x(\d+)$/i.exec(raw.trim());
  if (!match) throw new Error(`Invalid viewport "${raw}", expected WxH (e.g. 1440x900)`);
  return { width: Number.parseInt(match[1] ?? '', 10), height: Number.parseInt(match[2] ?? '', 10) };
}

async function evaluateTarget(
  url: string,
  options: CliOptions,
  baseOut: string,
): Promise<ReplicateReport> {
  const slug = slugifyUrl(url);
  const replicates = Math.max(2, options.replicates);
  const runs: ProbeRunResult[] = [];

  for (let index = 0; index < replicates; index += 1) {
    const outDir = path.join(baseOut, slug, `rep${index + 1}`);
    runs.push(
      await runProbe(
        createConfig({
          url,
          outDir,
          viewport: parseViewport(options.viewport),
          captureScreenshots: false,
          denseScan: true,
          headless: !options.headful,
          channel: options.channel && options.channel.length > 0 ? options.channel : null,
        }),
      ),
    );
  }

  const baseline = runs[0];
  if (!baseline) throw new Error('Missing baseline replicate');
  let worst: ReplicateMetrics = {
    deltaRep: 0, identity: 0, rect: 0, kinetics: 0,
    matchedPairs: 0, elementsA: 0, elementsB: 0, driftElements: [],
  };

  for (let index = 1; index < runs.length; index += 1) {
    const replicate = runs[index];
    if (!replicate) continue;
    const metrics = compareRuns(baseline, replicate);
    if (metrics.deltaRep >= worst.deltaRep) worst = metrics;
  }

  const report: ReplicateReport = {
    url,
    slug,
    replicates,
    threshold: options.threshold,
    pass: worst.deltaRep <= options.threshold,
    ...worst,
  };
  await fs.ensureDir(path.join(baseOut, slug));
  await fs.writeJson(path.join(baseOut, slug, 'replicate.json'), report, { spaces: 2 });
  return report;
}

async function main(): Promise<void> {
  const program = new Command()
    .name('replicate-guard')
    .description('Dual-run reproducibility gate: Delta_rep <= threshold (identity+rect+kinetics)')
    .option('--url <url>', 'single target URL')
    .option('--benchmark <path>', 'JSON benchmark file containing live_url entries')
    .option('--limit <n>', 'maximum targets taken from the benchmark', (value) => Number.parseInt(value, 10), 3)
    .option('--out <dir>', 'output base directory', 'runs/replicate')
    .option('--replicates <n>', 'number of independent passes', (value) => Number.parseInt(value, 10), 2)
    .option('--threshold <value>', 'Delta_rep acceptance threshold', (value) => Number.parseFloat(value), DEFAULT_THRESHOLD)
    .option('--viewport <WxH>', 'viewport size', '1440x900')
    .option('--channel <name>', 'browser channel (e.g. chrome)')
    .option('--headful', 'run with a visible browser window', false);

  program.parse(process.argv);
  const options = program.opts<CliOptions>();

  if (!options.url && !options.benchmark) {
    program.help({ error: true });
    return;
  }

  const baseOut = options.out ?? 'runs/replicate';
  const targets: string[] = [];

  if (options.url) {
    targets.push(options.url);
  } else if (options.benchmark) {
    const raw = await fs.readJson(options.benchmark);
    if (!Array.isArray(raw)) throw new Error(`Benchmark ${options.benchmark} must be a JSON array`);
    const limit = Number.isFinite(options.limit) && options.limit > 0 ? options.limit : 3;
    for (const entry of raw as Array<{ live_url?: string }>) {
      if (typeof entry?.live_url === 'string' && /^https?:\/\//i.test(entry.live_url)) {
        targets.push(entry.live_url);
      }
      if (targets.length >= limit) break;
    }
  }

  const reports: ReplicateReport[] = [];
  for (let index = 0; index < targets.length; index += 1) {
    const url = targets[index];
    if (!url) continue;
    console.log(`[replicate] (${index + 1}/${targets.length}) ${url}`);
    try {
      const report = await evaluateTarget(url, options, baseOut);
      reports.push(report);
      console.log(
        `[replicate]   Δrep=${report.deltaRep.toFixed(5)} ` +
          `(id=${report.identity.toFixed(5)} rect=${report.rect.toFixed(5)} kin=${report.kinetics.toFixed(5)}) ` +
          `${report.pass ? 'PASS' : 'FAIL'} threshold=${report.threshold} ` +
          `matched=${report.matchedPairs}/${report.elementsA}`,
      );
      if (report.driftElements.length > 0) {
        const preview = report.driftElements
          .slice(0, 5)
          .map((element) => `${element.idA}"${element.text}" Δy=${element.deltaY}px`)
          .join('; ');
        console.log(`[replicate]   temporal drift (${report.driftElements.length}): ${preview}`);
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      console.log(`[replicate]   error: ${message}`);
    }
  }

  await fs.ensureDir(baseOut);
  await fs.writeJson(
    path.join(baseOut, 'summary.json'),
    { generatedAt: new Date().toISOString(), threshold: options.threshold, reports },
    { spaces: 2 },
  );

  const failed = reports.filter((report) => !report.pass).length;
  process.exitCode = failed === 0 && reports.length > 0 ? 0 : 1;
}

process.once('SIGINT', () => {
  void closeAllBrowsers().finally(() => process.exit(130));
});
process.once('SIGTERM', () => {
  void closeAllBrowsers().finally(() => process.exit(143));
});

void main().catch((error) => {
  console.error(`[replicate] fatal: ${error instanceof Error ? error.stack ?? error.message : String(error)}`);
  process.exitCode = 1;
});

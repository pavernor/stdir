import path from 'node:path';
import fs from 'fs-extra';
import type { STDIRNode } from '../dsl/types.js';

export interface MediaBundleAudit {
  referenced: number;
  copied: number;
  missing: string[];
  channels: {
    src: number;
    poster: number;
    canvasFrames: number;
    svgInline: number;
    backgroundImage: number;
  };
}

const LOCAL_MEDIA_PREFIX = '/assets/media/';

/**
 * Extract every `/assets/media/...` path referenced anywhere in an ST-DIR tree
 * across all 5 media channels:
 *   1. visual.src
 *   2. visual.poster
 *   3. visual.canvasFrames[*].src
 *   4. visual.svgInline (`href="/assets/media/..."` / `xlink:href="..."`)
 *   5. visual.backgroundImage (`url('/assets/media/...')`)
 */
export function collectLocalizedMediaRefs(root: STDIRNode): {
  urls: Set<string>;
  channels: MediaBundleAudit['channels'];
} {
  const urls = new Set<string>();
  const channels: MediaBundleAudit['channels'] = {
    src: 0,
    poster: 0,
    canvasFrames: 0,
    svgInline: 0,
    backgroundImage: 0,
  };

  const add = (raw: string | undefined, channel: keyof MediaBundleAudit['channels']): void => {
    if (typeof raw !== 'string') return;
    const clean = raw.trim().split(/\s+/)[0] ?? '';
    if (!clean.startsWith(LOCAL_MEDIA_PREFIX)) return;
    if (!urls.has(clean)) channels[channel] += 1;
    urls.add(clean);
  };

  const walk = (node: STDIRNode): void => {
    const v = node.visual;
    if (v) {
      add(v.src, 'src');
      add(v.poster, 'poster');
      for (const frame of v.canvasFrames ?? []) {
        add(frame.src, 'canvasFrames');
      }
      if (typeof v.svgInline === 'string') {
        for (const match of v.svgInline.matchAll(/(?:xlink:)?href=["'](\/assets\/media\/[^"']+)["']/gi)) {
          add(match[1], 'svgInline');
        }
      }
      if (typeof v.backgroundImage === 'string') {
        for (const match of v.backgroundImage.matchAll(/url\((["']?)(\/assets\/media\/[^"')]+)\1\)/gi)) {
          add(match[2], 'backgroundImage');
        }
      }
    }
    for (const child of node.children ?? []) walk(child);
  };

  walk(root);
  return { urls, channels };
}

/**
 * Copy all localized `/assets/media/...` files referenced in `root` from
 * `sourceRoot` (e.g. probe slugDir) into one or more destination roots (e.g.
 * component `outDir` and Vite `publicDir`). Missing assets are reported
 * explicitly instead of silently dropped.
 */
export async function bundleLocalizedMedia(options: {
  root: STDIRNode;
  sourceRoot: string;
  targetRoots: string[];
}): Promise<MediaBundleAudit> {
  const { urls, channels } = collectLocalizedMediaRefs(options.root);
  const missing: string[] = [];
  let copied = 0;
  const targets = [...new Set(options.targetRoots.map((t) => path.resolve(t)))];

  for (const url of urls) {
    const relative = url.replace(/^\/+/, '');
    const src = path.join(path.resolve(options.sourceRoot), relative);
    if (!(await fs.pathExists(src))) {
      missing.push(url);
      continue;
    }
    for (const targetRoot of targets) {
      const dst = path.join(targetRoot, relative);
      await fs.ensureDir(path.dirname(dst));
      await fs.copyFile(src, dst);
    }
    copied += 1;
  }

  return {
    referenced: urls.size,
    copied,
    missing,
    channels,
  };
}

import path from 'node:path';
import fs from 'fs-extra';

export type BuildCacheSource = 'playground' | 'playground-demo';

export interface BuildCacheResolution {
  nodeModulesDir: string;
  viteBin: string;
  source: BuildCacheSource;
}

export function viteBinPath(nodeModulesDir: string): string {
  const binName = process.platform === 'win32' ? 'vite.cmd' : 'vite';
  return path.join(nodeModulesDir, '.bin', binName);
}

/**
 * Resolves a preinstalled Vite/React/Tailwind `node_modules` build cache.
 * Prefers the tracked `playground/node_modules` directory (installed in
 * Quickstart step 1) and falls back to the legacy local `playground-demo/node_modules`.
 */
export async function resolveBuildCacheNodeModules(
  engineRoot: string = process.cwd(),
): Promise<BuildCacheResolution | null> {
  const candidates: Array<{ source: BuildCacheSource; dir: string }> = [
    { source: 'playground', dir: path.resolve(engineRoot, 'playground', 'node_modules') },
    { source: 'playground-demo', dir: path.resolve(engineRoot, 'playground-demo', 'node_modules') },
  ];

  for (const candidate of candidates) {
    const viteBin = viteBinPath(candidate.dir);
    if (await fs.pathExists(viteBin)) {
      return {
        nodeModulesDir: candidate.dir,
        viteBin,
        source: candidate.source,
      };
    }
  }
  return null;
}

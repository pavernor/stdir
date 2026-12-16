#!/usr/bin/env node
/**
 * Static server for the Figma plugin bundle.
 *
 * The plugin manifest only allows `http://localhost:<port>`, so this serves the
 * bundle directory the manifest was generated for. Serve the directory that has
 * `ir.json` next to `plugin/`:
 *
 *   npx tsx src/figma/serve.ts --dir figma-out --port 4177
 */
import http from 'node:http';
import path from 'node:path';
import fs from 'node:fs/promises';
import { createReadStream } from 'node:fs';
import { Command } from 'commander';

const MIME: Record<string, string> = {
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.svg': 'image/svg+xml',
  '.webp': 'image/webp',
  '.avif': 'image/avif',
  '.otf': 'font/otf',
  '.ttf': 'font/ttf',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.js': 'text/javascript; charset=utf-8',
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
};

const program = new Command()
  .name('stdir-figma-serve')
  .description('Serve a Figma plugin bundle to the development plugin (localhost only)')
  .option('--dir <dir>', 'bundle directory that contains ir.json and plugin/', '.')
  .option('--port <port>', 'port the plugin manifest was generated with', '4177')
  .option('--bind <host>', 'bind address (plugin fetches localhost, so bind both stacks)', '::')
  .parse(process.argv);

const options = program.opts<{ dir: string; port: string; bind: string }>();
const root = path.resolve(options.dir);
const port = Number(options.port);

const server = http.createServer((req, res) => {
  let rawPath: string;
  try {
    rawPath = decodeURIComponent((req.url ?? '/').split('?')[0] ?? '/');
  } catch {
    res.writeHead(400).end('bad request');
    return;
  }
  const filePath = path.resolve(root, `.${path.posix.normalize(rawPath)}`);
  // `startsWith(root)` alone lets `/root-evil` pass for root `/root`; require a
  // separator so traversal cannot escape the bundle.
  if (filePath !== root && !filePath.startsWith(root + path.sep)) {
    res.writeHead(403).end('forbidden');
    return;
  }
  void (async () => {
    const stat = await fs.stat(filePath).catch(() => null);
    if (!stat?.isFile()) {
      res.writeHead(404, { 'content-type': 'text/plain' }).end(`not found: ${rawPath}`);
      return;
    }
    res.writeHead(200, {
      'content-type': MIME[path.extname(filePath).toLowerCase()] ?? 'application/octet-stream',
      'content-length': stat.size,
      'access-control-allow-origin': '*',
      'cache-control': 'no-store',
    });
    createReadStream(filePath).pipe(res);
  })();
});

server.listen(port, options.bind, () => {
  process.stdout.write(
    `serving ${root}\n  ir.json   http://${options.bind}:${port}/ir.json\n  assets    http://${options.bind}:${port}/plugin/assets/\n`,
  );
});

import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { serveStatic } from '@hono/node-server/serve-static';
import type { Env, Hono } from 'hono';

/**
 * Serves the built single-page app. Fingerprinted assets are cached for a year; every other
 * non-API route returns index.html (never cached) so client-side routing works on refresh.
 */
export function mountStatic<E extends Env>(app: Hono<E>, dir: string): boolean {
  const root = resolve(dir);
  const indexPath = join(root, 'index.html');
  if (!existsSync(indexPath)) return false;
  const index = readFileSync(indexPath, 'utf8');

  app.use(
    '/assets/*',
    serveStatic({
      root,
      onFound: (_path, c) => {
        c.header('cache-control', 'public, max-age=31536000, immutable');
      },
    }),
  );
  // A missing fingerprinted file must 404, not fall through to index.html (a stale page would
  // otherwise try to execute HTML as JavaScript).
  app.get('/assets/*', (c) => c.text('Not found', 404));
  app.get('*', (c) => {
    c.header('cache-control', 'no-cache');
    return c.html(index);
  });
  return true;
}

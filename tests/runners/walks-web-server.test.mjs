//
// How long the browser walks' web server keeps an idle connection open
// (`walkWebServerEnv` in scripts/lib/stack.mjs, read by apps/web/vite.config.ts):
// "Item form: opened just after Claude rewrote the description…" (issue 2341).
// Asks a real Vite, as configured, because only that proves the limit reaches
// the server.
//
// At the root, as `tests/lint` is: it needs Vite installed, and
// `scripts/lib`'s CI step runs before anything is installed.
//

import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { WALK_KEEP_ALIVE_MS, walkWebServerEnv } from '../../scripts/lib/stack.mjs';

const webDir = fileURLToPath(new URL('../../apps/web/', import.meta.url));

async function idleLimitOf(env) {
  const saved = process.env.COCKPIT_KEEP_ALIVE_MS;
  if (env.COCKPIT_KEEP_ALIVE_MS === undefined) delete process.env.COCKPIT_KEEP_ALIVE_MS;
  else process.env.COCKPIT_KEEP_ALIVE_MS = env.COCKPIT_KEEP_ALIVE_MS;
  const vite = await import(pathToFileURL(createRequire(join(webDir, 'package.json')).resolve('vite')).href);
  const server = await vite.createServer({ root: webDir, logLevel: 'silent', server: { port: 0, strictPort: false } });
  try {
    await server.listen();
    return server.httpServer.keepAliveTimeout;
  } finally {
    await server.close();
    if (saved === undefined) delete process.env.COCKPIT_KEEP_ALIVE_MS;
    else process.env.COCKPIT_KEEP_ALIVE_MS = saved;
  }
}

describe("the walks' web server", () => {
  it('keeps an idle connection open for longer than a run', async () => {
    const limit = await idleLimitOf(walkWebServerEnv(8887));
    assert.ok(limit >= 60 * 60 * 1000, `idle limit is ${limit} ms; a walk idle for longer than that loses its connection`);
    assert.equal(limit, WALK_KEEP_ALIVE_MS);
  });

  it('leaves the limit alone for pnpm dev', async () => {
    assert.equal(await idleLimitOf({}), 5000);
  });
});

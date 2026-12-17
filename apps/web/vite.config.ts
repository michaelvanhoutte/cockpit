import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import basicSsl from '@vitejs/plugin-basic-ssl';
import tailwindcss from '@tailwindcss/vite';
import { VitePWA } from 'vite-plugin-pwa';
import { manifest } from './manifest';

// Dev serves web and API on one origin (vite proxies to wrangler), mirroring
// production where both live on the same Cloudflare zone. No CORS.
//
// The origin is overridable, and both callers rely on it. The browser tests run
// a second, isolated copy of the stack on other ports against a throwaway
// database (scripts/e2e-stack.mjs), and `pnpm dev` in a git worktree runs on a
// pair of ports derived from that worktree's path (scripts/lib/ports.mjs) - so
// in neither case is the default right, and each passes the address of the
// Wrangler it just started. The default is the primary checkout's, which is
// what `pnpm dev:web` alone gets.
const apiProxy = {
  target: process.env.COCKPIT_API_ORIGIN ?? 'http://127.0.0.1:8787',
  changeOrigin: true,
  // A Wrangler that is not there is a bad gateway, as it is in front of a
  // deployment, rather than the 500 the proxy answers with: opening treats a
  // gateway standing in for the server as the server not answering
  // (src/api/loadFailure.ts, `notAnswering`).
  configure: (proxy: { on: (event: string, listener: (error: unknown, request: unknown, response: { writeHead?: (status: number) => void; end?: () => void }) => void) => void }) => {
    proxy.on('error', (_error, _request, response) => {
      response.writeHead?.(502);
      response.end?.();
    });
  },
};

export default defineConfig({
  // esbuild's default minifier is faster but noticeably less aggressive; at
  // the entry's own 200KB budget (architecture, "Performance budgets") that
  // gap was already the difference between passing and failing the gate
  // (found in review, "Give the item's form more room, and put clutter out
  // of the way", issue 480) - terser trades a few seconds of build time for
  // several KB back.
  build: { minify: 'terser' },
  plugins: [
    // `pnpm dev --phone` (scripts/dev.mjs): a self-signed certificate, since a
    // phone reaches this computer by its address, where the browser grants the
    // microphone and clipboard only over https and the API's OAuth issuer
    // refuses plain http anywhere but localhost.
    ...(process.env.COCKPIT_DEV_HTTPS === '1' ? [basicSsl()] : []),
    // The browser walks' server only (scripts/e2e-stack.mjs sets the variable):
    // Node closes a connection idle for 6 seconds, and a walk that sends a
    // command then fails with "socket hang up". `pnpm dev` leaves it unset.
    {
      name: 'keep-alive-for-walks',
      configureServer(server) {
        const ms = Number(process.env.COCKPIT_KEEP_ALIVE_MS);
        const http = server.httpServer;
        if (!http || !Number.isFinite(ms) || ms <= 0 || !('keepAliveTimeout' in http)) return;
        http.keepAliveTimeout = ms;
        // Node wants this above the keep-alive limit.
        http.headersTimeout = ms + 1000;
      },
    },
    // Writes src/appearanceBoot.js and src/visitCount.js into the document's head, each inline, so a dark device
    // paints dark from the first frame and production counts its visits, and the bundle stays as it was. A
    // placeholder missing from the page fails the build rather than leaving the lines out.
    {
      name: 'inline-boot-scripts',
      transformIndexHtml: (html) => {
        let out = html;
        for (const [placeholder, file] of [
          ['<!--appearance-boot-->', './src/appearanceBoot.js'],
          ['<!--visit-count-->', './src/visitCount.js'],
        ] as const) {
          if (!out.includes(placeholder)) throw new Error(`inline-boot-scripts: index.html has no ${placeholder}, so ${file} would be left out.`);
          out = out.replace(
            placeholder,
            () => `<script>${readFileSync(fileURLToPath(new URL(file, import.meta.url)), 'utf8')
              .replace(/\/\*[\s\S]*?\*\//, '')
              .trim()}</script>`,
          );
        }
        return out;
      },
    },
    // Zod's classic schemas attach `toJSONSchema` and `~standard.jsonSchema` to every schema they build, which pulls
    // its whole JSON Schema generator (about 3KB compressed) into the entry; nothing in the app turns a schema into
    // JSON Schema, so the build leaves both off. Fails the build if a Zod upgrade moves the lines, rather than
    // quietly putting the generator back.
    {
      name: 'zod-without-json-schema',
      enforce: 'pre',
      apply: 'build',
      transform(code, id) {
        if (!/[\\/]zod[\\/]v4[\\/]classic[\\/]schemas\.js$/.test(id)) return null;
        const without = code
          .replace(/^\s*Object\.assign\(inst\["~standard"\], \{\s*jsonSchema: \{[\s\S]*?\},\s*\}\);\r?\n/m, '')
          .replace(/^\s*inst\.toJSONSchema = .*\r?\n/m, '');
        if (without === code || /createStandardJSONSchemaMethod\(|createToJSONSchemaMethod\(/.test(without)) {
          throw new Error('zod-without-json-schema: zod/v4/classic/schemas.js no longer has the lines this removes; update the plugin in vite.config.ts.');
        }
        return { code: without, map: null };
      },
    },
    react(),
    tailwindcss(),
    VitePWA({
      // `prompt`, not `autoUpdate`: a new worker installs and waits, and only
      // the page's click messages it to activate (src/updating.ts). Under
      // `autoUpdate` it skips waiting and claims every open page, deleting the
      // precache a live page still asks for. Registration stays the plugin's
      // own `registerSW.js`; the page asks the registration for what waits.
      registerType: 'prompt',
      // `crossorigin="use-credentials"` on <link rel="manifest">, which is
      // **inert today and kept as a trap marker**. Static assets are served
      // before the Worker (`run_worker_first` in apps/api/wrangler.jsonc), so
      // nothing gates the manifest and a same-origin request needs no CORS
      // headers either way.
      //
      // What it records: the manifest is the one request a browser makes with
      // credentials omitted, so anything put in front of this app that answers
      // an unauthenticated request with a redirect elsewhere gets rejected by
      // the browser as a cross-origin redirect with no
      // `Access-Control-Allow-Origin` — surfacing as a CORS error, which is
      // what made it cost a day to diagnose behind the perimeter that used to
      // sit here. Removing this line would put that back.
      useCredentials: true,
      // The service worker serves the cached app shell so cold open makes
      // no blocking network request beyond the bounded new-version check
      // (architecture, "The read model", "Performance budgets"); API
      // calls are never intercepted — the persisted snapshot lives in IndexedDB.
      workbox: {
        // The start page is stored under `/`, its address on Cloudflare, rather
        // than `/index.html`, which Cloudflare redirects to `/`. A navigation the
        // stored copy cannot answer then falls back to fetching `/`, which
        // answers with the page; fetching `/index.html` answers with the
        // redirect, and a browser refuses a redirect as the answer to a
        // navigation, so the page would fail on every plain reload until a hard
        // one.
        navigateFallback: '/',
        // Fails the build if the entry is not found: a worker whose fallback is
        // not precached throws on start, so no new version could ever install.
        manifestTransforms: [
          (entries) => {
            if (!entries.some((entry) => entry.url === 'index.html')) {
              throw new Error('No index.html in the precache manifest to store under `/`');
            }
            return {
              manifest: entries.map((entry) => (entry.url === 'index.html' ? { ...entry, url: '/' } : entry)),
              warnings: [],
            };
          },
        ],
        // Prefixes the shell must never answer for. All but the last three are
        // this service's own: they are requests for data, or the consent page
        // an app opens, and a cached page is not an answer to either.
        //
        // `/cdn-cgi/` is **Cloudflare's, not ours**: the edge answers it before
        // assets or the Worker see it, so a cached page is never the right
        // answer for one. Leaving it out once broke signing in outright — the
        // shell answered Cloudflare's own callback navigation from cache, the
        // request never left the browser, and the app rendered its own "Not
        // Found" over a URL that was never ours to serve.
        //
        // This list itself is deliberately untested, which the testing skill
        // requires saying out loud rather than leaving as a gap. F3 runs Vite's
        // dev server, where this plugin registers no service worker at all, and
        // the one spec that holds a real worker against the production build
        // (tests/e2e/updating.test.ts) walks the update lifecycle, not which
        // navigations the shell answers.
        //
        // Note this list is **not** the same as `run_worker_first` in
        // apps/api/wrangler.jsonc, though every entry but the last three matches
        // it. `/cdn-cgi/` must bypass the service worker and must *not* reach
        // the Worker: it belongs to Cloudflare's edge, which handles it before
        // either. `/privacy` is a static asset, and must not reach the Worker
        // either, since a page Google links to cannot sit behind sign-in. The
        // two lists agree about this application's own API prefixes and about
        // nothing else.
        navigateFallbackDenylist: [
          /^\/v1\//,
          /^\/health/,
          /^\/ingress\//,
          // Workbox tests the path with its query, so `/mcp?x` has to match too.
          /^\/mcp([/?]|$)/,
          // What a connected app reads Panels from (issue 1445), likewise.
          /^\/apps([/?]|$)/,
          /^\/oauth\//,
          /^\/\.well-known\/oauth-/,
          /^\/cdn-cgi\//,
          // A static page, not the shell's: answered from the network so a
          // changed policy is read at once rather than after the next update.
          /^\/privacy(\.html)?([?#]|$)/,
          // Download icon's file (issue 2272): not precached, so a download
          // handled as a navigation would otherwise be answered with the page.
          /^\/cockpit-icon\.png([?#]|$)/,
          // The share address, which the Worker answers with a redirect; the
          // service worker's own handling is of the POST. Anchored so the
          // script beside it is not caught.
          /^\/share-target([?#]|$)/,
        ],
        // Kept out of the precache: the privacy page for the same reason, and the
        // assistant's chat because it is of no use offline, so nobody who does
        // not open it downloads it (`pnpm bundle:budget` checks that it stays out).
        globIgnores: ['**/privacy.html', '**/AssistantHere-*.js'],
        runtimeCaching: [],
        // The share target's handler (public/share-target-sw.js), run by the
        // generated worker so the update lifecycle above stays the plugin's own.
        importScripts: ['share-target-sw.js'],
      },
      manifest,
    }),
  ],
  server: {
    proxy: {
      '/v1': apiProxy,
      '/health': apiProxy,
      '/ingress': apiProxy,
      // What an MCP client reaches ("Connect Claude to Cockpit, and capture an
      // item from it", issue 599): the endpoint, the consent page and token
      // exchange, and the two discovery documents.
      '/mcp': apiProxy,
      // What a connected app reads Panels from (issue 1445). Anchored: a bare
      // prefix would also catch a file like apps.json.
      '^/apps([/?]|$)': apiProxy,
      '/oauth': apiProxy,
      // What the installed app's share sheet posts to when the service worker
      // did not take it (apps/api/src/worker.ts); dev registers no worker.
      // Anchored: a bare prefix would also catch share-target-sw.js.
      '^/share-target([?]|$)': apiProxy,
      '/.well-known/oauth-': apiProxy,
    },
  },
});

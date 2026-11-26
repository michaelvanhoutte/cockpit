// Snapshots the running app's Halcyon Health screen (pnpm dev, guest sign-in) into
// src/snapshot/: the page's CSS and the HTML of its top bar, tab strip and Inbox, so
// the clip draws Cockpit with Cockpit's own markup and styles.
// Run with this worktree's pnpm dev running: node poc/explainer-video/capture.mjs
import { createRequire } from 'node:module';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isLinkedWorktree, portsFor } from '../../scripts/lib/ports.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const require = createRequire(join(here, '..', '..', 'package.json'));
const { chromium } = require('@playwright/test');

// This worktree's own dev server.
const root = join(here, '..', '..');
const { devWeb } = portsFor(root, { linked: isLinkedWorktree(root), env: process.env });
const origin = `http://localhost:${devWeb}`;

const out = join(here, 'src', 'snapshot');
mkdirSync(out, { recursive: true });

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1600, height: 1000 }, colorScheme: 'light' });
await page.goto(`${origin}/v1/sign-in/guest`);
await page.waitForURL(/\/w\//);

// The screen the clips draw the Inbox and the project on: Halcyon Health's Platform migration dashboard.
const SCREENS = [['snapshot', '/w/guest-ws-halcyon-health/d/guest-db-halcyon-health-platform-migration']];
for (const [name, path] of SCREENS) {
await page.goto(`${origin}${path}`);
await page.waitForSelector('aside.well-inbox [data-item-id]');
await page.waitForTimeout(1500);

const snap = await page.evaluate(() => {
  const root = document.querySelector('div.flex.h-dvh');
  const css = [...document.styleSheets]
    .map((s) => {
      try {
        // Font faces point at the dev server's files; the clip loads Inter itself.
        return [...s.cssRules].filter((r) => !(r instanceof CSSFontFaceRule)).map((r) => r.cssText).join('\n');
      } catch {
        return '';
      }
    })
    .join('\n');
  const clean = (el) => {
    const c = el.cloneNode(true);
    c.querySelectorAll('script').forEach((s) => s.remove());
    return c.outerHTML;
  };
  return {
    css,
    rootStyle: root.getAttribute('style'),
    header: clean(root.querySelector('header')),
    tabs: clean(root.children[2]),
    inbox: clean(document.querySelector('aside.well-inbox')),
    main: clean(root.querySelector('main')),
  };
});

writeFileSync(join(out, 'app.css'), snap.css);
// The same stylesheet, served to the frame the phone's page is drawn in (kit/parts.tsx, PhonePage).
mkdirSync(join(here, 'public'), { recursive: true });
writeFileSync(join(here, 'public', 'app.css'), snap.css);
writeFileSync(join(out, `${name}.json`), JSON.stringify({ rootStyle: snap.rootStyle, header: snap.header, tabs: snap.tabs, inbox: snap.inbox, main: snap.main }, null, 1));
await page.screenshot({ path: join(out, name === 'snapshot' ? 'reference.png' : `reference-${name.slice(9)}.png`) });
}
await browser.close();
console.log('wrote', out);

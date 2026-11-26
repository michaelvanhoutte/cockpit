// Checks that a held shot is still: renders consecutive frames of a clip and compares a region of
// each with the one before, pixel for pixel. node steady.mjs Clip4 12.5 4 1000,180,800,700
//   clip, second to start at, how many frames, and the region x,y,w,h (in the 1920x1080 frame).
import { bundle } from '@remotion/bundler';
import { renderStill, selectComposition } from '@remotion/renderer';
import { mkdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const require = createRequire(join(here, '..', '..', 'package.json'));
const { chromium } = require('@playwright/test');

const [id, at, n = '4', region = '960,150,900,800'] = process.argv.slice(2);
const [x, y, w, h] = region.split(',').map(Number);
const serveUrl = await bundle({ entryPoint: join(process.cwd(), 'src/Root.tsx') });
const composition = await selectComposition({ serveUrl, id });
const dir = join('out', 'steady');
mkdirSync(dir, { recursive: true });
const pngs = [];
for (let i = 0; i < Number(n); i++) {
  const frame = Math.round(Number(at) * 60) + i;
  const png = join(dir, `${id}-${frame}.png`);
  await renderStill({ serveUrl, composition, frame, output: png, imageFormat: 'png' });
  pngs.push(`data:image/png;base64,${readFileSync(png).toString('base64')}`);
}
const browser = await chromium.launch();
const page = await browser.newPage();
const report = await page.evaluate(
  async ({ pngs, x, y, w, h }) => {
    const read = async (src) => {
      const img = new Image();
      img.src = src;
      await img.decode();
      const c = new OffscreenCanvas(w, h);
      const g = c.getContext('2d');
      g.drawImage(img, -x, -y);
      return g.getImageData(0, 0, w, h).data;
    };
    const frames = [];
    for (const p of pngs) frames.push(await read(p));
    return frames.slice(1).map((f, i) => {
      const a = frames[i];
      let changed = 0;
      let most = 0;
      for (let p = 0; p < f.length; p += 4) {
        const d = Math.max(Math.abs(f[p] - a[p]), Math.abs(f[p + 1] - a[p + 1]), Math.abs(f[p + 2] - a[p + 2]));
        if (d > 2) changed++;
        most = Math.max(most, d);
      }
      return `frame ${i + 1} vs ${i}: ${changed} of ${w * h} pixels changed, largest step ${most}`;
    });
  },
  { pngs, x, y, w, h },
);
console.log(report.join('\n'));
await browser.close();

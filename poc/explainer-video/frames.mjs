// Renders review stills of one clip at the given seconds: node frames.mjs Clip1 0.5 1.2 3 ...
// Bundles once, then renders each frame as out/<clip>-t<seconds>.jpg.
import { bundle } from '@remotion/bundler';
import { renderStill, selectComposition } from '@remotion/renderer';
import { join } from 'node:path';

const fps = 60;
const [id, ...rest] = process.argv.slice(2);
const secs = rest.map(Number);
const serveUrl = await bundle({ entryPoint: join(process.cwd(), 'src/Root.tsx') });
const composition = await selectComposition({ serveUrl, id });
for (const s of secs) {
  const frame = Math.min(composition.durationInFrames - 1, Math.round(s * fps));
  await renderStill({ serveUrl, composition, frame, output: `out/${id}-t${s.toFixed(2)}.jpg`, imageFormat: 'jpeg', jpegQuality: 85, scale: 0.5 });
  console.log(id, s);
}

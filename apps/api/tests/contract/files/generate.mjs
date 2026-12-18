// Draws the picture and the PDF the assistant's behaviour suite sends with a
// message (apps/api/tests/contract/assistant.v5.test.ts, "Assistant: a photo of
// a whiteboard or a PDF has to be typed over before it can become Items: let the
// chat take pictures and PDFs", issue 2411). Every name and task is invented.
// Run it with `node apps/api/tests/contract/files/generate.mjs`: it rewrites the
// files beside it, which are checked in so the suite needs no browser.

import { chromium } from '@playwright/test';
import { fileURLToPath } from 'node:url';

const here = fileURLToPath(new URL('.', import.meta.url));

/** A whiteboard after a meeting: a heading, a note that is no action, and three actions written by hand. */
const whiteboard = `<!doctype html><meta charset="utf-8"><style>
  body { margin: 0; width: 900px; height: 600px; background: #d9d6cf; display: flex; align-items: center; justify-content: center; }
  .board { width: 840px; height: 540px; background: #fbfbf8; border: 14px solid #b9bcc0; border-radius: 6px; padding: 28px 40px; box-sizing: border-box;
    font: 34px/1.5 "Segoe Print", "Comic Sans MS", cursive; color: #1d3f8f; transform: rotate(-1.2deg); }
  h1 { font-size: 40px; margin: 0 0 6px; color: #b3261e; }
  .aside { color: #2e7d32; font-size: 28px; margin-bottom: 10px; }
</style><div class="board"><h1>Garden project, Tuesday</h1><div class="aside">Talked about the budget, still open</div>
<div>- Ben orders the paving stones</div><div>- I rent a trailer for Saturday</div><div>- I ask Sara for the fence plan</div></div>`;

/** A typed page of minutes, as a PDF with its words as text. */
const minutes = `<!doctype html><meta charset="utf-8"><style>
  body { font: 14px/1.6 Georgia, serif; color: #222; margin: 40px; }
  h1 { font-size: 22px; } h2 { font-size: 16px; margin-top: 24px; }
</style><h1>School fair committee, minutes</h1><p>Present: Lena, Omar, Kim. The fair is on 14 June.</p>
<p>We went over last year's stands and agreed to keep the book stall.</p>
<h2>Actions</h2><ul><li>Omar asks the bakery for a price for 200 rolls</li><li>Kim prints the posters</li><li>Lena books the bouncy castle</li></ul>`;

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 900, height: 600 } });
await page.setContent(whiteboard);
await page.screenshot({ path: `${here}whiteboard.png` });
await page.setContent(minutes);
await page.pdf({ path: `${here}minutes.pdf`, format: 'A4' });
await browser.close();

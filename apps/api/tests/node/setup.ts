import { afterAll, expect } from 'vitest';
import { loadApp } from './app.js';
import { LONGEST_MS, whatIsStillRunning } from './execution-context.js';

/**
 * Nothing of the developer's own Claude settings reaches a test: the Anthropic
 * library reads its address and token from the process where it is given none,
 * and on Cloudflare's simulation there is nothing there to read.
 */
for (const name of Object.keys(process.env)) {
  if (name.startsWith('ANTHROPIC_')) delete process.env[name];
}

/**
 * The app is loaded before the first test's clock starts, which on a busy machine
 * runs out while it loads. A unit test loads only what it names.
 */
if (/[\\/]tests[\\/]integration[\\/]/.test(expect.getState().testPath ?? '')) await loadApp();

/** Work left running behind an answer ends before the file does, as it does on the simulation. A hook has ten seconds unless told otherwise. */
afterAll(whatIsStillRunning, LONGEST_MS + 5_000);

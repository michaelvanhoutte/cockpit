import { randomUUID } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

import { test as setup } from '@playwright/test';

import { ADA, MICHAEL, signInToFirstScreen, signedInStateFile, type SavedSignIn } from './app';
import { walksProjectOf } from './projects';

/**
 * Signs each seeded person in once per project, ahead of the walks, and saves
 * the session for `signIn` to load (`playwright.config.ts` runs this as the
 * project every walks project depends on).
 *
 * **Through the real flow** (`signInToFirstScreen`), so a sign-in the issuer
 * or the Worker refuses fails the run here, once, rather than in every walk.
 * `test` comes from Playwright rather than `./app` because this is no walk, and
 * the stack-went-away guard there is written for walks.
 *
 * **The cookies alone are saved**, not the whole browser state: a walk starts
 * from what the session is and nothing the sign-in happened to leave in
 * localStorage, so no walk can come to depend on that by accident.
 */
for (const person of [MICHAEL, ADA]) {
  setup(`sign in ${person}`, async ({ page, isMobile }, info) => {
    await signInToFirstScreen(page, person, isMobile);

    // Each seeded person has used Cockpit before, so the core tour is settled for them and no walk about something
    // else meets it ("Getting started: a new account on a computer is left to read the written guide…", issue 2192).
    // The walk about the tour itself signs in somebody new.
    // The same for the one-time hints on a first whiteboard and a first "How did it end?" (issue 2204) and the offer to connect mail on an empty Inbox (issue 2205).
    for (const [name, how] of [['core', 'finished'], ['whiteboard', 'seen'], ['endings', 'seen'], ['connect-mail', 'seen']] as const) {
      const settled = await page.request.post('/v1/commands/settle_guide', {
        data: { commandId: randomUUID(), issuedAt: new Date().toISOString(), workspaceId: 'account', name, how }, // clock-ok: a command's own stamp, as the browser sends it
      });
      if (!settled.ok()) throw new Error(`settling the ${name} guide for ${person} failed: ${settled.status()} ${await settled.text()}`);
    }

    // And holds the Panel 1 an account used before a new one started with no Panel keeps ("Getting started: a new account
    // opens on an empty Panel 1 it did not make…", issue 2206), which the walks file onto. Their store is new to the run, so
    // its first open took it: made again under the same name, once, since the second project finds it there (409).
    const panel = await page.request.post('/v1/commands/add_panel', {
      data: { commandId: randomUUID(), issuedAt: new Date().toISOString(), workspaceId: 'ws-1', dashboardId: 'ws-1-dashboard-1', panelId: randomUUID(), name: 'Panel 1', kind: 'items' }, // clock-ok: a command's own stamp, as the browser sends it
    });
    if (!panel.ok() && panel.status() !== 409) throw new Error(`giving ${person} Panel 1 failed: ${panel.status()} ${await panel.text()}`);

    const file = signedInStateFile(info, walksProjectOf(info.project.name), person);
    const saved: SavedSignIn = { cookies: (await page.context().storageState()).cookies };
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, JSON.stringify(saved));
  });
}

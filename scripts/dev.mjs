#!/usr/bin/env node
//
// Start Cockpit locally with one command: `pnpm dev`.
//
// The testing skill's definition of done requires that the application be
// started and the changed behaviour actually exercised before anything is
// claimed to work, and its enforcement section asks for the one-command way to
// do that to be written down. Four steps across two terminals is the kind of
// friction that turns "start the app" into "the unit tests passed", so this
// collapses them into one command that is safe to re-run.
//
// What it does, in order:
//   1. Applies D1 migrations locally, then the seed. Both are idempotent
//      (`migrations apply` skips what it has already run, seed.sql is
//      INSERT OR IGNORE), so this runs on every start rather than being a
//      one-time step someone has to remember or a state file that can lie.
//      Both are about the register - which accounts exist. An account's own
//      data lives in a Durable Object that no command line can reach, and
//      brings itself up to date on the first request that opens it.
//   2. Builds apps/web/dist if it is missing. Wrangler refuses to start when
//      the assets directory in wrangler.jsonc does not exist. Only existence
//      matters here — the SPA is served by Vite during development,
//      so a stale dist is fine and rebuilding it on every start is not worth
//      the wait. `pnpm build` when a real one is needed.
//   3. Runs the API and the web dev server together, output prefixed per
//      process, either one exiting or Ctrl+C bringing down both.
//
// **Which ports depends on the checkout** (scripts/lib/ports.mjs). Several git
// worktrees of this repository are usually open at once, one per piece of work,
// and every one of them wants to run this. Nothing else about them collides -
// each has its own database under apps/api/.wrangler - so only the ports had to
// move: the primary checkout keeps :5173 and :8787, the ones the readme names,
// and a linked worktree gets a pair derived from its own path, the same pair
// every time. The line below prints whichever this is.
//
// The two ports are checked *before* the migrations rather than left to the
// servers to discover, for two reasons. A port held by a server an interrupted
// run left behind is the common case, and finding out after a minute of
// migrating and building is a minute spent on an answer that was available
// immediately. And Vite, left to itself, moves to the next free port and says
// so quietly - which would leave the address printed below serving nothing and
// the API proxy pointing at another worktree's Wrangler.
//
// This database is yours: what you capture while clicking around stays until
// you delete apps/api/.wrangler. The browser tests deliberately do not touch
// it — they run their own stack on their own ports against a database rebuilt
// per run (scripts/e2e-stack.mjs) — so a test run can never disturb what you
// are looking at, and what you are looking at can never make a test pass or
// fail.
//
// **`pnpm dev --phone` opens it to a phone on the same Wi-Fi**, which cannot
// reach `localhost`: the web server and the sign-in stub also listen on this
// computer's network address (scripts/lib/phone-address.mjs), the web server
// over https with a self-signed certificate, the API is told that address is
// where the app is, and the line below prints it. Https because the API's
// OAuth issuer refuses plain http anywhere but localhost, and a browser grants
// the microphone and clipboard only over it; the phone warns about the
// certificate once. The API itself stays on localhost, behind the web
// server's proxy.
//
// Node rather than bash, unlike the other scripts here: those run in CI on
// Ubuntu, this one runs on whatever the developer is using, and on Windows a
// bash script invoked through a pnpm script depends on which shell pnpm picks.
// Node is already a hard requirement (the version package.json's `engines`
// asks for) and needs no dependency to do this.

import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { networkInterfaces } from 'node:os';
import { fileURLToPath } from 'node:url';

import { halvesToRun, paint, run, start, supervise } from './lib/processes.mjs';
import { checkoutBranch, productionOrigin, recordingVars } from './lib/local-recording.mjs';
import { phoneAddress, wantsPhone } from './lib/phone-address.mjs';
import { howToFreeThePort, isLinkedWorktree, portsFor } from './lib/ports.mjs';
import { assertPortFree } from './lib/stack.mjs';
import { startStubIssuer } from './lib/stub-issuer.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

/**
 * Which halves to run, and on which ports. `pnpm dev:api` and `pnpm dev:web`
 * pass `--only` and get one half each; they skip the migrations, the seed and
 * the build below, as they always have, being for restarting one half of a
 * stack that is already set up.
 *
 * Both decisions live in scripts/lib, where they are asserted without starting
 * anything: this file is orchestration only.
 */
let running;
let ports;
/** Where a phone reaches this computer, under `--phone`; null keeps everything on localhost. */
let phone = null;
try {
  running = halvesToRun(process.argv);
  ports = portsFor(root, { linked: isLinkedWorktree(root), env: process.env });
  if (wantsPhone(process.argv)) {
    if (running.only !== null) throw new Error('--phone needs both halves: leave out --only.');
    phone = phoneAddress(networkInterfaces(), process.env);
    if (!phone) {
      throw new Error(
        'No Wi-Fi or network address was found for a phone to reach. Connect to a network, or name the address: COCKPIT_DEV_PHONE_HOST=192.168.1.23 pnpm dev --phone.',
      );
    }
  }
} catch (error) {
  console.error(paint('31', `\n${error.message}`));
  process.exit(1);
}
const { only } = running;

try {
  if (running.api) {
    await assertPortFree(ports.devApi, 'API', () => howToFreeThePort('devApi', ports.devApi));
  }
  if (running.web) {
    await assertPortFree(ports.devWeb, 'web server', () => howToFreeThePort('devWeb', ports.devWeb));
  }
  if (running.api) {
    // Checked here with the other two rather than left to `listen` to discover,
    // and for the same reason: what a taken port produces otherwise is a raw
    // EADDRINUSE stack, where this says which port, what is likely holding it
    // and how to move this checkout off it.
    await assertPortFree(ports.devIssuer, 'sign-in server', () =>
      howToFreeThePort('devIssuer', ports.devIssuer),
    );
  }

  if (only === null) {
    await run(['--filter', '@cockpit/api', 'db:migrate:local'], 'applying migrations', root);
    await run(['--filter', '@cockpit/api', 'db:seed:local'], 'seeding', root);

    if (!existsSync(join(root, 'apps/web/dist/index.html'))) {
      console.log(paint('2', '  apps/web/dist is missing; Wrangler needs it to start'));
      await run(['build'], 'building', root);
    }
  }
} catch (error) {
  console.error(paint('31', `\n${error.message}`));
  process.exit(1);
}

/**
 * Somebody to sign in with, since signing in is Google's answer and a worktree
 * cannot ask Google (scripts/lib/stub-issuer.mjs). It runs inside this process
 * rather than beside it: there is nothing to build, nothing to watch, and one
 * fewer server to be left behind by an interrupted run.
 */
const issuer = running.api
  ? await startStubIssuer({ port: ports.devIssuer, seedPath: join(root, 'apps/api/seed.sql'), reachedAt: phone })
  : null;

const addresses = [
  running.api ? `${paint('36', 'api')} http://localhost:${ports.devApi}` : null,
  // Under --phone the web server answers https only, and signs in at the phone
  // address alone, so that is the one address it has.
  running.web && !phone ? `${paint('35', 'web')} http://localhost:${ports.devWeb}` : null,
  running.web && phone ? `${paint('35', 'phone')} https://${phone}:${ports.devWeb}` : null,
  issuer ? `${paint('33', 'sign-in')} ${issuer.origin}` : null,
].filter(Boolean);
console.log(`\n${addresses.join('   ')}   (Ctrl+C to stop)\n`);

const halves = [];
if (running.api) {
  halves.push(
    start(
      [
        '--filter',
        '@cockpit/api',
        'exec',
        'wrangler',
        'dev',
        // The environment with no Workers AI binding, which is the only kind a
        // local run can have: the binding has no local simulator and reaching
        // the real one needs a Cloudflare account (apps/api/wrangler.jsonc).
        // Everything else about it is the top level's own, so no local storage
        // moves - and `EMBEDDINGS_STAND_IN` below is what reads meaning here.
        '--env',
        'local',
        '--port',
        String(ports.devApi),
        // What a deployed environment holds as secrets, and does not hold at
        // all in the case of OIDC_ISSUER: it is what points this stack at the
        // issuer above instead of at Google (apps/api/src/auth/issuer.ts).
        // Passed rather than written to .dev.vars so there is no file to leave
        // behind pointing a later run somewhere nobody chose.
        '--var',
        `OIDC_ISSUER:${issuer.origin}`,
        '--var',
        'GOOGLE_CLIENT_ID:cockpit-local',
        '--var',
        'GOOGLE_CLIENT_SECRET:no-secret-is-needed-to-talk-to-the-stub',
        // The same three a deployment holds for connecting a source account
        // ("Connect a Microsoft Teams source account", issue 485). The issuer
        // above stands in for Microsoft as well as for Google, which is what
        // `OIDC_ISSUER` being a per-flow fallback buys (apps/api/src/auth/
        // issuer.ts) - so there is no second stub to start and no second
        // address to print. The key is 32 bytes of base64 and seals nothing
        // that leaves this machine.
        '--var',
        'MS_CLIENT_ID:cockpit-local',
        '--var',
        'MS_CLIENT_SECRET:no-secret-is-needed-to-talk-to-the-stub',
        // Gmail's own Google client, against the same stub ("Connect a Gmail
        // account to a workspace, and disconnect it", issue 724).
        '--var',
        'GMAIL_CLIENT_ID:cockpit-local',
        '--var',
        'GMAIL_CLIENT_SECRET:no-secret-is-needed-to-talk-to-the-stub',
        '--var',
        'CONNECTOR_CREDENTIAL_KEY:Y29ja3BpdC1sb2NhbC1jb25uZWN0b3Ita2V5LTAwMDA=',
        // The bot a saved Teams message would be signed for, and where the
        // keys to check it against are published ("Save a Teams message to
        // Cockpit", issue 486). The same stub signs them, which is the only
        // way that path is drivable at all on a laptop: there is no Teams to
        // press a button in, and Microsoft will not sign a call for anybody.
        // Mint one at `<issuer>/botframework/token?aud=cockpit-local-bot` and
        // post it at `/ingress/teams/messages`.
        '--var',
        'MS_BOT_APP_ID:cockpit-local-bot',
        '--var',
        `BOT_FRAMEWORK_METADATA_URL:${issuer.origin}/botframework/.well-known/openidconfiguration`,
        // Gmail's API is the issuer's stand-in mailbox ("Bring in the
        // conversations already labelled Cockpit as tasks", issue 725): three
        // conversations labelled Cockpit for any address, and no such label for
        // one starting `no-label` - connect as no-label@example.com to see a
        // failing row. Connect as newsletters@example.com (any address starting
        // `newsletters`) to see nine made-up newsletters from the last three days
        // beside ordinary mail, for the reading digest (issue 2440); deliver another
        // with POST <issuer>/gmail-stub/newsletter?email=newsletters@example.com
        // (`letter=` names a prepared one, `subject=` writes one in your own words).
        '--var',
        `GMAIL_API_ORIGIN:${issuer.origin}`,
        // Outlook's Graph is the same issuer's stand-in mailbox ("Connect
        // Outlook from Settings, wherever the Microsoft client is set", issue
        // 1048): two messages flagged and one categorised Cockpit for any
        // address. Flag or categorise another with POST <issuer>/graph-stub/flag
        // (or /categorise) ?email=&subject=.
        // POST <issuer>/graph-stub/refuse?email=&status=403 makes that mailbox
        // answer every call with the status, to see a failed check's HTTP status
        // in its connection's History… (status=0 ends it).
        '--var',
        `GRAPH_API_ORIGIN:${issuer.origin}`,
        // Production sets this and staging deliberately does not, which is what
        // decides where "Continue as guest" works ("Sign in as a guest, without
        // a password", issue 354). Set here so the control can be driven
        // locally at all; staging never comes through this file, so its refusal
        // is untouched by it.
        '--var',
        'GUEST_SIGN_IN:true',
        // Where a sign-in comes back to: the address a person has open, which
        // is Vite's when both halves are running and this Worker's when it is
        // the only half there is (`pnpm dev:api`).
        '--var',
        phone ? `APP_ORIGIN:https://${phone}:${ports.devWeb}` : `APP_ORIGIN:http://localhost:${running.web ? ports.devWeb : ports.devApi}`,
        // Reads what a note means with a stand-in rather than with Workers AI,
        // which has no local simulator and would make this command refuse to
        // start on a machine that has never signed in to Cloudflare
        // (apps/api/src/embeddings/index.ts, and the `ai` binding's own note in
        // wrangler.jsonc). It counts words rather than reading meaning, so two
        // notes flagged here are two notes sharing most of their words - what
        // the real model flags is the contract tier's question. The same trade
        // the stub issuer above is.
        '--var',
        'EMBEDDINGS_STAND_IN:true',
        // And the same for Whisper: a recording is answered with fixed text
        // (apps/api/src/transcription/index.ts), so the mic can be driven here
        // without a Cloudflare account. What the real model makes of a voice is
        // the contract tier's question.
        '--var',
        'TRANSCRIPTION_STAND_IN:true',
        // And Claude's drafts of a reply (issue 1730): a fixed text echoing the points, so Reply… and Email…
        // ask what Claude should say against the stand-in mailbox and spend no key. What the real model
        // writes is the contract tier's question (apps/api/src/ai/reply-stand-in.ts).
        '--var',
        'DRAFT_STAND_IN:true',
        // And Claude's rewrite of a description (issue 2160): the same words under a line saying a stand-in wrote them, so Rewrite
        // is driven end to end and spends no key. What the real model writes is the contract tier's question (apps/api/src/ai/rewrite-stand-in.ts).
        '--var',
        'REWRITE_STAND_IN:true',
        // And the Item restated for Send to Claude… (issue 2143): its own words with a mark that a stand-in wrote them, so the
        // window can be driven here with no key, and its pick of a start (issue 2145): the start most used on Items filed
        // where this one is. What the real model writes and picks is the contract tier's question
        // (apps/api/src/ai/restate-stand-in.ts).
        '--var',
        'RESTATE_STAND_IN:true',
        // And the one-word name of what a send asked, which the offer to keep a start is made from (issue 2144): read from the
        // line's first word, so the offer can be driven here with no key. What the real model names is the contract tier's
        // question (apps/api/src/ai/ask-label-stand-in.ts).
        '--var',
        'LABEL_STAND_IN:true',
        // And the reading digest ("Local development: the made-up mailbox has no newsletters…", issue 2440): answers written by hand
        // for the made-up newsletters, which nothing reads until the digest is built (apps/api/src/ai/digest-stand-in.ts). The same
        // switch offers Settings › Reading digest here (apps/api/src/http/digest-gate.ts).
        '--var',
        'DIGEST_STAND_IN:true',
        // Where this Worker's Claude calls are recorded ("Record staging's and
        // local Claude calls in production, under a token per environment",
        // issue 1458): sent to production, with this checkout's branch on each.
        // A key does nothing here until `USAGE_RECORDING_TOKEN` is in
        // `.dev.vars` (apps/api/.dev.vars.example), since a call that leaves no
        // row is not made.
        ...recordingVars({
          branch: checkoutBranch(root),
          origin: productionOrigin(readFileSync(join(root, 'apps/api/wrangler.jsonc'), 'utf8')),
          environment: process.env,
        }).flatMap((pair) => ['--var', pair]),
      ],
      'api',
      '36',
      root,
    ),
  );
}
if (running.web) {
  // `--strictPort` so a busy port fails rather than quietly moving to another
  // one, which would leave the address printed above serving nothing. And
  // COCKPIT_API_ORIGIN so this Vite proxies to *this* worktree's Wrangler
  // rather than to whichever checkout happens to hold the default port - which
  // is the whole reason `pnpm dev:web` comes through this file rather than
  // running `vite` directly.
  halves.push(
    start(
      ['--filter', '@cockpit/web', 'exec', 'vite', '--port', String(ports.devWeb), '--strictPort', ...(phone ? ['--host', '0.0.0.0'] : [])],
      'web',
      '35',
      root,
      { COCKPIT_API_ORIGIN: `http://127.0.0.1:${ports.devApi}`, ...(phone ? { COCKPIT_DEV_HTTPS: '1' } : {}) },
    ),
  );
}

supervise(halves);

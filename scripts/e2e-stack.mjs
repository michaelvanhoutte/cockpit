#!/usr/bin/env node
//
// The stack the browser tests (F3) drive. Started by playwright.config.ts; not
// something to run by hand, though nothing stops you.
//
// It is a *second*, throwaway copy of the application, deliberately not the one
// `pnpm dev` runs:
//
//   - Its own ports, against the ones `pnpm dev` uses, so a test run and the
//     app you are clicking through can be open at the same time and neither
//     notices the other. Which ports depends on the checkout
//     (scripts/lib/ports.mjs): the primary one gets :5273 and :8887, a linked
//     worktree a pair of its own, so two worktrees can run this suite at the
//     same time as well.
//   - Its own state directory, restored to a known state before every run. The
//     tests therefore start from the same place, every time, and may assert
//     what is on screen rather than only that their own row appeared.
//
// The template holds the register only. An account's own store is a Durable
// Object nothing outside the Worker can write to, so it is not in the template
// and is instead created, brought up to date and given its starting workspaces
// by the run's first request - from the same empty start every time, which is
// the property that matters here.
//
// Why a restored copy rather than migrating and seeding each run: measured,
// `wrangler d1 migrations apply` plus `d1 execute` costs about 7 seconds, almost
// all of it two Node processes starting, while copying the 220KB state
// directory costs 5 milliseconds. So the migrated-and-seeded database is built
// once as a template and stamped out per run. The template is rebuilt whenever
// the migrations or the seed change, keyed by their contents, so there is no
// stale-template failure mode to remember.
//
// The alternative this replaced was pointing the tests at the same database
// `pnpm dev` uses. It worked, and it meant test rows accumulating in the
// database being used to develop, tests that could never assert exact state,
// and a suite whose behaviour depended on what had been clicked earlier. The
// backend's own integration tests get a fresh database per file from the
// Workers pool; this is the browser tier being consistent with that.
//
// This file is orchestration only. The decisions it makes on the way up — is
// the template current, is the port free, is the Worker really answering — are
// in lib/stack.mjs, where they can be tested without starting anything.
//

import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { paint, run, start, stop, supervise } from './lib/processes.mjs';
import { howToFreeThePort, isLinkedWorktree, portsFor } from './lib/ports.mjs';
import { startStubIssuer } from './lib/stub-issuer.mjs';
import {
  assertPortFree,
  exitReport,
  fatalReason,
  newestLog,
  schemaDigest,
  templateIsCurrent,
  waitForApi,
  waitForHarnessMonitor,
} from './lib/stack.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const apiDir = join(root, 'apps/api');

/**
 * Derived rather than written down, and exported because playwright.config.ts
 * has to reach the same answer - which it now does by asking the same function
 * rather than by holding a copy of the number that somebody has to remember to
 * keep in step.
 */
const ports = portsFor(root, { linked: isLinkedWorktree(root), env: process.env });
export const WEB_PORT = ports.e2eWeb;
export const API_PORT = ports.e2eApi;
export const HARNESS_MONITOR_PORT = ports.e2eHarnessMonitor;

// The Harness Monitor's own database for the run, thrown away and migrated
// anew each time (apps/harness-monitor is a separate service with a separate
// database, docs/architecture.md "The Harness Monitor"). Relative, because
// Wrangler resolves it against apps/harness-monitor.
const HARNESS_RUN_DIR = '.wrangler/state-e2e';

// Relative, because wrangler resolves --persist-to against its own cwd (apps/api).
const TEMPLATE_DIR = '.wrangler/state-e2e-template';
const RUN_DIR = '.wrangler/state-e2e';
const STAMP = 'cockpit-e2e-template.sha256';

/**
 * Where Wrangler writes the log that says why it fell over.
 *
 * It writes one either way; the point of naming it is that the default is
 * `~/.config/.wrangler/logs`, which is outside the repository — so on a CI
 * runner it goes with the machine and the one record of what happened is
 * thrown away with it. Named here, `.github/workflows/ci.yml` can keep it
 * beside the Playwright artefacts on a failed run.
 *
 * That is not a hypothetical. `wrangler dev` exited 1 twenty-three seconds into
 * the run on `main` at bc840bb, printing an empty `✘ [ERROR]` and taking the
 * rest of the stack down with it (`supervise` in lib/processes.mjs), so
 * twenty-six tests failed with a connection refused and every screenshot the
 * job did keep was of the same blank page. The reason existed, in this file,
 * on a runner that was then deleted.
 *
 * Absolute, unlike `--persist-to` above. Both are resolved against Wrangler's
 * own cwd, which is apps/api; `--persist-to` is written relative because that
 * is exactly where its directory belongs, while this one has to agree with a
 * path written in a workflow file at the root, and a relative value would make
 * the two look unrelated.
 *
 * A directory, not a file: Wrangler treats the value as a directory unless it
 * ends in `.log`, and names each run's file inside it. It prunes its own old
 * files, so this does not grow without end.
 */
const LOG_DIR = join(apiDir, '.wrangler/logs-e2e');

async function ensureTemplate(digest) {
  const stamp = join(apiDir, TEMPLATE_DIR, STAMP);
  if (templateIsCurrent(stamp, digest)) return;

  rmSync(join(apiDir, TEMPLATE_DIR), { recursive: true, force: true });
  await run(
    ['exec', 'wrangler', 'd1', 'migrations', 'apply', 'cockpit', '--local', '--persist-to', TEMPLATE_DIR],
    'building the test database template: migrations',
    apiDir,
  );
  await run(
    ['exec', 'wrangler', 'd1', 'execute', 'cockpit', '--local', '--persist-to', TEMPLATE_DIR, '--file=./seed.sql'],
    'building the test database template: seed',
    apiDir,
  );
  mkdirSync(join(apiDir, TEMPLATE_DIR), { recursive: true });
  // Written last, so a build interrupted between the migrations and the seed
  // leaves no stamp and is rebuilt next time rather than trusted.
  writeFileSync(stamp, `${digest}\n`);
}

/**
 * Why this suite in particular will not simply use the port.
 *
 * `pnpm dev` may perfectly well run against a server somebody else started; it
 * only cannot bind twice. This suite may not, and that is the sentence worth
 * keeping: its whole premise is a database rebuilt on the way up, and a server
 * it did not start is holding one it did not build. The rest - which is what to
 * actually do about it - is the same answer everywhere, so it comes from the
 * same place.
 */
function refusing(which, port) {
  return (
    `This suite will not run against a server it did not start, because its database ` +
    `would not be the fresh one. ${howToFreeThePort(which, port)}`
  );
}

/** Stamp the template out as this run's database. The 5ms half of the trade. */
function freshDatabase() {
  rmSync(join(apiDir, RUN_DIR), { recursive: true, force: true });
  cpSync(join(apiDir, TEMPLATE_DIR), join(apiDir, RUN_DIR), { recursive: true });
  rmSync(join(apiDir, RUN_DIR, STAMP), { force: true });
}

try {
  // FIRST, before anything destructive or slow. The stack this guard exists to
  // catch — a Worker left behind by an interrupted run — is persisted to the
  // very directory freshDatabase() deletes, so checking afterwards would pull
  // the storage out from under the process we are about to refuse to run
  // against, and would spend a possibly minutes-long build before noticing the
  // conflict at all.
  await assertPortFree(API_PORT, 'test API', () => refusing('e2eApi', API_PORT));
  await assertPortFree(WEB_PORT, 'test web server', () => refusing('e2eWeb', WEB_PORT));
  await assertPortFree(HARNESS_MONITOR_PORT, 'test Harness Monitor', () => refusing('e2eHarnessMonitor', HARNESS_MONITOR_PORT));

  rmSync(join(root, 'apps/harness-monitor', HARNESS_RUN_DIR), { recursive: true, force: true });
  await run(
    [
      '--filter',
      '@harness-monitor/worker',
      'exec',
      'wrangler',
      'd1',
      'migrations',
      'apply',
      'harness-monitor',
      '--local',
      '--persist-to',
      HARNESS_RUN_DIR,
    ],
    'applying the Harness Monitor migrations',
    root,
  );

  await ensureTemplate(schemaDigest(apiDir));
  freshDatabase();

  // Wrangler refuses to start when the assets directory does not exist. Only
  // existence matters here, same as in scripts/dev.mjs: the SPA is served by
  // Vite, so a stale dist is fine.
  if (!existsSync(join(root, 'apps/web/dist/index.html'))) {
    console.log(paint('2', '  apps/web/dist is missing; Wrangler needs it to start'));
    await run(['build'], 'building', root);
  }
} catch (error) {
  console.error(paint('31', `\n${error.message}`));
  process.exit(1);
}

// Noted before the Worker is started, so a log from an *earlier* run is never
// read out as this one's reason. Wrangler keeps its old files until it prunes
// them, and the case that matters is a Worker that died before writing
// anything of its own.
const startedAt = Date.now();

/**
 * Somebody to sign in with. The suite drives the real code flow - a redirect, a
 * code exchange, a signed identity - against this rather than against Google,
 * which no test run can reach (scripts/lib/stub-issuer.mjs). It runs inside
 * this process, so it goes when the stack does.
 */
const issuer = await startStubIssuer({
  port: ports.e2eIssuer,
  seedPath: join(root, 'apps/api/seed.sql'),
});

const api = start(
  [
    '--filter',
    '@cockpit/api',
    'exec',
    'wrangler',
    'dev',
    // The same Worker with one fake pulled connector registered beside the
    // registry's own, so a walk can reach a connection's one choice
    // (apps/api/tests/e2e-worker.ts; `pnpm dev` registers none).
    'tests/e2e-worker.ts',
    // The environment with no Workers AI binding, for the reason scripts/dev.mjs
    // passes it: a local run cannot reach one, and a CI runner has no Cloudflare
    // account to reach it with (apps/api/wrangler.jsonc).
    '--env',
    'local',
    '--port',
    String(API_PORT),
    '--persist-to',
    RUN_DIR,
    '--var',
    `OIDC_ISSUER:${issuer.origin}`,
    '--var',
    'GOOGLE_CLIENT_ID:cockpit-e2e',
    '--var',
    'GOOGLE_CLIENT_SECRET:no-secret-is-needed-to-talk-to-the-stub',
    // Connecting a source account, against the same stub issuer - see
    // scripts/dev.mjs, which passes the same three for the same reason
    // ("Connect a Microsoft Teams source account", issue 485).
    '--var',
    'MS_CLIENT_ID:cockpit-e2e',
    '--var',
    'MS_CLIENT_SECRET:no-secret-is-needed-to-talk-to-the-stub',
    // Gmail's own Google client, against the same stub (issue 724).
    '--var',
    'GMAIL_CLIENT_ID:cockpit-e2e',
    '--var',
    'GMAIL_CLIENT_SECRET:no-secret-is-needed-to-talk-to-the-stub',
    '--var',
    'CONNECTOR_CREDENTIAL_KEY:Y29ja3BpdC1lMmUtY29ubmVjdG9yLWtleS0wMDAwMDA=',
    // The bot a saved Teams message is signed for, and the stub's own keys to
    // check it against - scripts/dev.mjs passes the same pair for the same
    // reason ("Save a Teams message to Cockpit", issue 486). It is what lets a
    // walk have an Item that came from Teams to open at its source ("Open an
    // Item at its source", issue 487).
    '--var',
    'MS_BOT_APP_ID:cockpit-e2e-bot',
    '--var',
    `BOT_FRAMEWORK_METADATA_URL:${issuer.origin}/botframework/.well-known/openidconfiguration`,
    // Gmail's API is the issuer's stand-in mailbox, never Google's (issue 725).
    '--var',
    `GMAIL_API_ORIGIN:${issuer.origin}`,
    // Outlook's Graph is its stand-in mailbox too, never Microsoft's (issue 1048).
    '--var',
    `GRAPH_API_ORIGIN:${issuer.origin}`,
    // Texting a number, against the stub's stand-in for Twilio Verify, which
    // approves the code 123456 - scripts/dev.mjs passes the same five for the
    // same reason ("Connect a phone in Settings by confirming a code texted to
    // it", issue 1335).
    '--var',
    'TWILIO_ACCOUNT_SID:ACcockpite2e',
    '--var',
    'TWILIO_AUTH_TOKEN:no-secret-is-needed-to-talk-to-the-stub',
    '--var',
    'TWILIO_VERIFY_SERVICE_SID:VAcockpite2e',
    '--var',
    'TWILIO_NUMBER:+32460000000',
    '--var',
    `TWILIO_VERIFY_ORIGIN:${issuer.origin}`,
    // Set, because a walk about continuing as a guest needs the environment to
    // offer it. That it is *absent* somewhere - which is what refuses the route
    // on staging - is held one tier down, where taking a variable away is a
    // line rather than a second stack
    // (apps/api/tests/integration/http/sign-in.test.ts).
    '--var',
    'GUEST_SIGN_IN:true',
    // Where this stack receives Email to Cockpit mail, so Settings draws the
    // *Your account* panel ("Get an Email to Cockpit address, and receive mail
    // at it", issue 1466). No mail reaches it; the domain is only drawn.
    '--var',
    'EMAIL_DOMAIN:mail.cockpit.localhost',
    // The address the browser is on, which is Vite's: a sign-in has to come
    // back to the application under test rather than to the Worker behind it.
    '--var',
    `APP_ORIGIN:http://localhost:${WEB_PORT}`,
    /**
     * **Empty on purpose, and it is a correctness property rather than a
     * saving.** Wrangler reads `apps/api/.dev.vars` here as it does for
     * `pnpm dev`, so a developer's own Anthropic key would otherwise reach this
     * stack - and every note the walks capture would be rewritten by a real
     * model, for real money, into text that differs on every run. That is not
     * hypothetical: it turned `filing.test.ts` red on "Chase the invoice…"
     * having become "Chase invoice…" between the capture and the assertion.
     *
     * Empty means `enqueueCleanUp` puts nothing on the queue, so the walks see
     * exactly what capture wrote. What Cockpit does with a note it *can* read
     * is held one tier down, against a model faked at the network boundary
     * (apps/api/tests/integration/http/note-cleanup.test.ts), and against the
     * real one in the contract run (apps/api/tests/contract/).
     */
    '--var',
    'ANTHROPIC_API_KEY:',
    /**
     * **Set on purpose, where the key above is emptied on purpose**, and for
     * the same reason read the other way round. Workers AI has no local
     * simulator, so a walk that needed it would need Cloudflare credentials -
     * which a CI runner does not have - and would be answered differently on
     * every run. The stand-in counts words instead
     * (apps/api/src/embeddings/index.ts): same answer every run, no network,
     * and enough for a walk to reach a flagged row and follow it. *What* the
     * real model flags is held one tier down against a faked binding
     * (apps/api/tests/integration/http/duplicate-notes.test.ts) and against
     * the real one in the contract run (apps/api/tests/contract/).
     */
    '--var',
    'EMBEDDINGS_STAND_IN:true',
    /**
     * And Whisper, for the same reason: a recording is answered with fixed text
     * (apps/api/src/transcription/index.ts), so the dictation walk gets the same
     * words every run with no network and no Cloudflare account.
     */
    '--var',
    'TRANSCRIPTION_STAND_IN:true',
    /**
     * And the Item restated for Send to Claude… (issue 2143), and its pick of a start (issue 2145, the start most used on Items filed where this one is): its own words with a mark that a
     * stand-in wrote them, since this stack has no model key on purpose. What the real model
     * writes is held one tier down, against a faked one
     * (apps/api/tests/integration/http/send-plan.test.ts) and against the real one in the
     * contract run (apps/api/tests/contract/restate-an-item.v2.test.ts).
     */
    '--var',
    'RESTATE_STAND_IN:true',
    /**
     * And the one-word name of what a send asked (issue 2144): read from the line's first word, since
     * this stack has no model key on purpose. What the real model names is held one tier down, against a
     * faked one (apps/api/tests/integration/http/claude-offer.test.ts) and against the real one in the
     * contract run (apps/api/tests/contract/label-an-ask.v1.test.ts).
     */
    '--var',
    'LABEL_STAND_IN:true',
    // And Claude's drafts of a reply (issue 1730): a fixed text echoing the points, so Reply… and Email…
    // ask what Claude should say against the stand-in mailbox and spend no key. What the real model
    // writes is the contract tier's question (apps/api/src/ai/reply-stand-in.ts).
    '--var',
    'DRAFT_STAND_IN:true',
    // And Claude's rewrite of a description (issue 2160): the same words under a line saying a stand-in wrote them, so Rewrite
    // is driven end to end and spends no key. What the real model writes is the contract tier's question (apps/api/src/ai/rewrite-stand-in.ts).
    '--var',
    'REWRITE_STAND_IN:true',
    // And the reading of a capture's screenshot (issue 2149): one recorded answer, for a capture of images alone and for
    // no other, so a note with words, a shared photo included, still sees exactly what capture wrote. What the real model makes of a
    // screenshot is the contract tier's question (apps/api/tests/contract/clean-up-a-note.v25.test.ts).
    '--var',
    'CLEAN_UP_STAND_IN:true',
  ],
  'test api',
  '36',
  root,
  { WRANGLER_LOG_PATH: LOG_DIR },
);

try {
  await waitForApi(api, API_PORT);
} catch (error) {
  // The same reason, for the half of the story that happens before the stack is
  // up: a Worker that never started has a log too, and printing only "it exited
  // before it was ready (1)" sends the reader to an artifact for a sentence.
  //
  // Inside its own try, and that is not belt and braces: stop(api) below is
  // what keeps a half-started Wrangler from holding the API port, which the
  // guard at the top of this file then refuses to start against on every later
  // run. Reading a file that Wrangler may be pruning must not come between the
  // two.
  console.error(paint('31', `\n${error.message}`));
  try {
    const startupLog = newestLog(LOG_DIR, startedAt);
    if (startupLog) {
      const reason = fatalReason(readFileSync(startupLog, 'utf8'));
      console.error(paint('31', reason ? `  ${reason}` : `  Wrangler's log: ${startupLog}`));
    }
  } catch (couldNotRead) {
    console.error(paint('31', `  (could not read Wrangler's log: ${couldNotRead.message})`));
  }
  // stop(), not api.kill(): on Windows the child here is a shell, and signalling
  // it would leave Wrangler holding the API port — which the check above would
  // then refuse to start against on every later run.
  stop(api);
  process.exit(1);
}

/**
 * The Harness Monitor, with its seeding entry in place of the deployed one
 * (apps/harness-monitor/tests/e2e-worker.ts): a walk has no GitHub to link
 * branches from, so it hands the Worker the pull requests and the requests
 * directly. The edge cache is off, as it is for `pnpm dev:harness`, so a page
 * shows what was just seeded.
 */
const harness = start(
  [
    '--filter',
    '@harness-monitor/worker',
    'exec',
    'wrangler',
    'dev',
    'tests/e2e-worker.ts',
    '--port',
    String(HARNESS_MONITOR_PORT),
    '--persist-to',
    HARNESS_RUN_DIR,
    '--var',
    'PAGE_CACHE_SECONDS:0',
  ],
  'test harness monitor',
  '33',
  root,
  { WRANGLER_LOG_PATH: join(root, 'apps/harness-monitor/.wrangler/logs-e2e') },
);

try {
  await waitForHarnessMonitor(harness, HARNESS_MONITOR_PORT);
} catch (error) {
  console.error(paint('31', `\n${error.message}`));
  stop(harness);
  stop(api);
  process.exit(1);
}

// Vite starts only now, so that Playwright's single-URL probe on the web port
// means the whole stack is up rather than half of it.
//
// --strictPort so a busy port fails the run instead of quietly moving to
// another one, which would leave Playwright waiting on a URL nothing serves.
// COCKPIT_API_ORIGIN is what points this Vite at this Wrangler rather than at
// the one `pnpm dev` may also be running (apps/web/vite.config.ts).
const web = start(
  ['--filter', '@cockpit/web', 'exec', 'vite', '--port', String(WEB_PORT), '--strictPort'],
  'test web',
  '35',
  root,
  { COCKPIT_API_ORIGIN: `http://127.0.0.1:${API_PORT}` },
);

console.log(
  `\n${paint('36', 'test api')} http://localhost:${API_PORT}   ${paint('35', 'test web')} http://localhost:${WEB_PORT}   (a fresh database, thrown away next run)\n`,
);

/**
 * Why a half of the stack has gone, for supervise() to print beside the fact
 * that it has.
 *
 * Only the Worker has an answer to give: Wrangler keeps a log (LOG_DIR above),
 * and reading it here is the difference between "a server exited (1)" and the
 * sentence that names what happened. Vite falls through to the same report
 * without one, which is honest — it writes no log, so there is nothing to read.
 */
function whyItWent(child, code) {
  if (child !== api) return exitReport('test web server', code, null, null);
  const logPath = newestLog(LOG_DIR, startedAt);
  return exitReport('test API', code, logPath, logPath === null ? null : readFileSync(logPath, 'utf8'));
}

supervise([api, harness, web], stop, whyItWent);

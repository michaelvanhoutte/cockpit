//
// The I/O around scripts/lib/digest-proof.mjs, for `pnpm digest:proof`.
//
// Usage:
//   pnpm digest:proof split <folder> [--again] [--stand-in]
//   pnpm digest:proof compare <folder> [--stand-in]
//
// Does Claude pick well? `split` reads the newsletters you saved in <folder> (`.eml`, as Gmail's "Download message" gives them),
// has Haiku 5.5 and Sonnet 5.5 each split them into stories, keeps the stories there, and writes ratings.txt, one story a line, and
// a digest.json to fill in. You then put + or - at the start of the lines you have an opinion on. `compare` has each model choose
// among the stories of the Sonnet split, with the words, numbers and categories of digest.json, and writes result.md: counts of its
// picks against your ratings, and what the calls cost. It gives no verdict.
//
// **The folder must be outside this repository**, which is public: one inside it, git ignoring it or not, is refused. It reads and
// writes only there. Both commands say what they will cost before the first call and wait for a yes; `split` again never pays for an
// email already split, unless you add --again, and keeps your ratings.
//
// The calls are the digest's own (text, prompts and number rules are imported, not copied), made with the key in apps/api/.dev.vars
// and recorded as every local call is. **--stand-in answers with the digest's hand-written stand-in instead: no key, no cost**, and
// it shows that the command works, not that Claude picks well.
//

import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import PostalMime from 'postal-mime';

import { checkoutBranch, productionOrigin, recordingVars } from './lib/local-recording.mjs';
import { emailsIn, folderToUse, readArguments, readEml, runCompare, runSplit, worktreesFrom } from './lib/digest-proof.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');

let args;
try {
  args = readArguments(process.argv.slice(2));
} catch (error) {
  console.error(`${error.message}

  pnpm digest:proof split <folder> [--again] [--stand-in]
  pnpm digest:proof compare <folder> [--stand-in]`);
  process.exit(2);
}

/** This checkout and the repository it belongs to: a folder in either is refused. */
function repositories() {
  const found = [root];
  try {
    const common = execFileSync('git', ['rev-parse', '--git-common-dir'], { cwd: root, encoding: 'utf8' }).trim();
    found.push(dirname(resolve(root, common)));
    // Every other checkout too, wherever it sits: one need not be under the main checkout's folder.
    found.push(...worktreesFrom(execFileSync('git', ['worktree', 'list', '--porcelain'], { cwd: root, encoding: 'utf8' })));
  } catch {
    // Not a git checkout: the checkout's own folder is the repository.
  }
  return found;
}

let folder;
try {
  folder = folderToUse(args.folder, repositories());
} catch (error) {
  console.error(error.message);
  process.exit(2);
}

/** The NAME=value lines of apps/api/.dev.vars, which holds the local key; the shell's own value stands where the file has none. */
function devVars() {
  const path = join(root, 'apps/api/.dev.vars');
  const own = Object.fromEntries(['ANTHROPIC_API_KEY', 'ANTHROPIC_WORKSPACE_ID', 'USAGE_RECORDING_TOKEN'].filter((name) => process.env[name]).map((name) => [name, process.env[name]]));
  if (!existsSync(path)) return own;
  return Object.assign(own, Object.fromEntries(
    readFileSync(path, 'utf8')
      .split(/\r?\n/)
      .map((line) => /^\s*([A-Z_]+)\s*=\s*(.*?)\s*$/.exec(line))
      .filter(Boolean)
      .map(([, name, value]) => [name, value.replace(/^(['"])(.*)\1$/, '$2')])
      .filter(([, value]) => value !== ''),
  ));
}

/** The Worker's own environment, as far as the digest's Claude calls read it. */
function environment() {
  if (args.standIn) return { DIGEST_STAND_IN: 'true' };
  const vars = devVars();
  const pairs = Object.fromEntries(
    recordingVars({
      branch: checkoutBranch(root),
      origin: productionOrigin(readFileSync(join(root, 'apps/api/wrangler.jsonc'), 'utf8')),
      environment: process.env,
    }).map((pair) => [pair.slice(0, pair.indexOf(':')), pair.slice(pair.indexOf(':') + 1)]),
  );
  return {
    ENVIRONMENT: 'local',
    ANTHROPIC_API_KEY: vars.ANTHROPIC_API_KEY,
    ANTHROPIC_WORKSPACE_ID: vars.ANTHROPIC_WORKSPACE_ID,
    USAGE_RECORDING_TOKEN: vars.USAGE_RECORDING_TOKEN,
    USAGE_RECORDING_URL: pairs.USAGE_RECORDING_URL,
    CHECKOUT_BRANCH: pairs.CHECKOUT_BRANCH,
    // The recorder asks this for the person's id, and a call is recorded without one where it throws.
    DB: {
      prepare() {
        throw new Error('there is no database here');
      },
    },
  };
}

// `tsx` (the package script's `--import`) lets Node read the Worker's TypeScript, so the digest's own code is what runs.
const { ClaudeAiService, digestAiFor } = await import('../apps/api/src/ai/index.ts');
const { holdTheChoice } = await import('../apps/api/src/domain/digest-choice.ts');
const { newsletterWords } = await import('../apps/api/src/domain/newsletter-text.ts');
const { SUMMARY_LENGTH, itemTitleOf } = await import('../apps/api/src/domain/story-text.ts');
const { hasClaudeKey, noClaudeKeyBecause } = await import('../apps/api/src/gateway/environment.ts');
const { costOf } = await import('../apps/api/src/gateway/prices.ts');
const { recorderFor } = await import('../apps/api/src/gateway/send.ts');
const { DIGEST_CATEGORIES_MOST, DIGEST_MOST, DIGEST_OUTSIDE_DEFAULT, DIGEST_WANTS_LENGTH } = await import('../packages/shared/src/api/digest.ts');

const env = environment();
/** What the last call used, for its cost. */
let used = null;
const ai = args.standIn
  ? digestAiFor(env)
  : hasClaudeKey(env)
    ? new ClaudeAiService(env.ANTHROPIC_API_KEY, env.ANTHROPIC_WORKSPACE_ID, (model, usage) => (used = { model, usage }), recorderFor(env))
    : null;

const callFor = { accountName: 'digest-proof', itemId: null, triggeredBy: 'reading-digest' };

/** What the call just made cost, or null where that is not known. */
function costOfLastCall() {
  if (!used) return null;
  const { model, usage } = used;
  used = null;
  return costOf({
    model,
    paidBy: { kind: 'cockpit-anthropic-key' },
    tokensIn: usage.input_tokens,
    cacheRead: usage.cache_read_input_tokens ?? null,
    cacheWrite: usage.cache_creation_input_tokens ?? null,
    tokensOut: usage.output_tokens,
  });
}

/** A rough size of what a call will be given and will answer, to say a cost before any is made. */
const tokensIn = (characters) => 900 + Math.ceil(characters / 3);
const price = (model, tokensInCount, tokensOut) => costOf({ model, paidBy: { kind: 'cockpit-anthropic-key' }, tokensIn: tokensInCount, cacheRead: null, cacheWrite: null, tokensOut });

const deps = {
  mode: args.standIn ? 'stand-in' : 'claude',
  say: (line) => console.log(line),
  limits: {
    wantsLength: DIGEST_WANTS_LENGTH,
    most: DIGEST_MOST,
    outsideDefault: DIGEST_OUTSIDE_DEFAULT,
    categoriesMost: DIGEST_CATEGORIES_MOST,
  },
  problem: () => (ai ? null : `${noClaudeKeyBecause(env)}. Set it in apps/api/.dev.vars (apps/api/.dev.vars.example says how), or add --stand-in to try the command without a key`),
  async confirm(question) {
    const reader = createInterface({ input: process.stdin, output: process.stdout });
    try {
      const answer = await new Promise((resolveAnswer) => {
        reader.once('close', () => resolveAnswer(''));
        reader.question(question, resolveAnswer);
      });
      return /^y(es)?$/i.test(answer.trim());
    } finally {
      reader.close();
    }
  },
  /** The newsletter as the digest reads it: its words and numbered links. Throws where it holds nothing to read. */
  async prepare(bytes) {
    const email = await readEml(bytes, (saved) => PostalMime.parse(saved));
    const words = newsletterWords({ html: email.html, text: email.text });
    if (words.text === '') throw new Error('it holds no words to read');
    return { name: email.name || '(no name)', subject: email.subject, words };
  },
  estimate: {
    split: (model, prepared) => price(model, tokensIn(prepared.words.text.length + prepared.words.links.join('').length), 1_500),
    choose: (model, brief) => price(model, tokensIn(brief.stories.reduce((sum, story) => sum + story.title.length + story.summary.length + 40, brief.wants.length)), 500 + 30 * brief.stories.length),
  },
  async split(model, prepared) {
    const { words } = prepared;
    used = null;
    const answer = await ai.splitNewsletter({ name: prepared.name, subject: prepared.subject, text: words.text, links: words.links }, callFor, model);
    if ('discarded' in answer) throw new Error(`the answer could not be used: ${answer.discarded}`);
    return {
      stories: answer.stories.map((story) => ({
        title: story.title,
        summary: story.summary,
        link: story.link === null ? null : (words.links[story.link - 1] ?? null),
        advertisement: story.advertisement,
      })),
      cost: costOfLastCall(),
    };
  },
  async choose(model, brief) {
    used = null;
    const read = await ai.chooseStories(
      {
        wants: brief.wants,
        atMost: brief.most,
        outsideAtMost: brief.outside,
        categories: brief.categories,
        // As the digest shows them: a title and a summary as far as an Item shows them.
        stories: brief.stories.map((story) => ({ title: itemTitleOf(story.title), summary: [...story.summary.trim()].slice(0, SUMMARY_LENGTH).join('') })),
        earlier: 0,
        // The proof has no earlier days and no thumbs.
        liked: [],
        disliked: [],
      },
      callFor,
      model,
    );
    if ('discarded' in read) throw new Error(`the answer could not be used: ${read.discarded}`);
    const held = holdTheChoice(
      { atMost: brief.most, outsideAtMost: brief.outside, categories: brief.categories, shown: brief.stories.map((story) => ({ advertisement: story.advertisement })), earlier: 0 },
      read.entries,
    );
    return { picked: held.picked.map((story) => story - 1), cost: costOfLastCall() };
  },
};

try {
  console.log(`${args.command} in ${folder}: ${emailsIn(folder).length} saved emails${args.standIn ? ', answered by the stand-in' : ''}`);
  const done = args.command === 'split' ? await runSplit({ folder, again: args.again, deps }) : await runCompare({ folder, deps });
  // Left to end by itself: Node on Windows can crash on an exit while the closed prompt's handle is still going.
  process.exitCode = done.ok || done.declined ? 0 : 1;
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}

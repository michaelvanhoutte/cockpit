//
// What `pnpm digest:proof` decides, with every call to Claude, the question to the person and the mail parser's output passed in:
// which folder it may use, which emails it still has to split, what the ratings say, and the counts in `result.md`
// ("Reading digest: nobody knows whether Claude picks well…", issue 2449, decision 13 on issue 2441).
//
// **The digest's own text, prompts and number rules are called by scripts/digest-proof.mjs and never copied here.** This file only
// holds the folder, the ratings and the counting.
//

import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, realpathSync, renameSync, writeFileSync } from 'node:fs';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';

/** The two models that split and choose. The prompts name the model they use; the proof asks each of these in turn. */
export const MODELS = Object.freeze([
  { key: 'haiku', id: 'claude-haiku-5-5', label: 'Haiku 5.5' },
  { key: 'sonnet', id: 'claude-sonnet-5-5', label: 'Sonnet 5.5' },
]);
/** The model whose stories are rated, and which both models choose among. */
export const RATED = MODELS[1];

export const RATINGS_FILE = 'ratings.txt';
export const DIGEST_FILE = 'digest.json';
export const RESULT_FILE = 'result.md';
/** The stand-in's answers have files of their own, so they never replace what Claude was paid for. */
const storiesFile = (model, mode) => `stories-${model.key}${mode === 'stand-in' ? '.stand-in' : ''}.json`;

/** What the command was asked to do. */
export function readArguments(argv) {
  const [command, folder, ...rest] = argv;
  if (command !== 'split' && command !== 'compare') throw new Error('say what to do: split or compare');
  if (!folder || folder.startsWith('--')) throw new Error(`${command} needs the folder the saved emails are in`);
  const args = { command, folder, again: false, standIn: false };
  for (const flag of rest) {
    if (flag === '--stand-in') args.standIn = true;
    else if (flag === '--again' && command === 'split') args.again = true;
    else throw new Error(`there is no ${flag} for ${command} - the flags are ${command === 'split' ? '--again, --stand-in' : '--stand-in'}`);
  }
  return args;
}

/** Whether a real path is the other or lies under it (the drive letter's case and the slashes do not matter). */
export function isInside(path, root) {
  const from = relative(root, path);
  // A folder called `..mail` inside the root is inside it: only `..` itself, or `..` and a separator, leaves.
  return from === '' || (from !== '..' && !from.startsWith(`..${sep}`) && !isAbsolute(from));
}

/** The folders of every checkout of one repository, from `git worktree list --porcelain`: a path into any of them is refused. */
export function worktreesFrom(porcelain) {
  return porcelain
    .split(/\r?\n/)
    .filter((line) => line.startsWith('worktree '))
    .map((line) => line.slice('worktree '.length).trim());
}

/**
 * The folder, as the files really are: `..` and links followed, so a path that leads into the repository is the repository's. Throws
 * where the folder is not there or is inside any of `repositories`, **whether git ignores it or not**: the mail must never reach a
 * public repository.
 */
export function folderToUse(folder, repositories) {
  let real;
  try {
    real = realpathSync.native(resolve(folder));
  } catch {
    throw new Error(`there is no folder at ${folder}`);
  }
  for (const repository of repositories) {
    let there;
    try {
      there = realpathSync.native(repository);
    } catch {
      continue;
    }
    if (isInside(real, there)) {
      throw new Error(`${folder} is inside the repository (${there}). Saved newsletters are mail: keep them in a folder outside it, because the repository is public`);
    }
  }
  return real;
}

/** The saved emails of a folder, by name. */
export function emailsIn(folder) {
  return readdirSync(folder, { withFileTypes: true })
    .filter((entry) => entry.isFile() && /\.eml$/i.test(entry.name))
    .map((entry) => entry.name)
    .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

/**
 * What an `.eml` file holds, as an established parser reads it (`parse`, which scripts/digest-proof.mjs passes in, because this file
 * imports no package: the Scripts step runs before any install): the newsletter's name (its sender's name, else address), its subject,
 * its HTML and its text. Throws where the file is no email.
 */
export async function readEml(bytes, parse) {
  const mail = await parse(bytes);
  const html = mail.html ?? null;
  const text = mail.text ?? null;
  if (!mail.subject && !mail.from) throw new Error('it is not an email: it has no From or Subject');
  return { name: mail.from?.name || mail.from?.address || '', subject: mail.subject ?? '', html, text };
}

const sha = (bytes) => createHash('sha256').update(bytes).digest('hex');

/** A file written whole or not at all. */
function write(folder, name, content) {
  const path = join(folder, name);
  writeFileSync(`${path}.part`, content);
  renameSync(`${path}.part`, path);
}

function readJson(folder, name) {
  const path = join(folder, name);
  if (!existsSync(path)) return null;
  try {
    return JSON.parse(readFileSync(path, 'utf8'));
  } catch {
    throw new Error(`${name} is not JSON any more - was it changed by hand? Move it away to start again`);
  }
}

/** The stories already kept for a model, by email name. */
function readKept(folder, model, mode) {
  const kept = readJson(folder, storiesFile(model, mode));
  return kept && typeof kept === 'object' && kept.emails && typeof kept.emails === 'object' ? kept.emails : {};
}

const keptNow = (entry, { hash, mode }) => entry && entry.hash === hash && entry.mode === mode && Array.isArray(entry.stories);

const dollars = (amount) => (amount < 0.01 ? `$${amount.toFixed(4)}` : `$${amount.toFixed(2)}`);

/** What a sum of costs is called: nothing for the stand-in, "not known" where one call's cost is. */
export function costWords(costs, mode) {
  if (mode === 'stand-in') return 'nothing (the stand-in answers, no key is used)';
  if (costs.some((one) => one === null || one === undefined)) return 'not known';
  return dollars(costs.reduce((sum, one) => sum + one, 0));
}

const storyKey = (file, title) => `${file} | ${title}`;

/** What a line of `ratings.txt` says of a story: a mark in its first place, a space, then the email's file name and the title. */
function ratingLine(mark, file, title) {
  return `${mark} ${storyKey(file, title)}`;
}

/**
 * The lines of `ratings.txt` read against the stories. A line starts with `+`, `-` or a space, then the story as it was written.
 * **Anything else is named and never counted**: a line changed by hand into something else, or one for a story no longer there.
 * Blank lines are nothing.
 */
export function readRatings(text, stories) {
  // The story numbers waiting under each line's text, in order: a text twice is two stories, and a line given twice is not counted twice.
  const waiting = new Map();
  stories.forEach((story, at) => {
    const key = storyKey(story.file, story.title);
    waiting.set(key, [...(waiting.get(key) ?? []), at]);
  });
  const marks = new Map();
  const notCounted = [];
  text.split(/\r?\n/).forEach((line, at) => {
    if (line.trim() === '') return;
    const rest = line.slice(1).trim();
    const marked = (line[0] === '+' || line[0] === '-') && waiting.get(rest)?.length > 0;
    const key = marked ? rest : line.trim();
    if (!(waiting.get(key)?.length > 0)) {
      notCounted.push({ line: at + 1, text: line });
      return;
    }
    const story = waiting.get(key).shift();
    if (marked) marks.set(story, line[0]);
  });
  return { marks, notCounted };
}

/**
 * The text of `ratings.txt`: every story of the rated split a line, carrying the mark it had, then the lines with a mark that no story
 * matches any more (so a rating is never lost), which `compare` names.
 */
export function ratingsText(stories, before) {
  const { marks, notCounted } = readRatings(before, stories);
  const lines = stories.map((story, at) => ratingLine(marks.get(at) ?? ' ', story.file, story.title));
  return `${[...lines, ...notCounted.filter((one) => /^[+-]/.test(one.text)).map((one) => one.text)].join('\n')}\n`;
}

function digestSettings(folder, limits) {
  const given = readJson(folder, DIGEST_FILE);
  if (given === null) throw new Error(`there is no ${DIGEST_FILE} in the folder: run split, then write what you want to read in it`);
  const fail = (why) => {
    throw new Error(`${DIGEST_FILE}: ${why}`);
  };
  if (typeof given.wants !== 'string' || given.wants.trim() === '') fail('"wants" is empty: say what you want to read, in your own words');
  if (given.wants.length > limits.wantsLength) fail(`"wants" is longer than ${limits.wantsLength} characters`);
  const whole = (name, least, most) => {
    if (!Number.isInteger(given[name]) || given[name] < least || given[name] > most) fail(`"${name}" is a whole number from ${least} to ${most}`);
    return given[name];
  };
  const most = whole('most', limits.most.min, limits.most.max);
  const outside = whole('outside', 0, limits.most.max);
  const categories = given.categories;
  if (!Array.isArray(categories) || categories.some((one) => typeof one !== 'string' || one.trim() === '') || categories.length > limits.categoriesMost) {
    fail(`"categories" is a list of at most ${limits.categoriesMost} words`);
  }
  return { wants: given.wants.trim(), most, outside, categories: categories.map((one) => one.trim()) };
}

/** The first time, a digest.json to fill in; never written over. */
function ensureDigestFile(folder, limits, say) {
  if (existsSync(join(folder, DIGEST_FILE))) return;
  const template = { wants: '', most: limits.most.default, outside: limits.outsideDefault, categories: [] };
  write(folder, DIGEST_FILE, `${JSON.stringify(template, null, 2)}\n`);
  say(`${DIGEST_FILE} is new: write what you want to read in it (wants), how many stories to pick (most, outside) and your categories, before compare.`);
}

/** One email's file, with what is known of it. */
function filesOf(folder) {
  return emailsIn(folder).map((name) => {
    const bytes = readFileSync(join(folder, name));
    return { name, hash: sha(bytes), bytes };
  });
}

/** The stories of the rated split, in the order of the emails, as the lines of ratings.txt and the choice list read them. */
function ratedStories(files, folder, mode) {
  const kept = readKept(folder, RATED, mode);
  return files.filter((file) => keptNow(kept[file.name], { hash: file.hash, mode })).flatMap((file) => kept[file.name].stories.map((story) => ({ ...story, file: file.name })));
}

/** One yes or no, asked before anything is sent. */
async function agreed(deps, what, costs) {
  deps.say(`${what}: ${costWords(costs, deps.mode)}${deps.mode === 'stand-in' || costs.some((one) => one === null) ? '' : ' (an estimate; what each call cost is in the end)'}.`);
  return deps.confirm('Go on? (yes/no) ');
}

/**
 * `split`: each email split by each model, the stories kept in the folder, and `ratings.txt` made or brought up to date. An email
 * already split by a model is not split again unless `again` says so, so it is never paid for twice; ratings already given stay.
 */
export async function runSplit({ folder, again, deps }) {
  const say = deps.say;
  const files = filesOf(folder);
  if (files.length === 0) throw new Error(`there are no .eml files in ${folder}`);
  const kept = Object.fromEntries(MODELS.map((model) => [model.key, readKept(folder, model, deps.mode)]));

  const unreadable = [];
  const readable = [];
  for (const file of files) {
    try {
      readable.push({ ...file, prepared: await deps.prepare(file.bytes) });
    } catch (error) {
      unreadable.push({ name: file.name, why: error.message });
      say(`${file.name}: cannot be read (${error.message}); it is left out`);
    }
  }

  const todo = readable.flatMap((file) => MODELS.filter((model) => again || !keptNow(kept[model.key][file.name], { hash: file.hash, mode: deps.mode })).map((model) => ({ file, model })));
  if (todo.length === 0) {
    say(`Every email is split already, by both models: nothing is sent and nothing costs. Add --again to split them again.`);
  } else {
    const problem = deps.problem();
    if (problem) throw new Error(problem);
    const each = MODELS.map((model) => `${todo.filter((one) => one.model === model).length} with ${model.label}`).join(' and ');
    const estimates = todo.map((one) => deps.estimate.split(one.model.id, one.file.prepared));
    if (!(await agreed(deps, `Splitting ${each} will cost`, estimates))) {
      say('Nothing was sent, and nothing was written.');
      return { declined: true, failures: [], unreadable, ok: false };
    }
  }

  const failures = [];
  const paid = [];
  let number = 0;
  for (const { file, model } of todo) {
    number += 1;
    say(`(${number} of ${todo.length}) ${model.label} splits ${file.name}`);
    try {
      const answer = await deps.split(model.id, file.prepared);
      paid.push(answer.cost);
      kept[model.key][file.name] = { hash: file.hash, mode: deps.mode, name: file.prepared.name, subject: file.prepared.subject, stories: answer.stories, cost: answer.cost };
      write(folder, storiesFile(model, deps.mode), `${JSON.stringify({ model: model.id, emails: kept[model.key] }, null, 2)}\n`);
    } catch (error) {
      failures.push({ name: file.name, model: model.label, why: error.message });
      say(`${file.name}: ${model.label} could not split it (${error.message})`);
    }
  }

  const stories = ratedStories(readable, folder, deps.mode);
  const before = existsSync(join(folder, RATINGS_FILE)) ? readFileSync(join(folder, RATINGS_FILE), 'utf8') : '';
  write(folder, RATINGS_FILE, ratingsText(stories, before));
  ensureDigestFile(folder, deps.limits, say);
  if (todo.length > 0) say(`The ${todo.length - failures.length} calls made cost ${costWords(paid, deps.mode)}.`);
  say(`${RATINGS_FILE} holds ${stories.length} stories of ${RATED.label}. Put + or - at the start of the lines you have an opinion on, then run: pnpm digest:proof compare <folder>`);
  return { declined: false, failures, unreadable, ok: failures.length === 0 && unreadable.length === 0 };
}

const normalised = (text) => text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
const normalisedLink = (link) => link.trim().replace(/#.*$/, '').replace(/\/+$/, '').toLowerCase();

/**
 * The stories two splits of one email share, **matched by the article's link, else by the title**, each story in at most one pair.
 * Returns the pairs and what only one of them found.
 */
export function matchStories(first, second) {
  const taken = new Set();
  const pairs = [];
  const pairBy = (same) => {
    first.forEach((one, at) => {
      if (pairs.some((pair) => pair[0] === at)) return;
      const other = second.findIndex((two, to) => !taken.has(to) && same(one, two));
      if (other < 0) return;
      taken.add(other);
      pairs.push([at, other]);
    });
  };
  pairBy((one, two) => one.link && two.link && normalisedLink(one.link) === normalisedLink(two.link));
  pairBy((one, two) => normalised(one.title) !== '' && normalised(one.title) === normalised(two.title));
  return {
    both: pairs.length,
    onlyFirst: first.filter((_, at) => !pairs.some((pair) => pair[0] === at)),
    onlySecond: second.filter((_, at) => !taken.has(at)),
  };
}

/** The counts for one model's picks, against the ratings. `picked` holds story indexes. */
export function countPicks({ picked, ratings, total }) {
  const chosen = new Set(picked);
  const rated = (mark) => [...Array(total).keys()].filter((at) => ratings.get(at) === mark);
  const plus = rated('+');
  const minus = rated('-');
  return {
    plus,
    minus,
    picked: [...chosen],
    pickedPlus: plus.filter((at) => chosen.has(at)),
    missedPlus: plus.filter((at) => !chosen.has(at)),
    pickedMinus: minus.filter((at) => chosen.has(at)),
    pickedNoOpinion: [...chosen].filter((at) => !ratings.has(at)),
  };
}

const plural = (count, one, many) => `${count} ${count === 1 ? one : many}`;

/** The text of `result.md`: counts, the stories they are of, and what the calls cost. No verdict. */
export function resultText({ emails, leftOut, stories, ratings, notCounted, settings, split, choices, mode }) {
  const label = (at) => storyKey(stories[at].file, stories[at].title);
  const list = (indexes) => (indexes.length === 0 ? ['- none'] : indexes.map((at) => `- ${label(at)}`));
  const plus = [...ratings.values()].filter((mark) => mark === '+').length;
  const minus = [...ratings.values()].filter((mark) => mark === '-').length;
  const out = [
    '# Digest proof',
    '',
    `${plural(emails, 'email', 'emails')} counted as one digest, with ${plural(stories.length, 'story', 'stories')} in the ${RATED.label} split. You rated ${plus} with + and ${minus} with -, and gave no opinion on ${stories.length - plus - minus}.`,
    `The digest was asked to pick at most ${settings.most}, of which at most ${settings.outside} a little outside what you wrote. These are counts, not a verdict: whether it chooses well enough, and with which model, is yours to decide.`,
    '',
  ];
  if (leftOut.length > 0) out.push(`Left out, because ${plural(leftOut.length, 'email was', 'emails were')} not split by both models: ${leftOut.join(', ')}.`, '');
  if (notCounted.length > 0) {
    out.push(`## Lines of ${RATINGS_FILE} not counted`, '', 'Each was changed into something that is not a story of the split with a +, a - or nothing before it, or its story is no longer there.', '');
    for (const one of notCounted) out.push(`- line ${one.line}: ${one.text}`);
    out.push('');
  }
  for (const { model, result } of choices) {
    out.push(`## ${model.label} chooses`, '');
    if (result.failed) {
      out.push(`It chose nothing: ${result.failed}.`, '');
      continue;
    }
    const counts = countPicks({ picked: result.picked, ratings, total: stories.length });
    out.push(
      `- ${counts.pickedPlus.length} of the ${plural(counts.plus.length, 'story', 'stories')} rated + ${counts.pickedPlus.length === 1 ? 'was' : 'were'} picked.`,
      `- ${counts.pickedMinus.length} of the ${plural(counts.picked.length, 'picked story', 'picked stories')} ${counts.pickedMinus.length === 1 ? 'was' : 'were'} rated -.`,
      `- ${plural(counts.picked.length, 'story', 'stories')} picked in all, ${counts.pickedNoOpinion.length} of them with no opinion from you.`,
      `- The choice cost ${costWords([result.cost], mode)}.`,
      '',
      'Rated + and picked:',
      ...list(counts.pickedPlus),
      '',
      'Rated + and not picked:',
      ...list(counts.missedPlus),
      '',
      'Picked and rated -:',
      ...list(counts.pickedMinus),
      '',
    );
  }
  out.push('## The split', '');
  for (const { model, found, cost } of split.models) out.push(`- ${model.label} found ${plural(found, 'story', 'stories')}; splitting cost ${costWords([cost], mode)}.`);
  out.push(`- Both found ${split.both} of them.`, '');
  for (const { model, only } of split.models) {
    out.push(`Found only by ${model.label}:`, ...(only.length === 0 ? ['- none'] : only.map((story) => `- ${storyKey(story.file, story.title)}`)), '');
  }
  return `${out.join('\n').trimEnd()}\n`;
}

/**
 * `compare`: each model chooses among the stories of the rated split, and `result.md` counts its picks against the ratings. It asks
 * Claude once for each model, so it too says the cost first and waits for a yes.
 */
export async function runCompare({ folder, deps }) {
  const say = deps.say;
  const files = filesOf(folder);
  if (files.length === 0) throw new Error(`there are no .eml files in ${folder}`);
  const kept = Object.fromEntries(MODELS.map((model) => [model.key, readKept(folder, model, deps.mode)]));
  const isSplit = (file) => MODELS.every((model) => keptNow(kept[model.key][file.name], { hash: file.hash, mode: deps.mode }));
  const leftOut = files.filter((file) => !isSplit(file)).map((file) => file.name);
  const counted = files.filter(isSplit);
  if (counted.length === 0) throw new Error(`run split first: no email has its stories from both models${deps.mode === 'stand-in' ? ' made with --stand-in' : ''}`);
  if (leftOut.length > 0) say(`Left out, as split by neither or only one model: ${leftOut.join(', ')}`);
  const settings = digestSettings(folder, deps.limits);
  const stories = ratedStories(counted, folder, deps.mode);
  const ratingsPath = join(folder, RATINGS_FILE);
  const read = readRatings(existsSync(ratingsPath) ? readFileSync(ratingsPath, 'utf8') : '', stories);
  const marks = read.marks;
  // A line of an email left out is named under "Left out", not as a line gone wrong.
  const notCounted = read.notCounted.filter((one) => !leftOut.some((name) => one.text.slice(1).trim().startsWith(`${name} | `)));
  if (stories.length === 0) throw new Error('the emails hold no stories to choose among');

  const brief = { ...settings, stories };
  const problem = deps.problem();
  if (problem) throw new Error(problem);
  if (!(await agreed(deps, `Choosing among ${plural(stories.length, 'story', 'stories')} with ${MODELS.map((model) => model.label).join(' and ')} will cost`, MODELS.map((model) => deps.estimate.choose(model.id, brief))))) {
    say('Nothing was sent, and nothing was written.');
    return { declined: true, failures: [], ok: false };
  }

  const choices = [];
  for (const model of MODELS) {
    say(`${model.label} chooses`);
    try {
      choices.push({ model, result: await deps.choose(model.id, brief) });
    } catch (error) {
      say(`${model.label} could not choose (${error.message})`);
      choices.push({ model, result: { failed: error.message, cost: null } });
    }
  }

  const storiesOf = (model, file) => (kept[model.key][file.name]?.stories ?? []).map((story) => ({ ...story, file: file.name }));
  const only = { haiku: [], sonnet: [] };
  let both = 0;
  for (const file of counted) {
    const matched = matchStories(storiesOf(MODELS[0], file), storiesOf(MODELS[1], file));
    both += matched.both;
    only.haiku.push(...matched.onlyFirst);
    only.sonnet.push(...matched.onlySecond);
  }
  const split = {
    both,
    models: MODELS.map((model) => ({
      model,
      only: only[model.key],
      found: counted.reduce((sum, file) => sum + storiesOf(model, file).length, 0),
      cost: counted.map((file) => kept[model.key][file.name]?.cost ?? null).reduce((sum, one) => (sum === null || one === null ? null : sum + one), 0),
    })),
  };

  write(folder, RESULT_FILE, resultText({ emails: counted.length, leftOut, stories, ratings: marks, notCounted, settings, split, choices, mode: deps.mode }));
  say(`Counted. Written to ${join(folder, RESULT_FILE)}`);
  return { declined: false, failures: choices.filter((one) => one.result.failed), ok: choices.every((one) => !one.result.failed) };
}

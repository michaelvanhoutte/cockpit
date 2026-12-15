//
// Tests set aside ("Tests: an unreliable test keeps turning main red until someone fixes it: set it aside the same
// day, and delete it after two weeks without a fix", issue 2354). The list is tests/set-aside.jsonl, one JSON object a
// line: { file, name, issue, since }. Both runners skip a listed test and say so, the nightly run counts how often it
// fails, and a session deletes it after two weeks.
//
// This file holds every rule over the list and the text it renders; reading the files and running anything is left to
// its callers (scripts/set-aside.mjs, scripts/set-aside-nightly.mjs, vitest-set-aside.mjs,
// playwright-set-aside.mjs). Standard library only and no filesystem, since CI's Scripts step runs
// `node --test scripts/lib/*.test.mjs` before any install.
//
// `file` is repo-relative with forward slashes. `name` is the full name with describe titles joined by ` > `, the form
// failed-tests.mjs records and CI prints; a Playwright test has no project, so it is set aside on desktop and phone both.
//

export const LIST_PATH = 'tests/set-aside.jsonl';

/** A test unfixed this many days after it was set aside is deleted. */
export const DELETE_AFTER_DAYS = 14;

/** The nights a ticket's count keeps. */
export const NIGHTS_KEPT = 14;

/** How often the nightly run runs each listed test. */
export const NIGHTLY_REPEATS = 20;

/** What a skipped test says, which both runners' reporters read back to find the tests they set aside. */
export const SET_ASIDE_NOTE = 'set aside, issue ';

/** What a test outside the list says in the nightly run, which runs the listed ones alone. */
export const NOT_LISTED_NOTE = 'not on the set-aside list';

const DAY = 86_400_000;
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

/** The day number of a `YYYY-MM-DD` date; `null` where it is not a real calendar date. */
function dayNumber(date) {
  if (typeof date !== 'string' || !ISO_DATE.test(date)) return null;
  const time = Date.parse(`${date}T00:00:00Z`);
  if (Number.isNaN(time) || new Date(time).toISOString().slice(0, 10) !== date) return null;
  return time / DAY;
}

/** `date` plus `days`, as `YYYY-MM-DD`. */
export function addDays(date, days) {
  return new Date((dayNumber(date) + days) * DAY).toISOString().slice(0, 10);
}

/** The day a test set aside on `since` is deleted if it is not fixed. */
export const deleteDate = (since) => addDays(since, DELETE_AFTER_DAYS);

/** Whole days from `from` to `to`, both `YYYY-MM-DD`. */
export const daysBetween = (from, to) => dayNumber(to) - dayNumber(from);

/**
 * The list's text as `{ entries, problems }`. A blank line is nothing; any other line that cannot be read is a problem
 * `{ line, message }`, with `line` counted from 1. Entries are the lines that could be read, each with its `line`.
 */
export function parseList(text) {
  const entries = [];
  const problems = [];
  String(text ?? '')
    .split(/\r?\n/)
    .forEach((raw, index) => {
      if (raw.trim() === '') return;
      const line = index + 1;
      const bad = (message) => problems.push({ line, message });
      let value;
      try {
        value = JSON.parse(raw);
      } catch {
        return bad('is not JSON');
      }
      if (value === null || typeof value !== 'object' || Array.isArray(value)) return bad('is not an object');
      if (typeof value.file !== 'string' || value.file === '') return bad('has no file');
      if (value.file.includes('\\') || value.file.startsWith('/')) return bad('names its file with backslashes or from the root: it is repo-relative with forward slashes');
      if (typeof value.name !== 'string' || value.name === '') return bad('has no name');
      if (!Number.isInteger(value.issue) || value.issue < 1) return bad('has no ticket: `issue` is the number of the issue that tracks it');
      if (dayNumber(value.since) === null) return bad('has no valid `since` date (YYYY-MM-DD)');
      entries.push({ file: value.file, name: value.name, issue: value.issue, since: value.since, line });
    });
  return { entries, problems };
}

/**
 * What a runner skips by: the entries, or none at all where any line could not be read, so that a list nobody can read
 * never hides a test. `problems` is what to warn about.
 */
export function usableList(text) {
  const { entries, problems } = parseList(text);
  return { entries: problems.length > 0 ? [] : entries, problems };
}

/** Warnings, one line each, for what `usableList` found; where the list file was missing, `missing` says so. */
export function listWarnings({ problems }, file, missing = false) {
  if (missing) return [`${file} could not be read, so no test is set aside.`];
  return problems.map((problem) => `${file} line ${problem.line} ${problem.message}, so no test is set aside.`);
}

const slashes = (path) => String(path).replace(/\\/g, '/');

/**
 * Whether the absolute or relative `path` is the entry's file: a path may carry the checkout's folder before the
 * repo-relative name, and a Windows separator.
 */
export function sameFile(path, file) {
  const normal = slashes(path);
  return normal === file || normal.endsWith(`/${file}`);
}

/** The entry for this test, or `undefined`. */
export function findEntry(entries, file, name) {
  return entries.find((entry) => entry.name === name && sameFile(file, entry.file));
}

/** The text a runner gives for skipping `entry`, which playwright-set-aside-reporter.mjs prints as it stands. */
export const skipNote = (entry) => `${SET_ASIDE_NOTE}${entry.issue}, since ${entry.since}`;

/** The entries that are two weeks old on `today`: their delete date has come. */
export function pastTwoWeeks(entries, today) {
  return entries.filter((entry) => daysBetween(entry.since, today) >= DELETE_AFTER_DAYS);
}

/** One entry as one line of a round's output. */
export const renderEntryLine = (entry) => `${entry.file}: ${entry.name} (issue ${entry.issue}, since ${entry.since})`;

/** The text a round prints about the list: its length always, and each test it set aside. `skipped` are entries. */
export function renderRound({ listed, skipped }) {
  if (listed === 0) return 'Set aside: nothing is on the list.';
  const head = `Set aside: ${listed} on the list, ${skipped.length} left out of this run.`;
  return [head, ...skipped.map((entry) => `  ${renderEntryLine(entry)}`)].join('\n');
}

// What in a test file names a test. A title is the first argument of describe, it, test or suite, with or without a
// modifier (`.only`, `.skip`, `.each(table)`, `.skipIf(flag)`); read from the source, since no runner is started.
const ROOTS = new Set(['describe', 'it', 'test', 'suite']);
const CHAIN_CALLS = new Set(['each', 'skipIf', 'runIf', 'for']);
const MODIFIERS = new Set(['each', 'skip', 'only', 'todo', 'skipIf', 'runIf', 'for', 'concurrent', 'sequential', 'fails', 'serial', 'parallel', 'describe', 'fixme', 'slow', 'fail']);
/** Stands for any text in a title that is filled in at run time. */
const ANY = '\uE000';

function decodeEscape(source, at) {
  const next = source[at + 1];
  const simple = { n: '\n', t: '\t', r: '\r', b: '\b', f: '\f', v: '\v', 0: '\0' };
  if (next === 'u') {
    if (source[at + 2] === '{') {
      const end = source.indexOf('}', at + 3);
      return { text: String.fromCodePoint(Number.parseInt(source.slice(at + 3, end), 16)), length: end + 1 - at };
    }
    return { text: String.fromCharCode(Number.parseInt(source.slice(at + 2, at + 6), 16)), length: 6 };
  }
  if (next === 'x') return { text: String.fromCharCode(Number.parseInt(source.slice(at + 2, at + 4), 16)), length: 4 };
  if (next === '\r' && source[at + 2] === '\n') return { text: '', length: 3 };
  if (next === '\n' || next === '\r') return { text: '', length: 2 };
  return { text: next in simple ? simple[next] : next, length: 2 };
}

/** Tokens of `source` that matter for finding titles: strings, words and punctuation. Comments are skipped. */
function tokenize(source) {
  const tokens = [];
  let at = 0;
  const previous = () => tokens[tokens.length - 1];
  while (at < source.length) {
    const ch = source[at];
    if (/\s/.test(ch)) {
      at += 1;
    } else if (source.startsWith('//', at)) {
      const end = source.indexOf('\n', at);
      at = end === -1 ? source.length : end;
    } else if (source.startsWith('/*', at)) {
      const end = source.indexOf('*/', at + 2);
      at = end === -1 ? source.length : end + 2;
    } else if (ch === "'" || ch === '"') {
      let text = '';
      let end = at + 1;
      let closed = false;
      while (end < source.length && source[end] !== '\n') {
        if (source[end] === '\\') {
          const escape = decodeEscape(source, end);
          text += escape.text;
          end += escape.length;
        } else if (source[end] === ch) {
          closed = true;
          break;
        } else {
          text += source[end];
          end += 1;
        }
      }
      // A quote that never closes on its line is text of a JSX child, not a string.
      if (closed) {
        tokens.push({ type: 'str', text, template: false });
        at = end + 1;
      } else {
        tokens.push({ type: 'punct', text: ch });
        at += 1;
      }
    } else if (ch === '`') {
      let text = '';
      let end = at + 1;
      let substituted = false;
      while (end < source.length && source[end] !== '`') {
        if (source[end] === '\\') {
          const escape = decodeEscape(source, end);
          text += escape.text;
          end += escape.length;
        } else if (source[end] === '$' && source[end + 1] === '{') {
          // Skips to the matching brace, however many strings and braces the expression holds.
          let depth = 1;
          end += 2;
          while (end < source.length && depth > 0) {
            if (source[end] === '{') depth += 1;
            else if (source[end] === '}') depth -= 1;
            end += 1;
          }
          text += ANY;
          substituted = true;
        } else {
          text += source[end];
          end += 1;
        }
      }
      tokens.push({ type: 'str', text, template: true, substituted });
      at = end + 1;
    } else if (ch === '/' && (tokens.length === 0 || (previous().type === 'punct' && !')]}'.includes(previous().text)) || (previous().type === 'id' && ['return', 'typeof', 'case'].includes(previous().text)))) {
      // A regular expression, which may hold a quote that must not open a string.
      let end = at + 1;
      let inClass = false;
      while (end < source.length && source[end] !== '\n') {
        if (source[end] === '\\') end += 1;
        else if (source[end] === '[') inClass = true;
        else if (source[end] === ']') inClass = false;
        else if (source[end] === '/' && !inClass) break;
        end += 1;
      }
      tokens.push({ type: 'punct', text: '/re/' });
      at = end + 1;
    } else if (/[A-Za-z_$]/.test(ch)) {
      let end = at + 1;
      while (end < source.length && /[\w$]/.test(source[end])) end += 1;
      tokens.push({ type: 'id', text: source.slice(at, end) });
      at = end;
    } else {
      tokens.push({ type: 'punct', text: ch });
      at += 1;
    }
  }
  return tokens;
}

/**
 * The words of the callee that ends at `tokens[end]`, as `{ words, last, each }`, or `null` where it is not describe, it,
 * test or suite (`regex.test(...)` and `test.step(...)` are not).
 */
function chainBefore(tokens, end) {
  const words = [];
  let at = end;
  for (;;) {
    if (tokens[at]?.type !== 'id') return null;
    words.unshift(tokens[at].text);
    if (tokens[at - 1]?.type === 'punct' && tokens[at - 1].text === '.') at -= 2;
    else break;
  }
  if (!ROOTS.has(words[0]) || !words.slice(1).every((word) => MODIFIERS.has(word))) return null;
  return { last: words[words.length - 1], each: words.includes('each') };
}

/** Where the callee ends that an opening parenthesis after `tokens[end]` calls: before its type arguments, as in `it.each<{ name: string }>(`. */
function calleeEnd(tokens, end) {
  const isMark = (at, text) => tokens[at]?.type === 'punct' && tokens[at].text === text;
  if (!isMark(end, '>')) return end;
  let depth = 0;
  for (let at = end; at >= 0; at -= 1) {
    if (isMark(at, '<')) depth -= 1;
    // The `>` of an arrow type closes nothing.
    else if (isMark(at, '>') && !isMark(at - 1, '=')) depth += 1;
    if (depth === 0) return at - 1;
  }
  return end;
}

/**
 * The titles a test file gives, as `{ text, each }`: `text` holds ANY where the title is filled in at run time, `each`
 * says it came from an `.each` call.
 */
export function titlesIn(source) {
  return titlesAmong(tokenize(source));
}

function titlesAmong(tokens) {
  // A template table, it.each`...`, is followed by the call that holds the title.
  tokens.forEach((token, index) => {
    if (token.type === 'str' && token.template && tokens[index - 1]?.type === 'id' && chainBefore(tokens, index - 1)?.last === 'each') token.tableOfEach = true;
  });
  // The kind of call each `(` opens, kept until its `)`, which carries it as `closes`.
  const stack = [];
  const titles = [];
  tokens.forEach((token, index) => {
    if (token.type !== 'punct') return;
    if (token.text === ')') {
      token.closes = stack.pop();
      return;
    }
    if (token.text !== '(') return;
    const callee = calleeEnd(tokens, index - 1);
    const before = tokens[callee];
    let kind = null;
    let each = false;
    if (before?.type === 'id') {
      const chain = chainBefore(tokens, callee);
      if (chain) {
        kind = CHAIN_CALLS.has(chain.last) ? 'chain' : 'title';
        each = chain.each;
      }
    } else if (before?.type === 'punct' && before.text === ')' && before.closes?.kind === 'chain') {
      kind = 'title';
      each = before.closes.each;
    } else if (before?.tableOfEach) {
      kind = 'title';
      each = true;
    }
    stack.push({ kind, each });
    const first = tokens[index + 1];
    const after = tokens[index + 2];
    if (kind === 'title' && first?.type === 'str' && (after?.text === ',' || after?.text === ')')) {
      titles.push({ text: first.template || each ? placeholdered(first.text, each) : first.text, each });
    }
  });
  return titles;
}

/** An `.each` title with its `$name`, `$a.b`, `%s` and `%d` parts as ANY. */
function placeholdered(text, each) {
  if (!each) return text;
  return text.replace(/\$[A-Za-z_][\w]*(?:\.[A-Za-z_]\w*)*|%[sdifjoOp#]/g, ANY).replace(/%%/g, '%');
}

const escapeRegExp = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Whether `text` can be what `title` printed, a title's ANY standing for any text. */
function titleMatches(title, text, written) {
  if (!title.text.includes(ANY)) return title.text === text;
  const literal = title.text.split(ANY);
  const pattern = new RegExp(`^${literal.map(escapeRegExp).join('[\\s\\S]*')}$`);
  if (!pattern.test(text)) return false;
  // A title with nothing in it but placeholders says nothing of its own: what it printed has to be written in the file.
  if (literal.every((part) => part === '')) return text !== '' && written(text);
  return true;
}

/**
 * Whether a table row's printed value is written in the file, given its tokens. Vitest prints a string value in quotes,
 * cut short with `…` when it is long, so both come off before it is looked for.
 */
function writtenIn(source, tokens) {
  const strings = tokens.filter((token) => token.type === 'str').map((token) => token.text);
  return (printed) => {
    const quoted = /^(['"`])([\s\S]*)\1$/.exec(printed);
    const value = quoted ? quoted[2].replace(/\\(['"`\\])/g, '$1') : printed;
    const cut = quoted && value.endsWith('…') ? value.slice(0, -1) : value;
    return source.includes(printed) || strings.some((text) => (cut === value ? text === value : text.startsWith(cut)));
  };
}

/**
 * Whether `name`, describe titles joined by ` > `, is the name of a test in `source`: each segment is the title of a
 * describe, it or test. A title can hold ` > ` itself, so the name is cut wherever a title fits rather than at every
 * ` > `.
 */
export function nameExistsIn(name, source) {
  const tokens = tokenize(source);
  const titles = titlesAmong(tokens);
  const written = writtenIn(source, tokens);
  const seen = new Map();
  const fits = (from) => {
    if (seen.has(from)) return seen.get(from);
    seen.set(from, false);
    let found = false;
    for (let end = from + 1; end <= name.length && !found; end += 1) {
      const last = end === name.length;
      if (!last && name.slice(end, end + 3) !== ' > ') continue;
      const segment = name.slice(from, end);
      if (!titles.some((title) => titleMatches(title, segment, written))) continue;
      found = last || fits(end + 3);
    }
    seen.set(from, found);
    return found;
  };
  return name !== '' && fits(0);
}

/** Whether a repo-relative path is a browser test. */
export const isWalk = (file) => /^tests\/e2e\/.+\.test\.ts$/.test(file);

/**
 * What is wrong with the list, as lines of text naming the line of the file: every line reads, its test exists and can
 * be set aside, and no test is on it twice. `read(path)` answers the text of a repo-relative file, or `null` where
 * there is none.
 */
export function checkList(text, read) {
  const { entries, problems } = parseList(text);
  const found = problems.map((problem) => `${LIST_PATH} line ${problem.line} ${problem.message}`);
  const listed = new Map();
  for (const entry of entries) {
    const where = `${LIST_PATH} line ${entry.line}`;
    const key = `${entry.file}\0${entry.name}`;
    if (listed.has(key)) {
      found.push(`${where} sets aside ${entry.file}: ${entry.name} again, which line ${listed.get(key)} already does`);
      continue;
    }
    listed.set(key, entry.line);
    const source = read(entry.file);
    if (source === null) {
      found.push(`${where} names ${entry.file}, which does not exist`);
      continue;
    }
    const reason = cannotBeSetAside(entry.file, read);
    if (reason) {
      found.push(`${where} names ${entry.file}, ${reason}`);
      continue;
    }
    if (!nameExistsIn(entry.name, source)) found.push(`${where} names "${entry.name}", which is no test in ${entry.file}`);
  }
  return found;
}

/** Why a file's tests cannot be set aside, or `null`: only Vitest tests and browser tests can, as only they have a runner hook and a nightly run. */
export function cannotBeSetAside(file, read) {
  if (isWalk(file)) return null;
  if (!/\.test\.[cm]?[jt]sx?$/.test(file)) return 'which is not a test file';
  if (/(^|\/)tests\/contract\//.test(file)) return 'a contract test, which no round or nightly run could skip or count';
  if (!/^(apps|packages|tools)\//.test(file)) return 'which no Vitest run covers: only Vitest tests and browser tests can be set aside';
  if (vitestRoot(file, (path) => read(path) !== null) === null) return 'which is not run by Vitest: only Vitest tests and browser tests can be set aside';
  return null;
}

/** The folder of the package whose Vitest configuration runs the file: the nearest one up from it, or `null`. `exists(path)` says whether a repo-relative file is there. */
export function vitestRoot(file, exists) {
  const parts = file.split('/');
  for (let depth = parts.length - 1; depth >= 1; depth -= 1) {
    const folder = parts.slice(0, depth).join('/');
    if (['ts', 'mjs', 'js', 'mts'].some((extension) => exists(`${folder}/vitest.config.${extension}`))) return folder;
  }
  return null;
}

/**
 * Where a package's Vitest tests run, as `{ where, args }`: the API's on Node and on Cloudflare's simulation, since
 * `main` runs them on the second and a test can fail now and then on one alone. Every other package has one place.
 */
export function vitestPlaces(folder, exists) {
  const simulation = 'vitest.simulation.config.ts';
  if (!exists(`${folder}/${simulation}`)) return [{ where: '', args: [] }];
  return [{ where: 'Node', args: [] }, { where: 'Cloudflare simulation', args: ['--config', simulation] }];
}

/**
 * What the nightly run runs: the listed Vitest tests grouped by the package that runs them (`packages`, a Map from the
 * package's folder to its entries) and the listed browser tests (`browserTests`).
 */
export function nightlyPlan(entries, exists) {
  const packages = new Map();
  const browserTests = [];
  for (const entry of entries) {
    if (isWalk(entry.file)) {
      browserTests.push(entry);
      continue;
    }
    const root = vitestRoot(entry.file, exists);
    if (root !== null) packages.set(root, [...(packages.get(root) ?? []), entry]);
  }
  return { packages, browserTests };
}

/** The ticket's title and body for a test set aside with no ticket yet, and the comment for one that has a ticket. */
export function renderTicket({ file, name, seen, unchecked, today }) {
  const lines = ticketLines({ file, name, seen, unchecked, today });
  return { title: `Set aside: ${name}`, body: lines.join('\n') };
}

export function renderComment({ file, name, seen, unchecked, today }) {
  return ticketLines({ file, name, seen, unchecked, today }).join('\n');
}

/** Text as a Markdown code span, so a name holding `<parent>` is shown rather than read as a tag. */
export function code(text) {
  const fence = '`'.repeat(Math.max(0, ...(text.match(/`+/g) ?? []).map((run) => run.length)) + 1);
  return fence === '`' ? `\`${text}\`` : `${fence} ${text} ${fence}`;
}

function ticketLines({ file, name, seen, unchecked, today }) {
  return [
    `The test ${code(name)} in ${code(file)} is set aside: it stops counting in every round.`,
    '',
    `- **No longer checked:** ${unchecked ?? `what ${code(name)} checks`}`,
    `- **How it was seen:** ${seen}`,
    `- **Set aside on:** ${today}`,
    `- **Deleted on:** ${deleteDate(today)}, with its line in \`${LIST_PATH}\`, if it is not fixed by then.`,
    '',
    `It still runs every night, ${NIGHTLY_REPEATS} times, and this ticket gets the count. To fix it, fix the test and remove its line from \`${LIST_PATH}\`.`,
  ];
}

const encode = (value) => Buffer.from(JSON.stringify(value)).toString('base64url');
const decode = (text) => JSON.parse(Buffer.from(text, 'base64url').toString('utf8'));

/** The hidden text a ticket's nightly comment starts with, which finds it again. */
export const nightlyMarker = (entry) => `<!-- cockpit-set-aside ${encode([entry.file, entry.name])} -->`;

const NIGHTS = /<!-- cockpit-set-aside-nights ([A-Za-z0-9_-]*) -->/;

/** The nights an earlier nightly comment holds, oldest first; none where it holds none or cannot be read. */
export function nightsIn(body) {
  const found = NIGHTS.exec(body ?? '');
  if (!found) return [];
  try {
    const nights = decode(found[1]);
    return Array.isArray(nights) ? nights : [];
  } catch {
    return [];
  }
}

/** `previous` with `night` added, a night already there replaced (a second run the same day), the last NIGHTS_KEPT kept. */
export function withNight(previous, night) {
  return [...previous.filter((one) => one.date !== night.date), night].slice(-NIGHTS_KEPT);
}

/** One night's count as a line: `2026-12-16: failed 3, passed 17, not run 0 of 20` per place it ran, or `not run` where it never did. */
export function renderNight(night) {
  const places = night.counts.map((count) => {
    const where = count.where ? `${count.where}: ` : '';
    if (count.failed + count.passed === 0) return `${where}not run (${count.notRun} of ${count.of})`;
    return `${where}failed ${count.failed}, passed ${count.passed}, not run ${count.notRun} of ${count.of}`;
  });
  return `- ${night.date}: ${places.join('; ')}`;
}

/** The nightly comment for one listed test: how often it failed on each of the last nights, and what to do once it is past two weeks. */
export function renderNightly({ entry, nights, today }) {
  const past = daysBetween(entry.since, today) >= DELETE_AFTER_DAYS;
  const verdict = past
    ? `This test was set aside on ${entry.since} and is past two weeks (it was due to be deleted on ${deleteDate(entry.since)}). A session should delete the test and its line in \`${LIST_PATH}\`.`
    : `This test was set aside on ${entry.since}. It is deleted on ${deleteDate(entry.since)} if it is not fixed by then.`;
  return [
    nightlyMarker(entry),
    `<!-- cockpit-set-aside-nights ${encode(nights)} -->`,
    `**Nightly count** for ${code(entry.name)} in ${code(entry.file)}`,
    '',
    verdict,
    '',
    `Each night the test runs ${NIGHTLY_REPEATS} times on its own. Counts per night, newest last:`,
    '',
    ...nights.map(renderNight),
  ].join('\n');
}

/**
 * What a night's Vitest runs did to each entry. `reports` are Vitest's JSON reports (one per run, `null` where a run
 * wrote none); the answer is `{ failed, passed, notRun, of }` for each entry, in order. A test the report does not name
 * did not run.
 */
export function countVitestRuns(entries, reports) {
  return entries.map((entry) => {
    const count = { failed: 0, passed: 0, notRun: 0, of: reports.length };
    for (const report of reports) {
      const status = (report?.testResults ?? [])
        .filter((file) => sameFile(file.name ?? '', entry.file))
        .flatMap((file) => file.assertionResults ?? [])
        .find((test) => [...(test.ancestorTitles ?? []), test.title].join(' > ') === entry.name)?.status;
      if (status === 'passed') count.passed += 1;
      else if (status === 'failed') count.failed += 1;
      else count.notRun += 1;
    }
    return count;
  });
}

/**
 * What a night's Playwright run (`--repeat-each`) did to each entry, per project in `projects`: `{ where, failed,
 * passed, notRun, of }` for each, `of` being `repeats`. A repeat the report does not hold did not run.
 */
export function countPlaywrightRun(entries, report, projects, repeats) {
  return entries.map((entry) =>
    projects.map((where) => {
      const count = { where, failed: 0, passed: 0, notRun: 0, of: repeats };
      const tests = [];
      const visit = (suite, file, titles) => {
        for (const spec of suite.specs ?? []) {
          if (sameFile(`tests/e2e/${file}`, entry.file) && [...titles, spec.title].join(' > ') === entry.name) {
            tests.push(...(spec.tests ?? []).filter((test) => test.projectName === where));
          }
        }
        for (const child of suite.suites ?? []) visit(child, file, [...titles, child.title]);
      };
      for (const fileSuite of report?.suites ?? []) visit(fileSuite, fileSuite.file ?? fileSuite.title ?? '', []);
      for (const test of tests) {
        if (test.status === 'expected') count.passed += 1;
        else if (test.status === 'unexpected' || test.status === 'flaky') count.failed += 1;
      }
      count.notRun = Math.max(0, repeats - count.passed - count.failed);
      return count;
    }),
  );
}

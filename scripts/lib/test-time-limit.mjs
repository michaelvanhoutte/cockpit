//
// The merge check's limit on test time ("Tests: limits on the number of tests are
// raised whenever they are reached: replace them with one limit on time that only
// the engineer raises", issue 2358). scripts/merge-recheck.mjs runs it on every
// merge, before anything is installed.
//
// The limit stands in apps/harness-monitor/src/test-time-limit.json. The Harness
// Monitor works out the last rounds' figures (`testTime` in its Cycle time
// answer); this reads them and decides:
//
// - **A pull request that raises the limit** is refused unless its body quotes the
//   engineer's decision, whatever the Monitor answers.
// - **Over the limit**, a pull request that changes the app is refused; one that
//   changes none goes on. A pull request that changes the app also goes on when its
//   body says it lowers the test time (`Lowers test time: <from> to <to>, <how>`),
//   so any change that makes the tests faster carries that line, one that changes
//   only tests included. Rounds pushed before the newest merged one with that line
//   no longer hold a feature, so the next feature goes on as soon as it merged.
// - **No answer, or fewer rounds than the limit asks for**: the merge goes on and
//   the output says the limit was not checked and why.
//
// Everything outside the decision (gh, git, the network) is an argument, so each
// rule is asserted by `node --test`.
//

export const LIMIT_FILE = 'apps/harness-monitor/src/test-time-limit.json';

/** The exit code of a refusal by this check; 1 means merge `main` in and fix, which does not apply here. */
export const REFUSED = 3;

const MINUTE = 60_000;

// ---- Reading a pull request's body

const BULLET = String.raw`^\s*(?:>\s*)*(?:(?:[-*+]|\d+[.)])\s+)?[*_]*`;
const PLACEHOLDER = /^(?:<[^>]*>|\[[^\]]*\]|\.{3}|…|\?+|todo|tbd|pending|n\/a)\.?$/i;
const real = (text) => text !== '' && !PLACEHOLDER.test(text);

/** The line saying the pull request makes the tests faster, `Lowers test time: <from> to <to>, <how>`, as `{ from, to, how }`; null where there is none or it is left as the template's placeholder. */
export function lowersLine(body) {
  const label = new RegExp(`${BULLET}lowers test time[*_]*\\s*:[*_]*\\s*(.*)$`, 'i');
  for (const line of String(body ?? '').split(/\r?\n/)) {
    const rest = label.exec(line)?.[1]?.trim();
    if (rest === undefined) continue;
    const match = /^(.+?)\s+to\s+(.+?),\s+(.+)$/i.exec(rest);
    if (!match) continue;
    const [from, to, how] = match.slice(1).map((part) => part.trim());
    if (real(from) && real(to) && real(how)) return { from, to, how };
  }
  return null;
}

/** The engineer's words from `Engineer's decision on the test time limit: "<their words>"`, straight or curly quotes and apostrophe; null where there are none. */
export function engineerDecision(body) {
  const label = new RegExp(`${BULLET}engineer['’]s decision on the test time limit[*_]*\\s*:[*_]*\\s*(.*)$`, 'i');
  for (const line of String(body ?? '').split(/\r?\n/)) {
    const rest = label.exec(line)?.[1]?.trim();
    if (rest === undefined) continue;
    const words = /^["“”](.*)["“”][.]?\s*$/.exec(rest)?.[1]?.trim();
    if (words !== undefined && real(words)) return words;
  }
  return null;
}

// ---- The limit file

/** The limit file's text as numbers, or null where it cannot be read. */
export function parseLimit(text) {
  try {
    const file = JSON.parse(text);
    const numbers = ['typicalMinutes', 'maximumMinutes', 'rounds', 'backendOrScreenTestSeconds', 'browserTestSeconds'];
    if (numbers.some((key) => typeof file[key] !== 'number') || Number.isNaN(Date.parse(file.countFrom))) return null;
    return file;
  } catch {
    return null;
  }
}

/** Whether a change from `before` to `after` raises the limit: a higher time, a later start, a different number of rounds, or the file added, removed or unreadable. Lowering is not a raise. */
export function raisesLimit(before, after) {
  const was = parseLimit(before ?? '');
  const now = parseLimit(after ?? '');
  if (was === null || now === null) return true;
  if (['typicalMinutes', 'maximumMinutes', 'backendOrScreenTestSeconds', 'browserTestSeconds'].some((key) => now[key] > was[key])) return true;
  return Date.parse(now.countFrom) > Date.parse(was.countFrom) || now.rounds !== was.rounds;
}

// ---- What a pull request changes

const isTest = (path) => path.split('/').includes('tests') || /\.test\.[^/]*$/.test(path);

/** Whether the paths change the app: anything under apps/ or packages/ that is not a test and not the Harness Monitor. */
export function changesApp(paths) {
  return paths.some((path) => /^(apps|packages)\//.test(path) && !path.startsWith('apps/harness-monitor/') && !isTest(path));
}

// ---- Asking the Harness Monitor

/**
 * The `testTime` of the Monitor's Cycle time answer for its smallest period, null where the answer has none; throws, saying why,
 * where there was no answer within 10 seconds.
 *
 * @param {string} address the Monitor's address
 * @param {typeof fetch} get
 */
export async function testTimeFromMonitor(address, get = fetch) {
  let response;
  try {
    response = await get(`${address.replace(/\/$/, '')}/cycle-time?format=json&period=7d`, { signal: AbortSignal.timeout(10_000), headers: { accept: 'application/json' } });
  } catch {
    throw new Error('the Harness Monitor gave no answer (ten seconds are allowed)');
  }
  if (!response.ok) throw new Error(`the Harness Monitor answered ${response.status}`);
  try {
    return (await response.json()).testTime ?? null;
  } catch {
    throw new Error('the Harness Monitor did not answer with JSON');
  }
}

// ---- The decision

const minutes = (ms) => (ms / MINUTE).toFixed(1);

/** The newest merged pull request whose body carries a valid `Lowers test time` line, from the closed pull requests GitHub lists (`{ number, title, merged_at, body }`); null where none. */
export function newestSpeedUp(closed) {
  return (
    closed
      .filter((pull) => pull.merged_at && lowersLine(pull.body))
      .sort((a, b) => Date.parse(b.merged_at) - Date.parse(a.merged_at))[0] ?? null
  );
}

/**
 * The whole decision. Resolves `{ pass, exit, message }`: `exit` 0 where the merge goes on, REFUSED where it is refused,
 * 2 where it could not be checked (the list of closed pull requests could not be read). Never throws for a refusal.
 *
 * @param {object} io everything outside the decision
 * @param {() => string | null} io.body the pull request's body, null where it could not be read
 * @param {() => string[]} io.changedPaths the paths the pull request changes
 * @param {(where: 'head' | 'main') => string | null} io.limitAt the limit file's text at the pull request's head or at origin/main, null where there is none
 * @param {() => Promise<object | null>} io.answer the Harness Monitor's `testTime`, null where it gave none; may throw with why
 * @param {() => Promise<object[]>} io.closedPulls recently updated closed pull requests into main; throws where it cannot be read
 * @param {(lastUnder: string | null) => Promise<{ tests: { name: string, increase: number }[], area: { name: string, increase: number } | null }>} io.whatGrew throws with why where it cannot be read
 */
export async function checkTestTime(io) {
  const body = io.body();
  const changed = io.changedPaths();
  const notes = [];
  const done = (pass, exit, message) => ({ pass, exit, message: [...notes, message].filter(Boolean).join('\n') });

  const mainText = io.limitAt('main');
  const headText = io.limitAt('head');
  let limit = parseLimit(mainText ?? '');
  if (changed.includes(LIMIT_FILE)) {
    if (raisesLimit(mainText, headText)) {
      const words = engineerDecision(body);
      if (words === null) {
        return done(
          false,
          REFUSED,
          `Refused: this pull request raises the limit on test time (${LIMIT_FILE}) and its body does not quote the engineer's decision. Only the engineer raises it; put their words in the body as:\n  Engineer's decision on the test time limit: "<their words>"`,
        );
      }
      notes.push(`The limit on test time is raised here, and the body quotes the engineer: "${words}"`);
    }
    limit = parseLimit(headText ?? '') ?? limit;
  }
  if (limit === null) return done(true, 0, `The test time limit was not checked: ${LIMIT_FILE} was not found.`);

  let testTime;
  try {
    testTime = await io.answer();
  } catch (error) {
    return done(true, 0, `The test time limit was not checked: ${error?.message ?? error}.`);
  }
  if (!testTime) return done(true, 0, 'The test time limit was not checked: the Harness Monitor gave no test time.');
  if (testTime.middleMs === null || testTime.slowestButOneMs === null) {
    return done(true, 0, `The test time limit was not checked: ${testTime.counted ?? 0} of ${limit.rounds} rounds are counted so far.`);
  }

  const middleOver = testTime.middleMs > limit.typicalMinutes * MINUTE;
  const slowestOver = testTime.slowestButOneMs > limit.maximumMinutes * MINUTE;
  const figures = `typical test round ${minutes(testTime.middleMs)} min of ${limit.typicalMinutes}, slowest but one ${minutes(testTime.slowestButOneMs)} min of ${limit.maximumMinutes}`;
  if (!middleOver && !slowestOver) return done(true, 0, `Test time is within its limit: ${figures}.`);

  if (!changesApp(changed)) return done(true, 0, `Test time is over its limit (${figures}); this pull request changes no app code, so it goes on.`);
  const lowers = lowersLine(body);
  if (lowers) return done(true, 0, `Test time is over its limit (${figures}); this pull request lowers it (${lowers.from} to ${lowers.to}, ${lowers.how}), so it goes on.`);

  let closed;
  try {
    closed = await io.closedPulls();
  } catch (error) {
    return { pass: false, exit: 2, message: `Could not check the test time limit: the closed pull requests could not be read (${error?.message ?? error}). Run it again.` };
  }
  const speedUp = newestSpeedUp(closed);
  if (speedUp && testTime.oldestPushedAt && Date.parse(speedUp.merged_at) > Date.parse(testTime.oldestPushedAt)) {
    return done(
      true,
      0,
      `Test time is over its limit (${figures}), and #${speedUp.number} (${speedUp.title}) lowered it after the oldest of those rounds was pushed, so this pull request goes on. The limit is checked again once ${limit.rounds} rounds have started since #${speedUp.number} merged.`,
    );
  }

  let grew;
  try {
    grew = await io.whatGrew(testTime.lastUnder ?? null);
  } catch (error) {
    grew = { error: error?.message ?? String(error) };
  }
  const growth = grew.error
    ? `What grew could not be read (${grew.error}).`
    : [
        grew.tests.length > 0 ? `The five tests that grew most since the tests were last within the limit:\n${grew.tests.map((t) => `  ${t.name}: ${(t.increase / 1000).toFixed(1)} s more`).join('\n')}` : 'No single test grew.',
        grew.area ? `The area that grew most: ${grew.area.name} (${(grew.area.increase / 1000).toFixed(1)} s more).` : '',
      ]
        .filter(Boolean)
        .join('\n');
  return done(
    false,
    REFUSED,
    [
      `Refused: test time is over its limit (${figures}), and this pull request changes the app.`,
      growth,
      `Bring the time down first: make tests faster, move them to a cheaper kind or remove them. Adding runners does not count. A pull request that does this carries the line "Lowers test time: <from> to <to>, <how>" in its body, even one that changes only tests; once it has merged, features go on. Only the engineer raises the limit (${LIMIT_FILE}) and decides on merging an urgent fix.`,
    ].join('\n'),
  );
}

// ---- What grew

const keyOf = (record) => `${record.file} › ${record.name}`;

/** Each test's time added up over its records (a browser test runs on two devices), by test. */
function totals(records) {
  const found = new Map();
  for (const record of records) {
    const key = keyOf(record);
    const at = found.get(key) ?? { name: key, area: record.area ?? record.file, ms: 0 };
    at.ms += record.ms;
    found.set(key, at);
  }
  return found;
}

/**
 * The five tests whose time grew most from `before` to `after` (a test only in `after` counts in full) and the area, the outer
 * describe, whose time grew most in all.
 *
 * @returns {{ tests: { name: string, increase: number }[], area: { name: string, increase: number } | null }}
 */
export function whatGrew(before, after) {
  const was = totals(before);
  const now = totals(after);
  const tests = [...now.values()]
    .map((test) => ({ name: test.name, increase: test.ms - (was.get(test.name)?.ms ?? 0) }))
    .filter((test) => test.increase > 0)
    .sort((a, b) => b.increase - a.increase || a.name.localeCompare(b.name))
    .slice(0, 5);
  const areas = new Map();
  for (const test of now.values()) areas.set(test.area, (areas.get(test.area) ?? 0) + test.ms);
  for (const test of was.values()) areas.set(test.area, (areas.get(test.area) ?? 0) - test.ms);
  const [name, increase] = [...areas].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0] ?? [];
  return { tests, area: name !== undefined && increase > 0 ? { name, increase } : null };
}

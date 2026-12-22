//
// Whether a pull request's record shows the reviews its change needs, and
// whether they still cover its last commit: the `Reviews` check
// (.github/workflows/reviews.yml). The levels come from `reviewsFor`
// (scripts/lib/what-changed.mjs) and the marks from the session record.
//
// **It catches a forgotten review, not a false record.** The session writes the
// record itself, and nothing here can tell whether a review was any good.
//
// `judgeReviews` decides and reads nothing. `branchHistory` answers its
// questions from git, treating the pull request as data: it is diffed, never
// checked out or run.
//

import { changeClass, isSecurityPath, isStoredDataPath, reviewsFor } from './what-changed.mjs';
import { readBlock, REVIEW_KINDS, REVIEW_LEVELS } from './session-record.mjs';

/** Changed lines after a review that need a new one: more than this many, or more than this share of what it read, whichever is larger. */
const FIX_LINES = 40;
const FIX_SHARE = 0.25;

const NAMES = { 'code-review': 'code review', 'security-review': 'security review' };

/** The nightly dependency update's own GitHub App. Only GitHub gives a login ending in `[bot]`. */
const DEPENDENCY_APP = 'cockpit-dependency-fixes[bot]';
const PACKAGE_FILE = /^(?:(?:.+\/)?package\.json|pnpm-lock\.yaml|pnpm-workspace\.yaml)$/;

/**
 * The verdict: `{ passed, lines }`, one line per missing review where it fails.
 *
 * `paths` is every path the pull request changes, `packages` the workspace's
 * `{ name, dir }[]`, `body` its description as it is now, `author` its
 * `{ login, type }`, and `history` what `branchHistory` returns.
 */
export function judgeReviews({ paths, packages, body, author, history }) {
  if (isDependencyUpdate(author, paths)) return { passed: true, lines: ['No local review: this is the nightly dependency update, and it changes only package files.'] };

  const needed = reviewsFor(changeClass({ paths, packages }));
  let marks = [];
  const lines = [];
  try {
    marks = readBlock(String(body ?? ''));
  } catch (error) {
    lines.push(`The session record cannot be read. ${error.message}`);
  }

  const missing = [
    missingReview({ kind: 'code-review', level: needed.codeReview, marks, packages, history }),
    needed.securityReview === null ? null : missingReview({ kind: 'security-review', level: needed.securityReview, marks, packages, history }),
  ].filter((line) => line !== null);
  if (missing.length > 0) return { passed: false, lines: [...lines, ...missing] };
  return { passed: true, lines: [`The record shows /code-review ${needed.codeReview}${needed.securityReview === null ? '' : ` and /security-review ${needed.securityReview}`} or higher, and they still cover the last commit.`] };
}

const isDependencyUpdate = (author, paths) => author?.login === DEPENDENCY_APP && author.type === 'Bot' && paths.length > 0 && paths.every((path) => PACKAGE_FILE.test(path));

const rank = (level) => REVIEW_LEVELS.indexOf(level);
const short = (commit) => commit.slice(0, 7);
const total = (changes) => changes.reduce((sum, { lines }) => sum + lines, 0);

/** The finished reviews of a record, oldest first: each end paired with the latest start of its kind and level not yet ended, so a review given up and started again counts from the second start. */
function finishedReviews(marks) {
  const open = [];
  const finished = [];
  for (const mark of marks) {
    if (!REVIEW_KINDS.includes(mark.kind) || !REVIEW_LEVELS.includes(mark.level)) continue;
    if (mark.phase === 'review-start') open.push(mark);
    if (mark.phase !== 'review-end') continue;
    const at = open.findLastIndex((start) => start.kind === mark.kind && start.level === mark.level);
    if (at === -1) continue;
    const [start] = open.splice(at, 1);
    finished.push({ kind: start.kind, level: start.level, commit: start.commit });
  }
  return finished;
}

/** The line for a review the pull request still needs, or `null` where the record covers it. */
function missingReview({ kind, level, marks, packages, history }) {
  const run = (why) => `Run /${kind} at ${level}: ${why}`;
  const name = NAMES[kind];

  const reviews = finishedReviews(marks).filter((review) => review.kind === kind);
  if (reviews.length === 0) {
    const started = marks.some((mark) => mark.phase === 'review-start' && mark.kind === kind);
    return run(started ? `a ${name} was started and never finished.` : `the record holds no ${name}.`);
  }
  const atLevel = reviews.filter((review) => rank(review.level) >= rank(level));
  if (atLevel.length === 0) return run(`the last ${name} ran at ${reviews.at(-1).level}, which is too low for this change.`);
  const dated = atLevel.filter((review) => review.commit !== undefined);
  if (dated.length === 0) return run(`the record does not say which commit the ${name} read.`);
  const full = dated.findLast((review) => history.has(review.commit));
  if (full === undefined) return run(`the commit the ${name} read, ${short(dated.at(-1).commit)}, is not one of this pull request's commits.`);

  // Documents and tests changed after a review need no recheck.
  const isProduct = ({ path }) => changeClass({ paths: [path], packages }).class === 'product';
  const since = history.changes(full.commit).filter(isProduct);
  const after = `after the ${name} of ${short(full.commit)}`;
  if (since.some(({ path }) => isStoredDataPath(path))) return run(`a stored-data path changed ${after}.`);
  const allowed = Math.max(FIX_LINES, Math.floor(history.size(full.commit) * FIX_SHARE));
  if (total(since) > allowed) return run(`${total(since)} lines changed ${after}, more than the ${allowed} a recheck may cover.`);

  if (kind === 'security-review') return since.some(({ path }) => isSecurityPath(path)) ? run(`a security path changed ${after}.`) : null;
  if (since.length === 0) return null;
  const rechecked = reviews.slice(reviews.indexOf(full) + 1).some((review) => review.commit !== undefined && history.has(review.commit) && history.changes(full.commit, review.commit).some(isProduct));
  return rechecked ? null : `Recheck the fixes with /${kind}: product code changed ${after}, and no ${name} read the change.`;
}

/**
 * What a pull request's commits changed, read from git. `git(args)` returns
 * stdout, `base` is `main` and `head` the pull request's last commit.
 *
 * Commits that came in from `main` count for nothing. A merge counts for what
 * somebody changed in it by hand, such as a resolved conflict: what git says
 * differs from the merge it would have made itself.
 */
export function branchHistory({ git, base, head }) {
  const commits = new Set(git(['rev-list', head, `^${base}`]).split('\n').filter(Boolean));
  // git compares a merge of three or more parents with nothing, so a change made by hand in one would go unseen.
  if (git(['rev-list', '--min-parents=3', head, `^${base}`]).trim() !== '') throw new Error('The pull request holds a merge of more than two branches at once, which cannot be compared with its parts.');

  const read = (args) => parseNumstat(git(args));
  const counted = ['--numstat', '--no-renames', '-z'];
  const cache = new Map();
  return {
    /** Whether `commit` is one of the pull request's own. */
    has: (commit) => commits.has(commit),
    /** `{ path, lines }` for each file each commit after `from` changed, up to `to`. */
    changes(from, to = head) {
      const key = `${from}..${to}`;
      if (!cache.has(key)) {
        const range = ['--format=', to, `^${from}`, `^${base}`, '--'];
        cache.set(key, [...read(['log', '--no-merges', ...counted, ...range]), ...read(['log', '--merges', '--remerge-diff', ...counted, ...range])]);
      }
      return cache.get(key);
    },
    /** How many lines the pull request changed as of `commit`. */
    size: (commit) => total(read(['diff', ...counted, `${base}...${commit}`, '--'])),
  };
}

/** `git --numstat -z` output as `{ path, lines }`, lines added plus removed. A binary file has no lines, and still names its path. */
function parseNumstat(stdout) {
  return stdout
    .split('\0')
    .map((entry) => /^\n*(\d+|-)\t(\d+|-)\t(.+)$/s.exec(entry))
    .filter((match) => match !== null)
    .map(([, added, removed, path]) => ({ path, lines: (Number(added) || 0) + (Number(removed) || 0) }));
}

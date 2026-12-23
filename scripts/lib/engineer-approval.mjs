//
// Whether a pull request has to wait for the engineer, and whether they said
// yes: the `Engineer approval` check (.github/workflows/engineer-approval.yml).
// The paths are `isApprovalPath`'s (scripts/lib/what-changed.mjs).
//
// **It catches a change nobody showed the engineer, not somebody working around
// it.** A session that uses the engineer's own GitHub login can approve too.
//
// `decide` and `verdict` decide and read nothing. `changedFiles` answers from
// git, treating the pull request as data: it is diffed, never checked out or run.
//

import { onlyAdds } from './additive-change.mjs';
import { isApprovalPath } from './what-changed.mjs';

/** The GitHub environment whose required reviewer is the engineer. */
export const ENVIRONMENT = 'engineer-approval';

/** The blob modes of a plain file, added or changed. */
const PLAIN = ['000000 100644', '100644 100644'];

/**
 * What the pull request needs: `{ answer, lines }`, the answer one of `none`
 * (no listed path), `draft` (listed, and not ready to be asked about),
 * `covered` (an earlier approval still holds) and `ask`.
 *
 * `changes` is what `changedFiles` returns, `read(path)` gives
 * `{ before, after }`, `register()` the text of the register's migrations on
 * `main`, and `earlier()` this branch's approved runs, newest first, each
 * `{ sha, changes() }`.
 */
export function decide({ draft, changes, read, register, earlier }) {
  // No files is a range git could not tell apart from an unreadable one.
  if (changes.length === 0) return { answer: 'ask', lines: ['No changed files could be read, so the engineer is asked.'] };

  const adds = (change) => PLAIN.includes(change.modes) && onlyAdds({ path: change.path, ...read(change.path), register: register() });
  const listed = changes.filter((change) => isApprovalPath(change.path) && !(mayOnlyAdd(change.path) && adds(change)));
  if (listed.length === 0) return { answer: 'none', lines: ['No approval needed: no listed path changed, or stored data was only added to.'] };

  const files = listed.map(({ path }) => path);
  if (draft) return { answer: 'draft', lines: ['The engineer is asked once this pull request is ready for review. These files need their approval:', ...files] };

  for (const run of earlier()) {
    const then = new Set(run.changes().map(({ key }) => key));
    if (listed.every(({ key }) => then.has(key))) return { answer: 'covered', lines: [`The engineer approved these files at ${run.sha.slice(0, 7)}, and they have not changed since:`, ...files] };
  }
  return { answer: 'ask', lines: ['These files need the engineer’s approval:', ...files] };
}

const mayOnlyAdd = (path) => path.startsWith('apps/api/migrations/') || path === 'apps/api/src/accounts/changes.ts';

/** Whether GitHub's review history of a run (`GET .../runs/<id>/approvals`) holds a yes for the environment. */
export const wasApproved = (reviews) => reviews.some((review) => review.state === 'approved' && (review.environments ?? []).some(({ name }) => name === ENVIRONMENT));

/**
 * The check itself: `{ passed, line }`. `decided` and `asked` are how those two
 * jobs ended, `answer` what the first said, and `reviews()` this run's review
 * history. GitHub makes an environment nobody created, with no reviewer, and
 * its job then runs unasked: so a job that ran is not yet an approval.
 */
export function verdict({ decided, answer, asked, reviews }) {
  if (decided !== 'success') return { passed: false, line: `Whether this needs an approval was not worked out (${decided}). Run the check again.` };
  if (answer === 'none') return { passed: true, line: 'No approval needed.' };
  if (answer === 'covered') return { passed: true, line: 'An earlier approval still holds.' };
  if (answer === 'draft') return { passed: false, line: 'Needs the engineer’s approval, and is asked for once the pull request is ready for review.' };
  if (answer !== 'ask') return { passed: false, line: `Whether this needs an approval is not known (${answer || 'no answer'}).` };
  if (asked !== 'success') return { passed: false, line: `Not approved: the request ended as ${asked}. Run the check again to ask once more.` };
  if (!wasApproved(reviews())) return { passed: false, line: `Nobody was asked: the environment ${ENVIRONMENT} has no required reviewer. Set it up as docs/deployment.md says, then run the check again.` };
  return { passed: true, line: 'The engineer approved.' };
}

/**
 * Every file the pull request changes at `head`, from
 * `git diff --raw -z`: `{ path, modes, key }`. The key names the file with its
 * content before and after, so two commits with the same key for a file ask
 * the engineer the same question about it.
 */
export function changedFiles({ git, base, head }) {
  const parts = git(['diff', '--raw', '--no-abbrev', '--no-renames', '-z', `${base}...${head}`, '--']).split('\0');
  const files = [];
  for (let at = 0; at + 1 < parts.length; at += 2) {
    const match = /^:(\d{6} \d{6}) [0-9a-f]+ [0-9a-f]+ [A-Z]$/.exec(parts[at]);
    if (match === null) throw new Error('git listed a change in a form this check does not know.');
    files.push({ path: parts[at + 1], modes: match[1], key: `${parts[at]} ${parts[at + 1]}` });
  }
  return files;
}

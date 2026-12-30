//
// Finds code that deletes or restructures stored data in a file the engineer is
// not asked about: one that is neither on the approval list nor one of its
// exceptions (both in scripts/lib/what-changed.mjs). risky-code.test.mjs runs it
// over the whole repository.
//
// **It reads text and knows the forms below, no others.** It does not see a
// delete written through the query builder (`tx.delete(items)`), SQL put
// together from pieces, or in an excepted file a statement swapped for another.
// The review is asked about those (REVIEW.md).
//

/** What follows a name that is called, `?.(` included. */
const CALLED = '(?=\\s*(?:\\?\\.)?\\()';

const RISKY = new RegExp(
  [
    'DELETE\\s+FROM\\b',
    'DROP\\s+(?:TABLE|COLUMN)\\b',
    'ALTER\\s+TABLE\\b',
    'TRUNCATE\\s+TABLE\\b',
    'REPLACE\\s+INTO\\b',
    // Full wipes that are not SQL: an account's store, stored files, a browser's database, a class with every store it holds.
    `deleteAll${CALLED}`,
    `ATTACHMENTS\\s*[?!]?\\.\\s*delete${CALLED}`,
    `deleteDatabase${CALLED}`,
    'deleted_classes\\b',
  ]
    .map((form) => `\\b${form}`)
    .join('|'),
  'gi',
);

/** Documents, throwaway experiments and tests: nothing in them reaches stored data. */
const NOT_READ = /^(?:docs|poc)\/|(?:^|\/)tests?\/|\.test\.[^/]+$|\.md$/;

/**
 * `text` without its comments. Only one that starts its line is taken out: a
 * `/*` further on can stand in a text (`'/v1/*'`), and reading it as a comment
 * would hide the code after it.
 */
function withoutComments(path, text) {
  if (path.endsWith('.sql')) return text.replace(/^[ \t]*--.*$/gm, '');
  if (/\.(?:ya?ml|sh|py|toml)$/.test(path)) return text.replace(/^[ \t]*#.*$/gm, '');
  return text.replace(/^[ \t]*\/\*[^]*?\*\//gm, '').replace(/^[ \t]*\/\/.*$/gm, '');
}

/** The risky statements in a file, in the order they stand. A file with a null byte is not text. */
function riskyIn(path, text) {
  if (text === null || text.includes('\0')) return [];
  return (withoutComments(path, text).match(RISKY) ?? []).map((found) => found.replace(/\s+/g, ' '));
}

const LIST = 'scripts/lib/what-changed.mjs';
const statements = (count) => `${count} statement${count === 1 ? '' : 's'}`;

/**
 * What is wrong, one line for each file, and nothing where all is well.
 * `read(path)` gives a file's text, or `null` where there is none.
 */
export function unwatchedCode({ files, read, isListed, exceptions }) {
  const excepted = new Set(exceptions.map(({ path }) => path));
  const unwatched = files.flatMap((path) => {
    if (NOT_READ.test(path) || isListed(path) || excepted.has(path)) return [];
    const found = riskyIn(path, read(path));
    if (found.length === 0) return [];
    return [
      `${path} has ${statements(found.length)} that can delete or restructure stored data (${[...new Set(found)].join(', ')}). ` +
        `Add it to APPROVAL_PATHS, or to APPROVAL_EXCEPTIONS with \`statements: ${found.length}\` and the reason in \`why\`, both in ${LIST}.`,
    ];
  });
  const wrong = exceptions.flatMap(({ path, statements: said, why }, at) => {
    const problem = () => {
      if (exceptions.findIndex((other) => other.path === path) !== at) return 'is named twice. Remove one.';
      if (path.endsWith('/')) return 'must name one file, not a folder.';
      const text = read(path);
      if (text === null) return 'names a file that no longer exists. Remove it, or name the new file.';
      if (isListed(path)) return 'is not needed, since the file is on the list. Remove it.';
      const held = riskyIn(path, text).length;
      if (held === 0) return 'is not needed, since the file holds no such statement. Remove it.';
      if (typeof why !== 'string' || why.trim() === '') return 'needs a reason in `why`.';
      if (held !== said) return `is out of date: the file holds ${statements(held)}, and it says ${said}. Check what changed, then correct the count and the reason, or list the file.`;
      return null;
    };
    const what = problem();
    return what === null ? [] : [`The exception for ${path} in ${LIST} ${what}`];
  });
  return [...unwatched, ...wrong];
}

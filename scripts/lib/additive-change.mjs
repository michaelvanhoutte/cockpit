//
// Whether a change to stored data only adds: a new table, a nullable column, or
// an index that is not unique on a table that was already there. Such a change
// needs no approval from the engineer (scripts/lib/engineer-approval.mjs).
//
// **It recognises, and answers no to the rest.** The account store's changes
// are TypeScript and the register's are SQL, and both are read as text, never
// run. A form nobody listed here costs the engineer a click, where a wrong yes
// would let a rewrite of stored data through unseen. It does not see a rewrite
// hidden in a helper of another file.
//

const REGISTER = 'apps/api/migrations/';
const ACCOUNT_CHANGES = 'apps/api/src/accounts/changes.ts';

/**
 * Whether the change of `path` from `before` to `after` only adds. Either is
 * `null` where the file is not there on that side. `register` is the text of
 * every migration the register already has, as one string.
 */
export function onlyAdds({ path, before, after, register }) {
  if (after === null) return false;
  // What drizzle-kit keeps for itself. A deploy applies the `.sql` files alone.
  if (/^apps\/api\/migrations\/meta\/[^/]+\.json$/.test(path)) return true;
  if (path.startsWith(REGISTER)) {
    if (before !== null || !/^[^/]+\.sql$/.test(path.slice(REGISTER.length))) return false;
    const statements = migrationStatements(after);
    return statements !== null && additive(statements, register);
  }
  if (path !== ACCOUNT_CHANGES || before === null) return false;
  const statements = addedStatements(unixLines(before), unixLines(after));
  return statements !== null && additive(statements, before);
}

const unixLines = (text) => text.replaceAll('\r\n', '\n');

const QUOTED = /'[^']*'|"[^"]*"|`[^`]*`/g;

/**
 * A migration file's statements, or `null` where a comment is anywhere but on
 * a line of its own, or a quote is open at the end of a line: what looks like a
 * comment on the next line would then be text, and SQL after it would run unread.
 * A `$` anywhere is `null` too: wrangler splits a file itself, and reads `$'` as
 * the start of a longer text, so it can run what stands in a comment here.
 */
function migrationStatements(text) {
  if (text.includes('$')) return null;
  const lines = unixLines(text)
    .split('--> statement-breakpoint')
    .join(';')
    .split('\n')
    .filter((line) => !line.trimStart().startsWith('--'));
  if (lines.some((line) => /['"`[]/.test(line.replace(QUOTED, '')))) return null;
  const sql = lines.join('\n');
  if (sql.includes('--') || sql.includes('/*')) return null;
  return sql.split(';').map((statement) => statement.trim()).filter(Boolean);
}

/**
 * The SQL of the changes `after` adds to the account store's list, or `null`
 * where it does anything else. Each new change and its line in the list are
 * taken out again, and what is left has to be `before`: so an edit to anything
 * that was there, a shipped change above all, is never read as adding. The line
 * has to be in the list itself, after every change that was named there.
 */
function addedStatements(before, after) {
  const declaration = /^const ([A-Z][A-Z0-9_]*): Change = \{$/;
  const had = new Set(before.split('\n').map((line) => declaration.exec(line)?.[1]).filter(Boolean));
  const lines = after.split('\n');
  const statements = [];
  for (let at = 0; at < lines.length; at += 1) {
    const name = declaration.exec(lines[at])?.[1];
    if (name === undefined || had.has(name)) continue;
    const end = lines.indexOf('};', at);
    const start = commentStart(lines, at);
    const found = end === -1 ? null : changeStatements(lines.slice(at + 1, end).join('\n'), before);
    if (found === null || start === null) return null;
    const listed = placeInList(lines, name, had);
    if (listed === -1) return null;
    statements.push(...found);
    lines.splice(start, end - start + 1);
    lines.splice(listed > end ? listed - (end - start + 1) : listed, 1);
    at = -1;
  }
  const kept = (all) => all.filter((line) => line.trim() !== '').join('\n');
  return kept(lines) === kept(before.split('\n')) ? statements : null;
}

/** The line that lists the new change `name`, or -1 where it is not in the list after the changes that `had` names. */
function placeInList(lines, name, had) {
  const opens = lines.findIndex((line, at) => line === '  return [' && lines[at - 1]?.startsWith('export function accountChanges('));
  const closes = lines.indexOf('  ];', opens);
  if (opens === -1 || closes === -1) return -1;
  const list = lines.slice(opens, closes);
  const last = list.findLastIndex((line) => had.has(/^ {4}([A-Z][A-Z0-9_]*),$/.exec(line)?.[1]));
  const at = list.indexOf(`    ${name},`, last + 1);
  return at === -1 ? -1 : opens + at;
}

/** The first line of the comment that ends above line `at`, `at` itself where there is none, and `null` for one that is not plainly a comment. */
function commentStart(lines, at) {
  if (lines[at - 1]?.trim().endsWith('*/') !== true) return at;
  if (/^\/\*\*((?!\*\/).)*\*\/$/.test(lines[at - 1])) return at - 1;
  if (lines[at - 1] !== ' */') return null;
  for (let line = at - 2; line >= 0; line -= 1) {
    if (/^\/\*\*((?!\*\/).)*$/.test(lines[line])) return line;
    if (!/^ \*((?!\*\/).)*$/.test(lines[line])) return null;
  }
  return null;
}

const NAME = /\s*name: '([a-z0-9-]+)',\s*statements: \[/y;
const STATEMENT = /\s*\{\s*sql:\s*(?:'([^'\\\n]*)'|"([^"\\\n]*)"|`((?:[^`\\]|\\`)*)`),?\s*\}\s*(?:,|(?=\]))/y;
const CLOSE = /\s*\],?\s*$/y;
/** The one helper a new table's definition may call: it writes the rule that a column holds an instant. */
const TIMESTAMP_RULE = /\$\{timestampCheck\('\w+', '\w+'\)\}/g;

/** The statements of one change, from what stands between its braces; `null` where it holds more than a name and plain SQL. */
function changeStatements(body, before) {
  const take = (pattern, from) => {
    pattern.lastIndex = from;
    return pattern.exec(body);
  };
  const name = take(NAME, 0);
  if (name === null || before.includes(`'${name[1]}'`)) return null;
  let at = name[0].length;
  const statements = [];
  for (let found = take(STATEMENT, at); found !== null; found = take(STATEMENT, at)) {
    const template = found[3]?.replace(TIMESTAMP_RULE, 'CHECK (1)').replaceAll('\\`', '`');
    if (template?.includes('${')) return null;
    statements.push((found[1] ?? found[2] ?? template).trim());
    at += found[0].length;
  }
  return statements.length > 0 && take(CLOSE, at) !== null ? statements : null;
}

const ID = '(?:`(\\w+)`|"(\\w+)"|(\\w+))';
const NEW_TABLE = new RegExp(`^CREATE TABLE (?:IF NOT EXISTS )?${ID} ?\\(.*\\)(?: STRICT)?$`, 'i');
const NEW_COLUMN = new RegExp(`^ALTER TABLE ${ID} ADD (?:COLUMN )?${ID} (?:text|integer|real|numeric|blob)$`, 'i');
// Plain columns and plain tests alone: SQLite works an expression out for every row that is there, and one row it fails on stops the change.
const PLAIN = '(?:`\\w+`|"\\w+"|\\w+)';
const TEST = `${PLAIN}(?:\\.${PLAIN})? (?:IS (?:NOT )?NULL|= (?:'[^']*'|\\d+))`;
const NEW_INDEX = new RegExp(`^CREATE (UNIQUE )?INDEX (?:IF NOT EXISTS )?${ID} ON ${ID} ?\\( ?${PLAIN}(?: (?:ASC|DESC))?(?: ?, ?${PLAIN}(?: (?:ASC|DESC))?)* ?\\)(?: WHERE ${TEST}(?: AND ${TEST})*)?$`, 'i');

/** Tables made outside the two files read here: the account store's own record of its changes, wrangler's, SQLite's and Cloudflare's. */
const MADE_ELSEWHERE = /^(?:account_changes|d1_migrations|sqlite_.*|_.*)$/i;

/** Whether every statement only adds. `existing` is the text of what was there: a table it names anywhere is not a new one. */
function additive(statements, existing) {
  const created = new Set();
  return (
    statements.length > 0 &&
    statements.every((statement) => {
      const sql = statement.replace(/\s+/g, ' ');
      if (/;|--|\/\*/.test(sql)) return false;
      const table = NEW_TABLE.exec(sql);
      if (table !== null) {
        const name = table.slice(1, 4).find(Boolean);
        if (MADE_ELSEWHERE.test(name) || new RegExp(`\\b${name}\\b`, 'i').test(existing)) return false;
        created.add(name.toLowerCase());
        return true;
      }
      if (NEW_COLUMN.test(sql)) return true;
      const index = NEW_INDEX.exec(sql);
      if (index === null) return false;
      return index[1] === undefined || created.has(index.slice(5, 8).find(Boolean).toLowerCase());
    })
  );
}

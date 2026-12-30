import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

import { unwatchedCode } from './risky-code.mjs';
import { APPROVAL_EXCEPTIONS, isApprovalPath } from './what-changed.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const NEW = 'apps/api/src/new.ts';

/** What the check says about `files`, a map of path to text, with nothing listed but `listed`. */
const judge = (files, exceptions = [], listed = []) =>
  unwatchedCode({ files: Object.keys(files), read: (path) => files[path] ?? null, isListed: (path) => listed.includes(path), exceptions });

describe('Code that deletes or restructures stored data is on the approval list, or a named exception', () => {
  it('holds for every code file in the repository', () => {
    // Untracked files too, so a new file is judged before it is committed.
    const files = execFileSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard'], { cwd: root, encoding: 'utf8', maxBuffer: 1 << 26 }).split('\0').filter(Boolean);
    assert.ok(files.length > 1000);
    const read = (path) => {
      const file = join(root, path);
      return existsSync(file) && statSync(file).isFile() ? readFileSync(file, 'utf8') : null;
    };
    const found = unwatchedCode({ files, read, isListed: isApprovalPath, exceptions: APPROVAL_EXCEPTIONS });
    assert.equal(found.length, 0, `\n${found.join('\n')}`);
  });

  const risky = [
    ['rows deleted', NEW, "db.prepare('DELETE FROM items WHERE id = ?');"],
    ['rows deleted, in small letters over two lines', NEW, 'sql`delete\n  from items`;'],
    ['a table dropped', NEW, 'sql.exec(`DROP TABLE IF EXISTS "items"`);'],
    ['a table dropped in a private method on one line', NEW, "  #wipe() { this.sql.exec('DROP TABLE items'); }"],
    ['a column dropped', 'apps/other/migrations/0001.sql', '-- Unused.\nALTER TABLE items DROP COLUMN title;'],
    ['a table altered', NEW, "sql.exec('ALTER TABLE items RENAME TO things');"],
    ['a table emptied', NEW, "sql.exec('TRUNCATE TABLE items');"],
    ['rows replaced', NEW, "db.prepare('INSERT OR REPLACE INTO items VALUES (?)');"],
    ['an account’s store emptied', NEW, 'await this.ctx.storage.deleteAll();'],
    ['stored attachments deleted', NEW, 'await env.ATTACHMENTS.delete(keys);'],
    ['stored attachments deleted where there may be no store', NEW, 'await env.ATTACHMENTS?.delete(keys);'],
    ['stored attachments deleted, in a call over two lines', NEW, 'await env.ATTACHMENTS\n  .delete(keys);'],
    ['an account’s store emptied where the call may not exist', NEW, 'await storage.deleteAll?.();'],
    ['the browser’s own database deleted', 'apps/web/src/new.ts', 'indexedDB.deleteDatabase(name);'],
    ['a class that holds accounts removed', 'apps/new/wrangler.jsonc', '{ "migrations": [{ "tag": "v3", "deleted_classes": ["AccountStore"] }] }'],
    ['rows deleted by a workflow of another tool', 'tools/new/run.yml', 'run: wrangler d1 execute cockpit --command "DELETE FROM items"'],
    ['rows deleted after a text that looks like the start of a comment', NEW, "app.use('/v1/*', gate);\nsql.exec('DELETE FROM items');\n/** The end. */"],
  ];
  for (const [situation, path, text] of risky) {
    it(`${situation}: refused`, () => {
      const [line, ...rest] = judge({ [path]: text });
      assert.deepEqual(rest, []);
      assert.ok(line.startsWith(`${path} has `), line);
      assert.match(line, /APPROVAL_PATHS.*APPROVAL_EXCEPTIONS.*reason.*scripts\/lib\/what-changed\.mjs/s);
      assert.deepEqual(judge({ [path]: text }, [], [path]), [], 'a listed file passes');
    });
  }

  const harmless = [
    ['code that only reads', NEW, "db.prepare('SELECT * FROM items WHERE deleted_at IS NULL');"],
    ['a comment that names such a statement', NEW, '// Never DROP TABLE here.\n/**\n * DELETE FROM items would lose it.\n */\nexport const x = 1;'],
    ['a migration that only adds', 'apps/other/migrations/0001.sql', '-- No DROP TABLE.\nCREATE TABLE items (id text);'],
    ['a test', 'apps/api/tests/integration/new.test.ts', "sql.exec('DELETE FROM items');"],
    ['a document', 'docs/new.md', 'DELETE FROM items'],
    ['a throwaway experiment', 'poc/new/index.ts', "sql.exec('DELETE FROM items');"],
    ['a file that cannot be read as text', 'apps/web/public/new.png', '\0DROP TABLE items'],
  ];
  for (const [situation, path, text] of harmless) it(`${situation}: passes`, () => assert.deepEqual(judge({ [path]: text }), []));
});

describe('An exception says only what is true', () => {
  const TEXT = "sql.exec('DELETE FROM a');\nsql.exec('DELETE FROM b');";
  const why = 'Only removes rows older than 12 months.';
  const says = (exception, files = { [NEW]: TEXT }, listed = []) => judge(files, [exception], listed).join('\n');

  it('its count and a reason: passes', () => assert.equal(says({ path: NEW, statements: 2, why }), ''));

  const wrong = [
    ['no reason', { path: NEW, statements: 2 }, /needs a reason/],
    ['an empty reason', { path: NEW, statements: 2, why: '  ' }, /needs a reason/],
    ['a statement added since', { path: NEW, statements: 1, why }, /holds 2 .* says 1/],
    ['a statement removed since', { path: NEW, statements: 3, why }, /holds 2 .* says 3/],
    ['no count', { path: NEW, why }, /holds 2 .* says undefined/],
    ['a file that is gone', { path: 'apps/api/src/gone.ts', statements: 1, why }, /gone\.ts.* no longer exists/],
    ['a folder', { path: 'apps/api/src/', statements: 2, why }, /one file, not a folder/],
  ];
  for (const [situation, exception, message] of wrong) it(`${situation}: refused`, () => assert.match(says(exception), message));

  it('a file that needs none: refused', () => {
    assert.match(says({ path: NEW, statements: 1, why }, { [NEW]: 'export const x = 1;' }), /not needed/);
    assert.match(says({ path: NEW, statements: 2, why }, { [NEW]: TEXT }, [NEW]), /not needed.*on the list/s);
  });
  it('the same file twice: refused', () => {
    assert.match(judge({ [NEW]: TEXT }, [{ path: NEW, statements: 2, why }, { path: NEW, statements: 2, why }]).join('\n'), /named twice/);
  });
});

describe('The list guards itself', () => {
  it('its file, the check on it and their tests wait for the engineer', () => {
    for (const path of ['scripts/lib/what-changed.mjs', 'scripts/lib/risky-code.mjs', 'scripts/lib/risky-code.test.mjs', 'scripts/lib/engineer-approval.test.mjs']) assert.ok(isApprovalPath(path), path);
  });
});

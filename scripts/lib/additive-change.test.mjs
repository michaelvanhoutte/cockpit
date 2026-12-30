import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

import { onlyAdds } from './additive-change.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const CHANGES = 'apps/api/src/accounts/changes.ts';
const MIGRATION = 'apps/api/migrations/0099_new.sql';
const REGISTER = 'CREATE TABLE `users` (`id` text PRIMARY KEY NOT NULL) STRICT;';

/** The account store's list as it was: one shipped change on `items`. */
const BEFORE = `import { x } from './x.js';

export function accountChanges(accountId: string): readonly Change[] {
  return [
    OLD_CHANGE,
    // Always last.
    demo(accountId),
  ];
}

/** Shipped. */
const OLD_CHANGE: Change = {
  name: '0001-old-change',
  statements: [{ sql: 'CREATE TABLE \`items\` (\`id\` text)' }],
};

const after = 1;
`;
const listed = (text) => text.replace('    OLD_CHANGE,\n', '    OLD_CHANGE,\n    NEW_CHANGE,\n');
const declared = (statements, comment = '/**\n * New. Expand only.\n */\n') => `${comment}const NEW_CHANGE: Change = {\n  name: '0002-new-change',\n  statements: [${statements}],\n};\n\n`;
const inserted = (block) => listed(BEFORE).replace('const after = 1;', `${block}const after = 1;`);
/** The list with one new change that holds these statements. */
const withSql = (...sql) => inserted(declared(sql.map((one) => `\n    { sql: ${JSON.stringify(one)} },`).join('') + '\n  '));

const accountAdds = (after, before = BEFORE) => onlyAdds({ path: CHANGES, before, after, register: REGISTER });
const migrationAdds = (after, { path = MIGRATION, before = null } = {}) => onlyAdds({ path, before, after, register: REGISTER });

const NEW_TABLE = 'CREATE TABLE IF NOT EXISTS `notes` (`id` text PRIMARY KEY NOT NULL, `item_id` text NOT NULL, FOREIGN KEY (`item_id`) REFERENCES `items`(`id`) ON DELETE restrict) STRICT';

const STATEMENTS = [
  { situation: 'a new table with a foreign key', sql: [NEW_TABLE], adds: true },
  { situation: 'a new table with its indexes, a unique one included', sql: [NEW_TABLE, 'CREATE UNIQUE INDEX `notes_item` ON `notes` (`item_id`)', 'CREATE INDEX `notes_id` ON `notes` (`id`)'], adds: true },
  { situation: 'a new nullable column', sql: ['ALTER TABLE `items` ADD COLUMN `colour` text'], adds: true },
  { situation: 'an index that is not unique on a table that was there', sql: ['CREATE INDEX IF NOT EXISTS `items_colour` ON `items` (`colour`) WHERE `colour` IS NOT NULL'], adds: true },
  { situation: 'a unique index on a table that was there', sql: ['CREATE UNIQUE INDEX `items_colour` ON `items` (`colour`)'] },
  { situation: 'an index on several columns, for some rows', sql: ["CREATE INDEX `i` ON `items` (`id`,`colour` DESC) WHERE `items`.`colour` = 'red' AND id IS NOT NULL"], adds: true },
  { situation: 'an index that works something out for every row', sql: ["CREATE INDEX `i` ON `items` (json_extract(`id`, '$.a'))"] },
  { situation: 'an index whose condition works something out for every row', sql: ["CREATE INDEX `i` ON `items` (`id`) WHERE json_extract(`id`, '$.a') = 1"] },
  { situation: 'a table that was there', sql: ['CREATE TABLE IF NOT EXISTS `items` (`id` text)'] },
  { situation: 'the table that records which changes ran', sql: ['CREATE TABLE IF NOT EXISTS `account_changes` (`id` text)'] },
  { situation: 'a table of wrangler’s', sql: ['CREATE TABLE IF NOT EXISTS `d1_migrations` (`id` text)'] },
  { situation: 'a column that may not be empty', sql: ["ALTER TABLE `items` ADD COLUMN `colour` text DEFAULT 'red' NOT NULL"] },
  { situation: 'a column with a rule', sql: ['ALTER TABLE `items` ADD COLUMN `colour` text CHECK(colour IS NOT NULL)'] },
  { situation: 'rows updated', sql: ["UPDATE `items` SET `colour` = 'red'"] },
  { situation: 'rows deleted', sql: ['DELETE FROM `items`'] },
  { situation: 'rows copied', sql: [NEW_TABLE, 'INSERT INTO `notes` SELECT * FROM `items`'] },
  { situation: 'a new table filled from another', sql: ['CREATE TABLE `copy` AS SELECT * FROM `items`'] },
  { situation: 'a table dropped', sql: ['DROP TABLE `items`'] },
  { situation: 'a table renamed', sql: ['ALTER TABLE `items` RENAME TO `things`'] },
  { situation: 'a column renamed', sql: ['ALTER TABLE `items` RENAME COLUMN `id` TO `key`'] },
  { situation: 'a column dropped', sql: ['ALTER TABLE `items` DROP COLUMN `id`'] },
  { situation: 'a trigger, which nothing here knows', sql: ['CREATE TRIGGER t AFTER INSERT ON `items` BEGIN SELECT 1; END'] },
  { situation: 'a setting, which nothing here knows', sql: ['PRAGMA foreign_keys = OFF'] },
  { situation: 'one addition beside a rewrite', sql: ['ALTER TABLE `items` ADD COLUMN `colour` text', 'DELETE FROM `items`'] },
  { situation: 'a rewrite behind a comment', sql: ['CREATE INDEX `i` ON `items` (`id`) /* */ ; DELETE FROM `items` WHERE (1)'] },
];

describe('A stored-data change that only adds needs no approval, and any other does', () => {
  for (const { situation, sql, adds = false } of STATEMENTS) {
    it(`${situation}: ${adds ? 'only adds' : 'asks'}, in an account’s store and in the register`, () => {
      assert.equal(accountAdds(withSql(...sql)), adds);
      // The register's own tables, since a table is new only where its store never had it.
      assert.equal(migrationAdds(`-- Why.\n${sql.join(';--> statement-breakpoint\n').replaceAll('items', 'users')};\n`), adds);
    });
  }
});

describe('In an account’s store, only a whole new change counts as adding', () => {
  const column = "{ sql: 'ALTER TABLE `items` ADD COLUMN `colour` text' }";
  const cases = [
    { situation: 'one written on a single line, with Windows line ends', after: inserted(declared(column)).replaceAll('\n', '\r\n'), adds: true },
    { situation: 'one without a comment', after: inserted(declared(column, '')), adds: true },
    { situation: 'a new table whose rule comes from the timestamp helper', after: inserted(declared("{\n sql: `CREATE TABLE \\`notes\\` (\n\\`at\\` text,\n${timestampCheck('notes', 'at')}\n) STRICT`,\n }")), adds: true },
    { situation: 'any other helper', after: inserted(declared('{ sql: `CREATE TABLE \\`notes\\` (${somethingElse()})` }')) },
    { situation: 'a table rebuilt', after: inserted(declared("{ rebuild: { table: 'items', definition: '' } }")) },
    { situation: 'a column dropped by a step', after: inserted(declared("{ dropColumn: { table: 'items', column: 'id' } }")) },
    { situation: 'bound values', after: inserted(declared("{ sql: 'ALTER TABLE `items` ADD COLUMN `colour` text', params: [1] }")) },
    { situation: 'a change with more than a name and statements', after: inserted(declared(column)).replace("name: '0002-new-change',", "name: '0002-new-change',\n  leavesAlone: x,") },
    { situation: 'a change under a name already used', after: inserted(declared(column)).replace('0002-new-change', '0001-old-change') },
    { situation: 'a change that is never listed', after: BEFORE.replace('const after', `${declared(column)}const after`) },
    { situation: 'a change listed inside the SQL of a shipped one', after: inserted(declared(column)).replace('    NEW_CHANGE,\n', '').replace("name: '0001-old-change',\n", "name: '0001-old-change',\n    NEW_CHANGE,\n") },
    { situation: 'a change listed before a shipped one', after: inserted(declared(column)).replace('    OLD_CHANGE,\n    NEW_CHANGE,\n', '    NEW_CHANGE,\n    OLD_CHANGE,\n') },
    { situation: 'a change listed twice', after: inserted(declared(column)).replace('    NEW_CHANGE,\n', '    NEW_CHANGE,\n    NEW_CHANGE,\n') },
    { situation: 'a shipped change edited', after: BEFORE.replace('`id` text)', '`id` integer)') },
    { situation: 'a shipped change edited beside a new one', after: inserted(declared(column)).replace('CREATE TABLE \`items\`', 'CREATE TABLE \`item\`') },
    { situation: 'a shipped change removed from the list', after: BEFORE.replace('    OLD_CHANGE,\n', '') },
    { situation: 'other code beside a new change', after: `${inserted(declared(column))}const more = 1;\n` },
    { situation: 'code hidden behind the comment of a new change', after: inserted(declared(column, '/**\n * New. */ run(); /*\n */\n')) },
    { situation: 'the file deleted', after: null },
  ];
  for (const { situation, after, adds = false } of cases) {
    it(`${situation}: ${adds ? 'only adds' : 'asks'}`, () => assert.equal(accountAdds(after), adds));
  }

  it('reads the real list: what it holds today is no change, and one more column only adds', () => {
    const real = readFileSync(join(root, CHANGES), 'utf8').replaceAll('\r\n', '\n');
    const last = '    // Always last,';
    assert.equal(real.split(last).length, 2, 'the list says which change stays last');
    const more = `${real.replace(last, `    TRIED_BY_A_TEST,\n${last}`)}\nconst TRIED_BY_A_TEST: Change = {\n  name: '9999-tried-by-a-test',\n  statements: [{ sql: 'ALTER TABLE \`panels\` ADD COLUMN \`tried\` text' }],\n};\n`;
    assert.equal(accountAdds(more, real), true);
    assert.equal(accountAdds(more.replace('ADD COLUMN', 'DROP COLUMN'), real), false);
  });
});

describe('In the register, only a new migration file counts as adding', () => {
  const sql = 'ALTER TABLE `users` ADD `colour` text;\n';
  it('a new file only adds, and so does what drizzle-kit keeps beside it', () => {
    assert.equal(migrationAdds(sql), true);
    assert.equal(migrationAdds('{}', { path: 'apps/api/migrations/meta/_journal.json', before: '{ }' }), true);
  });
  it('a migration edited or removed asks', () => {
    assert.equal(migrationAdds(sql, { before: `${sql}-- more` }), false);
    assert.equal(migrationAdds(null, { before: sql }), false);
  });
  it('a row deletion between two lines that only look like comments asks', () => {
    assert.equal(migrationAdds("CREATE TABLE `a` (`x` text DEFAULT '\n--'); DELETE FROM users; CREATE TABLE `b` (`y` text DEFAULT '\n');\n"), false);
    assert.equal(migrationAdds("CREATE TABLE `a` (`x` text DEFAULT \"'\" '\n--'); DELETE FROM users; CREATE TABLE `b` (`y` text DEFAULT \"'\" '\n');\n"), false);
  });
  it('a row deletion in a comment that wrangler would run, after a `$` it reads as the start of a text, asks', () => {
    assert.equal(migrationAdds("CREATE TABLE t (b text);\n-- ' ; DELETE FROM users;\nCREATE TABLE u (c text);\n"), true);
    assert.equal(migrationAdds("CREATE TABLE t (b$'text');\n-- ' ; DELETE FROM users;\nCREATE TABLE u (c text);\n"), false);
  });
  it('an empty file, another kind of file, and SQL behind a comment on its line ask', () => {
    assert.equal(migrationAdds('-- Nothing.\n'), false);
    assert.equal(migrationAdds(sql, { path: 'apps/api/migrations/0099_new.js' }), false);
    assert.equal(migrationAdds('ALTER TABLE `users` ADD `colour` text -- note\n;'), false);
  });
});

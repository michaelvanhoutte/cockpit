import { afterEach, beforeAll, beforeEach, describe, expect, inject, it, vi } from 'vitest';
import { SELF, applyD1Migrations, env, runInDurableObject } from 'cloudflare:test';
import worker, { AccountStore } from '../../../src/worker.js';
import { readyMadeAccountsUsed } from '../../node/ready-made-account.js';
import { runner } from '../claude-chat.js';
import { ACCOUNT_NAME, WORKSPACE_ID, asUser, inStoreAsItIs, seedRegister, startFromEmpty, storeNamed } from '../seed.js';

/**
 * What holds the stand-in for Cloudflare (`tests/node`) to Cloudflare's own
 * simulation: these run on both before every merge (`tests/on-cloudflare.ts`), so
 * a case here that passes on one and not on the other is the stand-in having
 * drifted. A part of Cloudflare the stand-in learns to imitate gets a case here.
 */
const onTheSimulation = navigator.userAgent === 'Cloudflare-Workers';

const store = () => storeNamed(ACCOUNT_NAME);

/** Runs `work` on the account's own storage, as the account's own code would. */
const inStorage = <T>(work: (storage: DurableObjectStorage) => T | Promise<T>) => runInDurableObject(store(), (_instance, state) => work(state.storage as unknown as DurableObjectStorage));

const shortWait = { timeout: 15_000, interval: 25 };
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

beforeAll(async () => {
  await applyD1Migrations(env.DB, inject('migrations'));
  await startFromEmpty();
  await seedRegister();
});

/** Asked for where a case needs it and not everywhere, since it is most of what a case here costs on the simulation. */
const eachOnAFreshAccount = () =>
  beforeEach(async () => {
    await startFromEmpty();
    await seedRegister();
  });

afterEach(() => {
  vi.restoreAllMocks();
});

describe('Accounts', () => {
  describe('a change to an account that fails halfway is not kept at all', () => {
    eachOnAFreshAccount();

    /** A change writing a row, a setting and a time to wake, whose two halves can each be made to fail. */
    const changing = (halves: { inner: 'fails' | 'holds'; outer: 'fails' | 'holds' }) =>
      inStorage(async (storage) => {
        storage.sql.exec('CREATE TABLE IF NOT EXISTS notes (name text PRIMARY KEY)');
        const write = (name: string) => {
          storage.sql.exec('INSERT INTO notes (name) VALUES (?)', name);
          storage.kv.put(name, { written: true });
        };
        const failed: string[] = [];
        const half = (name: string, ends: 'fails' | 'holds', work: () => void) => {
          try {
            storage.transactionSync(() => {
              work();
              if (ends === 'fails') throw new Error(`the ${name} half failed`);
            });
          } catch (error) {
            failed.push((error as Error).message);
          }
        };
        half('outer', halves.outer, () => {
          write('outer');
          half('inner', halves.inner, () => {
            write('inner');
            void storage.setAlarm(Date.now() + 3_600_000); // clock-ok: an alarm is set by the real clock, and this one is never reached
          });
        });
        const alarm = await storage.getAlarm();
        await storage.deleteAlarm();
        return { failed, rows: storage.sql.exec('SELECT name FROM notes ORDER BY name').toArray().map((row) => row.name), kept: [...storage.kv.list()].map(([key]) => key), wakes: alarm !== null };
      });

    it.each([
      { situation: 'both halves hold', inner: 'holds', outer: 'holds', kept: ['inner', 'outer'], wakes: true, failed: [] },
      { situation: 'only the inner half fails', inner: 'fails', outer: 'holds', kept: ['outer'], wakes: false, failed: ['the inner half failed'] },
      { situation: 'the outer half fails after the inner one held', inner: 'holds', outer: 'fails', kept: [], wakes: false, failed: ['the outer half failed'] },
    ] as const)('$situation', async ({ inner, outer, kept, wakes, failed }) => {
      expect(await changing({ inner, outer })).toEqual({ failed, rows: kept, kept, wakes });
    });

    it('one that leaves a row pointing at nothing is refused as it ends, and the account works on', async () => {
      await inStorage((storage) => {
        storage.sql.exec('CREATE TABLE parents (id text PRIMARY KEY); CREATE TABLE children (id text PRIMARY KEY, parent text REFERENCES parents (id))');
      });
      const child = "INSERT INTO children (id, parent) VALUES ('child', 'parent')";

      await expect(inStorage((storage) => void storage.sql.exec(child))).rejects.toThrow('FOREIGN KEY constraint failed: SQLITE_CONSTRAINT (extended: SQLITE_CONSTRAINT_FOREIGNKEY)');
      await expect(
        inStorage((storage) => {
          storage.sql.exec('PRAGMA defer_foreign_keys = ON');
          storage.sql.exec("INSERT INTO children (id, parent) VALUES ('loose', 'nobody')");
        }),
      ).rejects.toThrow('constraints were violated: FOREIGN KEY constraint failed');
      await inStorage((storage) => {
        storage.sql.exec('PRAGMA defer_foreign_keys = ON');
        storage.sql.exec(child);
        storage.sql.exec("INSERT INTO parents (id) VALUES ('parent')");
      });

      expect(await inStorage((storage) => storage.sql.exec('SELECT id FROM children').toArray())).toEqual([{ id: 'child' }]);
    });
  });

  describe('an account takes and answers what Cloudflare does', () => {
    const asked = (sql: string, ...values: unknown[]) => inStorage((storage) => storage.sql.exec(sql, ...(values as string[])).toArray());

    it.each([
      { situation: 'nothing', value: undefined, reads: null },
      { situation: 'yes', value: true, reads: 'true' },
      { situation: 'a whole number', value: 3, reads: 3 },
      { situation: 'no number at all', value: NaN, reads: null },
    ])('$situation is kept as $reads', async ({ value, reads }) => {
      expect(await asked('SELECT ? AS held', value)).toEqual([{ held: reads }]);
    });

    it('bytes come back as bytes', async () => {
      const [row] = await asked('SELECT ? AS held', new Uint8Array([1, 2, 3]).subarray(1));
      expect(row!.held).toBeInstanceOf(ArrayBuffer);
      expect([...new Uint8Array(row!.held as ArrayBuffer)]).toEqual([2, 3]);
    });

    const many = (count: number, of: string) => Array.from({ length: count }, () => of);
    it.each([
      { situation: 'more values than one statement takes', sql: `SELECT ${many(101, '?').join(', ')}`, values: many(101, 'x'), says: 'too many SQL variables' },
      { situation: 'fewer values than it names', sql: 'SELECT ?, ?', values: ['x'], says: 'Wrong number of parameter bindings for SQL query.' },
      { situation: 'more lists joined than one statement takes', sql: many(6, 'SELECT 1').join(' UNION ALL '), values: [], says: 'too many terms in compound SELECT' },
      { situation: 'a search longer than one may be', sql: 'SELECT ? LIKE ?', values: ['x', 'y'.repeat(51)], says: 'LIKE or GLOB pattern too complex' },
      { situation: 'a transaction of its own', sql: 'BEGIN', values: [], says: 'please use the state.storage.transaction()' },
      { situation: 'a table nobody made', sql: 'SELECT * FROM nowhere', values: [], says: 'no such table: nowhere' },
      { situation: 'Cloudflare’s own settings', sql: 'PRAGMA user_version', values: [], says: 'not authorized' },
    ])('$situation is refused', async ({ sql, values, says }) => {
      await expect(asked(sql, ...values)).rejects.toThrow(says);
    });

    it('a table cannot go while a list is still being read from it, and can once the list is done', async () => {
      await inStorage((storage) => {
        storage.sql.exec("CREATE TABLE notes (name text); INSERT INTO notes VALUES ('one'), ('two')");
        const reading = storage.sql.exec('SELECT name FROM notes ORDER BY rowid');
        expect(reading.next().value).toEqual({ name: 'one' });
        expect(() => storage.sql.exec('DROP TABLE notes')).toThrow('database table is locked: SQLITE_LOCKED');
        expect(reading.toArray()).toEqual([{ name: 'two' }]);
        storage.sql.exec('DROP TABLE notes');
      });
      await expect(asked('SELECT name FROM notes')).rejects.toThrow('no such table: notes');
    });
  });

  describe('what is read from an account can be changed without changing the account', () => {
    /** What the account refused with. Taken by `then`, since the simulation reports a refusal `expect().rejects` waits on as one nobody handled. */
    const refusal = (answering: Promise<unknown>) => answering.then(() => null, (error: unknown) => error);

    it('a list of Workspaces read from it', async () => {
      const read = async () => {
        const opened = await store().workspaces(ACCOUNT_NAME);
        if (opened.status !== 'ok') throw new Error(JSON.stringify(opened));
        return opened.value as unknown as { name: string }[];
      };
      const before = structuredClone(await read());
      const held = await read();
      held[0]!.name = 'changed by the reader';
      held.push({ name: 'added by the reader' });

      expect(await read()).toEqual(before);
    });

    it('a setting it keeps', async () => {
      const read = await inStorage((storage) => {
        const given = { seen: ['one'] };
        storage.kv.put('setting', given);
        given.seen.push('two');
        (storage.kv.get('setting') as typeof given).seen.push('three');
        return storage.kv.get('setting');
      });
      expect(read).toEqual({ seen: ['one'] });
    });

    it('what it is asked with, changed while the account is still to answer', async () => {
      let received: unknown;
      vi.spyOn(AccountStore.prototype, 'workspaces').mockImplementation(((given: unknown) => {
        received = given;
        return { given };
      }) as never);
      const given = { names: ['one'], at: new Date('2026-12-15T10:00:00.000Z'), none: undefined };

      const answering = (store() as unknown as { workspaces(given: unknown): Promise<{ given: unknown }> }).workspaces(given);
      given.names.push('two');
      const answer = await answering;

      expect(received).toStrictEqual({ names: ['one'], at: new Date('2026-12-15T10:00:00.000Z'), none: undefined });
      expect(answer.given).not.toBe(received);
    });

    it('an error it answers with, which is no longer the account’s own kind but still says what it was', async () => {
      class OwnError extends Error {
        override name = 'OwnError';
        code = 7;
      }
      vi.spyOn(AccountStore.prototype, 'workspaces').mockImplementation(() => {
        throw new OwnError('it would not');
      });

      const caught = await refusal(store().workspaces(ACCOUNT_NAME));

      expect(caught).toBeInstanceOf(Error);
      expect(caught).not.toBeInstanceOf(OwnError);
      expect(caught).toMatchObject({ name: 'OwnError', message: 'it would not', code: 7, remote: true });
    });

    it('what cannot be copied is refused', async () => {
      class Own {
        held = 1;
      }
      vi.spyOn(AccountStore.prototype, 'workspaces').mockImplementation((() => new Own()) as never);
      expect(await refusal(store().workspaces(ACCOUNT_NAME))).toMatchObject({ name: 'DataCloneError', message: expect.stringContaining('Could not serialize object of type "Own"') });
    });

    it('a question it has no answer to is refused', async () => {
      expect(await refusal((store() as unknown as { unheardOf(): Promise<void> }).unheardOf())).toMatchObject({ name: 'TypeError', message: 'The RPC receiver does not implement "unheardOf".' });
    });
  });

  describe('an account is woken once, at the time last set, or not at all', () => {
    /** When each wake came, in milliseconds after `arrange` was called. */
    const wakes = (answer: () => void = () => {}) => {
      const started = performance.now();
      const at: number[] = [];
      vi.spyOn(AccountStore.prototype, 'alarm').mockImplementation(async () => {
        at.push(performance.now() - started);
        answer();
      });
      return at;
    };
    const soon = (ms: number) => Date.now() + ms; // clock-ok: an alarm goes off by the real clock, which is what is under test

    it.each([
      { situation: 'set', first: 200, then: null, wakes: 1 },
      { situation: 'set, then moved later', first: 100, then: 500, wakes: 1 },
      { situation: 'set, then moved sooner', first: 60_000, then: 200, wakes: 1 },
      { situation: 'set, then cleared', first: 200, then: 'cleared', wakes: 0 },
    ] as const)('$situation', async ({ first, then, wakes: expected }) => {
      const woken = wakes();
      await inStorage(async (storage) => {
        await storage.setAlarm(soon(first));
        if (then === 'cleared') await storage.deleteAlarm();
        else if (then !== null) await storage.setAlarm(soon(then));
      });
      await pause(1_000);

      expect(woken).toHaveLength(expected);
      if (typeof then === 'number') expect(woken[0]).toBeGreaterThan(then - 50);
      expect(await inStorage((storage) => storage.getAlarm())).toBeNull();
    });

    it('again where what it was woken for failed', async () => {
      let failures = 1;
      const woken = wakes(() => {
        if (failures-- > 0) throw new Error('not this time');
      });
      await inStorage((storage) => storage.setAlarm(soon(100)));

      await vi.waitFor(() => expect(woken).toHaveLength(2), shortWait);
      await pause(500);
      expect(woken).toHaveLength(2);
    });
  });

  describe('work left for later that asks for another try gets one', () => {
    it('with the same words, until it is done', async () => {
      const tries: { body: unknown; attempts: number }[] = [];
      vi.spyOn(worker, 'queue').mockImplementation((async (batch: MessageBatch) => {
        for (const message of batch.messages) {
          tries.push({ body: message.body, attempts: message.attempts });
          if (message.attempts < 3) message.retry();
          else message.ack();
        }
      }) as never);
      const job = { kind: 'a job nobody reads', at: new Date('2026-12-15T10:00:00.000Z') };

      await env.ENRICHMENT.send(job as never);
      job.kind = 'changed after it was sent';

      const body = { kind: 'a job nobody reads', at: '2026-12-15T10:00:00.000Z' };
      await vi.waitFor(() => expect(tries).toHaveLength(3), shortWait);
      expect(tries).toEqual([1, 2, 3].map((attempts) => ({ body, attempts })));
    });

    it('four times in all where it never is', async () => {
      const tries: number[] = [];
      vi.spyOn(worker, 'queue').mockImplementation((async (batch: MessageBatch) => {
        tries.push(...batch.messages.map((message) => message.attempts));
        throw new Error('not this time either');
      }) as never);

      await env.ENRICHMENT.send({ kind: 'a job that always fails' } as never);

      await vi.waitFor(() => expect(tries).toEqual([1, 2, 3, 4]), shortWait);
      await pause(1_500);
      expect(tries).toEqual([1, 2, 3, 4]);
    });
  });

  describe('a file is as it was stored, and then gone', () => {
    const listed = async () => (await env.ATTACHMENTS.list({ prefix: 'stand-in/' })).objects.map((file) => file.key);

    it('stored, read, listed and removed', async () => {
      const bytes = new Uint8Array([1, 2, 3]);
      await env.ATTACHMENTS.put('stand-in/b', bytes, { httpMetadata: { contentType: 'image/png' }, customMetadata: { name: 'a picture' } });
      await env.ATTACHMENTS.put('stand-in/a', 'words');
      bytes.fill(9);

      const read = await env.ATTACHMENTS.get('stand-in/b');
      expect(read).toMatchObject({ key: 'stand-in/b', size: 3, customMetadata: { name: 'a picture' }, httpMetadata: { contentType: 'image/png' } });
      expect([...new Uint8Array(await read!.arrayBuffer())]).toEqual([1, 2, 3]);
      await expect(read!.arrayBuffer()).rejects.toThrow(TypeError);
      expect(await env.ATTACHMENTS.head('stand-in/b')).toMatchObject({ size: 3, etag: '5289df737df57326fcdd22597afb1fac' });
      expect(await listed()).toEqual(['stand-in/a', 'stand-in/b']);

      await env.ATTACHMENTS.delete(['stand-in/a', 'stand-in/b']);
      expect(await env.ATTACHMENTS.get('stand-in/b')).toBeNull();
      expect(await env.ATTACHMENTS.head('stand-in/b')).toBeNull();
      expect(await listed()).toEqual([]);
    });

    it('listed a page at a time', async () => {
      await Promise.all(['1', '2', '3'].map((name) => env.ATTACHMENTS.put(`stand-in/${name}`, name)));
      const first = await env.ATTACHMENTS.list({ prefix: 'stand-in/', limit: 2 });
      const rest = await env.ATTACHMENTS.list({ prefix: 'stand-in/', ...(first.truncated ? { cursor: first.cursor } : {}) });

      expect(first.objects.map((file) => file.key)).toEqual(['stand-in/1', 'stand-in/2']);
      expect(first.truncated).toBe(true);
      expect(rest.objects.map((file) => file.key)).toEqual(['stand-in/3']);
      expect(rest.truncated).toBe(false);
      await env.ATTACHMENTS.delete(['stand-in/1', 'stand-in/2', 'stand-in/3']);
    });

    it('one that does not say how long it is is refused', async () => {
      const endless = new ReadableStream({
        start(controller) {
          controller.enqueue(new Uint8Array([1]));
          controller.close();
        },
      });
      await expect(env.ATTACHMENTS.put('stand-in/stream', endless as never)).rejects.toThrow('must have a known length');
    });
  });

  describe('of changes to who may sign in, all are kept or none', () => {
    eachOnAFreshAccount();

    const names = async () => (await env.DB.prepare("SELECT id FROM tenants WHERE id LIKE 'stand-in%' ORDER BY id").all<{ id: string }>()).results.map((row) => row.id);
    const adding = (id: string) => env.DB.prepare('INSERT INTO tenants (id, name, created_at) VALUES (?, ?, ?)').bind(id, id, '2026-12-15T10:00:00.000Z');

    it.each([
      { situation: 'both hold', ids: ['stand-in-1', 'stand-in-2'], kept: ['stand-in-1', 'stand-in-2'], says: null },
      { situation: 'the second fails', ids: ['stand-in-1', 'stand-in-1'], kept: [], says: 'D1_ERROR: UNIQUE constraint failed: tenants.id: SQLITE_CONSTRAINT (extended: SQLITE_CONSTRAINT_PRIMARYKEY)' },
    ])('$situation', async ({ ids, kept, says }) => {
      const saving = env.DB.batch(ids.map(adding));
      if (says) await expect(saving).rejects.toThrow(says);
      else expect((await saving).map((each) => each.meta.changes)).toEqual([1, 1]);
      expect(await names()).toEqual(kept);
    });

    it('one given nothing where it needs a value is refused before it is sent', () => {
      expect(() => env.DB.prepare('SELECT ?').bind(undefined)).toThrow("D1_TYPE_ERROR: Type 'undefined' not supported for value 'undefined'");
    });

    it('yes and no are kept as 1 and 0, and bytes come back as numbers', async () => {
      expect(await env.DB.prepare('SELECT ? AS yes, ? AS no, ? AS bytes').bind(true, false, new Uint8Array([1, 2])).first()).toEqual({ yes: 1, no: 0, bytes: [1, 2] });
    });

    it('one that finds nobody answers nothing', async () => {
      expect(await env.DB.prepare('SELECT id FROM tenants WHERE id = ?').bind('stand-in-nobody').first('id')).toBeNull();
    });
  });

  describe('what a connected app is let in by is kept until it is taken away or its time is up', () => {
    it('kept, read, listed and taken away', async () => {
      const inAnHour = Math.floor(Date.now() / 1000) + 3_600; // clock-ok: the key store counts its time by the real clock
      await env.OAUTH_KV.put('stand-in:b', JSON.stringify({ held: 1 }), { metadata: { name: 'b' }, expirationTtl: 3_600 });
      await env.OAUTH_KV.put('stand-in:a', 'words');

      expect(await env.OAUTH_KV.get('stand-in:b', 'json')).toEqual({ held: 1 });
      expect(await env.OAUTH_KV.get('stand-in:a')).toBe('words');
      const { keys, list_complete: whole } = await env.OAUTH_KV.list({ prefix: 'stand-in:' });
      expect(keys).toEqual([{ name: 'stand-in:a' }, { name: 'stand-in:b', metadata: { name: 'b' }, expiration: expect.any(Number) }]);
      expect(Math.abs(keys[1]!.expiration! - inAnHour)).toBeLessThan(60);
      expect(whole).toBe(true);

      await env.OAUTH_KV.delete('stand-in:a');
      expect(await env.OAUTH_KV.get('stand-in:a')).toBeNull();
    });

    it('a time too short to keep is refused', async () => {
      await expect(env.OAUTH_KV.put('stand-in:short', 'words', { expirationTtl: 59 })).rejects.toThrow('Expiration TTL must be at least 60.');
    });
  });

  describe('a request arrives as Cloudflare hands it over', () => {
    const arriving = async (init: RequestInit & { cf?: unknown }) => {
      const arrived: { length: string | null; country: unknown; body: string }[] = [];
      vi.spyOn(worker, 'fetch').mockImplementation((async (request: Request) => {
        arrived.push({ length: request.headers.get('content-length'), country: (request as { cf?: { country?: string } }).cf?.country, body: await request.text() });
        return new URL(request.url).pathname === '/from' ? new Response(null, { status: 302, headers: { location: '/to' } }) : new Response('there');
      }) as never);
      const response = await SELF.fetch('http://cockpit.test/from', init as never);
      return { arrived, response };
    };

    it('with the visitor’s country and how long what they sent is, and on to where it is sent next', async () => {
      const { arrived, response } = await arriving({ method: 'POST', body: 'héllo', cf: { country: 'BE' } });

      expect(arrived).toEqual([
        { length: '6', country: 'BE', body: 'héllo' },
        { length: null, country: 'BE', body: '' },
      ]);
      expect([response.status, response.redirected, response.url]).toEqual([200, true, 'http://cockpit.test/to']);
    });

    it('and no further where the visitor asked to be told', async () => {
      const { arrived, response } = await arriving({ redirect: 'manual' });
      expect(arrived).toHaveLength(1);
      expect([response.status, response.headers.get('location')]).toEqual([302, '/to']);
    });
  });

  describe('an account made ready for a test is the one its first opening makes', () => {
    eachOnAFreshAccount();

    /** The whole of the account: its tables and indexes, and every row but for the ids and times made as it opened. */
    const everythingIn = () =>
      inStoreAsItIs(ACCOUNT_NAME, (sql) => {
        const shape = sql.exec("SELECT type, name, sql FROM sqlite_master WHERE name NOT LIKE '\\_cf\\_%' ESCAPE '\\' ORDER BY type, name").toArray();
        const tables = shape.filter((each) => each.type === 'table' && !String(each.name).startsWith('sqlite_')).map((each) => String(each.name));
        const rows = Object.fromEntries(tables.map((table) => [table, sql.exec(`SELECT * FROM "${table}"`).toArray().map(withoutWhatIsMadeAnew).sort()]));
        return { shape, rows };
      });

    const MADE_ANEW = /\b(?:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?Z)\b/g;
    const withoutWhatIsMadeAnew = (row: Record<string, unknown>) => JSON.stringify(row).replace(MADE_ANEW, 'made anew');

    it('its tables, its indexes, its rows and the record of which changes have run', async () => {
      const usedBefore = readyMadeAccountsUsed();
      await store().workspaces(ACCOUNT_NAME);
      const readyMade = await everythingIn();
      // The comparison only says something where the account really came ready-made.
      expect(readyMadeAccountsUsed() - usedBefore).toBe(onTheSimulation ? 0 : 1);

      await startFromEmpty();
      // Anything read first leaves the account to be opened by running its changes.
      await inStoreAsItIs(ACCOUNT_NAME, (sql) => sql.exec('SELECT 1').toArray());
      await store().workspaces(ACCOUNT_NAME);
      const opened = await everythingIn();

      expect(readyMadeAccountsUsed() - usedBefore).toBe(onTheSimulation ? 0 : 1);
      expect(opened.rows.account_changes!.length).toBeGreaterThan(100);
      expect(readyMade).toEqual(opened);
    });
  });

  describe('what an account answers a piece at a time arrives a piece at a time', () => {
    eachOnAFreshAccount();

    it('the assistant’s own object hands over the bytes it writes after it has answered', async () => {
      vi.spyOn(console, 'error').mockImplementation(() => {});
      const sent = await runner().send(ACCOUNT_NAME, {
        replyId: '018f0000-0000-7000-8000-000000000999',
        text: 'Anyone there?',
        where: { workspace: null, dashboard: null, openItemId: null, pickedItemIds: [], today: '2026-12-17', timeZone: 'UTC' },
      });
      if (sent.busy) throw new Error('nothing else was sent');
      const events = (await new Response(sent.stream).text()).split('\n\n').filter(Boolean);
      // No key here, so the reply begins and then says so.
      expect(events.map((event) => (JSON.parse(event.slice('data: '.length)) as { type: string; reason?: string }).reason ?? 'begins')).toEqual(['begins', 'no-key']);
      expect(await runner().follow('018f0000-0000-7000-8000-000000000999')).toBeNull();
    });
  });

  describe('a test starts with nothing the last one left', () => {
    eachOnAFreshAccount();

    it('an account emptied holds no table, no setting and no time to wake', async () => {
      const left = await inStorage(async (storage) => {
        storage.sql.exec('CREATE TABLE notes (name text)');
        storage.kv.put('setting', 1);
        await storage.setAlarm(Date.now() + 3_600_000); // clock-ok: an alarm is set by the real clock, and this one is never reached
        await storage.deleteAll();
        return { tables: storage.sql.exec("SELECT name FROM sqlite_master WHERE name = 'notes'").toArray(), setting: storage.kv.get('setting'), alarm: await storage.getAlarm() };
      });
      expect(left).toEqual({ tables: [], setting: undefined, alarm: null });
    });

    it('no Item, no account it added and no time to wake', async () => {
      const captured = await asUser('http://cockpit.test/v1/commands/capture_item', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          commandId: '018f0000-0000-7000-8000-00000000a001',
          issuedAt: '2026-12-15T10:00:00.000Z',
          workspaceId: WORKSPACE_ID,
          itemId: '018f0000-0000-7000-8000-00000000a002',
          message: 'left behind',
          workspaceDecided: true,
        }),
      });
      expect(captured.status, await captured.clone().text()).toBe(200);
      await env.DB.prepare('INSERT INTO tenants (id, name, created_at) VALUES (?, ?, ?)').bind('stand-in-left', 'Left', '2026-12-15T10:00:00.000Z').run();
      await inStorage((storage) => storage.setAlarm(Date.now() + 3_600_000)); // clock-ok: an alarm is set by the real clock, and this one is never reached
      const left = () => inStoreAsItIs(ACCOUNT_NAME, (sql) => sql.exec("SELECT id FROM items WHERE captured_message = 'left behind'").toArray());
      expect(await left()).toHaveLength(1);

      await startFromEmpty();

      expect(await inStorage((storage) => storage.getAlarm())).toBeNull();
      expect((await env.DB.prepare('SELECT id FROM tenants').all()).results).toEqual([]);
      await store().workspaces(ACCOUNT_NAME);
      expect(await left()).toEqual([]);
    });
  });
});

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { SELF, env } from 'cloudflare:test';
import { ACCOUNT_NAME, WORKSPACE_ID, inTheStore, storeNamed } from '../seed.js';
import { EMBEDDING_MODEL } from '../../../src/embeddings/index.js';
import {
  aModelThatReads,
  aPanel,
  asked,
  captureANote,
  nextId,
  postChange,
  reading,
  theModelIs,
} from './note-cleanup.support.js';

/**
 * "Inbox filing suggestions: there is no way to tell how often the suggestion
 * is right" (issue 2107): the operator's scoring routes, which replay the
 * suggestion on notes already filed.
 *
 * Integration level, because what a replay is offered is two queries against
 * the account's own store and what the routes refuse or write is a fact about
 * the real Worker, entered as `pnpm filings:score` enters it. What the command
 * does with the answers (scoring, the report, batching) is
 * `scripts/lib/score-filings.test.mjs`'s; what the model ranks is the contract
 * tier's.
 */

aModelThatReads();

const SECRET = 'test-operator-secret';

/** A Worker that is not production: `env.ENVIRONMENT` unset is local, as `pnpm dev` runs one. */
function aLocalWorker(): void {
  env.ENVIRONMENT = undefined;
  // A key outside production counts only with somewhere to record its calls (gateway/environment.ts).
  env.USAGE_RECORDING_TOKEN = 'a-token-that-proves-nothing';
  env.USAGE_RECORDING_URL = 'https://production.test/v1/operator/usage';
}

afterEach(() => {
  env.ENVIRONMENT = 'production';
  env.USAGE_RECORDING_TOKEN = '';
  env.USAGE_RECORDING_URL = '';
});

/** One request to a scoring route, with the operator's secret. */
function scoring(path: string, body?: unknown, secret: string = SECRET) {
  return SELF.fetch(`http://cockpit.test/v1/operator/scoring/accounts/${ACCOUNT_NAME}/${path}`, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { authorization: `Bearer ${secret}`, ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}

const at = (clock: string) => `2026-09-09T${clock}.000Z`;

/** A note captured at a time, with no key to read it and so no job to write under the case. */
async function aNoteCapturedAt(clock: string, message: string): Promise<string> {
  env.ANTHROPIC_API_KEY = '';
  return captureANote({ issuedAt: at(clock), message });
}

/** What each Panel holds, in order: a move names the whole order, and one that does not match what the Panel holds is refused as stale. */
const held = new Map<string, string[]>();
beforeEach(() => held.clear());

async function fileOn(itemId: string, panelId: string, clock: string): Promise<void> {
  const order = [...(held.get(panelId) ?? []), itemId];
  const response = await postChange('move_item_to_panel', {
    commandId: nextId(),
    issuedAt: at(clock),
    workspaceId: WORKSPACE_ID,
    itemId,
    panelId,
    order,
  });
  expect(response.status, await response.clone().text()).toBe(200);
  held.set(panelId, order);
}

async function offeredFor(noteId: string, asOf: string | undefined) {
  const answer = await storeNamed(ACCOUNT_NAME).filingContext(ACCOUNT_NAME, noteId, WORKSPACE_ID, EMBEDDING_MODEL, asOf);
  if (answer.status !== 'ok') throw new Error(`the store did not answer: ${answer.status}`);
  return answer.value;
}

describe('Triage', () => {
  describe('a replayed note is suggested from only what was known when it was filed', () => {
    let panel: string;
    let note: string;
    const FILED = '10:00:00';

    beforeEach(async () => {
      panel = await aPanel('Falcon');
      note = await aNoteCapturedAt('09:00:00', 'the note replayed');
      await fileOn(note, panel, FILED);
    });

    /** A filing straight into the older Panel-only record, with a note of its own made at the same time. */
    async function olderFiling(clock: string, message: string): Promise<void> {
      const itemId = await aNoteCapturedAt(clock, message);
      await inTheStore((sql) =>
        sql.exec(
          `INSERT INTO decision_history (id, tenant_id, workspace_id, item_id, chosen_panel_id, decided_at) VALUES (?, ?, ?, ?, ?, ?)`,
          nextId(),
          ACCOUNT_NAME,
          WORKSPACE_ID,
          itemId,
          panel,
          at(clock),
        ),
      );
    }

    const history = async () => (await offeredFor(note, at(FILED))).history.map((choice) => choice.note);

    it('leaves out a filing decided after the note, and the note’s own', async () => {
      const later = await aNoteCapturedAt('10:30:00', 'filed after');
      await fileOn(later, panel, '11:00:00');
      const earlier = await aNoteCapturedAt('08:00:00', 'filed before');
      await fileOn(earlier, panel, '08:30:00');

      expect(await history()).toEqual(['filed before']);
      // Asked for now, nothing is cut: the live read is unchanged.
      expect((await offeredFor(note, undefined)).history.map((choice) => choice.note)).toEqual(['filed before', 'the note replayed', 'filed after']);
    });

    it('offers a Panel-only filing from the older record made before the note, and not one made after', async () => {
      await olderFiling('08:45:00', 'older, before');
      await olderFiling('10:45:00', 'older, after');

      expect(await history()).toEqual(['older, before']);
    });

    it('offers the 50 newest filings before the note, not the 50 newest overall', async () => {
      await inTheStore((sql) => {
        for (let n = 0; n < 60; n += 1) {
          const itemId = nextId();
          const clock = (n < 55 ? `07:${String(n).padStart(2, '0')}:00` : `11:${String(n - 55).padStart(2, '0')}:00`);
          sql.exec(
            `INSERT INTO items (id, tenant_id, workspace_id, source, title, status, unseen, created_at, updated_at) VALUES (?, ?, ?, 'internal', ?, 'to_process', 0, ?, ?)`,
            itemId,
            ACCOUNT_NAME,
            WORKSPACE_ID,
            `choice-${n}`,
            at('06:00:00'),
            at('06:00:00'),
          );
          sql.exec(
            `INSERT INTO filing_decisions (id, tenant_id, workspace_id, item_id, kind, chosen_panel_id, decided_at) VALUES (?, ?, ?, ?, 'panel', ?, ?)`,
            nextId(),
            ACCOUNT_NAME,
            WORKSPACE_ID,
            itemId,
            panel,
            at(clock),
          );
        }
      });

      const offered = (await offeredFor(note, at(FILED))).history;

      // 55 were made before the note, 5 after it; the 50 newest of the 55 are choices 5 to 54.
      expect(offered.map((choice) => choice.note)).toEqual(Array.from({ length: 50 }, (_, n) => `choice-${n + 5}`));
    });

    describe('the open Items it is offered', () => {
      async function item(clock: string, message: string) {
        return aNoteCapturedAt(clock, message);
      }
      const finish = async (itemId: string, clock: string) => {
        const response = await postChange('set_done', { commandId: nextId(), issuedAt: at(clock), workspaceId: WORKSPACE_ID, itemId, done: true });
        expect(response.status).toBe(200);
      };

      it.each([
        { situation: 'an Item created after the note', made: '10:30:00', finished: undefined, offered: false },
        { situation: 'an Item finished before the note', made: '08:00:00', finished: '09:30:00', offered: false },
        { situation: 'an Item finished after the note', made: '08:00:00', finished: '10:30:00', offered: true },
        { situation: 'an Item made before the note and never finished', made: '08:00:00', finished: undefined, offered: true },
      ])('$situation is offered: $offered', async ({ made, finished, offered }) => {
        const other = await item(made, 'another item');
        if (finished) await finish(other, finished);

        const ids = (await offeredFor(note, at(FILED))).items.map((one) => one.id);

        expect(ids.includes(other)).toBe(offered);
      });

      it.each([
        { situation: 'before the note was filed', filedOn: '09:30:00', panelName: 'Falcon' },
        { situation: 'after the note was filed', filedOn: '11:00:00', panelName: null },
      ])('names the Panel an Item was filed on only if that was $situation', async ({ filedOn, panelName }) => {
        const other = await item('08:00:00', 'another item');
        await fileOn(other, panel, filedOn);

        const offered = (await offeredFor(note, at(FILED))).items.find((one) => one.id === other);

        expect(offered?.panelName ?? null).toBe(panelName);
        // Asked for now, where it sits is named whenever it was filed.
        expect((await offeredFor(note, undefined)).items.find((one) => one.id === other)?.panelName).toBe('Falcon');
      });

      it.each([
        { situation: 'before the note was filed', createdAt: '08:30:00', panelName: 'Falcon' },
        { situation: 'after the note was filed', createdAt: '11:00:00', panelName: null },
      ])('reads an Item with no filing time recorded from when its row was made: $situation', async ({ createdAt, panelName }) => {
        const other = await item('08:00:00', 'another item');
        await fileOn(other, panel, '11:00:00');
        await inTheStore((sql) => sql.exec('UPDATE panel_items SET filed_at = NULL, created_at = ? WHERE item_id = ?', at(createdAt), other));

        expect((await offeredFor(note, at(FILED))).items.find((one) => one.id === other)?.panelName ?? null).toBe(panelName);
      });

      it('leaves the note’s own category and those of notes filed after it out of the Panel’s headings', async () => {
        const later = await item('10:30:00', 'filed after');
        await fileOn(later, panel, '11:00:00');
        await inTheStore((sql) => {
          sql.exec('UPDATE items SET category = ? WHERE id = ?', 'Boiler', note);
          sql.exec('UPDATE items SET category = ? WHERE id = ?', 'Roof', later);
          sql.exec('UPDATE panels SET show_categories = 1 WHERE id = ?', panel);
        });

        const offered = (await offeredFor(note, at(FILED))).panels.find((one) => one.id === panel);

        expect(offered?.categories ?? []).toEqual([]);
        // Asked for now, the later note's heading is there.
        expect((await offeredFor(note, undefined)).panels.find((one) => one.id === panel)?.categories).toEqual(['Roof']);
      });
    });
  });

  describe('a note is scored against where it sits now', () => {
    it('answers a note on a Panel, one inside an Item and one merged into an Item with where each sits', async () => {
      aLocalWorker();
      const panel = await aPanel('Falcon');
      const onAPanel = await aNoteCapturedAt('09:00:00', 'a note filed on a Panel');
      await fileOn(onAPanel, panel, '09:10:00');
      const parent = await aNoteCapturedAt('08:00:00', 'the Item that holds one');
      const inside = await aNoteCapturedAt('09:20:00', 'a note put inside an Item');
      expect(
        (await postChange('put_inside', { commandId: nextId(), issuedAt: at('09:30:00'), workspaceId: WORKSPACE_ID, parentId: parent, childIds: [inside], order: [inside], leaves: [], how: 'chosen' })).status,
      ).toBe(200);
      const target = await aNoteCapturedAt('08:10:00', 'the Item another is merged into');
      const merged = await aNoteCapturedAt('09:40:00', 'a note merged into an Item');
      expect(
        (
          await postChange('merge_items', {
            commandId: nextId(),
            issuedAt: at('09:50:00'),
            workspaceId: WORKSPACE_ID,
            itemId: nextId(),
            originalIds: [target, merged],
            title: 'Merged',
            description: 'Merged words',
            into: target,
            how: 'suggestion',
          })
        ).status,
      ).toBe(200);
      env.ANTHROPIC_API_KEY = 'a-key-that-proves-nothing-here';
      theModelIs({ says: { suggestions: [] } });

      const listed = (await (await scoring('notes?count=10')).json()) as { notes: { itemId: string }[] };
      const answered = (await (await scoring('replay', { noteIds: [onAPanel, inside, merged] })).json()) as {
        notes: { itemId: string; how: string | null; sitsNow: { panels: { id: string }[]; inside: { id: string }[]; mergedInto: { id: string } | null } }[];
      };
      const sits = Object.fromEntries(answered.notes.map((one) => [one.itemId, one.sitsNow]));

      // Newest first, every note filed out of the Inbox once.
      expect(listed.notes.map((one) => one.itemId)).toEqual([merged, inside, onAPanel]);
      expect(sits[onAPanel]).toMatchObject({ panels: [{ id: panel }], inside: [], mergedInto: null });
      expect(sits[inside]).toMatchObject({ panels: [], inside: [{ id: parent }], mergedInto: null });
      expect(sits[merged]).toMatchObject({ panels: [], inside: [], mergedInto: { id: target } });
      // How each was filed, as the command said, and null where it said nothing.
      expect(Object.fromEntries(answered.notes.map((one) => [one.itemId, one.how]))).toEqual({ [onAPanel]: null, [inside]: 'chosen', [merged]: 'suggestion' });
    });
  });

  describe('the notes listed to score', () => {
    it('lists each note once, at its earliest filing, newest first, up to the count, and leaves out a dismissed note and one with no captured text', async () => {
      aLocalWorker();
      const panel = await aPanel('Falcon');
      const notes: string[] = [];
      for (const clock of ['08:00:00', '08:10:00', '08:20:00', '08:30:00']) {
        const id = await aNoteCapturedAt(clock, `note at ${clock}`);
        await fileOn(id, panel, `09:${clock.slice(3, 5)}:00`);
        notes.push(id);
      }
      const [oldest, filedTwice, dismissed, noText] = notes as [string, string, string, string];
      await inTheStore((sql) => {
        // Also in the older record, and earlier than the filing: one note, not two.
        sql.exec(
          `INSERT INTO decision_history (id, tenant_id, workspace_id, item_id, chosen_panel_id, decided_at) VALUES (?, ?, ?, ?, ?, ?)`,
          nextId(),
          ACCOUNT_NAME,
          WORKSPACE_ID,
          oldest,
          panel,
          at('07:00:00'),
        );
        sql.exec('UPDATE items SET deleted_at = ? WHERE id = ?', at('12:00:00'), dismissed);
        sql.exec('UPDATE items SET captured_message = NULL WHERE id = ?', noText);
      });

      const listed = async (count: number) =>
        ((await (await scoring(`notes?count=${count}`)).json()) as { notes: { itemId: string }[] }).notes.map((one) => one.itemId);

      expect(await listed(10)).toEqual([filedTwice, oldest]);
      expect(await listed(1)).toEqual([filedTwice]);
    });
  });

  describe('where a note sits now leaves out what the suggestion could not have named', () => {
    it('leaves out an Item the note is inside once that Item is dismissed', async () => {
      aLocalWorker();
      const parent = await aNoteCapturedAt('08:00:00', 'the Item that holds one');
      const inside = await aNoteCapturedAt('09:20:00', 'a note put inside an Item');
      const panel = await aPanel('Falcon');
      await fileOn(inside, panel, '09:10:00');
      expect(
        (await postChange('put_inside', { commandId: nextId(), issuedAt: at('09:30:00'), workspaceId: WORKSPACE_ID, parentId: parent, childIds: [inside], order: [inside], leaves: [] })).status,
      ).toBe(200);
      await inTheStore((sql) => sql.exec('UPDATE items SET deleted_at = ? WHERE id = ?', at('12:00:00'), parent));
      env.ANTHROPIC_API_KEY = 'a-key-that-proves-nothing-here';
      theModelIs({ says: { suggestions: [] } });

      const answered = (await (await scoring('replay', { noteIds: [inside] })).json()) as { notes: { sitsNow: { inside: unknown[] } }[] };

      expect(answered.notes[0]?.sitsNow.inside).toEqual([]);
    });
  });

  describe('a replay that cannot or need not ask the model', () => {
    it('answers a note that is gone as not scored', async () => {
      aLocalWorker();
      env.ANTHROPIC_API_KEY = 'a-key-that-proves-nothing-here';
      theModelIs({ says: { suggestions: [] } });

      const answered = (await (await scoring('replay', { noteIds: ['no-such-note'] })).json()) as { notes: { itemId: string; status: string }[] };

      expect(answered.notes).toMatchObject([{ itemId: 'no-such-note', status: 'not-scored' }]);
    });

    it('makes no call where nothing could be offered, and does not count a Panel set to Never propose as where the note sits', async () => {
      aLocalWorker();
      const panel = await aPanel('Archive');
      const filed = await aNoteCapturedAt('09:00:00', 'a note filed on an Archive Panel');
      await fileOn(filed, panel, '09:10:00');
      await inTheStore((sql) => {
        sql.exec('UPDATE panels SET never_propose = 1');
        // The seed's other open Items would still be offered, so finish them: nothing is left to suggest from or onto.
        sql.exec('UPDATE items SET completed_at = ? WHERE id <> ? AND completed_at IS NULL', at('09:05:00'), filed);
      });
      env.ANTHROPIC_API_KEY = 'a-key-that-proves-nothing-here';
      theModelIs({ says: { suggestions: [] } });
      const before = asked.length;

      const answered = (await (await scoring('replay', { noteIds: [filed] })).json()) as {
        notes: { status: string; suggestions: unknown[]; sitsNow: { panels: unknown[] } }[];
      };

      expect(asked.length).toBe(before);
      expect(answered.notes[0]).toMatchObject({ status: 'scored', suggestions: [], sitsNow: { panels: [] } });
    });
  });

  describe('a scoring run writes nothing to the account', () => {
    it('leaves every Item’s suggestions, every filing record and the command log as they were', async () => {
      aLocalWorker();
      const panel = await aPanel('Falcon');
      const filed = await aNoteCapturedAt('09:00:00', 'a note already filed');
      await fileOn(filed, panel, '09:10:00');
      const waiting = await aNoteCapturedAt('09:20:00', 'a note still waiting with suggestions');
      await inTheStore((sql) =>
        sql.exec('UPDATE items SET filing_suggestions = ? WHERE id = ?', JSON.stringify([{ kind: 'panel', panelId: panel, category: null, reason: 'it fits', sureness: 'sure' }]), waiting),
      );
      const everything = () =>
        inTheStore((sql) =>
          Object.fromEntries(
            ['items', 'filing_decisions', 'decision_history', 'commands', 'panel_items', 'item_children', 'item_meanings'].map((table) => [
              table,
              sql.exec(`SELECT * FROM ${table} ORDER BY 1, 2`).toArray(),
            ]),
          ),
        );
      const before = await everything();
      env.ANTHROPIC_API_KEY = 'a-key-that-proves-nothing-here';
      theModelIs({ says: { suggestions: [{ kind: 'panel', target: panel, category: '', reason: 'it fits', sureness: 'sure' }] } });

      expect((await scoring('notes?count=10')).status).toBe(200);
      const replay = await scoring('replay', { noteIds: [filed] });
      expect(replay.status).toBe(200);
      expect(asked.length).toBeGreaterThan(0);

      expect(await everything()).toEqual(before);
    });
  });

  describe('the scoring routes answer only on a local Worker', () => {
    it.each([
      { environment: 'production', status: 403 },
      { environment: 'staging', status: 403 },
      { environment: undefined, status: 200 },
    ] as const)('with the right secret on $environment: $status, for the listing and the replay', async ({ environment, status }) => {
      aLocalWorker();
      env.ENVIRONMENT = environment;
      if (environment !== undefined) {
        // Key and recording settled the way each deployed environment holds them, so the refusal is the route's own.
        env.USAGE_RECORDING_TOKEN = 'a-token-that-proves-nothing';
      }
      env.ANTHROPIC_API_KEY = 'a-key-that-proves-nothing-here';
      const panel = await aPanel('Falcon');
      const filed = await aNoteCapturedAt('09:00:00', 'a note already filed');
      await fileOn(filed, panel, '09:10:00');
      env.ANTHROPIC_API_KEY = 'a-key-that-proves-nothing-here';
      theModelIs({ says: { suggestions: [] } });

      expect((await scoring('notes?count=10')).status).toBe(status);
      expect((await scoring('replay', { noteIds: [filed] })).status).toBe(status);
    });
  });

  describe('something failing for one note is reported, and never counted as a miss', () => {
    it('marks the note whose call fails, and the one whose answer is out of schema, as not scored, and answers the rest', async () => {
      aLocalWorker();
      const panel = await aPanel('Falcon');
      const fine = await aNoteCapturedAt('09:00:00', 'FINE a note the model reads');
      const fails = await aNoteCapturedAt('09:10:00', 'FAILS a note whose call fails');
      const nonsense = await aNoteCapturedAt('09:20:00', 'NONSENSE a note answered out of schema');
      for (const [one, clock] of [[fine, '09:30:00'], [fails, '09:31:00'], [nonsense, '09:32:00']] as const) await fileOn(one, panel, clock);
      env.ANTHROPIC_API_KEY = 'a-key-that-proves-nothing-here';
      const theNoteBeingAsked = () => asked.at(-1)!.note;
      theModelIs({
        by: () =>
          theNoteBeingAsked().includes('NONSENSE')
            ? { suggestions: 'none of them' }
            : { suggestions: [{ kind: 'panel', target: panel, category: '', reason: 'it fits', sureness: 'sure' }] },
      });
      reading.during = async () => {
        if (theNoteBeingAsked().includes('FAILS')) throw new Error('the model could not be reached');
      };

      const answered = (await (await scoring('replay', { noteIds: [fine, fails, nonsense] })).json()) as {
        notes: { itemId: string; status: string; why?: string; suggestions?: { targetId: string }[] }[];
      };
      const by = Object.fromEntries(answered.notes.map((one) => [one.itemId, one]));

      expect(by[fine]).toMatchObject({ status: 'scored', suggestions: [{ targetId: panel }] });
      expect(by[fails]).toMatchObject({ status: 'not-scored' });
      expect(by[nonsense]).toMatchObject({ status: 'not-scored' });
    });
  });
});

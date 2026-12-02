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
        (await postChange('put_inside', { commandId: nextId(), issuedAt: at('09:30:00'), workspaceId: WORKSPACE_ID, parentId: parent, childIds: [inside], order: [inside], leaves: [] })).status,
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
          })
        ).status,
      ).toBe(200);
      env.ANTHROPIC_API_KEY = 'a-key-that-proves-nothing-here';
      theModelIs({ says: { suggestions: [] } });

      const listed = (await (await scoring('notes?count=10')).json()) as { notes: { itemId: string }[] };
      const answered = (await (await scoring('replay', { noteIds: [onAPanel, inside, merged] })).json()) as {
        notes: { itemId: string; sitsNow: { panels: { id: string }[]; inside: { id: string }[]; mergedInto: { id: string } | null } }[];
      };
      const sits = Object.fromEntries(answered.notes.map((one) => [one.itemId, one.sitsNow]));

      // Newest first, every note filed out of the Inbox once.
      expect(listed.notes.map((one) => one.itemId)).toEqual([merged, inside, onAPanel]);
      expect(sits[onAPanel]).toMatchObject({ panels: [{ id: panel }], inside: [], mergedInto: null });
      expect(sits[inside]).toMatchObject({ panels: [], inside: [{ id: parent }], mergedInto: null });
      expect(sits[merged]).toMatchObject({ panels: [], inside: [], mergedInto: { id: target } });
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

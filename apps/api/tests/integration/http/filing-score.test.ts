import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { SELF, env, runInDurableObject } from 'cloudflare:test';
import { ACCOUNT_WIDE } from '@cockpit/shared';
import { ACCOUNT_NAME, DASHBOARD_ID, WORKSPACE_ID, inTheStore, keepingPanelOne, storeNamed } from '../seed.js';
import { EMBEDDING_MODEL } from '../../../src/embeddings/index.js';
import { createAccountDb } from '../../../src/accounts/client.js';
import { placementAsOf } from '../../../src/accounts/placement-then.js';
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
async function aNoteCapturedAt(clock: string, message: string, extra: Partial<Parameters<typeof captureANote>[0]> = {}): Promise<string> {
  env.ANTHROPIC_API_KEY = '';
  return captureANote({ issuedAt: at(clock), message, ...extra });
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

    /** The same reading for every note named, so each is as alike to the replayed note as any other. */
    const readAlike = (...itemIds: string[]) =>
      inTheStore((sql) => {
        for (const itemId of itemIds) {
          sql.exec(
            'INSERT INTO item_meanings (item_id, tenant_id, model, reading, read_at) VALUES (?, ?, ?, ?, ?)',
            itemId,
            ACCOUNT_NAME,
            EMBEDDING_MODEL,
            JSON.stringify([1, 0, 0]),
            at('06:00:00'),
          );
        }
      });

    it('is compared only with notes placed before it, and sees a Panel holding only those', async () => {
      const later = await aNoteCapturedAt('10:30:00', 'filed after');
      await fileOn(later, panel, '11:00:00');
      const earlier = await aNoteCapturedAt('08:00:00', 'filed before');
      await fileOn(earlier, panel, '08:30:00');
      await readAlike(note, earlier, later);

      const then = await offeredFor(note, at(FILED));

      expect(then.similar.map((one) => one.title)).toEqual(['filed before']);
      expect(then.panels.find((one) => one.id === panel)?.holds).toEqual(['filed before']);
      expect(then.lookup.map((vote) => vote.panelId)).toEqual([panel]);
      // Asked for now, the later one is there too.
      expect((await offeredFor(note, undefined)).panels.find((one) => one.id === panel)?.holds).toEqual(['filed after', 'filed before']);
    });

    it('counts a note where it sat then, not on the Panel it was moved to since', async () => {
      const elsewhere = await aPanel('Elsewhere');
      const moved = await aNoteCapturedAt('08:00:00', 'moved since');
      await fileOn(moved, panel, '08:30:00');
      await postChange('move_item_to_panel', { commandId: nextId(), issuedAt: at('11:00:00'), workspaceId: WORKSPACE_ID, itemId: moved, panelId: elsewhere, order: [moved] });
      await readAlike(note, moved);

      expect((await offeredFor(note, at(FILED))).similar).toEqual([{ title: 'moved since', panelIds: [panel] }]);
      expect((await offeredFor(note, undefined)).similar).toEqual([{ title: 'moved since', panelIds: [elsewhere] }]);
    });

    it('is offered only the Panels made by the moment it was filed', async () => {
      const madeLater = nextId();
      const added = await postChange('add_panel', { commandId: nextId(), issuedAt: at('11:00:00'), workspaceId: WORKSPACE_ID, dashboardId: `${WORKSPACE_ID}-dashboard-1`, panelId: madeLater, name: 'Made later', kind: 'items' });
      expect(added.status).toBe(200);

      expect((await offeredFor(note, at(FILED))).panels.map((one) => one.id)).not.toContain(madeLater);
      expect((await offeredFor(note, undefined)).panels.map((one) => one.id)).toContain(madeLater);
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

  describe('a replayed note is offered the other notes where they sat when it was filed', () => {
    const MOMENT = '10:00:00';
    const BEFORE = '09:10:00';
    const LATER_BEFORE = '09:30:00';
    const AFTER = '10:30:00';
    const CATEGORY = 'Boiler';

    let alpha: string;
    let beta: string;
    let gamma: string;
    let note: string;

    /** What a Panel holds, top to bottom: a placement names the Panel's whole order. */
    const heldOn = async (panelId: string): Promise<string[]> =>
      (await inTheStore((sql) => sql.exec<{ item_id: string }>('SELECT item_id FROM panel_items WHERE panel_id = ? ORDER BY position', panelId).toArray())).map((row) => row.item_id);

    const orderWith = async (itemId: string, panelId: string) => [...(await heldOn(panelId)).filter((id) => id !== itemId), itemId];

    async function moveTo(itemId: string, panelId: string | null, clock: string, from?: string[]): Promise<void> {
      const response = await postChange('move_item_to_panel', {
        commandId: nextId(),
        issuedAt: at(clock),
        workspaceId: WORKSPACE_ID,
        itemId,
        panelId,
        order: panelId === null ? [] : await orderWith(itemId, panelId),
        ...(from === undefined ? {} : { fromPanelIds: from }),
      });
      expect(response.status, await response.clone().text()).toBe(200);
    }

    async function addTo(itemId: string, panelId: string, clock: string): Promise<void> {
      const response = await postChange('add_item_to_panel', { commandId: nextId(), issuedAt: at(clock), workspaceId: WORKSPACE_ID, itemId, panelId, order: await orderWith(itemId, panelId) });
      expect(response.status, await response.clone().text()).toBe(200);
    }

    async function takeOff(itemId: string, panelId: string, clock: string): Promise<void> {
      const response = await postChange('remove_item_from_panel', { commandId: nextId(), issuedAt: at(clock), workspaceId: WORKSPACE_ID, itemId, panelId });
      expect(response.status, await response.clone().text()).toBe(200);
    }

    /** The clean-up's filing: the command the job sends, and the record it writes that it filed the note on a Panel. */
    async function cleanedUpOnto(itemId: string, panelId: string, panelName: string, clock: string): Promise<void> {
      const answer = await storeNamed(ACCOUNT_NAME).applyChange(ACCOUNT_NAME, 'propose_item_fields', {
        commandId: nextId(),
        issuedAt: at(clock),
        workspaceId: WORKSPACE_ID,
        itemId,
        fileOnPanelIds: [panelId],
      });
      expect(answer.status).toBe('ok');
      await inTheStore((sql) =>
        sql.exec(
          `INSERT INTO rewrite_history (id, tenant_id, workspace_id, item_id, title_before, status, attempted_at, panels_filed_on) VALUES (?, ?, ?, ?, 'a note', 'rewritten', ?, ?)`,
          nextId(),
          ACCOUNT_NAME,
          WORKSPACE_ID,
          itemId,
          at(clock),
          JSON.stringify([panelName]),
        ),
      );
    }

    beforeEach(async () => {
      [alpha, beta, gamma] = [await aPanel('Alpha'), await aPanel('Beta'), await aPanel('Gamma')];
      await inTheStore((sql) => sql.exec('UPDATE panels SET show_categories = 1 WHERE id IN (?, ?, ?)', alpha, beta, gamma));
      note = await aNoteCapturedAt('09:00:00', 'the note replayed');
      await moveTo(note, alpha, MOMENT);
    });

    /** Another note, given a heading of its own so a Panel's headings say whether it sits there. */
    async function another(made: Promise<string>): Promise<string> {
      const itemId = await made;
      await inTheStore((sql) => sql.exec('UPDATE items SET category = ? WHERE id = ?', CATEGORY, itemId));
      return itemId;
    }

    /** The Panels whose headings carry that note, and the one shown beside it, as a replay of the note is offered them. */
    async function offeredFrom(itemId: string, asOf: string | undefined) {
      const offered = await offeredFor(note, asOf);
      return {
        headed: offered.panels.filter((panel) => panel.categories.includes(CATEGORY)).map((panel) => panel.name).sort(),
        shown: offered.items.find((one) => one.id === itemId)?.panelName ?? null,
      };
    }

    it.each([
      {
        situation: 'moved from Alpha to Beta after the moment',
        arrange: async () => {
          const other = await another(aNoteCapturedAt('08:00:00', 'another note'));
          await moveTo(other, alpha, BEFORE);
          await moveTo(other, beta, AFTER, [alpha]);
          return other;
        },
        sat: { headed: ['Alpha'], shown: 'Alpha' },
        // Asked for now, it is where it is now.
        now: { headed: ['Beta'], shown: 'Beta' },
      },
      {
        situation: 'moved from Alpha to Beta before the moment',
        arrange: async () => {
          const other = await another(aNoteCapturedAt('08:00:00', 'another note'));
          await moveTo(other, alpha, BEFORE);
          await moveTo(other, beta, LATER_BEFORE);
          return other;
        },
        sat: { headed: ['Beta'], shown: 'Beta' },
      },
      {
        situation: 'added to a second Panel before the moment',
        arrange: async () => {
          const other = await another(aNoteCapturedAt('08:00:00', 'another note'));
          await moveTo(other, alpha, BEFORE);
          await addTo(other, beta, LATER_BEFORE);
          return other;
        },
        sat: { headed: ['Alpha', 'Beta'], shown: 'Beta' },
      },
      {
        situation: 'removed from a Panel before the moment',
        arrange: async () => {
          const other = await another(aNoteCapturedAt('08:00:00', 'another note'));
          await moveTo(other, alpha, BEFORE);
          await takeOff(other, alpha, LATER_BEFORE);
          return other;
        },
        sat: { headed: [], shown: null },
        now: { headed: [], shown: null },
      },
      {
        situation: 'moved to the Inbox before the moment',
        arrange: async () => {
          const other = await another(aNoteCapturedAt('08:00:00', 'another note'));
          await moveTo(other, alpha, BEFORE);
          await moveTo(other, null, LATER_BEFORE);
          return other;
        },
        sat: { headed: [], shown: null },
      },
      {
        situation: 'captured on Alpha, which it named, and moved to Beta after the moment',
        arrange: async () => {
          const other = await another(aNoteCapturedAt('09:10:00', 'another note', { panelIds: [alpha] }));
          await moveTo(other, beta, AFTER, [alpha]);
          return other;
        },
        sat: { headed: ['Alpha'], shown: 'Alpha' },
      },
      {
        situation: 'filed on Alpha by the clean-up, because the note named it, and moved to Beta after the moment',
        arrange: async () => {
          const other = await another(aNoteCapturedAt('08:00:00', 'another note'));
          await cleanedUpOnto(other, alpha, 'Alpha', BEFORE);
          await moveTo(other, beta, AFTER, [alpha]);
          return other;
        },
        sat: { headed: ['Alpha'], shown: 'Alpha' },
      },
      {
        situation: 'on Alpha, and dismissed after the moment',
        arrange: async () => {
          const other = await another(aNoteCapturedAt('08:00:00', 'another note'));
          await moveTo(other, alpha, BEFORE);
          expect((await postChange('set_dismissed', { commandId: nextId(), issuedAt: at(AFTER), workspaceId: WORKSPACE_ID, itemId: other, dismissed: true })).status).toBe(200);
          return other;
        },
        sat: { headed: ['Alpha'], shown: 'Alpha' },
      },
      {
        situation: 'on a Panel that was deleted before the moment',
        arrange: async () => {
          const other = await another(aNoteCapturedAt('08:00:00', 'another note'));
          await moveTo(other, gamma, BEFORE);
          const response = await postChange('delete_panel', { commandId: nextId(), issuedAt: at(LATER_BEFORE), workspaceId: WORKSPACE_ID, panelId: gamma });
          expect(response.status).toBe(200);
          return other;
        },
        sat: { headed: [], shown: null },
      },
      {
        situation: 'moved off one of its two Panels, naming the one it leaves, before the moment',
        arrange: async () => {
          const other = await another(aNoteCapturedAt('08:00:00', 'another note'));
          await moveTo(other, alpha, BEFORE);
          await addTo(other, beta, BEFORE);
          await moveTo(other, gamma, LATER_BEFORE, [alpha]);
          return other;
        },
        // Still on Beta, and now on Gamma.
        sat: { headed: ['Beta', 'Gamma'], shown: 'Gamma' },
      },
    ])('another note $situation: where it sat', async ({ arrange, sat, now }) => {
      const other = await arrange();

      expect(await offeredFrom(other, at(MOMENT))).toEqual(sat);
      if (now) expect(await offeredFrom(other, undefined)).toEqual(now);
    });

    it('puts each note, worked out up to now, where it sits now, whatever moved it there', async () => {
      const notes: Record<string, string> = {};
      const made = async (label: string, category: string, clock = '08:00:00', extra: Partial<Parameters<typeof captureANote>[0]> = {}) => {
        const itemId = await aNoteCapturedAt(clock, `note ${label}`, extra);
        await inTheStore((sql) => sql.exec('UPDATE items SET category = ? WHERE id = ?', category, itemId));
        notes[label] = itemId;
        return itemId;
      };
      const delta = await aPanel('Delta');
      await inTheStore((sql) => sql.exec('UPDATE panels SET show_categories = 1 WHERE id = ?', delta));

      // Moved, added, removed, named at capture, and filed on a Panel that is then deleted.
      const moved = await made('moved', 'a');
      await moveTo(moved, alpha, '08:10:00');
      await moveTo(moved, beta, '08:20:00', [alpha]);
      const reshuffled = await made('reshuffled', 'b');
      await moveTo(reshuffled, alpha, '08:10:00');
      await addTo(reshuffled, beta, '08:20:00');
      await takeOff(reshuffled, alpha, '08:30:00');
      await made('captured', 'c', '08:10:00', { panelIds: [beta] });
      const doomed = await made('doomed', 'd');
      await moveTo(doomed, gamma, '08:10:00');
      expect((await postChange('delete_panel', { commandId: nextId(), issuedAt: at('08:40:00'), workspaceId: WORKSPACE_ID, panelId: gamma })).status).toBe(200);

      // A Merge, which files the new Item where its originals were.
      const [first, second] = [await made('first', 'e'), await made('second', 'f')];
      await moveTo(first, alpha, '08:50:00');
      await addTo(second, alpha, '08:50:00');
      const merged = nextId();
      expect(
        (await postChange('merge_items', { commandId: nextId(), issuedAt: at('09:00:00'), workspaceId: WORKSPACE_ID, itemId: merged, originalIds: [first, second], title: 'Merged', description: 'Merged words' })).status,
      ).toBe(200);
      await inTheStore((sql) => sql.exec('UPDATE items SET category = ? WHERE id = ?', 'g', merged));

      // A Split beside, which files each new Item where the original is.
      const paragraphs = 'Pay the rent before friday.\n\nBook the ferry to texel for the 7:45 boat.\n\nAsk Sam whether the quote is final.';
      const cut = await aNoteCapturedAt('08:00:00', paragraphs);
      await inTheStore((sql) => sql.exec('UPDATE items SET category = ? WHERE id = ?', 'h', cut));
      await moveTo(cut, beta, '09:10:00');
      const [rent, ferry] = [nextId(), nextId()];
      expect(
        (
          await postChange('split_item', {
            commandId: nextId(),
            issuedAt: at('09:20:00'),
            workspaceId: WORKSPACE_ID,
            itemId: cut,
            was: paragraphs,
            children: [
              { itemId: rent, title: 'Pay the rent', blockIds: ['b0'] },
              { itemId: ferry, title: 'Book the ferry', blockIds: ['b1'] },
            ],
            originalBlockIds: ['b2'],
            placement: 'beside',
          })
        ).status,
      ).toBe(200);
      await inTheStore((sql) => {
        sql.exec('UPDATE items SET category = ? WHERE id = ?', 'i', rent);
        sql.exec('UPDATE items SET category = ? WHERE id = ?', 'j', ferry);
      });

      // A Combine, whose children leave the Panel they were on, and a new parent that takes it.
      const [x, y] = [await made('x', 'k'), await made('y', 'l')];
      await moveTo(x, alpha, '09:30:00');
      await addTo(y, alpha, '09:30:00');
      const parent = nextId();
      expect(
        (
          await postChange('combine_under_new_parent', {
            commandId: nextId(),
            issuedAt: at('09:40:00'),
            workspaceId: WORKSPACE_ID,
            parentId: parent,
            title: 'Combined',
            description: null,
            childIds: [x, y],
            panelId: alpha,
            dashboardId: null,
            leaves: [
              { itemId: x, panelId: alpha },
              { itemId: y, panelId: alpha },
            ],
          })
        ).status,
      ).toBe(200);
      await inTheStore((sql) => sql.exec('UPDATE items SET category = ? WHERE id = ?', 'm', parent));

      // Put inside an Item, leaving its Panel.
      const [inside, holder] = [await made('inside', 'n'), await made('holder', 'o')];
      await moveTo(inside, beta, '09:50:00');
      expect(
        (await postChange('put_inside', { commandId: nextId(), issuedAt: at('09:55:00'), workspaceId: WORKSPACE_ID, parentId: holder, childIds: [inside], order: [inside], leaves: [{ itemId: inside, panelId: beta }] })).status,
      ).toBe(200);

      // Moved onto a whiteboard, where a card files it and no row is written: the rebuild leaves it on no Panel, as the rows do (issue 2282).
      const board = nextId();
      expect(
        (await postChange('add_panel', { commandId: nextId(), issuedAt: at('09:56:00'), workspaceId: WORKSPACE_ID, dashboardId: DASHBOARD_ID, panelId: board, name: 'Plan', kind: 'whiteboard' })).status,
      ).toBe(200);
      const carded = await made('carded', 'r');
      await moveTo(carded, alpha, '09:57:00');
      expect(
        (
          await postChange('move_item_to_panel', {
            commandId: nextId(),
            issuedAt: at('09:57:30'),
            workspaceId: WORKSPACE_ID,
            itemId: carded,
            panelId: board,
            order: [carded],
            fromPanelIds: [alpha],
            card: { cardId: nextId(), boxId: null, x: 10, y: 10 },
          })
        ).status,
      ).toBe(200);

      // Filed by the clean-up, on a Panel the note named.
      const cleaned = await made('cleaned', 'p');
      await cleanedUpOnto(cleaned, delta, 'Delta', '09:58:00');

      // A repeating Item's copy the alarm of an older release brought back, filed on the Panel its recurring item
      // named: written as that release left its filing and its log line, since nothing brings one back now
      // ("Recurring items: ones made in the Recurring items window do not follow the new chip…", issue 2236), and
      // replayed onto the Panels it is filed on now, the recurring item's own being gone ("Recurring items: the old
      // recurring tables and the Item's link to them are stored but no longer read…", issue 2237).
      const copy = await made('copy', 'q');
      const series = nextId();
      const brought = nextId();
      const broughtAt = '2026-09-10T08:00:00.000Z';
      await inTheStore((sql) => {
        // The copy was the alarm's to make, never a capture.
        sql.exec("DELETE FROM commands WHERE name = 'capture_item' AND json_extract(payload, '$.itemId') = ?", copy);
        sql.exec(
          'INSERT INTO panel_items (tenant_id, panel_id, item_id, position, created_at) SELECT tenant_id, ?, id, (SELECT coalesce(max(position), -1) + 1 FROM panel_items WHERE panel_id = ?), ? FROM items WHERE id = ?',
          alpha,
          alpha,
          broughtAt,
          copy,
        );
        sql.exec(
          `INSERT INTO commands (command_id, tenant_id, workspace_id, name, payload, issued_at, received_at)
           SELECT ?, tenant_id, ?, 'bring_back_occurrence', ?, ?, ? FROM items WHERE id = ?`,
          brought,
          ACCOUNT_WIDE,
          JSON.stringify({ commandId: brought, issuedAt: broughtAt, workspaceId: ACCOUNT_WIDE, seriesId: series, day: '2026-09-10', itemId: copy }),
          broughtAt,
          broughtAt,
          copy,
        );
      });

      const now = '2026-09-11T00:00:00.000Z';
      const live = await offeredFor(note, undefined);
      const rebuilt = await offeredFor(note, now);
      const headings = (offered: typeof live) => Object.fromEntries(offered.panels.filter((panel) => ['Alpha', 'Beta', 'Delta'].includes(panel.name)).map((panel) => [panel.name, panel.categories]));

      // Written out, so an account where nothing was placed could not agree by being empty.
      expect(headings(live)).toEqual({ Alpha: ['g', 'm', 'q'], Beta: ['a', 'b', 'c', 'h', 'i', 'j'], Delta: ['p'] });
      expect(headings(rebuilt)).toEqual(headings(live));
      // Not the Getting started guide's Items, which the account's setup files and no change did: only what this case made.
      const placed = (offered: typeof live) => Object.fromEntries(offered.items.filter((one) => one.id.startsWith('018f0000-')).map((one) => [one.id, one.panelName]));
      expect(placed(rebuilt)).toEqual(placed(live));
      expect(placed(live)).toMatchObject({ [moved]: 'Beta', [merged]: 'Alpha', [doomed]: null, [cleaned]: 'Delta', [copy]: 'Alpha', [parent]: 'Alpha', [x]: null, [inside]: null, [carded]: null });
    });

    describe('the Panels it sat on, as the rebuild holds them', () => {
      /** Where each Item sat at the moment, as the rebuild holds it: the Panels, whatever the Panel still shows. */
      const satAt = (itemId: string, asOf: string) =>
        inTheStore(() => undefined).then(() =>
          runInDurableObject(storeNamed(ACCOUNT_NAME), (_instance, state) => [...(placementAsOf(createAccountDb(state.storage), ACCOUNT_NAME, asOf).get(itemId)?.keys() ?? [])].sort()),
        );

      it('has nothing on a Panel once it is deleted, though the store keeps its rows', async () => {
        const other = await aNoteCapturedAt('08:00:00', 'another note');
        await moveTo(other, gamma, BEFORE);
        expect(await satAt(other, at(LATER_BEFORE))).toEqual([gamma]);

        expect((await postChange('delete_panel', { commandId: nextId(), issuedAt: at(LATER_BEFORE), workspaceId: WORKSPACE_ID, panelId: gamma })).status).toBe(200);

        expect(await satAt(other, at(MOMENT))).toEqual([]);
      });

      it('has an Item back on a Panel once it is restored, but not one its restore took off', async () => {
        const [kept, takenOff] = [await aNoteCapturedAt('08:00:00', 'kept note'), await aNoteCapturedAt('08:00:00', 'taken off')];
        await moveTo(kept, gamma, BEFORE);
        await moveTo(takenOff, gamma, BEFORE);
        expect((await postChange('delete_panel', { commandId: nextId(), issuedAt: at(LATER_BEFORE), workspaceId: WORKSPACE_ID, panelId: gamma })).status).toBe(200);
        expect(await satAt(kept, at('09:40:00'))).toEqual([]);
        // The restore's log line, as the store writes it: the filings it took off ride along (`structure-restore.ts`).
        const restored = await storeNamed(ACCOUNT_NAME).applyAllOrNone(ACCOUNT_NAME, [{ name: 'restore_panel', payload: { commandId: nextId(), issuedAt: at('09:45:00'), workspaceId: WORKSPACE_ID, panelId: gamma } }], []);
        expect(restored).toMatchObject({ status: 'ok', value: { applied: true } });
        await inTheStore((sql) =>
          sql.exec("UPDATE commands SET payload = json_set(payload, '$.takesOff', json(?)) WHERE name = 'restore_panel'", JSON.stringify([{ itemId: takenOff, panelId: gamma }])),
        );

        expect(await satAt(kept, at(MOMENT))).toEqual([gamma]);
        expect(await satAt(takenOff, at(MOMENT))).toEqual([]);
      });

      it('has an Item off the Panel a save of another Panel’s Stages took it off', async () => {
        const [quizId, listA, listB] = [await aPanel('Quiz'), nextId(), nextId()];
        const staged = (panelId: string, listId: string, clock: string, takesOff?: { itemId: string; panelId: string }[]) =>
          postChange('set_panel_stages', {
            commandId: nextId(),
            issuedAt: at(clock),
            workspaceId: WORKSPACE_ID,
            panelId,
            stages: { use: 'own', listId, stages: [{ id: nextId(), name: 'Nieuw' }] },
            ...(takesOff ? { takesOff } : {}),
          });
        const other = await aNoteCapturedAt('08:00:00', 'another note');
        expect((await staged(quizId, listA, '08:30:00')).status).toBe(200);
        await moveTo(other, quizId, '08:40:00');
        // Beta follows no list yet, so the Item may be added there; giving Beta one takes it off Quiz.
        await addTo(other, beta, '08:50:00');
        expect(await satAt(other, at(BEFORE))).toEqual([beta, quizId].sort());

        const saved = await staged(beta, listB, LATER_BEFORE, [{ itemId: other, panelId: quizId }]);
        expect(saved.status, await saved.clone().text()).toBe(200);

        expect(await satAt(other, at(MOMENT))).toEqual([beta]);
      });
    });

    describe('the replay of today’s step', () => {
      /** The words Claude is sent about the replayed note. */
      async function sentForTheReplay(): Promise<string> {
        aLocalWorker();
        env.ANTHROPIC_API_KEY = 'a-key-that-proves-nothing-here';
        theModelIs({ says: { suggestions: [] } });
        asked.length = 0;
        const answered = await scoring('replay', { noteIds: [note] });
        expect(answered.status).toBe(200);
        const call = asked.at(-1)!;
        return `${call.system}\n${call.note}`;
      }

      it('leaves a heading out of a Panel where only notes moved onto it after the moment carry it', async () => {
        const other = await another(aNoteCapturedAt('08:00:00', 'another note'));
        await moveTo(other, beta, BEFORE);
        await moveTo(other, alpha, AFTER, [beta]);

        const sent = await sentForTheReplay();

        expect(sent).toMatch(new RegExp(`P\\d+\\. Beta \\(dashboard: [^)]*\\) \\(category headings: "${CATEGORY}"\\)`));
        expect(sent).toMatch(/P\d+\. Alpha \(dashboard: [^)]*\)\n/);
      });

      it('offers a nearest open Item with the Panel it was on then, not the one it was moved to after', async () => {
        const other = await another(aNoteCapturedAt('08:00:00', 'another note'));
        await moveTo(other, beta, BEFORE);
        await moveTo(other, alpha, AFTER, [beta]);

        const sent = await sentForTheReplay();

        expect(sent).toMatch(/- I\d+: "another note".*\(on Beta\)/);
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
      // A second Panel, so the note filed on Falcon has somewhere else it could be offered and the run asks the model.
      await keepingPanelOne();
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
      // Filed after the Panel was made (`aPanel` makes it at ten), since a replay offers only the Panels made by then.
      for (const [one, clock] of [[fine, '10:30:00'], [fails, '10:31:00'], [nonsense, '10:32:00']] as const) await fileOn(one, panel, clock);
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

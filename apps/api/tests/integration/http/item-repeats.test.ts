import { beforeEach, describe, expect, inject, it } from 'vitest';
import { applyD1Migrations, env } from 'cloudflare:test';
import type { WorkspaceSnapshot } from '@cockpit/shared';
import { ACCOUNT_NAME, DASHBOARD_ID, WORKSPACE_ID, alsoWorkspaces, asUser, inTheStore, seedRegister, startFromEmpty } from '../seed.js';

/**
 * Integration level, through the real Worker: "Recurring items: there is no way
 * to make an Item repeat from the Item itself" (issue 2234). The day the next
 * Item is due is the calculation's (packages/shared/tests/unit/domain/series.test.ts,
 * apps/api/tests/unit/domain/repeat.test.ts); what holds only against a real
 * store is that a schedule is written on the Item and read back, that finishing
 * or dismissing makes exactly one next Item in the same step as the finish, that
 * reopening takes it away and finishing again brings it back, and that every
 * refusal writes nothing.
 */

let seq = 0;
function nextId(): string {
  seq += 1;
  return `018f0000-0000-7000-8000-${String(seq).padStart(12, '0')}`;
}

/** Each change a minute after the one before, so none is stale by the clock; the day is the 21st of December 2026, a Monday. */
let tick = 0;
const at = (day: string, minute = tick++) => new Date(`${day}T10:${String(minute % 60).padStart(2, '0')}:00.000Z`).toISOString();
const MONDAY = '2026-12-21';
const nextAt = () => at(MONDAY);

async function send(command: string, body: Record<string, unknown>, workspaceId: string = WORKSPACE_ID) {
  return asUser(`http://cockpit.test/v1/commands/${command}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ commandId: nextId(), issuedAt: nextAt(), workspaceId, ...body }),
  });
}

const BERLIN = 'Europe/Berlin';
const weekly = { frequency: 'weekly', timeZone: 'UTC' };

async function anItem(extra: Record<string, unknown> = {}, workspaceId = WORKSPACE_ID): Promise<string> {
  const itemId = nextId();
  expect((await send('capture_item', { itemId, message: 'Pay the rent', ...extra }, workspaceId)).status).toBe(200);
  return itemId;
}

type Row = {
  id: string;
  title: string;
  next_action: string | null;
  description: string | null;
  priority: string | null;
  category: string | null;
  colour: string | null;
  due_date: string | null;
  completed_at: string | null;
  deleted_at: string | null;
  started_at: string | null;
  repeat_frequency: string | null;
  repeat_anchor_on: string | null;
  repeat_time_zone: string | null;
};

const rows = () =>
  inTheStore((sql) =>
    sql
      .exec<Row>(
        `SELECT id, title, next_action, description, priority, category, colour, due_date, completed_at, deleted_at, started_at,
                repeat_frequency, repeat_anchor_on, repeat_time_zone FROM items ORDER BY created_at, id`,
      )
      .toArray(),
  );
const rowOf = async (itemId: string) => (await rows()).find((row) => row.id === itemId)!;
/** The Items there are besides the ones the test made itself. */
const othersThan = async (...ids: string[]) => (await rows()).filter((row) => !ids.includes(row.id) && row.title === 'Pay the rent');

const panelsOf = (itemId: string) =>
  inTheStore((sql) => sql.exec<{ panel_id: string }>('SELECT panel_id FROM panel_items WHERE item_id = ? ORDER BY panel_id', itemId).toArray().map((row) => row.panel_id));

async function read(workspaceId = WORKSPACE_ID): Promise<WorkspaceSnapshot> {
  const res = await asUser(`http://cockpit.test/v1/workspaces/${workspaceId}/snapshot`);
  expect(res.status).toBe(200);
  return (await res.json()) as WorkspaceSnapshot;
}

beforeEach(async () => {
  await applyD1Migrations(env.DB, inject('migrations'));
  await startFromEmpty();
  await seedRegister();
  seq = 0;
  tick = 0;
});

describe('Item editing', () => {
  describe('setting, changing and stopping a schedule changes only that Item', () => {
    it('set on an Item with a due date, the Item repeats and counts from its due date; the next read carries it', async () => {
      const itemId = await anItem({ dueDate: '2026-12-24' });

      expect((await send('set_repeat', { itemId, repeat: weekly })).status).toBe(200);

      expect(await rowOf(itemId)).toMatchObject({ repeat_frequency: 'weekly', repeat_anchor_on: '2026-12-24', repeat_time_zone: 'UTC' });
      const item = (await read()).items.find((one) => one.id === itemId)!;
      expect(item).toMatchObject({ repeatFrequency: 'weekly', repeatAnchorOn: '2026-12-24', repeatTimeZone: 'UTC' });
    });

    it('set on an Item with no due date, it counts from the day it was made to repeat on the zone sent', async () => {
      const itemId = await anItem();

      // 23:30 UTC on the 21st is already the 22nd in Berlin.
      expect((await send('set_repeat', { itemId, repeat: { frequency: 'daily', timeZone: BERLIN }, issuedAt: '2026-12-21T23:30:00.000Z' })).status).toBe(200);

      expect(await rowOf(itemId)).toMatchObject({ repeat_frequency: 'daily', repeat_anchor_on: '2026-12-22', due_date: null });
    });

    it('changed from weekly to monthly, it is the same Item, monthly, counting from the same day', async () => {
      const itemId = await anItem({ dueDate: '2026-12-24' });
      await send('set_repeat', { itemId, repeat: weekly });

      expect((await send('set_repeat', { itemId, repeat: { frequency: 'monthly', timeZone: 'UTC' } })).status).toBe(200);

      expect(await rowOf(itemId)).toMatchObject({ repeat_frequency: 'monthly', repeat_anchor_on: '2026-12-24' });
      expect((await rows()).filter((row) => row.title === 'Pay the rent')).toHaveLength(1);
    });

    it('stopped, the Item stays with no schedule', async () => {
      const itemId = await anItem({ dueDate: '2026-12-24' });
      await send('set_repeat', { itemId, repeat: weekly });

      expect((await send('set_repeat', { itemId, repeat: null })).status).toBe(200);

      expect(await rowOf(itemId)).toMatchObject({ repeat_frequency: null, repeat_anchor_on: null, repeat_time_zone: null, deleted_at: null });
    });

    it('the due date moved on a repeating Item moves the day it counts from; cleared, it stays', async () => {
      const itemId = await anItem({ dueDate: '2026-12-24' });
      await send('set_repeat', { itemId, repeat: weekly });

      await send('set_due_date', { itemId, dueDate: '2026-12-30' });
      expect(await rowOf(itemId)).toMatchObject({ due_date: '2026-12-30', repeat_anchor_on: '2026-12-30' });

      await send('set_due_date', { itemId, dueDate: null });
      expect(await rowOf(itemId)).toMatchObject({ due_date: null, repeat_anchor_on: '2026-12-30' });
    });

    it.each([
      { situation: 'one that does not exist', make: async () => nextId(), workspaceId: WORKSPACE_ID },
      { situation: 'one of another Workspace', make: async () => { await alsoWorkspaces(); return anItem({}, 'ws-atlas'); }, workspaceId: WORKSPACE_ID },
    ])('$situation is refused, and nothing is written', async ({ make, workspaceId }) => {
      const itemId = await make();

      expect((await send('set_repeat', { itemId, repeat: weekly }, workspaceId)).status).toBe(404);

      expect((await rows()).filter((row) => row.repeat_frequency !== null)).toEqual([]);
    });

    it('a frequency outside the five is refused, and nothing is written', async () => {
      const itemId = await anItem({ dueDate: '2026-12-24' });

      const refused = await send('set_repeat', { itemId, repeat: { frequency: 'fortnightly', timeZone: 'UTC' } });

      expect(refused.status).toBe(400);
      expect((await rowOf(itemId)).repeat_frequency).toBeNull();
    });
  });

  describe('a schedule is set with the day it counts from and the due date this one has as one change, and the next Item follows the rule', () => {
    const quarterlyOnTheLastDay = { frequency: 'quarterly', timeZone: 'UTC', anchorOn: '2026-12-31', dueDate: '2026-12-31' };

    it('quarterly on the last day of the 3rd month, the Item reads all three, and finishing it makes the next due 31 March', async () => {
      const itemId = await anItem({ dueDate: '2026-12-24' });

      expect((await send('set_repeat', { itemId, repeat: quarterlyOnTheLastDay })).status).toBe(200);

      expect(await rowOf(itemId)).toMatchObject({ repeat_frequency: 'quarterly', repeat_anchor_on: '2026-12-31', due_date: '2026-12-31' });
      await send('set_done', { itemId, done: true });
      const [next] = await othersThan(itemId);
      expect(next).toMatchObject({ due_date: '2027-03-31', repeat_frequency: 'quarterly', repeat_anchor_on: '2026-12-31' });
    });

    it('an existing schedule on the 30th, set again counting from the 30th, still counts from the 30th', async () => {
      const itemId = await anItem({ dueDate: '2026-11-30' });
      await send('set_repeat', { itemId, repeat: { frequency: 'monthly', timeZone: 'UTC' } });
      expect(await rowOf(itemId)).toMatchObject({ repeat_anchor_on: '2026-11-30' });

      expect((await send('set_repeat', { itemId, repeat: { frequency: 'monthly', timeZone: 'UTC', anchorOn: '2026-12-30', dueDate: '2026-12-30' } })).status).toBe(200);

      expect(await rowOf(itemId)).toMatchObject({ repeat_frequency: 'monthly', repeat_anchor_on: '2026-12-30', due_date: '2026-12-30' });
    });

    it('a command from an older tab, without the two fields, keeps the day it counts from', async () => {
      const itemId = await anItem({ dueDate: '2026-12-24' });
      await send('set_repeat', { itemId, repeat: quarterlyOnTheLastDay });

      expect((await send('set_repeat', { itemId, repeat: { frequency: 'monthly', timeZone: 'UTC' } })).status).toBe(200);

      expect(await rowOf(itemId)).toMatchObject({ repeat_frequency: 'monthly', repeat_anchor_on: '2026-12-31', due_date: '2026-12-31' });
    });

    it('the same command sent twice leaves one schedule, as written once', async () => {
      const itemId = await anItem({ dueDate: '2026-12-24' });
      const command = { commandId: nextId(), issuedAt: nextAt(), workspaceId: WORKSPACE_ID, itemId, repeat: quarterlyOnTheLastDay };
      for (let again = 0; again < 2; again++) {
        await asUser('http://cockpit.test/v1/commands/set_repeat', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(command) });
      }

      expect(await rowOf(itemId)).toMatchObject({ repeat_frequency: 'quarterly', repeat_anchor_on: '2026-12-31', due_date: '2026-12-31' });
      expect((await rows()).filter((row) => row.title === 'Pay the rent')).toHaveLength(1);
    });

    it.each([
      { situation: 'a due date that is not a day the schedule falls on', repeat: { ...quarterlyOnTheLastDay, dueDate: '2026-12-30' } },
      { situation: 'a day it counts from after the due date', repeat: { ...quarterlyOnTheLastDay, anchorOn: '2027-03-31' } },
      { situation: 'one of the two without the other', repeat: { frequency: 'quarterly', timeZone: 'UTC', dueDate: '2026-12-31' } },
    ])('$situation is refused, and the Item is unchanged', async ({ repeat }) => {
      const itemId = await anItem({ dueDate: '2026-12-24' });

      const refused = await send('set_repeat', { itemId, repeat });

      expect(refused.status).toBe(400);
      expect(await rowOf(itemId)).toMatchObject({ repeat_frequency: null, repeat_anchor_on: null, due_date: '2026-12-24' });
    });
  });

  describe('finishing or dismissing a repeating Item makes exactly one next Item, in the same step', () => {
    const repeating = async (extra: Record<string, unknown> = {}) => {
      const itemId = await anItem({ dueDate: MONDAY, ...extra });
      await send('set_repeat', { itemId, repeat: weekly });
      return itemId;
    };

    it.each([
      { situation: 'finished', command: 'set_done', body: { done: true } },
      { situation: 'dismissed', command: 'set_dismissed', body: { dismissed: true } },
    ])('$situation, one open Item is due a week later and repeats the same way', async ({ command, body }) => {
      const itemId = await repeating();

      expect((await send(command, { itemId, ...body })).status).toBe(200);

      const [next, ...more] = await othersThan(itemId);
      expect(more).toEqual([]);
      expect(next).toMatchObject({ due_date: '2026-12-28', completed_at: null, deleted_at: null, repeat_frequency: 'weekly', repeat_anchor_on: MONDAY, repeat_time_zone: 'UTC' });
    });

    it('the next Item carries the title, next action, description, priority, category and colour, and not the status', async () => {
      const itemId = await repeating({ priority: 'high' });
      await send('set_next_action', { itemId, nextAction: 'Transfer it' });
      await send('set_description', { itemId, description: 'The flat on Main Street' });
      await send('set_item_category', { itemId, category: 'Home' });
      await send('set_item_colour', { itemId, colour: 'green' });
      await send('set_started', { itemId, started: true });

      await send('set_done', { itemId, done: true });

      const [next] = await othersThan(itemId);
      expect(next).toMatchObject({
        title: 'Pay the rent',
        next_action: 'Transfer it',
        description: 'The flat on Main Street',
        priority: 'high',
        category: 'Home',
        colour: 'green',
        started_at: null,
        completed_at: null,
      });
    });

    it('the next Item is on every Panel the finished one is on', async () => {
      const panels = [nextId(), nextId(), nextId()];
      for (const [index, panelId] of panels.entries()) {
        expect((await send('add_panel', { dashboardId: DASHBOARD_ID, panelId, name: `Panel ${index + 10}`, kind: 'items' })).status).toBe(200);
      }
      const itemId = await repeating({ panelIds: panels });
      expect(await panelsOf(itemId)).toEqual([...panels].sort());

      await send('set_done', { itemId, done: true });

      const [next] = await othersThan(itemId);
      expect(await panelsOf(next!.id)).toEqual([...panels].sort());
      const snapshot = await read();
      expect(snapshot.filings.filter((filing) => filing.itemId === next!.id).map((filing) => filing.panelId).sort()).toEqual([...panels].sort());
    });

    it('the finish sent twice, or from two tabs, still makes one next Item', async () => {
      const itemId = await repeating();

      await send('set_done', { itemId, done: true });
      await send('set_done', { itemId, done: true });
      const command = { commandId: nextId(), issuedAt: nextAt(), workspaceId: WORKSPACE_ID, itemId, done: true };
      for (let again = 0; again < 2; again++) {
        await asUser('http://cockpit.test/v1/commands/set_done', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(command) });
      }
      await send('set_dismissed', { itemId, dismissed: true });

      expect(await othersThan(itemId)).toHaveLength(1);
    });

    it('a finish that is refused writes neither the finish nor a next Item', async () => {
      const itemId = await repeating();

      const refused = await send('set_done', { itemId, done: true, endingId: 'not-an-ending-of-any-panel' });

      expect(refused.status).toBeGreaterThanOrEqual(400);
      expect((await rowOf(itemId)).completed_at).toBeNull();
      expect(await othersThan(itemId)).toEqual([]);
    });

    it.each([
      { situation: 'one that does not repeat', stop: false },
      { situation: 'one whose schedule was stopped', stop: true },
    ])('$situation makes nothing when it is finished', async ({ stop }) => {
      const itemId = stop ? await repeating() : await anItem({ dueDate: MONDAY });
      if (stop) await send('set_repeat', { itemId, repeat: null });

      await send('set_done', { itemId, done: true });

      expect(await othersThan(itemId)).toEqual([]);
    });

    it('an Item merged into another makes nothing', async () => {
      const itemId = await repeating();
      const alongside = await anItem();

      expect((await send('merge_items', { itemId: nextId(), originalIds: [itemId, alongside], title: 'Rent and more', description: 'D' })).status).toBe(200);

      expect((await rowOf(itemId)).deleted_at).not.toBeNull();
      expect(await othersThan(itemId, alongside)).toEqual([]);
    });

    it('finished three weeks late, the next one is the first day on the schedule that is not before today', async () => {
      const itemId = await repeating();

      await send('set_done', { itemId, done: true, issuedAt: at('2027-01-11') });

      expect((await othersThan(itemId))[0]).toMatchObject({ due_date: '2027-01-11' });
    });

    it('a late evening is judged in the schedule’s own zone, not UTC’s', async () => {
      const itemId = await anItem({ dueDate: '2026-12-21' });
      await send('set_repeat', { itemId, repeat: { frequency: 'daily', timeZone: BERLIN } });

      // 23:30 UTC on the 21st is the 22nd in Berlin: the next day is the 23rd, not the 22nd.
      await send('set_done', { itemId, done: true, issuedAt: '2026-12-22T23:30:00.000Z' });

      expect((await othersThan(itemId))[0]).toMatchObject({ due_date: '2026-12-23' });
    });

    it('finishes through a connected app the same way, since it sends the same change', async () => {
      const itemId = await repeating();

      expect((await send('set_done', { itemId, done: true, commandId: nextId() })).status).toBe(200);

      expect(await othersThan(itemId)).toHaveLength(1);
    });

    it('stopping repeating before the finish means no next Item, whichever reaches the server first deciding', async () => {
      const itemId = await repeating();

      await send('set_repeat', { itemId, repeat: null });
      await send('set_done', { itemId, done: true });

      expect(await othersThan(itemId)).toEqual([]);
    });
  });

  describe('reopening always takes the next Item away, and finishing again brings it back', () => {
    const finished = async () => {
      const itemId = await anItem({ dueDate: MONDAY });
      await send('set_repeat', { itemId, repeat: weekly });
      await send('set_done', { itemId, done: true });
      return { itemId, nextId: (await othersThan(itemId))[0]!.id };
    };

    it('Undo straight after the finish: the Item is open and the next one dismissed', async () => {
      const { itemId, nextId: followingId } = await finished();

      await send('set_done', { itemId, done: false });

      expect((await rowOf(itemId)).completed_at).toBeNull();
      expect((await rowOf(followingId)).deleted_at).not.toBeNull();
      expect((await read()).items.map((item) => item.id)).not.toContain(followingId);
    });

    it('reopened after the next one was edited, it is still taken away', async () => {
      const { itemId, nextId: followingId } = await finished();
      await send('set_title', { itemId: followingId, title: 'Pay the rent (new landlord)' });

      await send('set_done', { itemId, done: false });

      expect((await rowOf(followingId)).deleted_at).not.toBeNull();
    });

    it('finished again, the same next Item is back with what it held', async () => {
      const { itemId, nextId: followingId } = await finished();
      await send('set_title', { itemId: followingId, title: 'Pay the rent (new landlord)' });
      await send('set_done', { itemId, done: false });

      await send('set_done', { itemId, done: true });

      expect(await othersThan(itemId)).toHaveLength(0);
      expect(await rowOf(followingId)).toMatchObject({ title: 'Pay the rent (new landlord)', deleted_at: null, due_date: '2026-12-28' });
    });

    it('a dismissal undone takes it away as a reopening does', async () => {
      const itemId = await anItem({ dueDate: MONDAY });
      await send('set_repeat', { itemId, repeat: weekly });
      await send('set_dismissed', { itemId, dismissed: true });
      const followingId = (await othersThan(itemId))[0]!.id;

      await send('set_dismissed', { itemId, dismissed: false });

      expect((await rowOf(followingId)).deleted_at).not.toBeNull();
      expect((await rowOf(itemId)).deleted_at).toBeNull();
    });

    it('a next Item the person dismissed themselves stays dismissed when the first is finished again', async () => {
      const { itemId, nextId: followingId } = await finished();
      await send('set_dismissed', { itemId: followingId, dismissed: true });
      const third = (await othersThan(itemId, followingId))[0]!.id;
      await send('set_done', { itemId, done: false });

      await send('set_done', { itemId, done: true });

      expect((await rowOf(followingId)).deleted_at).not.toBeNull();
      expect((await rowOf(third)).deleted_at).toBeNull();
    });

    it('a next Item the reopening dismissed comes back even when its own next exists, a chain reopened one by one', async () => {
      const { itemId, nextId: first } = await finished();
      await send('set_done', { itemId: first, done: true });
      const second = (await othersThan(itemId, first))[0]!.id;
      await send('set_done', { itemId: first, done: false });
      await send('set_done', { itemId, done: false });
      expect((await rowOf(first)).deleted_at).not.toBeNull();

      await send('set_done', { itemId, done: true });

      expect((await rowOf(first)).deleted_at).toBeNull();
      expect((await rowOf(second)).deleted_at).not.toBeNull();
    });

    it('a next Item the person dismissed after stopping its repeat is not brought back', async () => {
      const { itemId, nextId: first } = await finished();
      await send('set_repeat', { itemId: first, repeat: null });
      await send('set_dismissed', { itemId: first, dismissed: true });
      await send('set_done', { itemId, done: false });

      await send('set_done', { itemId, done: true });

      expect((await rowOf(first)).deleted_at).not.toBeNull();
    });

    it('reopening ends the next Item’s open run', async () => {
      const { itemId, nextId: followingId } = await finished();
      await inTheStore((sql) =>
        sql.exec(
          `INSERT INTO agent_runs (id, tenant_id, workspace_id, item_id, agent_id, status, started_at, destination, stage)
           VALUES (?, ?, ?, ?, '', 'working', '2026-12-01T00:00:00.000Z', NULL, 'on_it')`,
          nextId(),
          ACCOUNT_NAME,
          WORKSPACE_ID,
          followingId,
        ),
      );
      const open = () => inTheStore((sql) => sql.exec<{ n: number }>('SELECT count(*) AS n FROM agent_runs WHERE item_id = ? AND ended_at IS NULL', followingId).one().n);
      expect(await open()).toBe(1);

      await send('set_done', { itemId, done: false });

      expect(await open()).toBe(0);
    });

    it('reopening takes the next Item’s whiteboard card off, and finishing again puts it back', async () => {
      // Filed on a Panel, since an Item in the Inbox is never on a whiteboard.
      const list = nextId();
      expect((await send('add_panel', { dashboardId: DASHBOARD_ID, panelId: list, name: 'Rent', kind: 'items' })).status).toBe(200);
      const itemId = await anItem({ dueDate: MONDAY, panelIds: [list] });
      await send('set_repeat', { itemId, repeat: weekly });
      await send('set_done', { itemId, done: true });
      const followingId = (await othersThan(itemId))[0]!.id;
      const board = nextId();
      expect((await send('add_panel', { dashboardId: DASHBOARD_ID, panelId: board, name: 'Plan', kind: 'whiteboard' })).status).toBe(200);
      expect((await send('place_card', { cardId: nextId(), panelId: board, itemId: followingId, boxId: null, x: 5, y: 6 })).status).toBe(200);
      const live = () => inTheStore((sql) => sql.exec<{ n: number }>('SELECT count(*) AS n FROM board_cards WHERE item_id = ? AND deleted_at IS NULL', followingId).one().n);
      expect(await live()).toBe(1);

      await send('set_done', { itemId, done: false });
      expect(await live()).toBe(0);

      await send('set_done', { itemId, done: true });
      expect(await live()).toBe(1);
    });

    it('a next Item that was merged away is not brought back by finishing again', async () => {
      const { itemId, nextId: followingId } = await finished();
      const other = await anItem({ message: 'Another note' });
      expect((await send('merge_items', { itemId: other, into: other, originalIds: [other, followingId] })).status).toBe(200);
      await send('set_done', { itemId, done: false });

      await send('set_done', { itemId, done: true });

      expect((await rowOf(followingId)).deleted_at).not.toBeNull();
      expect(await othersThan(itemId, followingId)).toHaveLength(0);
    });

    it('the next Item is filed on one of two Panels of different stage lists and the one left out is reported', async () => {
      const lists: string[] = [];
      for (const [name, stage] of [['Quiz', 'Beslist'], ['Tasks', 'Open']] as const) {
        const panelId = nextId();
        expect((await send('add_panel', { dashboardId: DASHBOARD_ID, panelId, name, kind: 'items' })).status).toBe(200);
        expect((await send('set_panel_stages', { panelId, stages: { use: 'own', listId: nextId(), stages: [{ id: nextId(), name: stage }] } })).status).toBe(200);
        lists.push(panelId);
      }
      const itemId = await anItem({ dueDate: MONDAY, panelIds: [lists[0]] });
      await send('set_repeat', { itemId, repeat: weekly });
      // Filed on both before one flow per Item, which no command can do now.
      await inTheStore((sql) =>
        sql.exec("INSERT INTO panel_items (tenant_id, panel_id, item_id, position, created_at) VALUES (?, ?, ?, 0, '2026-12-01T00:00:00.000Z')", ACCOUNT_NAME, lists[1]!, itemId),
      );

      const res = await send('set_done', { itemId, done: true });

      const [next] = await othersThan(itemId);
      expect(await panelsOf(next!.id)).toHaveLength(1);
      expect(((await res.json()) as { panelsSkipped?: string[] }).panelsSkipped).toHaveLength(1);
    });

    it('a repeating Item inside an open Item has its next one made inside it too', async () => {
      const parent = await anItem({ message: 'Weekly admin' });
      const itemId = await anItem({ dueDate: MONDAY });
      expect((await send('add_children', { parentId: parent, childIds: [itemId] })).status).toBe(200);
      await send('set_repeat', { itemId, repeat: weekly });

      await send('set_done', { itemId, done: true });

      const [next] = await othersThan(itemId, parent);
      const inside = await inTheStore((sql) =>
        sql.exec<{ parent_id: string }>('SELECT parent_id FROM item_children WHERE child_id = ? AND deleted_at IS NULL', next!.id).toArray().map((row) => row.parent_id),
      );
      expect(inside).toEqual([parent]);
    });

    it('the next Item already finished is left alone when the first is reopened', async () => {
      const { itemId, nextId: followingId } = await finished();
      await send('set_done', { itemId: followingId, done: true });
      const doneAt = (await rowOf(followingId)).completed_at;

      await send('set_done', { itemId, done: false });

      expect(await rowOf(followingId)).toMatchObject({ completed_at: doneAt, deleted_at: null });
    });
  });
});

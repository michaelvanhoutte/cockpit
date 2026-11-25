import { afterEach, beforeEach, describe, expect, inject, it, vi } from 'vitest';
import { applyD1Migrations, env, runDurableObjectAlarm } from 'cloudflare:test';
import { ACCOUNT_NAME, OTHER_ACCOUNT_NAME, WORKSPACE_ID, alsoWorkspaces, asUser, inTheStore, seedRegister, startFromEmpty, storeNamed, withoutTheGuide } from '../seed.js';
import { connected, mcp } from './connected-apps.support.js';

/**
 * Integration level, through the real Worker: "One flow per Item: an Item can sit
 * on two boards with different stages" (issue 1992). Which Panels a filing keeps
 * is a pure answer (packages/shared/tests/unit/domain/one-flow.test.ts); what
 * holds only against a real store is that each filing command is refused, or
 * leaves the other list, inside its own transaction, and that a filing nobody
 * typed is never refused.
 */

let seq = 0;
function nextId(): string {
  seq += 1;
  return `018f0000-0000-7000-8000-${String(seq).padStart(12, '0')}`;
}

/** Each change a second after the one before, so none is stale by the clock. */
let tick = 0;
const nextAt = () => new Date(Date.UTC(2026, 10, 21, 10, 0, tick++)).toISOString();

async function send(command: string, body: Record<string, unknown>, workspaceId: string = WORKSPACE_ID, commandId: string = nextId()) {
  return asUser(`http://cockpit.test/v1/commands/${command}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ commandId, issuedAt: nextAt(), workspaceId, ...body }),
  });
}

const dashboardOf = (workspaceId: string) => `${workspaceId}-dashboard-1`;

interface APanel {
  panelId: string;
  listId: string;
  stageIds: string[];
}

/** A Panel of items called `name`, with stages of its own where names are given. */
async function aPanel(name: string, stages: string[] | null, workspaceId = WORKSPACE_ID): Promise<APanel> {
  const panelId = nextId();
  const listId = nextId();
  const named = (stages ?? []).map((stage) => ({ id: nextId(), name: stage }));
  expect((await send('add_panel', { dashboardId: dashboardOf(workspaceId), panelId, name, kind: 'items' }, workspaceId)).status).toBe(200);
  if (stages) expect((await send('set_panel_stages', { panelId, stages: { use: 'own', listId, stages: named } }, workspaceId)).status).toBe(200);
  return { panelId, listId, stageIds: named.map((stage) => stage.id) };
}

/** A Panel called `name` sharing another's stages, so the two count as one list. */
async function aTwinOf(name: string, other: APanel): Promise<string> {
  const panelId = nextId();
  expect((await send('add_panel', { dashboardId: dashboardOf(WORKSPACE_ID), panelId, name, kind: 'items' })).status).toBe(200);
  expect((await send('set_panel_stages', { panelId, stages: { use: 'same', panelId: other.panelId } })).status).toBe(200);
  return panelId;
}

async function anItem(message: string, panelIds: string[], workspaceId = WORKSPACE_ID): Promise<string> {
  const itemId = nextId();
  expect((await send('capture_item', { itemId, message, panelIds }, workspaceId)).status).toBe(200);
  return itemId;
}

/** The Panels an Item is filed on, by id. */
const filedOn = (itemId: string) =>
  inTheStore((sql) => sql.exec<{ panel_id: string }>('SELECT panel_id FROM panel_items WHERE item_id = ? ORDER BY panel_id', itemId).toArray().map((row) => row.panel_id).sort());

const stageOf = (itemId: string) =>
  inTheStore((sql) => sql.exec<{ stage_id: string | null }>('SELECT stage_id FROM items WHERE id = ?', itemId).one().stage_id);

const itemsNamed = (itemId: string) => inTheStore((sql) => sql.exec('SELECT id FROM items WHERE id = ?', itemId).toArray().length);

/** An order naming `itemId` on top of what a Panel holds now. */
const onTopOf = (panelId: string, itemId: string) =>
  inTheStore((sql) => [itemId, ...sql.exec<{ item_id: string }>('SELECT item_id FROM panel_items WHERE panel_id = ? AND item_id <> ? ORDER BY position', panelId, itemId).toArray().map((row) => row.item_id)]);

const reason = async (res: Response) => ((await res.json()) as { error: string }).error;

/** Moves an Item on top of a Panel, off the ones named, or off every one where none are named. */
async function move(itemId: string, panelId: string, fromPanelIds?: string[], commandId?: string) {
  return send('move_item_to_panel', { itemId, panelId, order: await onTopOf(panelId, itemId), ...(fromPanelIds ? { fromPanelIds } : {}) }, WORKSPACE_ID, commandId);
}

async function add(itemId: string, panelId: string) {
  return send('add_item_to_panel', { itemId, panelId, order: await onTopOf(panelId, itemId) });
}

beforeEach(async () => {
  await applyD1Migrations(env.DB, inject('migrations'));
  await startFromEmpty();
  await seedRegister();
  await withoutTheGuide();
  await withoutTheGuide(OTHER_ACCOUNT_NAME);
  seq = 0;
  tick = 0;
});

afterEach(() => {
  vi.useRealTimers();
});

describe('Panels', () => {
  describe('a filing that would put an Item on two stage lists is refused whole, saying why', () => {
    it('refuses Tasks while the Item is on Quiz, naming both and saying to move, and files nothing', async () => {
      const quiz = await aPanel('Quiz', ['Beslist']);
      const tasks = await aPanel('Tasks', ['Open']);
      const item = await anItem('Offsite', [quiz.panelId]);

      const res = await add(item, tasks.panelId);

      expect(res.status).toBe(400);
      expect(await reason(res)).toBe("Offsite follows Quiz's stages, and an Item can be on one board with stages only. Move it to Tasks instead.");
      expect(await filedOn(item)).toEqual([quiz.panelId]);
    });

    it.each([
      { situation: 'a Panel sharing Quiz’s list', target: 'twin' },
      { situation: 'a Panel without stages', target: 'plain' },
    ])('files on $situation', async ({ target }) => {
      const quiz = await aPanel('Quiz', ['Beslist']);
      const other = target === 'twin' ? await aTwinOf('Twin', quiz) : (await aPanel('Plain', null)).panelId;
      const item = await anItem('Offsite', [quiz.panelId]);

      expect((await add(item, other)).status).toBe(200);

      expect(await filedOn(item)).toEqual([quiz.panelId, other].sort());
    });

    it('refuses a capture naming Quiz and Tasks, and captures nothing', async () => {
      const quiz = await aPanel('Quiz', ['Beslist']);
      const tasks = await aPanel('Tasks', ['Open']);
      const itemId = nextId();

      const res = await send('capture_item', { itemId, message: 'Offsite', panelIds: [quiz.panelId, tasks.panelId] });

      expect(res.status).toBe(400);
      expect(await reason(res)).toContain('Quiz and Tasks follow different stages');
      expect(await itemsNamed(itemId)).toBe(0);
    });

    it('files a capture naming Quiz and a Panel without stages on both', async () => {
      const quiz = await aPanel('Quiz', ['Beslist']);
      const plain = await aPanel('Plain', null);

      const item = await anItem('Offsite', [quiz.panelId, plain.panelId]);

      expect(await filedOn(item)).toEqual([quiz.panelId, plain.panelId].sort());
    });
  });

  describe('a move onto another list leaves every Panel of other lists', () => {
    it('moved from Quiz to Tasks, naming Quiz: on Tasks only', async () => {
      const quiz = await aPanel('Quiz', ['Beslist']);
      const tasks = await aPanel('Tasks', ['Open']);
      const item = await anItem('Offsite', [quiz.panelId]);

      expect((await move(item, tasks.panelId, [quiz.panelId])).status).toBe(200);

      expect(await filedOn(item)).toEqual([tasks.panelId]);
    });

    it('moved to Tasks from another Dashboard, naming Quiz on the first too: off both', async () => {
      const quiz = await aPanel('Quiz', ['Beslist']);
      const tasks = await aPanel('Tasks', ['Open']);
      const twin = await aTwinOf('Twin', quiz);
      const item = await anItem('Offsite', [quiz.panelId, twin]);

      expect((await move(item, tasks.panelId, [quiz.panelId, twin])).status).toBe(200);

      expect(await filedOn(item)).toEqual([tasks.panelId]);
    });

    it('moved to Tasks naming none of the Panels of Quiz’s list it would leave: refused, and still where it was', async () => {
      const quiz = await aPanel('Quiz', ['Beslist']);
      const tasks = await aPanel('Tasks', ['Open']);
      const plain = await aPanel('Plain', null);
      const item = await anItem('Offsite', [quiz.panelId, plain.panelId]);

      const res = await move(item, tasks.panelId, [plain.panelId]);

      expect(res.status).toBe(400);
      expect(await reason(res)).toContain("Offsite follows Quiz's stages");
      expect(await filedOn(item)).toEqual([quiz.panelId, plain.panelId].sort());
    });

    it('moved to Tasks while on a Panel without stages it does not name: keeps that Panel', async () => {
      const quiz = await aPanel('Quiz', ['Beslist']);
      const tasks = await aPanel('Tasks', ['Open']);
      const plain = await aPanel('Plain', null);
      const item = await anItem('Offsite', [quiz.panelId, plain.panelId]);

      expect((await move(item, tasks.panelId, [quiz.panelId])).status).toBe(200);

      expect(await filedOn(item)).toEqual([tasks.panelId, plain.panelId].sort());
    });

    it('naming the Panels it leaves twice leaves them once', async () => {
      const quiz = await aPanel('Quiz', ['Beslist']);
      const tasks = await aPanel('Tasks', ['Open']);
      const item = await anItem('Offsite', [quiz.panelId]);
      const commandId = nextId();

      expect((await move(item, tasks.panelId, [quiz.panelId], commandId)).status).toBe(200);
      expect((await move(item, tasks.panelId, [quiz.panelId], commandId)).status).toBe(200);
      // Under a new id, as a resend that lost its own: Quiz is already left, which asks nothing more.
      expect((await move(item, tasks.panelId, [quiz.panelId])).status).toBe(200);

      expect(await filedOn(item)).toEqual([tasks.panelId]);
    });

    it('naming a Panel of another Workspace to leave is refused, and the Item stays', async () => {
      await alsoWorkspaces();
      const quiz = await aPanel('Quiz', ['Beslist']);
      const tasks = await aPanel('Tasks', ['Open']);
      const foreign = await aPanel('Elders', ['Open'], 'ws-atlas');
      const item = await anItem('Offsite', [quiz.panelId]);

      const res = await move(item, tasks.panelId, [quiz.panelId, foreign.panelId]);

      expect(res.status).toBe(404);
      expect(await filedOn(item)).toEqual([quiz.panelId]);
    });
  });

  describe('saving a Panel’s Stages takes the named filings off, or is refused', () => {
    /** Quiz and Psycholoog on one list each, `count` Items on both. */
    async function itemsOnBoth(count: number) {
      const quiz = await aPanel('Quiz', ['Beslist']);
      const psycholoog = await aPanel('Psycholoog', ['Intake']);
      const items: string[] = [];
      for (let i = 0; i < count; i += 1) items.push(await anItem(`Offsite ${i}`, [quiz.panelId]));
      // Filed on Psycholoog second, as an Item was before the rule: its Stages save must now name each.
      for (const item of items) await inTheStore((sql) => sql.exec("INSERT INTO panel_items (tenant_id, panel_id, item_id, position, created_at) VALUES (?, ?, ?, ?, '2026-11-21T09:00:00.000Z')", ACCOUNT_NAME, psycholoog.panelId, item, items.indexOf(item)));
      return { quiz, psycholoog, items };
    }

    const ownList = () => ({ use: 'own', listId: nextId(), stages: [{ id: nextId(), name: 'Nieuw' }] });

    it('switched to its own list, naming all 4 filings: saved, and off Psycholoog', async () => {
      const { quiz, psycholoog, items } = await itemsOnBoth(4);

      const res = await send('set_panel_stages', { panelId: quiz.panelId, stages: ownList(), takesOff: items.map((itemId) => ({ itemId, panelId: psycholoog.panelId })) });

      expect(res.status).toBe(200);
      for (const item of items) expect(await filedOn(item)).toEqual([quiz.panelId]);
    });

    it('naming 3 of the 4: refused, and nothing changed', async () => {
      const { quiz, psycholoog, items } = await itemsOnBoth(4);

      const res = await send('set_panel_stages', { panelId: quiz.panelId, stages: ownList(), takesOff: items.slice(0, 3).map((itemId) => ({ itemId, panelId: psycholoog.panelId })) });

      expect(res.status).toBe(400);
      expect(await reason(res)).toContain('is also on Psycholoog');
      for (const item of items) expect(await filedOn(item)).toEqual([quiz.panelId, psycholoog.panelId].sort());
      expect(await inTheStore((sql) => sql.exec<{ stage_list_id: string }>('SELECT stage_list_id FROM panels WHERE id = ?', quiz.panelId).one().stage_list_id)).toBe(quiz.listId);
    });

    it('switched with no Item on another list: saved, naming nothing', async () => {
      const quiz = await aPanel('Quiz', ['Beslist']);
      await anItem('Offsite', [quiz.panelId]);

      expect((await send('set_panel_stages', { panelId: quiz.panelId, stages: ownList() })).status).toBe(200);
    });

    it('naming a filing of an Item that is not on this Panel takes nothing off it', async () => {
      const { quiz, psycholoog } = await itemsOnBoth(1);
      const stranger = await anItem('Elders', [psycholoog.panelId]);

      const res = await send('set_panel_stages', { panelId: quiz.panelId, stages: { use: 'none' }, takesOff: [{ itemId: stranger, panelId: psycholoog.panelId }] });

      expect(res.status).toBe(200);
      expect(await filedOn(stranger)).toEqual([psycholoog.panelId]);
    });

    it('takes an Item off the list that held its stage: it keeps In progress with no stage', async () => {
      const { quiz, psycholoog, items } = await itemsOnBoth(1);
      // In Psycholoog's stage, as an Item could be before the rule.
      await inTheStore((sql) => sql.exec('UPDATE items SET stage_id = ?, started_at = ? WHERE id = ?', psycholoog.stageIds[0], '2026-11-21T09:00:00.000Z', items[0]));

      const res = await send('set_panel_stages', { panelId: quiz.panelId, stages: ownList(), takesOff: [{ itemId: items[0], panelId: psycholoog.panelId }] });

      expect(res.status).toBe(200);
      expect(await stageOf(items[0]!)).toBeNull();
    });
  });

  describe('a filing nobody typed is never refused: the first stage list named wins', () => {
    it('Merge filing the new Item from originals on two lists files it on the first list, and names the Panel skipped', async () => {
      const quiz = await aPanel('Quiz', ['Beslist']);
      const tasks = await aPanel('Tasks', ['Open']);
      const a = await anItem('Offsite A', [quiz.panelId]);
      const b = await anItem('Offsite B', [tasks.panelId]);
      const merged = nextId();

      const res = await send('merge_items', { itemId: merged, originalIds: [a, b], title: 'Offsite', description: 'Both' });

      expect(res.status).toBe(200);
      expect(await filedOn(merged)).toHaveLength(1);
      const answer = (await res.json()) as { panelsSkipped?: string[] };
      expect(answer.panelsSkipped).toHaveLength(1);
      expect(['Quiz', 'Tasks']).toContain(answer.panelsSkipped![0]);
    });

    it('Merge from originals on one list and a Panel without stages files it on both', async () => {
      const quiz = await aPanel('Quiz', ['Beslist']);
      const plain = await aPanel('Plain', null);
      const a = await anItem('Offsite A', [quiz.panelId]);
      const b = await anItem('Offsite B', [plain.panelId]);
      const merged = nextId();

      const res = await send('merge_items', { itemId: merged, originalIds: [a, b], title: 'Offsite', description: 'Both' });

      expect(res.status).toBe(200);
      expect(await filedOn(merged)).toEqual([quiz.panelId, plain.panelId].sort());
      expect(((await res.json()) as { panelsSkipped?: string[] }).panelsSkipped).toBeUndefined();
    });

    it('a repeat’s new copy, its series saved on two lists before the rule, files on the first and the rest is skipped', async () => {
      const quiz = await aPanel('Quiz', ['Beslist']);
      const tasks = await aPanel('Tasks', ['Open']);
      const seriesId = nextId();
      const rule = { frequency: 'weekly', nextOn: '2090-01-09', dueAfterDays: null, timeZone: 'Europe/Brussels' };
      const make = await send('create_recurring_item', { seriesId, title: 'Weekly review', description: '', priority: null, panelIds: [quiz.panelId], repeat: rule }, WORKSPACE_ID);
      expect(make.status).toBe(200);
      // Settings saved before this release: a second list the save would now refuse.
      await inTheStore((sql) => sql.exec("INSERT INTO series_panels (tenant_id, series_id, panel_id, position, created_at) VALUES (?, ?, ?, 1, '2090-01-01T00:00:00.000Z')", ACCOUNT_NAME, seriesId, tasks.panelId));

      vi.useFakeTimers({ toFake: ['Date'], now: Date.parse('2090-01-09T08:00:00.000Z') });
      try {
        await runDurableObjectAlarm(storeNamed(ACCOUNT_NAME));
      } finally {
        vi.useRealTimers();
      }

      const copy = await inTheStore((sql) => sql.exec<{ id: string }>('SELECT id FROM items WHERE series_id = ?', seriesId).toArray().map((row) => row.id));
      expect(copy).toHaveLength(1);
      expect(await filedOn(copy[0]!)).toEqual([quiz.panelId]);
    });
  });

  describe('a connection’s or a repeat’s Panels can’t be saved across two lists', () => {
    const rule = { frequency: 'weekly', nextOn: '2090-01-09', dueAfterDays: null, timeZone: 'Europe/Brussels' };

    it('a repeat naming Quiz and Tasks is refused, with the reason', async () => {
      const quiz = await aPanel('Quiz', ['Beslist']);
      const tasks = await aPanel('Tasks', ['Open']);

      const res = await send('create_recurring_item', { seriesId: nextId(), title: 'Weekly review', description: '', priority: null, panelIds: [quiz.panelId, tasks.panelId], repeat: rule });

      expect(res.status).toBe(400);
      expect(await reason(res)).toContain('Quiz and Tasks follow different stages');
    });

    it('a repeat naming Quiz and a Panel without stages is saved', async () => {
      const quiz = await aPanel('Quiz', ['Beslist']);
      const plain = await aPanel('Plain', null);

      const res = await send('create_recurring_item', { seriesId: nextId(), title: 'Weekly review', description: '', priority: null, panelIds: [quiz.panelId, plain.panelId], repeat: rule });

      expect(res.status).toBe(200);
    });
  });
});

interface ToolAnswer {
  isError?: boolean;
  content: { type: string; text: string }[];
}

async function call(token: string, tool: string, args: Record<string, unknown>): Promise<ToolAnswer> {
  const answer = await mcp(token, 'tools/call', { name: tool, arguments: args });
  expect(answer.status).toBe(200);
  return ((await answer.json()) as { result: ToolAnswer }).result;
}

const textOf = (answer: ToolAnswer) => answer.content[0]!.text;

describe('MCP connections', () => {
  describe('an agent is told why a filing was refused', () => {
    it('create_item naming Panels of two lists answers with both named and writes no item', async () => {
      const { token } = await connected();
      await aPanel('Quiz', ['Beslist']);
      await aPanel('Tasks', ['Open']);

      const answer = await call(token, 'create_item', { message: 'Offsite', panels: ['Quiz', 'Tasks'] });

      expect(answer.isError).toBe(true);
      expect(textOf(answer)).toContain('Quiz and Tasks follow different stages');
      expect(await inTheStore((sql) => sql.exec("SELECT id FROM items WHERE captured_message = 'Offsite'").toArray().length)).toBe(0);
    });

    it('add_panels naming Panels of two lists answers with both named, before filing either', async () => {
      const { token } = await connected();
      await aPanel('Quiz', ['Beslist']);
      await aPanel('Tasks', ['Open']);
      const item = await anItem('Offsite', []);

      const answer = await call(token, 'update_item', { id: item, add_panels: ['Quiz', 'Tasks'] });

      expect(answer.isError).toBe(true);
      expect(textOf(answer)).toContain('Quiz and Tasks follow different stages');
      expect(await filedOn(item)).toEqual([]);
    });

    it('add_panels onto another list than the Item’s says to move instead', async () => {
      const { token } = await connected();
      const quiz = await aPanel('Quiz', ['Beslist']);
      await aPanel('Tasks', ['Open']);
      const item = await anItem('Offsite', [quiz.panelId]);

      const answer = await call(token, 'update_item', { id: item, add_panels: ['Tasks'] });

      expect(answer.isError).toBe(true);
      expect(textOf(answer)).toContain("Offsite follows Quiz's stages");
      expect(textOf(answer)).toContain('Move it to Tasks instead.');
      expect(await filedOn(item)).toEqual([quiz.panelId]);
    });

    it('move_to_panel onto another list leaves the other list’s Panels and says so', async () => {
      const { token } = await connected();
      const quiz = await aPanel('Quiz', ['Beslist']);
      const tasks = await aPanel('Tasks', ['Open']);
      const item = await anItem('Offsite', [quiz.panelId]);

      const answer = await call(token, 'update_item', { id: item, move_to_panel: 'Tasks' });

      expect(answer.isError).toBeFalsy();
      expect(textOf(answer)).toContain('off every other Panel it was on');
      expect(await filedOn(item)).toEqual([tasks.panelId]);
    });

    it('add_panels beside remove_panels swaps the Item onto another list', async () => {
      const { token } = await connected();
      const quiz = await aPanel('Quiz', ['Beslist']);
      const tasks = await aPanel('Tasks', ['Open']);
      const item = await anItem('Offsite', [quiz.panelId]);

      const answer = await call(token, 'update_item', { id: item, add_panels: ['Tasks'], remove_panels: ['Quiz'] });

      expect(answer.isError).toBeFalsy();
      expect(await filedOn(item)).toEqual([tasks.panelId]);
    });
  });
});

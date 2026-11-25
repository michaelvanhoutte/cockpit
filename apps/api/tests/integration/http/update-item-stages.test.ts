import { afterEach, beforeEach, describe, expect, inject, it, vi } from 'vitest';
import { env, applyD1Migrations } from 'cloudflare:test';
import { ACCOUNT_WIDE, isWaiting, itemStatus, type Item } from '@cockpit/shared';
import {
  DASHBOARD_ID,
  OTHER_ACCOUNT_NAME,
  USER_ID,
  WORKSPACE_ID,
  accountOf,
  asUser,
  inStoreAsItIs,
  seedRegister,
  startFromEmpty,
  withoutTheGuide,
} from '../seed.js';
import { ORIGIN, connected, mcp } from './connected-apps.support.js';

interface ToolAnswer {
  isError?: boolean;
  content: { type: string; text: string }[];
}

/**
 * Integration level, through the whole Worker: a connected app seeing and
 * setting an Item's status, stage and wait apart ("Board view: connected apps
 * see waiting as a status and can't set a stage", issue 1898). Every case
 * enters the way an app does, through `/mcp`, because which stages an Item may
 * be put at is read from the Panels it is filed on in the account's own store.
 * How the arguments are read and which commands each comes to is L1
 * (tests/unit/mcp/update-item.test.ts, tests/unit/mcp/find-items.test.ts); the
 * steps themselves are the shared ones, and each command's rules are its own.
 */

beforeEach(async () => {
  await applyD1Migrations(env.DB, inject('migrations'));
  await startFromEmpty();
  await seedRegister();
  await withoutTheGuide();
  await withoutTheGuide(OTHER_ACCOUNT_NAME);
});

afterEach(() => {
  vi.useRealTimers();
});

const EARLIER = '2026-01-01T00:00:00.000Z';

let seq = 0;
function nextId(): string {
  seq += 1;
  return `018f0000-0000-7000-8000-${String(seq).padStart(12, '0')}`;
}

async function send(command: string, body: Record<string, unknown>) {
  return asUser(`${ORIGIN}/v1/commands/${command}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ commandId: nextId(), issuedAt: EARLIER, workspaceId: WORKSPACE_ID, ...body }),
  });
}

/** A Panel of items with stages of its own: its id and its stages' ids in order. */
async function aPanelWithStages(panelName: string, names: string[]): Promise<{ panelId: string; stageIds: string[] }> {
  const panelId = nextId();
  const stages = names.map((name) => ({ id: nextId(), name }));
  expect((await send('add_panel', { dashboardId: DASHBOARD_ID, panelId, name: panelName, kind: 'items' })).status).toBe(200);
  expect((await send('set_panel_stages', { panelId, stages: { use: 'own', listId: nextId(), stages } })).status).toBe(200);
  return { panelId, stageIds: stages.map((stage) => stage.id) };
}

/** A Panel with the same stages as another, so the two count as one list. */
async function aPanelLinkedTo(panelName: string, other: string): Promise<string> {
  const panelId = nextId();
  expect((await send('add_panel', { dashboardId: DASHBOARD_ID, panelId, name: panelName, kind: 'items' })).status).toBe(200);
  expect((await send('set_panel_stages', { panelId, stages: { use: 'same', panelId: other } })).status).toBe(200);
  return panelId;
}

async function anItemOn(message: string, panelIds: string[]): Promise<string> {
  const itemId = nextId();
  expect((await send('capture_item', { itemId, message, panelIds })).status).toBe(200);
  return itemId;
}

async function read(itemId: string): Promise<Item> {
  const snapshot = (await (await asUser(`${ORIGIN}/v1/workspaces/${WORKSPACE_ID}/snapshot`)).json()) as { items: Item[] };
  const found = snapshot.items.find((item) => item.id === itemId);
  if (!found) throw new Error(`item ${itemId} is not in the snapshot`);
  return found;
}

async function call(token: string, tool: string, args: Record<string, unknown>): Promise<ToolAnswer> {
  const answer = await mcp(token, 'tools/call', { name: tool, arguments: args });
  expect(answer.status).toBe(200);
  return ((await answer.json()) as { result: ToolAnswer }).result;
}

const updateItem = (token: string, args: Record<string, unknown>) => call(token, 'update_item', args);
const findItems = (token: string, args: Record<string, unknown> = {}) => call(token, 'find_items', args);
const textOf = (answer: ToolAnswer) => answer.content[0]!.text;
const titlesIn = (answer: ToolAnswer) => [...textOf(answer).matchAll(/^(.*)\nNext action: /gm)].map((found) => found[1]);

/** How many commands the app has written, so a refusal can show it wrote none. */
const commandsLogged = () =>
  inStoreAsItIs(accountOf(USER_ID), (sql) => Number(sql.exec('SELECT count(*) AS n FROM commands').one().n));

describe('MCP connections', () => {
  describe('an app is told an item’s status, stage and wait apart', () => {
    it('reports an In progress item in Interview that is waiting, with its stage and since when', async () => {
      const { token } = await connected();
      const { panelId, stageIds } = await aPanelWithStages('Job search', ['Screening', 'Interview']);
      const itemId = await anItemOn('Acme — Director of Product', [panelId]);
      expect((await send('set_started', { itemId, started: true, stageId: stageIds[1] })).status).toBe(200);
      expect((await send('wait_for_reply', { itemId, days: 3, timeZone: 'UTC' })).status).toBe(200);

      const found = await findItems(token);

      expect(found.isError).toBeFalsy();
      expect(textOf(found)).toContain('Status: In progress\n');
      expect(textOf(found)).toContain('Stage: Interview');
      expect(textOf(found)).toMatch(/Waiting for a reply: yes, since \d{4}-\d{2}-\d{2}/);
    });

    it('names a deleted stage as such, since the item still sits in it', async () => {
      const { token } = await connected();
      const { panelId, stageIds } = await aPanelWithStages('Job search', ['Screening', 'Interview']);
      const itemId = await anItemOn('Acme', [panelId]);
      expect((await send('set_started', { itemId, started: true, stageId: stageIds[1] })).status).toBe(200);
      const saved = await send('set_panel_stages', {
        panelId,
        stages: { use: 'own', listId: await listIdOf(panelId), stages: [{ id: stageIds[0], name: 'Screening' }] },
      });
      expect(saved.status).toBe(200);

      expect(textOf(await findItems(token))).toContain('Stage: Interview (deleted)');
    });

    it('finds the items In progress in any stage, and those waiting whatever their status, as separate questions', async () => {
      const { token } = await connected();
      const { panelId, stageIds } = await aPanelWithStages('Job search', ['Screening', 'Interview']);
      const staged = await anItemOn('In a stage', [panelId]);
      const stagedWaiting = await anItemOn('In a stage, waiting', [panelId]);
      const todoWaiting = await anItemOn('To do, waiting', [panelId]);
      await anItemOn('Plain', [panelId]);
      for (const id of [staged, stagedWaiting]) expect((await send('set_started', { itemId: id, started: true, stageId: stageIds[0] })).status).toBe(200);
      for (const id of [stagedWaiting, todoWaiting]) expect((await send('wait_for_reply', { itemId: id, days: 3, timeZone: 'UTC' })).status).toBe(200);

      expect(titlesIn(await findItems(token, { status: 'In progress' })).toSorted()).toEqual(['In a stage', 'In a stage, waiting']);
      expect(titlesIn(await findItems(token, { waiting: true })).toSorted()).toEqual(['In a stage, waiting', 'To do, waiting']);
      expect(titlesIn(await findItems(token, { status: 'In progress', waiting: true }))).toEqual(['In a stage, waiting']);
      expect(titlesIn(await findItems(token, { waiting: false })).toSorted()).toEqual(['In a stage', 'Plain']);
    });

    it('refuses the status Waiting for reply, naming the three statuses and the waiting filter', async () => {
      const { token } = await connected();

      const refused = await findItems(token, { status: 'Waiting for reply' });

      expect(refused.isError).toBe(true);
      expect(textOf(refused)).toContain('"To do", "In progress", "Done"');
      expect(textOf(refused)).toContain('waiting true');
    });
  });

  describe('an app sets the stage by name from the item’s own stage choices', () => {
    it('puts a To do item In progress at the stage, and says so', async () => {
      const { token } = await connected();
      const { panelId, stageIds } = await aPanelWithStages('Job search', ['Screening', 'Interview']);
      const itemId = await anItemOn('Acme', [panelId]);

      const set = await updateItem(token, { id: itemId, stage: 'interview' });

      expect(set.isError).toBeFalsy();
      expect(textOf(set)).toContain('stage Interview, In progress');
      const after = await read(itemId);
      expect(itemStatus(after)).toBe('in_progress');
      expect(after.stageId).toBe(stageIds[1]);
      expect(after.startedAt).not.toBeNull();
    });

    it('moves an item between stages, keeping when it first started', async () => {
      const { token } = await connected();
      const { panelId } = await aPanelWithStages('Job search', ['Screening', 'Interview']);
      const itemId = await anItemOn('Acme', [panelId]);
      await updateItem(token, { id: itemId, stage: 'Screening' });
      const startedAt = (await read(itemId)).startedAt;

      await updateItem(token, { id: itemId, stage: 'Interview' });

      expect((await read(itemId)).startedAt).toBe(startedAt);
    });

    it('refuses a name that is none of the item’s stages, naming the ones it has, and writes nothing', async () => {
      const { token } = await connected();
      const { panelId } = await aPanelWithStages('Job search', ['Screening', 'Interview']);
      const itemId = await anItemOn('Acme', [panelId]);
      const before = await commandsLogged();

      const refused = await updateItem(token, { id: itemId, stage: 'Offer', priority: 'high' });

      expect(refused.isError).toBe(true);
      expect(textOf(refused)).toContain('"Screening", "Interview"');
      expect(await commandsLogged()).toBe(before);
      expect(await read(itemId)).toMatchObject({ stageId: null, priority: null });
    });

    it('refuses a stage on an item inside another, naming the parent, and says what else in the call applied', async () => {
      const { token } = await connected();
      const { panelId } = await aPanelWithStages('Job search', ['Screening', 'Interview']);
      const itemId = await anItemOn('Quizantwoord', [panelId]);
      const parentId = await anItemOn('Categorie: Natuur', []);
      expect((await send('add_children', { parentId, childIds: [itemId] })).status).toBe(200);

      const refused = await updateItem(token, { id: itemId, priority: 'high', stage: 'Interview' });

      expect(refused.isError).toBe(true);
      expect(textOf(refused)).toContain('Quizantwoord is inside Categorie: Natuur, and an Item inside another has no stage.');
      expect(textOf(refused)).toContain('Changed priority');
      expect(await read(itemId)).toMatchObject({ stageId: null, priority: 'high' });
    });

    it('refuses a stage for an item filed on no Panel with stages', async () => {
      const { token } = await connected();
      await aPanelWithStages('Job search', ['Screening', 'Interview']);
      const plainPanel = nextId();
      expect((await send('add_panel', { dashboardId: DASHBOARD_ID, panelId: plainPanel, name: 'Plain', kind: 'items' })).status).toBe(200);
      const itemId = await anItemOn('Acme', [plainPanel]);

      const refused = await updateItem(token, { id: itemId, stage: 'Interview' });

      expect(refused.isError).toBe(true);
      expect(textOf(refused)).toContain('no Panel that has stages');
    });

    it('does not offer the stages of a Panel the item is not filed on, though it is looked at there', async () => {
      const { token } = await connected();
      const { panelId } = await aPanelWithStages('Job search', ['Screening', 'Interview']);
      await aPanelWithStages('Hiring', ['Phone screen', 'Onsite']);
      const itemId = await anItemOn('Acme', [panelId]);

      expect((await updateItem(token, { id: itemId, stage: 'Onsite' })).isError).toBe(true);
    });

    it('refuses a name two different lists on the item’s Panels both use, naming the Panels, and writes nothing', async () => {
      const { token } = await connected();
      const jobs = await aPanelWithStages('Job search', ['Screening', 'Interview']);
      const hiring = await aPanelWithStages('Hiring', ['Interview', 'Onsite']);
      const itemId = await anItemOn('Acme', [jobs.panelId]);
      // Filed on both lists as an Item could be before the rule (issue 1992), which only a row written directly can still be.
      await inStoreAsItIs(accountOf(USER_ID), (sql) =>
        sql.exec("INSERT INTO panel_items (tenant_id, panel_id, item_id, position, created_at) VALUES (?, ?, ?, 0, '2026-01-01T00:00:00.000Z')", accountOf(USER_ID), hiring.panelId, itemId),
      );
      const before = await commandsLogged();

      const ambiguous = await updateItem(token, { id: itemId, stage: 'Interview' });

      expect(ambiguous.isError).toBe(true);
      expect(textOf(ambiguous)).toContain('"Job search" and "Hiring"');
      expect(await commandsLogged()).toBe(before);
      // A name only one of them has is still found.
      expect((await updateItem(token, { id: itemId, stage: 'Onsite' })).isError).toBeFalsy();
      expect((await read(itemId)).stageId).toBe(hiring.stageIds[1]);
    });

    it('counts Panels that share one list as one, so a name in it is not ambiguous', async () => {
      const { token } = await connected();
      const jobs = await aPanelWithStages('Job search', ['Screening', 'Interview']);
      const linked = await aPanelLinkedTo('Job search again', jobs.panelId);
      const itemId = await anItemOn('Acme', [jobs.panelId, linked]);

      const set = await updateItem(token, { id: itemId, stage: 'Interview' });

      expect(set.isError).toBeFalsy();
      expect((await read(itemId)).stageId).toBe(jobs.stageIds[1]);
    });

    it('reopens a finished item, finished long ago, and puts it at the stage', async () => {
      const { token } = await connected();
      const { panelId, stageIds } = await aPanelWithStages('Job search', ['Screening', 'Interview']);
      const itemId = await anItemOn('Acme', [panelId]);
      expect((await send('set_done', { itemId, done: true })).status).toBe(200);
      await inStoreAsItIs(accountOf(USER_ID), (sql) => {
        sql.exec("UPDATE items SET completed_at = '2026-01-02T00:00:00.000Z' WHERE id = ?", itemId);
      });

      const set = await updateItem(token, { id: itemId, stage: 'Interview' });

      expect(set.isError).toBeFalsy();
      const after = await read(itemId);
      expect(after.completedAt).toBeNull();
      expect(after.stageId).toBe(stageIds[1]);
    });

    it('takes the stage off with to_do, and keeps it with in_progress', async () => {
      const { token } = await connected();
      const { panelId, stageIds } = await aPanelWithStages('Job search', ['Screening', 'Interview']);
      const itemId = await anItemOn('Acme', [panelId]);
      await updateItem(token, { id: itemId, stage: 'Interview' });

      await updateItem(token, { id: itemId, status: 'in_progress' });
      expect((await read(itemId)).stageId).toBe(stageIds[1]);

      await updateItem(token, { id: itemId, status: 'to_do' });
      expect(await read(itemId)).toMatchObject({ stageId: null, startedAt: null });
    });
  });

  describe('an app sets the wait apart from the status and the stage', () => {
    it('waits for so many days, due that many days on, leaving the status and the stage as they were', async () => {
      // Connected on the real clock: a token saved under a fixed past date expires before it is saved.
      const { token } = await connected();
      vi.useFakeTimers({ toFake: ['Date'], now: Date.parse('2026-10-19T09:00:00.000Z') });
      const { panelId, stageIds } = await aPanelWithStages('Job search', ['Screening', 'Interview']);
      const itemId = await anItemOn('Acme', [panelId]);
      await updateItem(token, { id: itemId, stage: 'Interview' });

      const waited = await updateItem(token, { id: itemId, wait: 3 });

      expect(waited.isError).toBeFalsy();
      const after = await read(itemId);
      expect(isWaiting(after)).toBe(true);
      expect(itemStatus(after)).toBe('in_progress');
      expect(after.stageId).toBe(stageIds[1]);
      expect(after.dueDate).toBe('2026-10-22');
      expect(after.waitingSince).toBe('2026-10-19T09:00:00.000Z');
    });

    it('keeps the wait through a change of stage, status and Done', async () => {
      const { token } = await connected();
      const { panelId } = await aPanelWithStages('Job search', ['Screening', 'Interview']);
      const itemId = await anItemOn('Acme', [panelId]);
      await updateItem(token, { id: itemId, wait: 3 });

      await updateItem(token, { id: itemId, stage: 'Screening' });
      expect(isWaiting(await read(itemId))).toBe(true);
      await updateItem(token, { id: itemId, status: 'to_do' });
      expect(isWaiting(await read(itemId))).toBe(true);
      await updateItem(token, { id: itemId, status: 'in_progress' });
      expect(isWaiting(await read(itemId))).toBe(true);
    });

    // "Waiting for reply: ending a wait… leaves the wrong due date" (issue 1952): the delay is the account's stored one.
    it('ends the wait with stop_waiting, due the account’s reply delay from today, keeping the stage and start', async () => {
      const { token } = await connected();
      vi.useFakeTimers({ toFake: ['Date'], now: Date.parse('2026-10-19T09:00:00.000Z') });
      const { panelId, stageIds } = await aPanelWithStages('Job search', ['Screening', 'Interview']);
      const itemId = await anItemOn('Acme', [panelId]);
      await updateItem(token, { id: itemId, stage: 'Interview', wait: 3 });
      expect((await send('set_reply_days', { workspaceId: ACCOUNT_WIDE, days: 2 })).status).toBe(200);
      const waiting = await read(itemId);

      const stopped = await updateItem(token, { id: itemId, stop_waiting: true });

      expect(stopped.isError).toBeFalsy();
      expect(textOf(stopped)).toContain('due 2026-10-21');
      const after = await read(itemId);
      expect(isWaiting(after)).toBe(false);
      expect(after).toMatchObject({ stageId: stageIds[1], dueDate: '2026-10-21', startedAt: waiting.startedAt });
    });

    it('says nothing was changed where stop_waiting is asked of an item that is not waiting', async () => {
      const { token } = await connected();
      const itemId = await anItemOn('Plain', []);

      const answer = await updateItem(token, { id: itemId, stop_waiting: true });

      expect(answer.isError).toBeFalsy();
      expect(textOf(answer)).toContain('Nothing to change');
    });

    it('refuses status waiting, naming wait, and writes nothing', async () => {
      const { token } = await connected();
      const itemId = await anItemOn('Plain', []);
      const before = await commandsLogged();

      const refused = await updateItem(token, { id: itemId, status: 'waiting', days: 3 });
      const bare = await updateItem(token, { id: itemId, status: 'waiting' });

      expect(refused.isError).toBe(true);
      expect(textOf(refused)).toContain('days');
      expect(textOf(refused)).toContain('give wait');
      expect(bare.isError).toBe(true);
      expect(textOf(bare)).toContain('wait, the number of days');
      expect(await commandsLogged()).toBe(before);
    });
  });

  describe('create_item waits for a reply as a flag beside the status it was given', () => {
    it('refuses status waiting, naming wait', async () => {
      const { token } = await connected();

      const refused = await call(token, 'create_item', { message: 'Wait on Bart', workspace: 'Workspace 1', status: 'waiting' });

      expect(refused.isError).toBe(true);
      expect(textOf(refused)).toContain('wait, the number of days');
    });
  });
});

/** The id of the list a Panel points at, read where the app's own commands cannot see it. */
async function listIdOf(panelId: string): Promise<string> {
  return inStoreAsItIs(accountOf(USER_ID), (sql) => String(sql.exec('SELECT stage_list_id AS id FROM panels WHERE id = ?', panelId).one().id));
}

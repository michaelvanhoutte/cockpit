import { beforeEach, describe, expect, inject, it } from 'vitest';
import { applyD1Migrations, env } from 'cloudflare:test';
import type { FilingSuggestion, WorkspaceSnapshot } from '@cockpit/shared';
import { ACCOUNT_NAME, WORKSPACE_ID, alsoWorkspaces, asUser, inTheStore, seedRegister, startFromEmpty, storeNamed } from '../seed.js';

/**
 * Integration level, through the real Worker: a capture that names the Item it
 * goes inside, or the category and column a heading's + gave it ("Panels: a new
 * Item can't be added straight inside another Item or under a category
 * heading", issue 2088). Which chips Capture shows and what it draws ahead is
 * F1; what holds only against the real store is the order among a parent's
 * children, the one transaction that makes the Item and puts it inside, and
 * that a parent or stage that is no longer there is skipped, never refused.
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

async function capture(extra: Record<string, unknown> = {}, workspaceId: string = WORKSPACE_ID, itemId = nextId()): Promise<string> {
  const response = await send('capture_item', { itemId, message: 'Hagel valt vooral in de zomer', ...extra }, workspaceId);
  expect(response.status).toBe(200);
  return itemId;
}

async function aPanel(workspaceId = WORKSPACE_ID): Promise<string> {
  const panelId = nextId();
  expect((await send('add_panel', { dashboardId: `${workspaceId}-dashboard-1`, panelId, name: `Garden ${seq}`, kind: 'items' }, workspaceId)).status).toBe(200);
  return panelId;
}

/** A Panel with stages of its own; the list and the stages in order. */
async function aStagedPanel(names: string[]): Promise<{ panelId: string; listId: string; stageIds: string[] }> {
  const panelId = await aPanel();
  const listId = nextId();
  const stages = names.map((name) => ({ id: nextId(), name }));
  expect((await send('set_panel_stages', { panelId, stages: { use: 'own', listId, stages } })).status).toBe(200);
  return { panelId, listId, stageIds: stages.map((stage) => stage.id) };
}

async function read(): Promise<WorkspaceSnapshot> {
  const res = await asUser(`http://cockpit.test/v1/workspaces/${WORKSPACE_ID}/snapshot`);
  expect(res.status).toBe(200);
  return (await res.json()) as WorkspaceSnapshot;
}

/** The children of a parent, in order. */
async function childrenOf(parentId: string): Promise<string[]> {
  return ((await read()).children ?? []).filter((row) => row.parentId === parentId).sort((a, b) => a.position - b.position).map((row) => row.childId);
}

async function inTheInbox(itemId: string): Promise<boolean> {
  const answer = await storeNamed(ACCOUNT_NAME).unfiledItemsInWorkspace(ACCOUNT_NAME, WORKSPACE_ID);
  if (answer.status !== 'ok') throw new Error(JSON.stringify(answer));
  return answer.value.some((item) => item.id === itemId);
}

async function stored(itemId: string) {
  return inTheStore((sql) =>
    sql
      .exec<{ category: string | null; started_at: string | null; stage_id: string | null }>('SELECT category, started_at, stage_id FROM items WHERE id = ?', itemId)
      .one(),
  );
}

beforeEach(async () => {
  await applyD1Migrations(env.DB, inject('migrations'));
  await startFromEmpty();
  await seedRegister();
  seq = 0;
  tick = 0;
});

describe('Panels', () => {
  describe('a note captured inside an Item is its last child, on no Panel and with no stage', () => {
    it('after the three it holds, the fourth', async () => {
      const parent = await capture();
      const held = [await capture(), await capture(), await capture()];
      expect((await send('add_children', { parentId: parent, childIds: held })).status).toBe(200);

      const added = await capture({ parentId: parent });

      expect(await childrenOf(parent)).toEqual([...held, added]);
      expect((await read()).items.find((item) => item.id === parent)).toMatchObject({ childrenCount: 4 });
    });

    it('holding none, it is the only child and the parent counts it', async () => {
      const parent = await capture();

      const added = await capture({ parentId: parent });

      expect(await childrenOf(parent)).toEqual([added]);
      expect((await read()).items.find((item) => item.id === parent)).toMatchObject({ childrenCount: 1, childrenDone: 0 });
      expect(await inTheInbox(added)).toBe(false);
    });

    it('of a parent on a staged Panel, it has no stage and no filing of its own', async () => {
      const { panelId, stageIds } = await aStagedPanel(['Beslist']);
      const parent = await capture({ panelIds: [panelId] });

      const added = await capture({ parentId: parent, started: true, stageId: stageIds[0] });

      expect(await stored(added)).toMatchObject({ stage_id: null, started_at: null });
      expect((await read()).filings.filter((filing) => filing.itemId === added)).toEqual([]);
      expect(await childrenOf(parent)).toEqual([added]);
    });

    it('sent as In progress, it is still To do', async () => {
      const parent = await capture();

      const added = await capture({ parentId: parent, started: true });

      expect(await stored(added)).toMatchObject({ stage_id: null, started_at: null });
      expect(await childrenOf(parent)).toEqual([added]);
    });

    it('naming Panels as well, it is inside the parent and filed on them', async () => {
      const panelId = await aPanel();
      const parent = await capture();

      const added = await capture({ parentId: parent, panelIds: [panelId] });

      expect(await childrenOf(parent)).toEqual([added]);
      expect((await read()).filings.filter((filing) => filing.itemId === added).map((filing) => filing.panelId)).toEqual([panelId]);
    });
  });

  describe('a parent that is no longer there to hold the note is skipped, never a reason to refuse it', () => {
    it.each([
      {
        situation: 'dismissed before the note lands',
        arrange: async () => {
          const parent = await capture();
          expect((await send('set_dismissed', { itemId: parent, dismissed: true })).status).toBe(200);
          return parent;
        },
      },
      {
        situation: 'of another Workspace',
        arrange: async () => {
          await alsoWorkspaces();
          return capture({}, 'ws-atlas');
        },
      },
      { situation: 'an id that never existed', arrange: async () => nextId() },
    ])('$situation: the note lands in the Inbox', async ({ arrange }) => {
      const parent = await arrange();

      const added = await capture({ parentId: parent });

      expect(await inTheInbox(added)).toBe(true);
      expect((await read()).children ?? []).toEqual([]);
    });

    it('the Panel File on named still files it', async () => {
      const panelId = await aPanel();
      const added = await capture({ parentId: nextId(), panelIds: [panelId] });

      expect((await read()).filings.filter((filing) => filing.itemId === added).map((filing) => filing.panelId)).toEqual([panelId]);
    });
  });

  describe('the same note sent twice is one Item inside its parent once', () => {
    it.each([
      { situation: 'the same command again', again: (itemId: string, commandId: string) => ({ itemId, commandId }) },
      { situation: 'the same note under a lost command id', again: (itemId: string) => ({ itemId, commandId: nextId() }) },
    ])('$situation', async ({ again }) => {
      const parent = await capture();
      const itemId = nextId();
      const commandId = nextId();
      await capture({ parentId: parent, commandId }, WORKSPACE_ID, itemId);

      const twice = again(itemId, commandId);
      await capture({ parentId: parent, ...twice }, WORKSPACE_ID, itemId);

      expect(await childrenOf(parent)).toEqual([itemId]);
      expect((await read()).items.filter((item) => item.id === itemId)).toHaveLength(1);
      expect((await read()).items.find((item) => item.id === parent)).toMatchObject({ childrenCount: 1 });
    });
  });

  describe('a note captured inside an Item is offered no Inbox filing suggestions', () => {
    const aPanelSuggestion = (panelId: string): FilingSuggestion => ({ kind: 'panel', panelId, category: null, reason: 'it fits', sureness: 'likely' });
    async function suggestionsFor(itemId: string, panelId: string) {
      await storeNamed(ACCOUNT_NAME).applyChange(ACCOUNT_NAME, 'propose_filing_suggestions', {
        commandId: nextId(),
        issuedAt: nextAt(),
        workspaceId: WORKSPACE_ID,
        itemId,
        suggestions: [aPanelSuggestion(panelId)],
      });
      return inTheStore((sql) => sql.exec<{ filing_suggestions: string | null }>('SELECT filing_suggestions FROM items WHERE id = ?', itemId).one().filing_suggestions);
    }

    it('a plain capture keeps what was suggested, so the case can tell', async () => {
      const panelId = await aPanel();
      const plain = await capture();

      expect(await suggestionsFor(plain, panelId)).not.toBeNull();
    });

    it('inside a parent, nothing is kept', async () => {
      const panelId = await aPanel();
      const parent = await capture();
      const added = await capture({ parentId: parent });

      expect(await suggestionsFor(added, panelId)).toBeNull();
    });

    it('the job that asks for suggestions treats it as not in the Inbox', async () => {
      const parent = await capture();
      const added = await capture({ parentId: parent });
      const plain = await capture();

      const answers = await Promise.all([added, plain].map((itemId) => storeNamed(ACCOUNT_NAME).itemIsFiled(ACCOUNT_NAME, itemId)));

      expect(answers.map((answer) => (answer.status === 'ok' ? answer.value : answer))).toEqual([true, false]);
    });
  });

  describe('a note captured under a heading is made with its category and its column’s status', () => {
    it('category Natuur and no status: Natuur, To do', async () => {
      const panelId = await aPanel();

      const added = await capture({ panelIds: [panelId], category: 'Natuur' });

      expect(await stored(added)).toEqual({ category: 'Natuur', started_at: null, stage_id: null });
    });

    it('category Natuur in the stage Beslist: Natuur, in progress at Beslist', async () => {
      const { panelId, stageIds } = await aStagedPanel(['Idee', 'Beslist']);

      const added = await capture({ panelIds: [panelId], category: 'Natuur', started: true, stageId: stageIds[1] });

      expect(await stored(added)).toMatchObject({ category: 'Natuur', stage_id: stageIds[1] });
      expect((await stored(added)).started_at).not.toBeNull();
    });

    it('category Natuur in In progress on a Panel with no stages: in progress with no stage', async () => {
      const panelId = await aPanel();

      const added = await capture({ panelIds: [panelId], category: 'Natuur', started: true });

      expect((await stored(added)).category).toBe('Natuur');
      expect((await stored(added)).started_at).not.toBeNull();
      expect((await stored(added)).stage_id).toBeNull();
    });

    it('a stage deleted before it lands: Natuur, To do, and not refused', async () => {
      const { panelId, listId, stageIds } = await aStagedPanel(['Idee', 'Beslist']);
      const left = { id: stageIds[0]!, name: 'Idee' };
      expect((await send('set_panel_stages', { panelId, stages: { use: 'own', listId, stages: [left] } })).status).toBe(200);

      const added = await capture({ panelIds: [panelId], category: 'Natuur', started: true, stageId: stageIds[1] });

      expect(await stored(added)).toEqual({ category: 'Natuur', started_at: null, stage_id: null });
    });

    it('a stage of another list than the Panel’s: To do, and the filing kept', async () => {
      const panel = await aStagedPanel(['Idee']);
      const other = await aStagedPanel(['Elders']);

      const added = await capture({ panelIds: [panel.panelId], category: 'Natuur', started: true, stageId: other.stageIds[0] });

      expect(await stored(added)).toEqual({ category: 'Natuur', started_at: null, stage_id: null });
      expect((await read()).filings.filter((filing) => filing.itemId === added).map((filing) => filing.panelId)).toEqual([panel.panelId]);
    });
  });
});


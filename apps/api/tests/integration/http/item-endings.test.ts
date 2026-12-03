import { afterEach, beforeEach, describe, expect, inject, it, vi } from 'vitest';
import { applyD1Migrations, env } from 'cloudflare:test';
import type { WorkspaceSnapshot } from '@cockpit/shared';
import { WORKSPACE_ID, alsoWorkspaces, asUser, inTheStore, seedRegister, startFromEmpty, withoutTheGuide } from '../seed.js';
import { connected, mcp } from './connected-apps.support.js';

/**
 * Integration level, through the real Worker: "Endings: closing an Item records
 * nothing about how it ended" (issue 1956). Which endings a close is accepted
 * with is L1 (packages/shared/tests/unit/domain/stage-choices.test.ts) and what
 * each close does to the Item is L1 too (apps/api/tests/unit/domain/items.test.ts);
 * what holds only against a real store is that the ending is written, read back,
 * kept across a repeat, cleared by reopening, and refused with nothing written
 * when no Panel the Item is filed on offers it.
 */

let seq = 0;
function nextId(): string {
  seq += 1;
  return `018f0000-0000-7000-8000-${String(seq).padStart(12, '0')}`;
}

/** Each change a second after the one before, so none is stale by the clock, and all within the last day, which is what the Workspace's read carries of the finished. */
let tick = 0;
const BEGAN = Date.now() - 10 * 60_000; // clock-ok: the Workspace's read keeps what finished in the last day, measured by the real clock
const nextAt = () => new Date(BEGAN + 1000 * tick++).toISOString();

async function send(command: string, body: Record<string, unknown>, workspaceId: string = WORKSPACE_ID, commandId: string = nextId()) {
  return asUser(`http://cockpit.test/v1/commands/${command}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ commandId, issuedAt: nextAt(), workspaceId, ...body }),
  });
}

/** A Panel of items with a stage list of its own: its Steps and Endings, with their ids. */
async function aPanelWithEndings(
  steps: string[],
  endings: string[],
  workspaceId = WORKSPACE_ID,
): Promise<{ panelId: string; listId: string; stageIds: string[]; endingIds: string[] }> {
  const panelId = nextId();
  const listId = nextId();
  const stages = steps.map((name) => ({ id: nextId(), name }));
  const ends = endings.map((name) => ({ id: nextId(), name }));
  expect((await send('add_panel', { dashboardId: `${workspaceId}-dashboard-1`, panelId, name: `Panel ${seq}`, kind: 'items' }, workspaceId)).status).toBe(200);
  expect((await send('set_panel_stages', { panelId, stages: { use: 'own', listId, stages, endings: ends } }, workspaceId)).status).toBe(200);
  return { panelId, listId, stageIds: stages.map((stage) => stage.id), endingIds: ends.map((ending) => ending.id) };
}

async function anItemOn(panelIds: string[], workspaceId = WORKSPACE_ID): Promise<string> {
  const itemId = nextId();
  expect((await send('capture_item', { itemId, message: 'Northwind Labs', ...(panelIds.length > 0 && { panelIds }) }, workspaceId)).status).toBe(200);
  return itemId;
}

async function stored(itemId: string) {
  return inTheStore((sql) =>
    sql
      .exec<{ completed_at: string | null; ending_id: string | null; stage_id: string | null; started_at: string | null }>(
        'SELECT completed_at, ending_id, stage_id, started_at FROM items WHERE id = ?',
        itemId,
      )
      .one(),
  );
}

async function read(): Promise<WorkspaceSnapshot> {
  const res = await asUser(`http://cockpit.test/v1/workspaces/${WORKSPACE_ID}/snapshot`);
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

afterEach(() => {
  vi.useRealTimers();
});

describe('Panels', () => {
  describe('a done Item has the ending it was closed with, or none, and only while it is done', () => {
    it('Done with Rejected is done with that ending, and keeps the stage it left from', async () => {
      const { panelId, stageIds, endingIds } = await aPanelWithEndings(['Applied', 'Interviewing'], ['Rejected', 'Withdrew']);
      const itemId = await anItemOn([panelId]);
      expect((await send('set_started', { itemId, started: true, stageId: stageIds[1] })).status).toBe(200);

      expect((await send('set_done', { itemId, done: true, endingId: endingIds[0] })).status).toBe(200);

      expect(await stored(itemId)).toMatchObject({ ending_id: endingIds[0], stage_id: stageIds[1] });
      expect((await stored(itemId)).completed_at).not.toBeNull();
      // Read back through the Workspace's read, which carries an Item finished in the last day.
      const item = (await read()).items.find((one) => one.id === itemId);
      expect({ endingId: item?.endingId, stageId: item?.stageId }).toEqual({ endingId: endingIds[0], stageId: stageIds[1] });
    });

    it('Done with no ending is done with none', async () => {
      const { panelId } = await aPanelWithEndings(['Applied'], ['Rejected']);
      const itemId = await anItemOn([panelId]);

      expect((await send('set_done', { itemId, done: true })).status).toBe(200);

      expect(await stored(itemId)).toMatchObject({ ending_id: null });
      expect((await stored(itemId)).completed_at).not.toBeNull();
    });

    it('reopened is open with no ending, and back at the stage it left from', async () => {
      const { panelId, stageIds, endingIds } = await aPanelWithEndings(['Applied', 'Interviewing'], ['Rejected']);
      const itemId = await anItemOn([panelId]);
      await send('set_started', { itemId, started: true, stageId: stageIds[1] });
      await send('set_done', { itemId, done: true, endingId: endingIds[0] });

      expect((await send('set_done', { itemId, done: false })).status).toBe(200);

      expect(await stored(itemId)).toEqual({ completed_at: null, ending_id: null, stage_id: stageIds[1], started_at: expect.any(String) });
    });

    it('a done Item given another ending changes the ending alone, and when it finished stays', async () => {
      const { panelId, endingIds } = await aPanelWithEndings(['Applied'], ['Rejected', 'Withdrew']);
      const itemId = await anItemOn([panelId]);
      await send('set_done', { itemId, done: true, endingId: endingIds[0] });
      const closed = await stored(itemId);

      expect((await send('set_done', { itemId, done: true, endingId: endingIds[1] })).status).toBe(200);

      expect(await stored(itemId)).toEqual({ ...closed, ending_id: endingIds[1] });
    });

    it('a done Item given a null ending loses it, and when it finished stays', async () => {
      const { panelId, endingIds } = await aPanelWithEndings(['Applied'], ['Rejected']);
      const itemId = await anItemOn([panelId]);
      await send('set_done', { itemId, done: true, endingId: endingIds[0] });
      const closed = await stored(itemId);

      expect((await send('set_done', { itemId, done: true, endingId: null })).status).toBe(200);

      expect(await stored(itemId)).toEqual({ ...closed, ending_id: null });
    });

    it('the same set_done sent twice is one change', async () => {
      const { panelId, endingIds } = await aPanelWithEndings(['Applied'], ['Rejected']);
      const itemId = await anItemOn([panelId]);
      const commandId = nextId();

      expect((await send('set_done', { itemId, done: true, endingId: endingIds[0] }, WORKSPACE_ID, commandId)).status).toBe(200);
      const once = await stored(itemId);
      expect((await send('set_done', { itemId, done: true, endingId: endingIds[0] }, WORKSPACE_ID, commandId)).status).toBe(200);

      expect(await stored(itemId)).toEqual(once);
      expect(
        await inTheStore((sql) => sql.exec<{ n: number }>('SELECT count(*) AS n FROM commands WHERE command_id = ?', commandId).one().n),
      ).toBe(1);
    });

    it('a plain Done on an Item already closed with an ending leaves the ending', async () => {
      const { panelId, endingIds } = await aPanelWithEndings(['Applied'], ['Rejected']);
      const itemId = await anItemOn([panelId]);
      await send('set_done', { itemId, done: true, endingId: endingIds[0] });

      expect((await send('set_done', { itemId, done: true })).status).toBe(200);

      expect((await stored(itemId)).ending_id).toBe(endingIds[0]);
    });

    it('a reopen that names an ending is refused', async () => {
      const { panelId, endingIds } = await aPanelWithEndings(['Applied'], ['Rejected']);
      const itemId = await anItemOn([panelId]);

      expect((await send('set_done', { itemId, done: false, endingId: endingIds[0] })).status).toBe(400);
    });
  });

  describe('an ending is accepted only when a Panel the Item is filed on offers it', () => {
    it('an ending of another Workspace is refused, and nothing is written', async () => {
      await alsoWorkspaces();
      const ours = await aPanelWithEndings(['Applied'], ['Rejected']);
      const theirs = await aPanelWithEndings(['Applied'], ['Not a fit'], 'ws-atlas');
      const itemId = await anItemOn([ours.panelId]);

      expect((await send('set_done', { itemId, done: true, endingId: theirs.endingIds[0] })).status).toBe(400);

      expect(await stored(itemId)).toMatchObject({ completed_at: null, ending_id: null });
    });

    it('an ending of a Panel the Item is not filed on is refused, and nothing is written', async () => {
      const filedOn = await aPanelWithEndings(['Applied'], ['Rejected']);
      const elsewhere = await aPanelWithEndings(['Applied'], ['Not a fit']);
      const itemId = await anItemOn([filedOn.panelId]);

      expect((await send('set_done', { itemId, done: true, endingId: elsewhere.endingIds[0] })).status).toBe(400);

      expect(await stored(itemId)).toMatchObject({ completed_at: null, ending_id: null });
    });

    it('a deleted ending is refused for a new close, and an Item already on it keeps it', async () => {
      const { panelId, listId, stageIds, endingIds } = await aPanelWithEndings(['Applied'], ['Rejected', 'Withdrew']);
      const closed = await anItemOn([panelId]);
      const open = await anItemOn([panelId]);
      await send('set_done', { itemId: closed, done: true, endingId: endingIds[1] });
      // Saved without Withdrew, which stays in the list marked deleted.
      expect(
        (
          await send('set_panel_stages', {
            panelId,
            stages: { use: 'own', listId, stages: [{ id: stageIds[0], name: 'Applied' }], endings: [{ id: endingIds[0], name: 'Rejected' }] },
          })
        ).status,
      ).toBe(200);

      expect((await send('set_done', { itemId: open, done: true, endingId: endingIds[1] })).status).toBe(400);

      expect(await stored(open)).toMatchObject({ completed_at: null, ending_id: null });
      expect((await stored(closed)).ending_id).toBe(endingIds[1]);
    });

    it('an Item filed on no Panel with endings is refused', async () => {
      const { endingIds } = await aPanelWithEndings(['Applied'], ['Rejected']);
      const loose = await anItemOn([]);

      expect((await send('set_done', { itemId: loose, done: true, endingId: endingIds[0] })).status).toBe(400);

      expect(await stored(loose)).toMatchObject({ completed_at: null, ending_id: null });
    });
  });

  describe('a connected app or a source closes it plain', () => {
    it('update_item with status done closes with no ending', async () => {
      const { token } = await connected();
      await withoutTheGuide();
      const { panelId } = await aPanelWithEndings(['Applied'], ['Rejected']);
      const itemId = await anItemOn([panelId]);

      const answer = await mcp(token, 'tools/call', { name: 'update_item', arguments: { id: itemId, status: 'done' } });
      expect(answer.status).toBe(200);

      expect(await stored(itemId)).toMatchObject({ ending_id: null });
      expect((await stored(itemId)).completed_at).not.toBeNull();
    });
  });

  describe('a connected app reads each finished Item’s ending', () => {
    const findAll = async (token: string) => {
      const answer = await mcp(token, 'tools/call', { name: 'find_items', arguments: { include_done: true } });
      expect(answer.status).toBe(200);
      return ((await answer.json()) as { result: { content: { text: string }[] } }).result.content[0]!.text;
    };

    it('says the ending of a finished Item, none for one closed plain, and no line for an open one', async () => {
      const { token } = await connected();
      await withoutTheGuide();
      const { panelId, endingIds } = await aPanelWithEndings(['Applied'], ['Rejected']);
      const ended = await anItemOn([panelId]);
      const plain = await anItemOn([panelId]);
      await anItemOn([panelId]);
      await send('set_done', { itemId: ended, done: true, endingId: endingIds[0] });
      await send('set_done', { itemId: plain, done: true });

      const text = await findAll(token);

      expect(text).toContain('Ending: Rejected\n');
      expect(text).toContain('Ending: none\n');
      expect(text.match(/^Ending: /gm)).toHaveLength(2);
    });

    it('an Item closed as Cancelled reports its status as Cancelled', async () => {
      const { token } = await connected();
      await withoutTheGuide();
      const { panelId, endingIds } = await aPanelWithEndings(['Interview'], ['Cancelled']);
      const itemId = await anItemOn([panelId]);
      await send('set_done', { itemId, done: true, endingId: endingIds[0] });

      expect(await findAll(token)).toContain('Status: Cancelled\n');
    });

    it('an Item at stage Interview reports its status as Interview', async () => {
      const { token } = await connected();
      await withoutTheGuide();
      const { panelId, stageIds } = await aPanelWithEndings(['Interview'], ['Cancelled']);
      const itemId = await anItemOn([panelId]);
      await send('set_started', { itemId, started: true, stageId: stageIds[0] });

      expect(await findAll(token)).toContain('Status: Interview\n');
    });

    it('marks a deleted ending as deleted', async () => {
      const { token } = await connected();
      await withoutTheGuide();
      const { panelId, listId, stageIds, endingIds } = await aPanelWithEndings(['Applied'], ['Rejected', 'Withdrew']);
      const itemId = await anItemOn([panelId]);
      await send('set_done', { itemId, done: true, endingId: endingIds[0] });
      expect(
        (
          await send('set_panel_stages', {
            panelId,
            stages: { use: 'own', listId, stages: [{ id: stageIds[0], name: 'Applied' }], endings: [{ id: endingIds[1], name: 'Withdrew' }] },
          })
        ).status,
      ).toBe(200);

      expect(await findAll(token)).toContain('Ending: Rejected (deleted)');
    });
  });
});

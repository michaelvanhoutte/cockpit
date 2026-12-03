import { afterEach, beforeEach, describe, expect, inject, it, vi } from 'vitest';
import { applyD1Migrations, env } from 'cloudflare:test';
import { WORKSPACE_ID, asUser, inTheStore, seedRegister, startFromEmpty } from '../seed.js';

/**
 * Integration level, through the real Worker: "Item status: a closed Item keeps
 * the stage it left from…" (issue 2136). Where a reopen lands is L1
 * (packages/shared/tests/unit/domain/one-flow.test.ts); what holds only against a
 * real store is that every command that closes an Item leaves it no stage, and
 * that a reopen reads the Item's own Panels and lists to land it, whoever sends it.
 * A source's label change closes through `set_done` itself, so it is covered by
 * the `set_done` rows.
 */

let seq = 0;
function nextId(): string {
  seq += 1;
  return `018f0000-0000-7000-8000-${String(seq).padStart(12, '0')}`;
}

let tick = 0;
const BEGAN = Date.now() - 10 * 60_000; // clock-ok: only orders the changes, each a second after the one before
const nextAt = () => new Date(BEGAN + 1000 * tick++).toISOString();

async function send(command: string, body: Record<string, unknown>) {
  return asUser(`http://cockpit.test/v1/commands/${command}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ commandId: nextId(), issuedAt: nextAt(), workspaceId: WORKSPACE_ID, ...body }),
  });
}

async function ok(command: string, body: Record<string, unknown>) {
  const res = await send(command, body);
  expect(res.status, await res.clone().text()).toBe(200);
}

/** A Panel with a list of its own: its steps and endings, with their ids. */
async function aPanelWithStages(steps: string[], endings: string[]) {
  const panelId = nextId();
  const listId = nextId();
  const stages = steps.map((name) => ({ id: nextId(), name }));
  const ends = endings.map((name) => ({ id: nextId(), name }));
  await ok('add_panel', { dashboardId: `${WORKSPACE_ID}-dashboard-1`, panelId, name: `Panel ${seq}`, kind: 'items' });
  await ok('set_panel_stages', { panelId, stages: { use: 'own', listId, stages, endings: ends } });
  return { panelId, listId, stageIds: stages.map((stage) => stage.id), endingIds: ends.map((ending) => ending.id) };
}

async function anItemOn(panelIds: string[]): Promise<string> {
  const itemId = nextId();
  await ok('capture_item', { itemId, message: 'Northwind Labs', ...(panelIds.length > 0 && { panelIds }) });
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

/** An Item at the second of three steps, on a Panel whose list also has an ending. */
async function anItemAtInterview() {
  const panel = await aPanelWithStages(['Applied', 'Interview', 'Offer'], ['Rejected']);
  const itemId = await anItemOn([panel.panelId]);
  await ok('set_started', { itemId, started: true, stageId: panel.stageIds[1] });
  expect((await stored(itemId)).stage_id).toBe(panel.stageIds[1]);
  return { ...panel, itemId };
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
  describe('closing an Item clears its stage, by every command that closes', () => {
    it.each([
      { path: 'set_done with an ending', close: (a: { itemId: string; endingIds: string[] }) => send('set_done', { itemId: a.itemId, done: true, endingId: a.endingIds[0] }), ended: true },
      { path: 'set_done plain', close: (a: { itemId: string }) => send('set_done', { itemId: a.itemId, done: true }), ended: false },
    ])('$path', async ({ close, ended }) => {
      const at = await anItemAtInterview();

      expect((await close(at)).status).toBe(200);

      expect(await stored(at.itemId)).toEqual({
        completed_at: expect.any(String),
        ending_id: ended ? at.endingIds[0] : null,
        stage_id: null,
        started_at: expect.any(String),
      });
    });

    it('finish_agent_run as done', async () => {
      const { itemId } = await anItemAtInterview();
      const runId = nextId();
      await inTheStore((sql) =>
        sql.exec(
          `INSERT INTO agent_runs (id, tenant_id, workspace_id, item_id, agent_id, status, started_at)
           SELECT ?, tenant_id, workspace_id, id, 'claude', 'working', ? FROM items WHERE id = ?`,
          runId,
          nextAt(),
          itemId,
        ),
      );

      await ok('finish_agent_run', { runId, itemId, outcome: 'done' });

      expect(await stored(itemId)).toMatchObject({ completed_at: expect.any(String), stage_id: null });
    });
  });

  describe('a reopen names the step it lands at, or the store lands it at its list’s first live step', () => {
    it('a reopen naming a live step lands at it', async () => {
      const { itemId, stageIds } = await anItemAtInterview();
      await ok('set_done', { itemId, done: true });

      await ok('set_done', { itemId, done: false, stageId: stageIds[1] });

      expect(await stored(itemId)).toEqual({ completed_at: null, ending_id: null, stage_id: stageIds[1], started_at: expect.any(String) });
    });

    it('a reopen naming a step since deleted lands at the list’s first live step', async () => {
      const { itemId, panelId, listId, stageIds } = await anItemAtInterview();
      await ok('set_done', { itemId, done: true });
      // The list without Interview: it stays in the list, marked deleted.
      await ok('set_panel_stages', {
        panelId,
        stages: { use: 'own', listId, stages: [stageIds[0], stageIds[2]].map((id, at) => ({ id: id!, name: ['Applied', 'Offer'][at]! })) },
      });

      await ok('set_done', { itemId, done: false, stageId: stageIds[1] });

      expect((await stored(itemId)).stage_id).toBe(stageIds[0]);
    });

    it('a reopen naming no step lands at the first live step, whoever sends it', async () => {
      const { itemId, stageIds } = await anItemAtInterview();
      await ok('set_done', { itemId, done: true });

      await ok('set_done', { itemId, done: false });

      expect(await stored(itemId)).toEqual({ completed_at: null, ending_id: null, stage_id: stageIds[0], started_at: expect.any(String) });
    });

    it('a reopen of an Item that follows no list lands at plain In progress', async () => {
      const itemId = await anItemOn([]);
      await ok('set_started', { itemId, started: true });
      await ok('set_done', { itemId, done: true });

      await ok('set_done', { itemId, done: false });

      expect(await stored(itemId)).toEqual({ completed_at: null, ending_id: null, stage_id: null, started_at: expect.any(String) });
    });

    it('a reopen of an Item never started lands at To do', async () => {
      const panel = await aPanelWithStages(['Applied'], ['Rejected']);
      const itemId = await anItemOn([panel.panelId]);
      await ok('set_done', { itemId, done: true });

      await ok('set_done', { itemId, done: false });

      expect(await stored(itemId)).toEqual({ completed_at: null, ending_id: null, stage_id: null, started_at: null });
    });

    it('a reopen of an Item already open leaves the step it is at', async () => {
      const { itemId, stageIds } = await anItemAtInterview();

      await ok('set_done', { itemId, done: false });

      expect((await stored(itemId)).stage_id).toBe(stageIds[1]);
    });

    it('a stage on a close is refused', async () => {
      const { itemId, stageIds } = await anItemAtInterview();

      expect((await send('set_done', { itemId, done: true, stageId: stageIds[1] })).status).toBe(400);
    });
  });

  describe('a row closed before closing cleared the stage reopens as any other', () => {
    it('a stage still stored is not the one it lands at', async () => {
      const { itemId, stageIds } = await anItemAtInterview();
      await ok('set_done', { itemId, done: true });
      // As the row was left by the release before: closed, and still at Interview.
      await inTheStore((sql) => sql.exec('UPDATE items SET stage_id = ? WHERE id = ?', stageIds[1], itemId));

      await ok('set_done', { itemId, done: false });

      expect((await stored(itemId)).stage_id).toBe(stageIds[0]);
    });
  });
});

import { beforeEach, describe, expect, inject, it } from 'vitest';
import { applyD1Migrations, env } from 'cloudflare:test';
import type { WorkspaceSnapshot } from '@cockpit/shared';
import { WORKSPACE_ID, alsoWorkspaces, asUser, inTheStore, seedRegister, startFromEmpty } from '../seed.js';

/**
 * Integration level, through the real Worker: "Board view: an Item's step in a
 * process can't be recorded" (issue 1895). What each change does to an Item's
 * start and stage is L1 (apps/api/tests/unit/domain/items.test.ts); what holds
 * only against a real store is that the stage is written and read back, kept
 * across Done, and refused unless it is a live stage of the Item's Workspace.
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

/** A Panel of items with stages of its own, in this Workspace or another; their ids in order. */
async function aPanelWithStages(names: string[], workspaceId = WORKSPACE_ID): Promise<{ panelId: string; stageIds: string[]; listId: string }> {
  const panelId = nextId();
  const listId = nextId();
  const stages = names.map((name) => ({ id: nextId(), name }));
  expect((await send('add_panel', { dashboardId: `${workspaceId}-dashboard-1`, panelId, name: `Panel ${seq}`, kind: 'items' }, workspaceId)).status).toBe(200);
  expect((await send('set_panel_stages', { panelId, stages: { use: 'own', listId, stages } }, workspaceId)).status).toBe(200);
  return { panelId, listId, stageIds: stages.map((stage) => stage.id) };
}

/** An Item, filed on these Panels: a stage is held only where a Panel the Item is on offers it (issue 1991). */
async function anItem(panelIds: string[] = []): Promise<string> {
  const itemId = nextId();
  expect((await send('capture_item', { itemId, message: 'Acme — Director of Product', panelIds })).status).toBe(200);
  return itemId;
}

async function stored(itemId: string) {
  return inTheStore((sql) =>
    sql
      .exec<{ started_at: string | null; stage_id: string | null; completed_at: string | null }>(
        'SELECT started_at, stage_id, completed_at FROM items WHERE id = ?',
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

describe('Triage', () => {
  describe('choosing a stage starts the Item and records the stage; To do clears it, and a reopen lands at the first step (Done clearing it is item-closed-stage.test.ts)', () => {
    it.each([
      { situation: 'a stage on a To do Item', then: [] as { command: string; body: Record<string, unknown> }[], started: true, inStage: 'chosen' as 'chosen' | 'first' | null },
      { situation: 'Done, then a reopen naming no step', then: [{ command: 'set_done', body: { done: true } }, { command: 'set_done', body: { done: false } }], started: true, inStage: 'first' },
      { situation: 'To do', then: [{ command: 'set_started', body: { started: false } }], started: false, inStage: null },
    ])('$situation', async ({ then, started, inStage }) => {
      const { panelId, stageIds } = await aPanelWithStages(['Screening', 'Interview']);
      const [screening, interview] = [stageIds[0]!, stageIds[1]!];
      const itemId = await anItem([panelId]);

      expect((await send('set_started', { itemId, started: true, stageId: interview })).status).toBe(200);
      for (const { command, body } of then) expect((await send(command, { itemId, ...body })).status).toBe(200);

      const item = (await read()).items.find((one) => one.id === itemId)!;
      expect({ started: item.startedAt !== null, stageId: item.stageId }).toEqual({ started, stageId: inStage === 'chosen' ? interview : inStage === 'first' ? screening : null });
    });
  });

  describe('a stage on a waiting Item puts it in the stage, still waiting', () => {
    it('keeps the wait and records the stage', async () => {
      const { panelId, stageIds } = await aPanelWithStages(['Screening', 'Interview']);
      const itemId = await anItem([panelId]);
      expect((await send('wait_for_reply', { itemId, days: 3, timeZone: 'Europe/Brussels' })).status).toBe(200);

      expect((await send('set_started', { itemId, started: true, stageId: stageIds[1] })).status).toBe(200);

      const item = (await read()).items.find((one) => one.id === itemId)!;
      expect({ stageId: item.stageId, waiting: item.waitingSince !== null }).toEqual({ stageId: stageIds[1], waiting: true });
    });
  });

  describe('a stage outside the Item’s Workspace, deleted or unknown is refused', () => {
    it.each([
      { situation: 'a stage of another Workspace’s list' },
      { situation: 'a deleted stage' },
      { situation: 'an unknown id' },
    ])('$situation is refused, and nothing is written', async ({ situation }) => {
      await alsoWorkspaces();
      const ours = await aPanelWithStages(['Applied', 'Interview']);
      let stageId: string;
      if (situation === 'a stage of another Workspace’s list') {
        stageId = (await aPanelWithStages(['Applied'], 'ws-atlas')).stageIds[0]!;
      } else if (situation === 'a deleted stage') {
        stageId = ours.stageIds[1]!;
        // Saved without Interview, which stays in the list marked deleted.
        await send('set_panel_stages', { panelId: ours.panelId, stages: { use: 'own', listId: ours.listId, stages: [{ id: ours.stageIds[0], name: 'Applied' }] } });
      } else {
        stageId = nextId();
      }
      const itemId = await anItem();

      expect((await send('set_started', { itemId, started: true, stageId })).status).toBe(400);

      expect(await stored(itemId)).toEqual({ started_at: null, stage_id: null, completed_at: null });
    });

    it('a stale change naming a stage deleted since is logged as stale, not refused', async () => {
      const ours = await aPanelWithStages(['Applied', 'Interview']);
      const itemId = await anItem();
      await send('set_panel_stages', { panelId: ours.panelId, stages: { use: 'own', listId: ours.listId, stages: [{ id: ours.stageIds[0], name: 'Applied' }] } });

      // Issued before the Item was captured, as a tab offline since then sends it.
      const res = await asUser('http://cockpit.test/v1/commands/set_started', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ commandId: nextId(), issuedAt: '2026-11-21T09:00:00.000Z', workspaceId: WORKSPACE_ID, itemId, started: true, stageId: ours.stageIds[1] }),
      });

      expect(res.status).toBe(200);
      expect(await res.json()).toMatchObject({ applied: false });
      expect(await stored(itemId)).toEqual({ started_at: null, stage_id: null, completed_at: null });
    });

    it('the same change sent twice is one change', async () => {
      const { panelId, stageIds } = await aPanelWithStages(['Applied', 'Interview']);
      const itemId = await anItem([panelId]);
      const commandId = nextId();

      expect((await send('set_started', { itemId, started: true, stageId: stageIds[0] }, WORKSPACE_ID, commandId)).status).toBe(200);
      const once = await stored(itemId);
      expect((await send('set_started', { itemId, started: true, stageId: stageIds[0] }, WORKSPACE_ID, commandId)).status).toBe(200);

      expect(await stored(itemId)).toEqual(once);
      expect(
        await inTheStore((sql) => sql.exec<{ n: number }>('SELECT count(*) AS n FROM commands WHERE command_id = ?', commandId).one().n),
      ).toBe(1);
    });
  });
});

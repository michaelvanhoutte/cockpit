import { beforeEach, describe, expect, inject, it } from 'vitest';
import { applyD1Migrations, env } from 'cloudflare:test';
import { WORKSPACE_ID, alsoWorkspaces, asUser, inTheStore, seedRegister, startFromEmpty } from '../seed.js';

/**
 * Integration level, through the real Worker: "One flow per Item: a child keeps a
 * stage it doesn't follow on the board" (issue 1991). Whether a stage is kept is
 * a pure answer (packages/shared/tests/unit/domain/one-flow.test.ts); what holds
 * only against a real store is that each change which nests an Item or takes it
 * off a Panel clears the stage in its own transaction, and that a stage is refused
 * where the rule does not allow it.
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

/** A Panel of items, with stages of its own where names are given. */
async function aPanel(names: string[] | null, workspaceId = WORKSPACE_ID): Promise<APanel> {
  const panelId = nextId();
  const listId = nextId();
  const stages = (names ?? []).map((name) => ({ id: nextId(), name }));
  expect((await send('add_panel', { dashboardId: dashboardOf(workspaceId), panelId, name: `Panel ${seq}`, kind: 'items' }, workspaceId)).status).toBe(200);
  if (names) expect((await send('set_panel_stages', { panelId, stages: { use: 'own', listId, stages } }, workspaceId)).status).toBe(200);
  return { panelId, listId, stageIds: stages.map((stage) => stage.id) };
}

/** A second Panel sharing another's stages, so the two count as one list. */
async function aTwinOf(quiz: APanel): Promise<string> {
  const panelId = nextId();
  expect((await send('add_panel', { dashboardId: dashboardOf(WORKSPACE_ID), panelId, name: 'Twin', kind: 'items' })).status).toBe(200);
  expect((await send('set_panel_stages', { panelId, stages: { use: 'same', panelId: quiz.panelId } })).status).toBe(200);
  return panelId;
}

/** An Item filed on these Panels, In progress at a stage where one is given. */
async function anItem(message: string, panelIds: string[], stageId?: string, workspaceId = WORKSPACE_ID): Promise<string> {
  const itemId = nextId();
  expect((await send('capture_item', { itemId, message, panelIds }, workspaceId)).status).toBe(200);
  if (stageId) expect((await send('set_started', { itemId, started: true, stageId }, workspaceId)).status).toBe(200);
  return itemId;
}

async function stageOf(itemId: string): Promise<{ started: boolean; stage: string | null; completed: boolean }> {
  const row = await inTheStore((sql) =>
    sql.exec<{ started_at: string | null; stage_id: string | null; completed_at: string | null }>('SELECT started_at, stage_id, completed_at FROM items WHERE id = ?', itemId).one(),
  );
  return { started: row.started_at !== null, stage: row.stage_id, completed: row.completed_at !== null };
}

const linksOf = (childId: string) =>
  inTheStore((sql) => sql.exec<{ parent_id: string }>('SELECT parent_id FROM item_children WHERE child_id = ? AND deleted_at IS NULL ORDER BY parent_id', childId).toArray().map((row) => row.parent_id));

async function reason(res: Response): Promise<string> {
  return ((await res.json()) as { error: string }).error;
}

beforeEach(async () => {
  await applyD1Migrations(env.DB, inject('migrations'));
  await startFromEmpty();
  await seedRegister();
  seq = 0;
  tick = 0;
});

describe('Panels', () => {
  describe('an Item put inside another loses its stage in the same change', () => {
    it.each([
      { situation: 'put inside a parent, from a staged Panel' },
      { situation: 'added as a child of two parents' },
      { situation: 'combined under a new parent' },
      { situation: 'put inside, already with no stage' },
    ])('$situation', async ({ situation }) => {
      const { panelId, stageIds } = await aPanel(['Uitgewerkt', 'Beslist']);
      const staged = situation !== 'put inside, already with no stage';
      const child = await anItem('Quizantwoord', [panelId], staged ? stageIds[1] : undefined);
      const other = await anItem('Dieren', [panelId]);
      const parent = await anItem('Categorie: Natuur', []);
      const second = await anItem('Categorie: Planten', []);

      if (situation === 'put inside a parent, from a staged Panel' || situation === 'put inside, already with no stage') {
        const res = await send('put_inside', { parentId: parent, childIds: [child], order: [child], leaves: [] });
        expect(res.status).toBe(200);
        expect(await linksOf(child)).toEqual([parent]);
      } else if (situation === 'added as a child of two parents') {
        expect((await send('add_children', { parentId: parent, childIds: [child] })).status).toBe(200);
        expect((await send('add_children', { parentId: second, childIds: [child] })).status).toBe(200);
        expect(await linksOf(child)).toEqual([parent, second].sort());
      } else {
        const made = nextId();
        const res = await send('combine_under_new_parent', { parentId: made, title: 'Samen', description: null, childIds: [child, other], panelId, dashboardId: null });
        expect(res.status).toBe(200);
        expect(await linksOf(child)).toEqual([made]);
        expect((await stageOf(other)).stage).toBeNull();
      }

      const after = await stageOf(child);
      expect(after.stage).toBeNull();
      expect(after.started).toBe(staged);
    });

    it('applies once when the same change is sent twice, leaving one link', async () => {
      const { panelId, stageIds } = await aPanel(['Beslist']);
      const child = await anItem('Quizantwoord', [panelId], stageIds[0]);
      const parent = await anItem('Categorie: Natuur', []);
      const commandId = nextId();

      expect((await send('add_children', { parentId: parent, childIds: [child] }, WORKSPACE_ID, commandId)).status).toBe(200);
      expect((await send('add_children', { parentId: parent, childIds: [child] }, WORKSPACE_ID, commandId)).status).toBe(200);

      expect(await linksOf(child)).toEqual([parent]);
      expect((await stageOf(child)).stage).toBeNull();
    });

    it('refuses a parent of another Workspace and clears no stage', async () => {
      await alsoWorkspaces();
      const { panelId, stageIds } = await aPanel(['Beslist']);
      const child = await anItem('Quizantwoord', [panelId], stageIds[0]);
      const foreign = await anItem('Elders', [], undefined, 'ws-atlas');

      expect((await send('add_children', { parentId: foreign, childIds: [child] })).status).toBe(404);

      expect((await stageOf(child)).stage).toBe(stageIds[0]);
    });
  });

  describe('an Item keeps a stage only while a Panel it is on offers it', () => {
    it('moved to a Panel without stages: In progress, no stage', async () => {
      const quiz = await aPanel(['Beslist']);
      const plain = await aPanel(null);
      const item = await anItem('Offsite', [quiz.panelId], quiz.stageIds[0]);

      expect((await send('move_item_to_panel', { itemId: item, panelId: plain.panelId, order: [item], fromPanelIds: [quiz.panelId] })).status).toBe(200);

      expect(await stageOf(item)).toEqual({ started: true, stage: null, completed: false });
    });

    it('removed from Quiz, still on a Panel sharing its list: keeps the stage', async () => {
      const quiz = await aPanel(['Beslist']);
      const twin = await aTwinOf(quiz);
      const item = await anItem('Offsite', [quiz.panelId, twin], quiz.stageIds[0]);

      expect((await send('remove_item_from_panel', { itemId: item, panelId: quiz.panelId })).status).toBe(200);

      expect((await stageOf(item)).stage).toBe(quiz.stageIds[0]);
    });

    it('removed from Quiz, its only staged Panel: no stage', async () => {
      const quiz = await aPanel(['Beslist']);
      const plain = await aPanel(null);
      const item = await anItem('Offsite', [quiz.panelId, plain.panelId], quiz.stageIds[0]);

      expect((await send('remove_item_from_panel', { itemId: item, panelId: quiz.panelId })).status).toBe(200);

      expect(await stageOf(item)).toEqual({ started: true, stage: null, completed: false });
    });

    it.each([
      { situation: 'Quiz deleted, nothing else offers the list', keepsIt: false },
      { situation: 'Quiz deleted, another Panel of the list holds the Item', keepsIt: true },
    ])('$situation', async ({ keepsIt }) => {
      const quiz = await aPanel(['Beslist']);
      const twin = await aTwinOf(quiz);
      const item = await anItem('Offsite', keepsIt ? [quiz.panelId, twin] : [quiz.panelId], quiz.stageIds[0]);

      expect((await send('delete_panel', { panelId: quiz.panelId })).status).toBe(200);

      expect((await stageOf(item)).stage).toBe(keepsIt ? quiz.stageIds[0] : null);
    });

    it.each([
      { situation: 'Stages switched to another list', keeps: false, stages: () => ({ use: 'own', listId: nextId(), stages: [{ id: nextId(), name: 'Nieuw' }] }) },
      { situation: 'Stages switched to none', keeps: false, stages: () => ({ use: 'none' }) },
      {
        situation: 'Stages saved with the same list, a stage renamed',
        keeps: true,
        stages: (own: APanel) => ({ use: 'own', listId: own.listId, stages: [{ id: own.stageIds[0], name: 'Beslist (nieuw)' }] }),
      },
    ])('$situation', async ({ stages, keeps }) => {
      const quiz = await aPanel(['Beslist']);
      const item = await anItem('Offsite', [quiz.panelId], quiz.stageIds[0]);

      expect((await send('set_panel_stages', { panelId: quiz.panelId, stages: stages(quiz) })).status).toBe(200);

      expect((await stageOf(item)).stage).toBe(keeps ? quiz.stageIds[0] : null);
    });

    it('a finished Item removed from Quiz has no stage and stays finished', async () => {
      const quiz = await aPanel(['Beslist']);
      const plain = await aPanel(null);
      const item = await anItem('Offsite', [quiz.panelId, plain.panelId], quiz.stageIds[0]);
      expect((await send('set_done', { itemId: item, done: true })).status).toBe(200);

      expect((await send('remove_item_from_panel', { itemId: item, panelId: quiz.panelId })).status).toBe(200);

      expect(await stageOf(item)).toEqual({ started: true, stage: null, completed: true });
    });
  });

  describe('a stage is refused where the rule does not allow it', () => {
    it('on an Item inside a parent, saying which parent, and nothing changes', async () => {
      const quiz = await aPanel(['Beslist']);
      const child = await anItem('Quizantwoord', [quiz.panelId]);
      const parent = await anItem('Categorie: Natuur', []);
      expect((await send('add_children', { parentId: parent, childIds: [child] })).status).toBe(200);

      const res = await send('set_started', { itemId: child, started: true, stageId: quiz.stageIds[0] });

      expect(res.status).toBe(400);
      expect(await reason(res)).toBe('Quizantwoord is inside Categorie: Natuur, and an Item inside another has no stage.');
      expect(await stageOf(child)).toEqual({ started: false, stage: null, completed: false });
    });

    it('on a child whose parent is dismissed, which the board draws as a top-level Item', async () => {
      const quiz = await aPanel(['Beslist']);
      const child = await anItem('Quizantwoord', [quiz.panelId]);
      const parent = await anItem('Categorie: Natuur', []);
      expect((await send('add_children', { parentId: parent, childIds: [child] })).status).toBe(200);
      expect((await send('set_dismissed', { itemId: parent, dismissed: true })).status).toBe(200);

      expect((await send('set_started', { itemId: child, started: true, stageId: quiz.stageIds[0] })).status).toBe(200);

      expect(await stageOf(child)).toEqual({ started: true, stage: quiz.stageIds[0], completed: false });
    });

    it('from a list no Panel the Item is on offers', async () => {
      const quiz = await aPanel(['Beslist']);
      const other = await aPanel(['Open']);
      const item = await anItem('Offsite', [other.panelId]);

      const res = await send('set_started', { itemId: item, started: true, stageId: quiz.stageIds[0] });

      expect(res.status).toBe(400);
      expect((await stageOf(item)).stage).toBeNull();
    });

    it('a stage of a Panel it is on is set', async () => {
      const quiz = await aPanel(['Beslist']);
      const item = await anItem('Quizantwoord', [quiz.panelId]);

      expect((await send('set_started', { itemId: item, started: true, stageId: quiz.stageIds[0] })).status).toBe(200);

      expect(await stageOf(item)).toEqual({ started: true, stage: quiz.stageIds[0], completed: false });
    });

    it('plain In progress on a child is set', async () => {
      const item = await anItem('Quizantwoord', []);
      const parent = await anItem('Categorie: Natuur', []);
      expect((await send('add_children', { parentId: parent, childIds: [item] })).status).toBe(200);

      expect((await send('set_started', { itemId: item, started: true })).status).toBe(200);

      expect(await stageOf(item)).toEqual({ started: true, stage: null, completed: false });
    });
  });

  describe('a Filter panel takes no stages', () => {
    it.each([
      { situation: 'a Filter panel is refused', kind: 'filter', status: 400 },
      { situation: 'a Panel of items is applied', kind: 'items', status: 200 },
    ])('a Stages change on $situation', async ({ kind, status }) => {
      const panelId = nextId();
      expect((await send('add_panel', { dashboardId: dashboardOf(WORKSPACE_ID), panelId, name: 'Some panel', kind })).status).toBe(200);

      const res = await send('set_panel_stages', { panelId, stages: { use: 'own', listId: nextId(), stages: [{ id: nextId(), name: 'Open' }] } });

      expect(res.status).toBe(status);
    });
  });
});

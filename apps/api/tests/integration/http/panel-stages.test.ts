import { beforeEach, describe, expect, inject, it } from 'vitest';
import { applyD1Migrations, env, runInDurableObject } from 'cloudflare:test';
import type { WorkspaceSnapshot } from '@cockpit/shared';
import type { StageList } from '@cockpit/shared/stages';
import { createAccountDb } from '../../../src/accounts/client.js';
import { stageListsOf } from '../../../src/accounts/stages.js';
import { ACCOUNT_NAME, DASHBOARD_ID, WORKSPACE_ID, alsoWorkspaces, asUser, inTheStore, seedRegister, startFromEmpty, storeNamed } from '../seed.js';

/**
 * Integration level, through the real Worker: "Board view: a Panel has no
 * stages of its own" (issue 1894). A stage list is a row of the account's own
 * store that Panels point at, and what the Workspace's read carries of them is
 * a query by its index, so sharing, unlinking and the refusals only hold
 * against a real store. How *Stages* in Panel settings behaves is F1
 * (apps/web/tests/unit/components/PanelStages.test.tsx).
 */

let seq = 0;
function nextId(): string {
  seq += 1;
  return `018f0000-0000-7000-8000-${String(seq).padStart(12, '0')}`;
}

const AT = '2026-11-21T10:00:00.000Z';

async function send(command: string, body: Record<string, unknown>, workspaceId: string = WORKSPACE_ID, commandId: string = nextId()) {
  return asUser(`http://cockpit.test/v1/commands/${command}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ commandId, issuedAt: AT, workspaceId, ...body }),
  });
}

async function aPanel(name: string, kind: 'items' | 'filter' = 'items', workspaceId = WORKSPACE_ID, dashboardId = DASHBOARD_ID): Promise<string> {
  const panelId = nextId();
  expect((await send('add_panel', { dashboardId, panelId, name, kind }, workspaceId)).status).toBe(200);
  return panelId;
}

/** A list of stages as *Its own stages* sends it, each with a new id. */
const stagesNamed = (...names: string[]) => names.map((name) => ({ id: nextId(), name }));

async function ownStages(panelId: string, listId: string, stages: { id: string; name: string }[], workspaceId = WORKSPACE_ID) {
  return send('set_panel_stages', { panelId, stages: { use: 'own', listId, stages } }, workspaceId);
}

async function read(workspaceId = WORKSPACE_ID): Promise<WorkspaceSnapshot & { stageLists: StageList[] }> {
  const res = await asUser(`http://cockpit.test/v1/workspaces/${workspaceId}/snapshot`);
  expect(res.status).toBe(200);
  return (await res.json()) as WorkspaceSnapshot & { stageLists: StageList[] };
}

const listOf = (snapshot: WorkspaceSnapshot & { stageLists: StageList[] }, panelId: string) => {
  const listId = snapshot.panels.find((panel) => panel.id === panelId)?.stageListId ?? null;
  return listId === null ? null : (snapshot.stageLists.find((list) => list.id === listId) ?? null);
};

const namesOf = (list: StageList | null) => list?.stages.filter((stage) => !stage.deleted).map((stage) => stage.name) ?? [];

const storedLists = () => inTheStore((sql) => sql.exec<{ id: string; stages: string }>('SELECT id, stages FROM stage_lists ORDER BY id').toArray());
const pointedAt = (panelId: string) =>
  inTheStore((sql) => sql.exec<{ stage_list_id: string | null }>('SELECT stage_list_id FROM panels WHERE id = ?', panelId).one().stage_list_id);

beforeEach(async () => {
  await applyD1Migrations(env.DB, inject('migrations'));
  await startFromEmpty();
  await seedRegister();
  seq = 0;
});

describe('Panels', () => {
  describe('a Panel has no stages, its own list, or the list of another Panel, and linked Panels share one list', () => {
    it('gives a Panel its own stages, in the order sent, and the Workspace read carries them with the Panel naming them', async () => {
      const jobs = await aPanel('Job search');
      const listId = nextId();
      const stages = stagesNamed('Applied', 'Screening', 'Interview', 'Offer');

      expect((await ownStages(jobs, listId, stages)).status).toBe(200);

      const snapshot = await read();
      expect(snapshot.panels.find((panel) => panel.id === jobs)?.stageListId).toBe(listId);
      expect(listOf(snapshot, jobs)?.stages).toEqual(stages.map((stage) => ({ ...stage, deleted: false })));
    });

    it('a Filter panel takes no stages, and a refused change writes nothing', async () => {
      const due = await aPanel('Due soon', 'filter');

      expect((await ownStages(due, nextId(), stagesNamed('Drafting', 'Review'))).status).toBe(400);

      expect((await read()).panels.find((panel) => panel.id === due)?.stageListId ?? null).toBeNull();
    });

    it('Same as another Panel names the same list, an edit from either changes it for both, and unlinking copies it', async () => {
      const jobs = await aPanel('Job search');
      const recruiters = await aPanel('Recruiters');
      const listId = nextId();
      const [applied, interview] = stagesNamed('Applied', 'Interview');
      await ownStages(jobs, listId, [applied!, interview!]);

      // Same as: both name the one list.
      expect((await send('set_panel_stages', { panelId: recruiters, stages: { use: 'same', panelId: jobs } })).status).toBe(200);
      let snapshot = await read();
      expect(snapshot.panels.find((panel) => panel.id === recruiters)?.stageListId).toBe(listId);
      expect(snapshot.stageLists).toHaveLength(1);

      // An edit from the second changes the first's too.
      const offer = { id: nextId(), name: 'Offer' };
      expect((await ownStages(recruiters, listId, [applied!, interview!, offer])).status).toBe(200);
      snapshot = await read();
      expect(namesOf(listOf(snapshot, jobs))).toEqual(['Applied', 'Interview', 'Offer']);

      // Its own stages from a linked Panel: a new list, the same names, new ids; the other keeps the old.
      const ownListId = nextId();
      const copied = stagesNamed('Applied', 'Interview', 'Offer');
      expect((await ownStages(recruiters, ownListId, copied)).status).toBe(200);
      snapshot = await read();
      expect(listOf(snapshot, recruiters)?.id).toBe(ownListId);
      expect(listOf(snapshot, recruiters)?.stages.map((stage) => stage.id)).toEqual(copied.map((stage) => stage.id));
      expect(listOf(snapshot, jobs)?.id).toBe(listId);
      expect(listOf(snapshot, jobs)?.stages.map((stage) => stage.id)).toEqual([applied!.id, interview!.id, offer.id]);
    });

    it('None takes the list off the Panel and leaves it for the others that use it', async () => {
      const jobs = await aPanel('Job search');
      const recruiters = await aPanel('Recruiters');
      const listId = nextId();
      await ownStages(jobs, listId, stagesNamed('Applied', 'Offer'));
      await send('set_panel_stages', { panelId: recruiters, stages: { use: 'same', panelId: jobs } });

      expect((await send('set_panel_stages', { panelId: jobs, stages: { use: 'none' } })).status).toBe(200);

      expect(await pointedAt(jobs)).toBeNull();
      expect(namesOf(listOf(await read(), recruiters))).toEqual(['Applied', 'Offer']);
    });

    it('deleting the Panel that made the list leaves it to the Panel linked to it', async () => {
      const jobs = await aPanel('Job search');
      const recruiters = await aPanel('Recruiters');
      await ownStages(jobs, nextId(), stagesNamed('Applied', 'Offer'));
      await send('set_panel_stages', { panelId: recruiters, stages: { use: 'same', panelId: jobs } });

      expect((await send('delete_panel', { panelId: jobs })).status).toBe(200);

      expect(namesOf(listOf(await read(), recruiters))).toEqual(['Applied', 'Offer']);
    });

    it('a stage renamed keeps its id, and one left out stays in the list marked deleted', async () => {
      const jobs = await aPanel('Job search');
      const listId = nextId();
      const [applied, screening, interview] = stagesNamed('Applied', 'Screening', 'Interview');
      await ownStages(jobs, listId, [applied!, screening!, interview!]);

      expect((await ownStages(jobs, listId, [{ ...applied!, name: 'Sent' }, interview!])).status).toBe(200);

      expect(listOf(await read(), jobs)?.stages).toEqual([
        { id: applied!.id, name: 'Sent', deleted: false },
        { id: interview!.id, name: 'Interview', deleted: false },
        { id: screening!.id, name: 'Screening', deleted: true },
      ]);
    });
  });

  describe('a list’s endings are what was last saved for it, and every Panel sharing the list shows the same ones', () => {
    const endingsOf = (list: StageList | null) => (list?.endings ?? []).map(({ id, name, deleted }) => ({ id, name, deleted }));
    const saveWithEndings = (panelId: string, listId: string, stages: { id: string; name: string }[], endings?: { id: string; name: string }[]) =>
      send('set_panel_stages', { panelId, stages: { use: 'own', listId, stages, ...(endings === undefined ? {} : { endings }) } });

    it('carries three endings in the order sent, beside the steps', async () => {
      const jobs = await aPanel('Job search');
      const [listId, stages, endings] = [nextId(), stagesNamed('Applied', 'Interview'), stagesNamed('Rejected', 'Withdrew', 'Not a fit')];

      expect((await saveWithEndings(jobs, listId, stages, endings)).status).toBe(200);

      const list = listOf(await read(), jobs);
      expect(namesOf(list)).toEqual(['Applied', 'Interview']);
      expect(endingsOf(list)).toEqual(endings.map((ending) => ({ ...ending, deleted: false })));
    });

    it('keeps an ending’s id when it is renamed, and keeps one left out of a save marked deleted', async () => {
      const jobs = await aPanel('Job search');
      const listId = nextId();
      const stages = stagesNamed('Applied');
      const [rejected, withdrew] = stagesNamed('Rejected', 'Withdrew');
      await saveWithEndings(jobs, listId, stages, [rejected!, withdrew!]);

      expect((await saveWithEndings(jobs, listId, stages, [{ ...rejected!, name: 'Turned down' }])).status).toBe(200);

      expect(endingsOf(listOf(await read(), jobs))).toEqual([
        { id: rejected!.id, name: 'Turned down', deleted: false },
        { id: withdrew!.id, name: 'Withdrew', deleted: true },
      ]);
    });

    it('shows an ending added from one Panel on every Panel set to the same list', async () => {
      const jobs = await aPanel('Job search');
      const recruiters = await aPanel('Recruiters');
      const listId = nextId();
      const stages = stagesNamed('Applied');
      await saveWithEndings(jobs, listId, stages, []);
      await send('set_panel_stages', { panelId: recruiters, stages: { use: 'same', panelId: jobs } });

      expect((await saveWithEndings(recruiters, listId, stages, stagesNamed('Rejected'))).status).toBe(200);

      const snapshot = await read();
      for (const panel of [jobs, recruiters]) expect(endingsOf(listOf(snapshot, panel)).map((ending) => ending.name)).toEqual(['Rejected']);
    });

    it('leaves the endings as they were when a save sends none, as a tab on the old release does', async () => {
      const jobs = await aPanel('Job search');
      const listId = nextId();
      const [applied, offer] = stagesNamed('Applied', 'Offer');
      const endings = stagesNamed('Rejected');
      await saveWithEndings(jobs, listId, [applied!], endings);

      expect((await saveWithEndings(jobs, listId, [applied!, offer!])).status).toBe(200);

      const list = listOf(await read(), jobs);
      expect(namesOf(list)).toEqual(['Applied', 'Offer']);
      expect(endingsOf(list)).toEqual(endings.map((ending) => ({ ...ending, deleted: false })));
    });

    it('reads an empty list of endings for a list that never had any', async () => {
      const jobs = await aPanel('Job search');
      await ownStages(jobs, nextId(), stagesNamed('Applied'));

      expect(listOf(await read(), jobs)?.endings).toEqual([]);
    });

    it('refuses endings over a list whose endings this release cannot read, and a save of steps alone still goes through', async () => {
      const jobs = await aPanel('Job search');
      const listId = nextId();
      await saveWithEndings(jobs, listId, stagesNamed('Applied'));
      const newer = '{"endings":[{"key":"e-1"}]}';
      await inTheStore((sql) => sql.exec('UPDATE stage_lists SET endings = ? WHERE id = ?', newer, listId));
      const endingsStored = () => inTheStore((sql) => sql.exec<{ endings: string }>('SELECT endings FROM stage_lists WHERE id = ?', listId).one().endings);

      expect((await saveWithEndings(jobs, listId, stagesNamed('Applied'), stagesNamed('Rejected'))).status).toBe(400);
      expect(await endingsStored()).toBe(newer);

      expect((await saveWithEndings(jobs, listId, stagesNamed('Offer'))).status).toBe(200);
      expect(await endingsStored()).toBe(newer);
    });

    it('refuses a valid list of endings sent to another workspace’s Panel, and writes nothing', async () => {
      await alsoWorkspaces();
      const elsewhere = await aPanel('Elsewhere', 'items', 'ws-atlas', 'ws-atlas-dashboard-1');
      const jobs = await aPanel('Job search');
      const before = await storedLists();

      const res = await send('set_panel_stages', { panelId: elsewhere, stages: { use: 'own', listId: nextId(), stages: stagesNamed('Applied'), endings: stagesNamed('Rejected') } });

      expect(res.status).toBe(404);
      expect(await storedLists()).toEqual(before);
      expect(await pointedAt(jobs)).toBeNull();
    });
  });

  describe('a change to a Panel’s stages is refused when it cannot hold', () => {
    it('refuses stages on a Panel of a kind this release cannot draw, in every form, and writes nothing', async () => {
      const notes = await aPanel('Notes');
      await inTheStore((sql) => sql.exec('UPDATE panels SET kind = ? WHERE id = ?', 'timeline', notes));
      const jobs = await aPanel('Job search');
      await ownStages(jobs, nextId(), stagesNamed('Applied'));
      const before = await storedLists();

      for (const stages of [
        { use: 'own', listId: nextId(), stages: stagesNamed('Draft') },
        { use: 'same', panelId: jobs },
        { use: 'none' },
      ]) {
        expect((await send('set_panel_stages', { panelId: notes, stages })).status).toBe(400);
      }

      expect(await pointedAt(notes)).toBeNull();
      expect(await storedLists()).toEqual(before);
    });

    it.each([
      { situation: 'a Panel of another workspace', expected: 404 },
      { situation: 'a deleted Panel', expected: 404 },
      { situation: 'a Panel with no stages', expected: 400 },
      { situation: 'the Panel itself', expected: 400 },
    ])('refuses Same as $situation and keeps the stages it had', async ({ situation, expected }) => {
      await alsoWorkspaces();
      const jobs = await aPanel('Job search');
      const listId = nextId();
      await ownStages(jobs, listId, stagesNamed('Applied'));
      let other: string;
      if (situation === 'a Panel of another workspace') {
        other = await aPanel('Elsewhere', 'items', 'ws-atlas', 'ws-atlas-dashboard-1');
        expect((await ownStages(other, nextId(), stagesNamed('Applied'), 'ws-atlas')).status).toBe(200);
      } else if (situation === 'a deleted Panel') {
        other = await aPanel('Gone');
        await ownStages(other, nextId(), stagesNamed('Applied'));
        await send('delete_panel', { panelId: other });
      } else if (situation === 'a Panel with no stages') {
        other = await aPanel('Plain');
      } else {
        other = jobs;
      }

      expect((await send('set_panel_stages', { panelId: jobs, stages: { use: 'same', panelId: other } })).status).toBe(expected);

      expect(await pointedAt(jobs)).toBe(listId);
    });

    it('refuses its own stages naming a list of another workspace, and leaves that list as it was', async () => {
      await alsoWorkspaces();
      const elsewhere = await aPanel('Elsewhere', 'items', 'ws-atlas', 'ws-atlas-dashboard-1');
      const theirs = nextId();
      await ownStages(elsewhere, theirs, stagesNamed('Applied'), 'ws-atlas');
      const jobs = await aPanel('Job search');
      const before = await storedLists();

      expect((await ownStages(jobs, theirs, stagesNamed('Mine'))).status).toBe(400);

      expect(await pointedAt(jobs)).toBeNull();
      expect(await storedLists()).toEqual(before);
    });

    it.each([
      { situation: 'two stages with one name', stages: () => stagesNamed('Interview', 'Applied', 'interview ') },
      { situation: 'one stage twice', stages: () => { const [one] = stagesNamed('Interview'); return [one!, one!]; } },
      { situation: 'no stages', stages: () => [] },
      { situation: 'a stage with no name', stages: () => stagesNamed('Applied', '  ') },
    ])('refuses $situation and writes nothing', async ({ stages }) => {
      const jobs = await aPanel('Job search');

      expect((await ownStages(jobs, nextId(), stages())).status).toBe(400);

      expect(await pointedAt(jobs)).toBeNull();
      expect(await storedLists()).toEqual([]);
    });

    it('refuses its own stages over a list this release cannot read, and leaves it as it was', async () => {
      const jobs = await aPanel('Job search');
      const listId = nextId();
      await ownStages(jobs, listId, stagesNamed('Applied'));
      const newer = '{"stages":[{"key":"st-1"}]}';
      await inTheStore((sql) => sql.exec('UPDATE stage_lists SET stages = ? WHERE id = ?', newer, listId));

      expect((await ownStages(jobs, listId, stagesNamed('Offer'))).status).toBe(400);
      expect(await storedLists()).toEqual([{ id: listId, stages: newer }]);
    });

    it('the same change sent twice is one change', async () => {
      const jobs = await aPanel('Job search');
      const listId = nextId();
      const first = { panelId: jobs, stages: { use: 'own', listId, stages: stagesNamed('Applied') } };
      const commandId = nextId();
      expect((await send('set_panel_stages', first, WORKSPACE_ID, commandId)).status).toBe(200);
      expect((await ownStages(jobs, listId, stagesNamed('Offer'))).status).toBe(200);

      const again = await send('set_panel_stages', first, WORKSPACE_ID, commandId);

      expect(again.status).toBe(200);
      expect(((await again.json()) as { applied: boolean }).applied).toBe(false);
      expect(namesOf(listOf(await read(), jobs))).toEqual(['Offer']);
    });

    it('one Workspace’s read never carries another Workspace’s lists', async () => {
      await alsoWorkspaces();
      const jobs = await aPanel('Job search');
      const mine = nextId();
      await ownStages(jobs, mine, stagesNamed('Applied'));
      const elsewhere = await aPanel('Elsewhere', 'items', 'ws-atlas', 'ws-atlas-dashboard-1');
      const theirs = nextId();
      await ownStages(elsewhere, theirs, stagesNamed('Pitched'), 'ws-atlas');

      expect((await read()).stageLists.map((list) => list.id)).toEqual([mine]);
      expect((await read('ws-atlas')).stageLists.map((list) => list.id)).toEqual([theirs]);
    });
  });

  describe('the Workspace read stays bounded by the Workspace’s own stage lists', () => {
    it('a Workspace with no stage lists reads none, and every Panel names none', async () => {
      await aPanel('Job search');

      const snapshot = await read();

      expect(snapshot.stageLists).toEqual([]);
      expect(snapshot.panels.every((panel) => panel.stageListId === null)).toBe(true);
    });

    it('a list whose stages this release cannot read is read with none, and the Workspace still opens', async () => {
      const jobs = await aPanel('Job search');
      const listId = nextId();
      await ownStages(jobs, listId, stagesNamed('Applied'));
      await inTheStore((sql) => sql.exec('UPDATE stage_lists SET stages = ? WHERE id = ?', '{"not":"a list"}', listId));

      expect(listOf(await read(), jobs)).toEqual({ id: listId, stages: [], endings: [] });
    });

    it('finds the Workspace’s lists through their index', async () => {
      await read();
      const plan = await runInDurableObject(storeNamed(ACCOUNT_NAME), (_instance, state) => {
        const { sql, params } = stageListsOf(createAccountDb(state.storage), ACCOUNT_NAME, WORKSPACE_ID).toSQL();
        return state.storage.sql
          .exec<{ detail: string }>(`EXPLAIN QUERY PLAN ${sql}`, ...params)
          .toArray()
          .map((row) => row.detail);
      });
      expect(plan).toContainEqual(expect.stringMatching(/stage_lists USING INDEX stage_lists_tenant_workspace/));
    });
  });
});

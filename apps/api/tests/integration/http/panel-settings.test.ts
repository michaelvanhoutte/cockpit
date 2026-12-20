import { beforeEach, describe, expect, inject, it } from 'vitest';
import { applyD1Migrations, env } from 'cloudflare:test';
import type { Panel, WorkspaceSnapshot } from '@cockpit/shared';
import {
  WORKSPACE_ID,
  alsoWorkspaces,
  asUser,
  inTheStore,
  seedRegister,
  startFromEmpty,
} from '../seed.js';

/**
 * Integration level, through the real Worker (`asUser`), because every rule
 * below is about what the store does with one command: a name's uniqueness is
 * the store's index, and "all or nothing" only holds against a real
 * transaction ("Change a Panel's name and settings in one Panel settings
 * form", issue 1206).
 */

let seq = 0;
function nextId(): string {
  seq += 1;
  return `018f0000-0000-7000-8000-${String(seq).padStart(12, '0')}`;
}

const AT = '2026-09-01T10:00:00.000Z';

async function send(command: string, body: Record<string, unknown>) {
  return asUser(`http://cockpit.test/v1/commands/${command}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ commandId: nextId(), issuedAt: AT, ...body }),
  });
}

/** A dashboard of the seeded workspace with the panel it arrives with taken back off. */
async function aDashboard(): Promise<string> {
  const dashboardId = nextId();
  const panelId = nextId();
  expect(
    (await send('add_dashboard', { workspaceId: WORKSPACE_ID, dashboardId, panelId, name: `Today ${seq}` }))
      .status,
  ).toBe(200);
  expect((await send('delete_panel', { workspaceId: WORKSPACE_ID, panelId })).status).toBe(200);
  return dashboardId;
}

async function aPanel(dashboardId: string, name: string, kind?: string): Promise<string> {
  const panelId = nextId();
  const made = await send('add_panel', {
    workspaceId: WORKSPACE_ID,
    dashboardId,
    panelId,
    name,
    ...(kind ? { kind } : {}),
  });
  expect(made.status).toBe(200);
  return panelId;
}

async function snapshot(): Promise<WorkspaceSnapshot> {
  const res = await asUser(`http://cockpit.test/v1/workspaces/${WORKSPACE_ID}/snapshot`);
  expect(res.status).toBe(200);
  return (await res.json()) as WorkspaceSnapshot;
}

async function panelNow(panelId: string): Promise<Panel> {
  const found = (await snapshot()).panels.find((panel) => panel.id === panelId);
  expect(found).toBeDefined();
  return found!;
}

function settings(panelId: string, changes: Record<string, unknown>, extra: Record<string, unknown> = {}) {
  return send('set_panel_settings', { workspaceId: WORKSPACE_ID, panelId, ...changes, ...extra });
}

beforeEach(async () => {
  await applyD1Migrations(env.DB, inject('migrations'));
  await startFromEmpty();
  await seedRegister();
  seq = 0;
});

describe('Panels', () => {
  describe('a save writes everything it changed, or nothing', () => {
    it('lands a rename and Never propose together', async () => {
      const panelId = await aPanel(await aDashboard(), 'Next up');

      expect((await settings(panelId, { name: 'Soon', neverPropose: true })).status).toBe(200);

      expect(await panelNow(panelId)).toMatchObject({ name: 'Soon', neverPropose: true });
    });

    it('frees the name it had and holds the new one, in the index that guards names', async () => {
      const dashboardId = await aDashboard();
      const panelId = await aPanel(dashboardId, 'Next up');
      expect((await settings(panelId, { name: 'Soon' })).status).toBe(200);

      const dashboard = (id: string, name: string) =>
        send('add_panel', { workspaceId: WORKSPACE_ID, dashboardId, panelId: id, name });

      expect((await dashboard(nextId(), 'NEXT UP')).status).toBe(200);
      expect((await dashboard(nextId(), 'soon')).status).toBe(409);
    });

    it('refuses a name another live panel of the dashboard holds, in other capitals, and writes the rest of the save nowhere', async () => {
      const dashboardId = await aDashboard();
      await aPanel(dashboardId, 'To read');
      const panelId = await aPanel(dashboardId, 'Next up');

      const refused = await settings(panelId, { name: 'TO READ', neverPropose: true });

      expect(refused.status).toBe(409);
      expect(await panelNow(panelId)).toMatchObject({ name: 'Next up', neverPropose: false });
    });

    it('lands a name a deleted panel held', async () => {
      const dashboardId = await aDashboard();
      const gone = await aPanel(dashboardId, 'To read');
      const panelId = await aPanel(dashboardId, 'Next up');
      expect((await send('delete_panel', { workspaceId: WORKSPACE_ID, panelId: gone })).status).toBe(200);

      expect((await settings(panelId, { name: 'To read' })).status).toBe(200);

      expect((await panelNow(panelId)).name).toBe('To read');
    });

    it('keeps a panel’s own name in other capitals', async () => {
      const panelId = await aPanel(await aDashboard(), 'Project Falcon');

      expect((await settings(panelId, { name: 'PROJECT FALCON' })).status).toBe(200);

      expect((await panelNow(panelId)).name).toBe('PROJECT FALCON');
    });
  });

  describe('a save carries only what the form changed, so another tab’s change to the rest stays', () => {
    it('leaves a rename made elsewhere when this save only unticks suggestions', async () => {
      const panelId = await aPanel(await aDashboard(), 'Next up');
      // The other tab, after this form opened.
      expect((await send('rename_panel', { workspaceId: WORKSPACE_ID, panelId, name: 'Soon' })).status).toBe(200);

      expect((await settings(panelId, { neverPropose: true })).status).toBe(200);

      expect(await panelNow(panelId)).toMatchObject({ name: 'Soon', neverPropose: true });
    });

    it('leaves Never propose set elsewhere when this save only renames', async () => {
      const panelId = await aPanel(await aDashboard(), 'Next up');
      expect((await send('set_panel_never_propose', { workspaceId: WORKSPACE_ID, panelId, neverPropose: true })).status).toBe(200);

      expect((await settings(panelId, { name: 'Soon' })).status).toBe(200);

      expect(await panelNow(panelId)).toMatchObject({ name: 'Soon', neverPropose: true });
    });
  });

  describe('a Panel keeps its column choice, the same on every device, and one never set draws one list', () => {
    it('reads back the width saved, then one list once that is saved', async () => {
      const panelId = await aPanel(await aDashboard(), 'Next up');
      expect((await panelNow(panelId)).columns).toBeNull();

      expect((await settings(panelId, { columns: 'medium' })).status).toBe(200);
      expect((await panelNow(panelId)).columns).toBe('medium');

      expect((await settings(panelId, { columns: null })).status).toBe(200);
      expect((await panelNow(panelId)).columns).toBeNull();
    });

    it('is kept on a filter as well', async () => {
      const panelId = await aPanel(await aDashboard(), 'Due soon', 'filter');

      expect((await settings(panelId, { columns: 'wide' })).status).toBe(200);

      expect((await panelNow(panelId)).columns).toBe('wide');
    });

    it('reads a stored width this release has never heard of as one list', async () => {
      const panelId = await aPanel(await aDashboard(), 'Next up');
      await inTheStore((sql) => sql.exec('UPDATE panels SET columns = ? WHERE id = ?', 'huge', panelId));

      expect((await panelNow(panelId)).columns).toBeNull();
    });
  });

  describe('a Panel keeps its view, a list or a board, the same on every device ("Board view: a Panel can only be a list", issue 1896)', () => {
    it('reads back a board once switched to one, then a list once switched back', async () => {
      const panelId = await aPanel(await aDashboard(), 'Job search');
      expect((await panelNow(panelId)).view).toBeNull();

      expect((await settings(panelId, { view: 'board' })).status).toBe(200);
      expect((await panelNow(panelId)).view).toBe('board');

      expect((await settings(panelId, { view: 'list' })).status).toBe(200);
      expect((await panelNow(panelId)).view).toBeNull();
    });

    it('reads back a board by due date once switched to one, then a list once switched back ("Panels: tasks can\'t be seen or planned by when they are due…", issue 2220)', async () => {
      const panelId = await aPanel(await aDashboard(), 'Tasks');

      expect((await settings(panelId, { view: 'due' })).status).toBe(200);
      expect((await panelNow(panelId)).view).toBe('due');

      expect((await settings(panelId, { view: 'board' })).status).toBe(200);
      expect((await panelNow(panelId)).view).toBe('board');

      expect((await settings(panelId, { view: 'due' })).status).toBe(200);
      expect((await settings(panelId, { view: 'list' })).status).toBe(200);
      expect((await panelNow(panelId)).view).toBeNull();
    });

    it('is kept on a Filter as well', async () => {
      const panelId = await aPanel(await aDashboard(), 'Due soon', 'filter');

      expect((await settings(panelId, { view: 'board' })).status).toBe(200);

      expect(await panelNow(panelId)).toMatchObject({ kind: 'filter', view: 'board' });
    });

    it('reads a stored view this release has never heard of as a list', async () => {
      const panelId = await aPanel(await aDashboard(), 'Job search');
      await inTheStore((sql) => sql.exec('UPDATE panels SET view = ? WHERE id = ?', 'timeline', panelId));

      expect((await panelNow(panelId)).view).toBeNull();
    });

    it('is written with the rest of the form, or not at all', async () => {
      const dashboardId = await aDashboard();
      await aPanel(dashboardId, 'To read');
      const panelId = await aPanel(dashboardId, 'Job search');

      expect((await settings(panelId, { name: 'TO READ', view: 'board' })).status).toBe(409);

      expect(await panelNow(panelId)).toMatchObject({ name: 'Job search', view: null });
    });
  });

  describe('a Panel keeps where New section goes in its Items’ descriptions, the same on every device ("Description notebook: today’s notes need a heading typed by hand", issue 1959)', () => {
    it('reads back top once set, then the bottom once set back', async () => {
      const panelId = await aPanel(await aDashboard(), 'Interviews');
      expect((await panelNow(panelId)).newSectionsAt).toBeNull();

      expect((await settings(panelId, { newSectionsAt: 'top' })).status).toBe(200);
      expect((await panelNow(panelId)).newSectionsAt).toBe('top');

      expect((await settings(panelId, { newSectionsAt: 'bottom' })).status).toBe(200);
      expect((await panelNow(panelId)).newSectionsAt).toBeNull();
    });

    it('leaves it as it was when a save from an older tab does not carry it', async () => {
      const panelId = await aPanel(await aDashboard(), 'Interviews');
      expect((await settings(panelId, { newSectionsAt: 'top' })).status).toBe(200);

      expect((await settings(panelId, { name: 'Interviews 2026' })).status).toBe(200);

      expect(await panelNow(panelId)).toMatchObject({ name: 'Interviews 2026', newSectionsAt: 'top' });
    });

    it('refuses a place that is neither top nor bottom, and writes nothing', async () => {
      const panelId = await aPanel(await aDashboard(), 'Interviews');

      expect((await settings(panelId, { newSectionsAt: 'middle' })).status).toBe(400);
      expect((await settings(panelId, { name: 'Renamed', newSectionsAt: 'middle' })).status).toBe(400);

      expect(await panelNow(panelId)).toMatchObject({ name: 'Interviews', newSectionsAt: null });
    });

    it('reads a stored place this release has never heard of as the bottom', async () => {
      const panelId = await aPanel(await aDashboard(), 'Interviews');
      await inTheStore((sql) => sql.exec('UPDATE panels SET new_sections_at = ? WHERE id = ?', 'sideways', panelId));

      expect((await panelNow(panelId)).newSectionsAt).toBeNull();
    });
  });

  describe('the column choice is written with the rest of the form, or not at all', () => {
    it('leaves the columns as they were when the name is already taken', async () => {
      const dashboardId = await aDashboard();
      await aPanel(dashboardId, 'To read');
      const panelId = await aPanel(dashboardId, 'Next up');

      const refused = await settings(panelId, { name: 'to read', columns: 'wide' });

      expect(refused.status).toBe(409);
      expect(await panelNow(panelId)).toMatchObject({ name: 'Next up', columns: null });
    });

    it('lands a rename and the columns together', async () => {
      const panelId = await aPanel(await aDashboard(), 'Next up');

      expect((await settings(panelId, { name: 'Soon', columns: 'narrow' })).status).toBe(200);

      expect(await panelNow(panelId)).toMatchObject({ name: 'Soon', columns: 'narrow' });
    });
  });

  describe('a setting that does not apply to the panel’s kind is refused, and nothing is written', () => {
    it.each([
      { situation: 'Never propose on a filter', kind: 'filter', changes: { name: 'Renamed', neverPropose: true } },
      { situation: 'New section on a filter', kind: 'filter', changes: { name: 'Renamed', newSectionsAt: 'top' } },
      { situation: 'Read-only, which no Panel has any more', kind: undefined, changes: { name: 'Renamed', readOnly: false } },
      { situation: 'Show formatting, which no Panel has any more', kind: undefined, changes: { name: 'Renamed', format: 'rich' } },
      { situation: 'columns on a panel of a kind this release cannot draw', kind: 'timeline', changes: { name: 'Renamed', columns: 'medium' } },
      { situation: 'a board on a panel of a kind this release cannot draw', kind: 'timeline', changes: { name: 'Renamed', view: 'board' } },
    ])('$situation', async ({ kind, changes }) => {
      // A kind no release makes yet is written to the store as a later release would.
      const unknown = kind === 'timeline';
      const panelId = await aPanel(await aDashboard(), 'Original', unknown ? undefined : kind);
      if (unknown) await inTheStore((sql) => sql.exec('UPDATE panels SET kind = ? WHERE id = ?', kind, panelId));
      const before = await panelNow(panelId);

      expect((await settings(panelId, changes)).status).toBe(400);

      expect(await panelNow(panelId)).toEqual(before);
    });
  });

  describe('a save with nothing in it is not a command', () => {
    it('is refused by the schema', async () => {
      const panelId = await aPanel(await aDashboard(), 'Next up');

      expect((await settings(panelId, {})).status).toBe(400);
    });
  });

  describe('the same save sent twice changes nothing more', () => {
    it('is one change and one row in the command log', async () => {
      const panelId = await aPanel(await aDashboard(), 'Next up');
      const commandId = nextId();
      const ask = () => settings(panelId, { name: 'Soon', neverPropose: true }, { commandId });

      expect(await (await ask()).json()).toEqual({ ok: true, applied: true, at: expect.any(String) });
      expect(await (await ask()).json()).toEqual({ ok: true, applied: false });

      const logged = await inTheStore(
        (sql) => sql.exec('SELECT COUNT(*) AS n FROM commands WHERE command_id = ?', commandId).one().n,
      );
      expect(logged).toBe(1);
      expect(await panelNow(panelId)).toMatchObject({ name: 'Soon', neverPropose: true });
    });
  });

  describe('a Panel keeps whether it shows categories, the same on every device ("Item categories: showing them is a Sort criterion you have to edit the sort for…", issue 2017)', () => {
    it('reads back on once set, then off (0, not taken from the sort) once set back', async () => {
      const panelId = await aPanel(await aDashboard(), 'Quiz');
      expect((await panelNow(panelId)).showCategories).toBe(false);

      expect((await settings(panelId, { showCategories: true })).status).toBe(200);
      expect((await panelNow(panelId)).showCategories).toBe(true);

      expect((await settings(panelId, { showCategories: false })).status).toBe(200);
      expect((await panelNow(panelId)).showCategories).toBe(false);
      expect(await inTheStore((sql) => sql.exec('SELECT show_categories AS v FROM panels WHERE id = ?', panelId).one().v)).toBe(0);
    });

    it('is one stored value however many times the same command is sent', async () => {
      const panelId = await aPanel(await aDashboard(), 'Quiz');

      expect((await settings(panelId, { showCategories: true })).status).toBe(200);
      expect((await settings(panelId, { showCategories: true })).status).toBe(200);

      expect((await panelNow(panelId)).showCategories).toBe(true);
    });

    it('is refused on a Filter, which gathers rather than holds, and on a value that is not on or off', async () => {
      const dashboardId = await aDashboard();
      const filterId = await aPanel(dashboardId, 'Due soon', 'filter');
      const itemsId = await aPanel(dashboardId, 'Quiz');

      expect((await settings(filterId, { showCategories: true })).status).toBe(400);
      expect((await settings(itemsId, { showCategories: 'yes' })).status).toBe(400);

      expect((await panelNow(itemsId)).showCategories).toBe(false);
    });

    it('is not found in another workspace, and changes nothing', async () => {
      await alsoWorkspaces();
      const panelId = await aPanel(await aDashboard(), 'Quiz');

      const refused = await send('set_panel_settings', { workspaceId: 'ws-atlas', panelId, showCategories: true });

      expect(refused.status).toBe(404);
      expect((await panelNow(panelId)).showCategories).toBe(false);
    });
  });

  describe('a Panel has one grouping, the same on every device ("Reading digest: a Panel can\'t show which day its Items came in…", issue 2444)', () => {
    const stored = (panelId: string) =>
      inTheStore((sql) => {
        const row = sql.exec('SELECT grouped_by AS g, show_categories AS c FROM panels WHERE id = ?', panelId).one();
        return { grouped_by: row.g, show_categories: row.c };
      });

    it('is replaced by each choice and read back at once: date, then category, then nothing', async () => {
      const panelId = await aPanel(await aDashboard(), 'Digest');
      expect(await panelNow(panelId)).toMatchObject({ groupedBy: 'none', showCategories: false });

      expect((await settings(panelId, { groupedBy: 'date' })).status).toBe(200);
      expect(await panelNow(panelId)).toMatchObject({ groupedBy: 'date', showCategories: false });

      expect((await settings(panelId, { groupedBy: 'category' })).status).toBe(200);
      expect(await panelNow(panelId)).toMatchObject({ groupedBy: 'category', showCategories: true });

      expect((await settings(panelId, { groupedBy: 'none' })).status).toBe(200);
      expect(await panelNow(panelId)).toMatchObject({ groupedBy: 'none', showCategories: false });
    });

    it('writes the older switch beside it, on for category and off otherwise, for a tab on the older release', async () => {
      const panelId = await aPanel(await aDashboard(), 'Digest');

      await settings(panelId, { groupedBy: 'category' });
      expect(await stored(panelId)).toEqual({ grouped_by: 'category', show_categories: 1 });
      await settings(panelId, { groupedBy: 'date' });
      expect(await stored(panelId)).toEqual({ grouped_by: 'date', show_categories: 0 });
    });

    it('takes the older release\'s switch, sent alone, as category or none, and reads right after a choice of date', async () => {
      const panelId = await aPanel(await aDashboard(), 'Digest');
      await settings(panelId, { groupedBy: 'date' });

      expect((await settings(panelId, { showCategories: true })).status).toBe(200);
      expect(await panelNow(panelId)).toMatchObject({ groupedBy: 'category', showCategories: true });

      await settings(panelId, { groupedBy: 'date' });
      expect((await settings(panelId, { showCategories: false })).status).toBe(200);
      expect(await panelNow(panelId)).toMatchObject({ groupedBy: 'none', showCategories: false });
    });

    it('keeps what a Panel from before the choice showed: its switch on or off, or its sort', async () => {
      const dashboardId = await aDashboard();
      const switchedOn = await aPanel(dashboardId, 'On');
      const switchedOff = await aPanel(dashboardId, 'Off');
      const sortedByCategory = await aPanel(dashboardId, 'Sorted');
      await inTheStore((sql) => {
        sql.exec('UPDATE panels SET show_categories = 1, grouped_by = NULL WHERE id = ?', switchedOn);
        sql.exec('UPDATE panels SET show_categories = 0, grouped_by = NULL WHERE id = ?', switchedOff);
      });
      await send('set_panel_sort', { workspaceId: WORKSPACE_ID, panelId: sortedByCategory, sort: [{ field: 'category', direction: 'asc' }, { field: 'dueDate', direction: 'asc' }] });

      expect(await panelNow(switchedOn)).toMatchObject({ groupedBy: 'category', showCategories: true });
      expect(await panelNow(switchedOff)).toMatchObject({ groupedBy: 'none', showCategories: false });
      expect(await panelNow(sortedByCategory)).toMatchObject({ groupedBy: 'category', showCategories: true });
    });

    it('reads a word it cannot read as none', async () => {
      const panelId = await aPanel(await aDashboard(), 'Digest');
      await inTheStore((sql) => sql.exec("UPDATE panels SET grouped_by = 'by-colour', show_categories = 1 WHERE id = ?", panelId));

      expect(await panelNow(panelId)).toMatchObject({ groupedBy: 'none', showCategories: false });
    });

    it('is refused on a Filter, which gathers rather than holds, and on a grouping nothing offers', async () => {
      const dashboardId = await aDashboard();
      const filterId = await aPanel(dashboardId, 'Due soon', 'filter');
      const itemsId = await aPanel(dashboardId, 'Digest');

      expect((await settings(filterId, { groupedBy: 'date' })).status).toBe(400);
      expect((await settings(itemsId, { groupedBy: 'colour' })).status).toBe(400);

      expect(await panelNow(itemsId)).toMatchObject({ groupedBy: 'none' });
    });

    it('is not kept by a sort chosen afterwards, which turns nothing off', async () => {
      const panelId = await aPanel(await aDashboard(), 'Digest');
      await settings(panelId, { groupedBy: 'date' });

      await send('set_panel_sort', { workspaceId: WORKSPACE_ID, panelId, sort: [{ field: 'title', direction: 'asc' }] });

      expect(await panelNow(panelId)).toMatchObject({ groupedBy: 'date' });
    });
  });

  describe('a whiteboard keeps its card size, the same on every device, and only a whiteboard has one ("Whiteboard cards: long titles are cut off at a fixed 220 px…", issue 2302)', () => {
    it('reads back Wide once set, then Standard once set back, and Standard on a whiteboard never set', async () => {
      const boardId = await aPanel(await aDashboard(), 'Plot', 'whiteboard');
      expect((await panelNow(boardId)).cardSize).toBeNull();

      expect((await settings(boardId, { cardSize: 'wide' })).status).toBe(200);
      expect((await panelNow(boardId)).cardSize).toBe('wide');

      expect((await settings(boardId, { cardSize: 'standard' })).status).toBe(200);
      expect((await panelNow(boardId)).cardSize).toBeNull();
      expect(await inTheStore((sql) => sql.exec('SELECT card_size AS v FROM panels WHERE id = ?', boardId).one().v)).toBeNull();
    });

    it('is one stored value, and one answer, however many times the same command is sent', async () => {
      const boardId = await aPanel(await aDashboard(), 'Plot', 'whiteboard');
      const commandId = nextId();
      const ask = () => settings(boardId, { cardSize: 'wide' }, { commandId });

      expect(await (await ask()).json()).toEqual({ ok: true, applied: true, at: expect.any(String) });
      expect(await (await ask()).json()).toEqual({ ok: true, applied: false });

      expect(await inTheStore((sql) => sql.exec('SELECT COUNT(*) AS n FROM commands WHERE command_id = ?', commandId).one().n)).toBe(1);
      expect((await panelNow(boardId)).cardSize).toBe('wide');
    });

    it('is refused on a Panel of items with a reason, and writes nothing of the save', async () => {
      const panelId = await aPanel(await aDashboard(), 'Quiz');
      const before = await panelNow(panelId);

      const refused = await settings(panelId, { name: 'Renamed', cardSize: 'wide' });

      expect(refused.status).toBe(400);
      expect(JSON.stringify(await refused.json())).toContain('Quiz has no cards to size');
      expect(await panelNow(panelId)).toEqual(before);
      expect(await inTheStore((sql) => sql.exec('SELECT card_size AS v FROM panels WHERE id = ?', panelId).one().v)).toBeNull();
    });

    it('refuses a size other than Standard or Wide, and writes nothing', async () => {
      const boardId = await aPanel(await aDashboard(), 'Plot', 'whiteboard');

      expect((await settings(boardId, { cardSize: 'huge' })).status).toBe(400);

      expect((await panelNow(boardId)).cardSize).toBeNull();
    });

    it('reads a stored size this release has never heard of as Standard', async () => {
      const boardId = await aPanel(await aDashboard(), 'Plot', 'whiteboard');
      await inTheStore((sql) => sql.exec('UPDATE panels SET card_size = ? WHERE id = ?', 'giant', boardId));

      expect((await panelNow(boardId)).cardSize).toBeNull();
    });

    it('is not found on another workspace\'s whiteboard, and changes nothing', async () => {
      await alsoWorkspaces();
      const boardId = await aPanel(await aDashboard(), 'Plot', 'whiteboard');

      const refused = await send('set_panel_settings', { workspaceId: 'ws-atlas', panelId: boardId, cardSize: 'wide' });

      expect(refused.status).toBe(404);
      expect((await panelNow(boardId)).cardSize).toBeNull();
    });
  });

  describe('a save never reaches another workspace’s panel', () => {
    it('is not found, and changes nothing', async () => {
      await alsoWorkspaces();
      const panelId = await aPanel(await aDashboard(), 'Next up');

      const refused = await send('set_panel_settings', {
        workspaceId: 'ws-atlas',
        panelId,
        name: 'Hijacked',
        neverPropose: true,
      });

      expect(refused.status).toBe(404);
      expect(await panelNow(panelId)).toMatchObject({ name: 'Next up', neverPropose: false });
    });
  });
});

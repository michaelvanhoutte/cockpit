import { afterEach, beforeEach, describe, expect, inject, it } from 'vitest';
import { applyD1Migrations, env } from 'cloudflare:test';
import { DASHBOARD_ID, WORKSPACE_ID, alsoWorkspaces, inTheStore, keepingPanelOne, seedRegister, startFromEmpty } from '../seed.js';
import { issuerIsForgotten, issuerIsReachable } from '../issuer.js';
import { addsEvery, connectGmail, daysAgo, holdTheQueue, looksThroughTheMailbox, mailboxHolds, nextId, pageOf, post, releaseTheQueue, type Mail } from './digest-world.js';

/**
 * Integration level: turning the reading digest on stores the whole digest or none, through the real routes and store
 * ("Reading digest: there is nowhere to say what to read…", issue 2445). The Panel and the Dashboard it makes are made by the
 * same commands a person's own are, inside the one transaction; a refusal leaves nothing behind.
 */

const WANTS = 'practical experience with coding agents, no funding news';
const TIME_ZONE = 'Europe/Brussels';

const newsletter = (id: string, from: string): Mail => ({ id, from, at: daysAgo(2), subject: `Issue ${id}`, newsletter: true });

beforeEach(async () => {
  await applyD1Migrations(env.DB, inject('migrations'));
  await startFromEmpty();
  await seedRegister();
  holdTheQueue();
  await issuerIsReachable();
});

afterEach(() => {
  releaseTheQueue();
  issuerIsForgotten();
});

/** A Panel of items on the first Dashboard of a Workspace made by `alsoWorkspaces`. */
async function aPanelIn(workspaceId: string): Promise<string> {
  const panelId = nextId();
  expect((await post('add_panel', { dashboardId: `${workspaceId}-dashboard-1`, panelId, name: 'Reading' }, workspaceId)).status).toBe(200);
  return panelId;
}

/** A Workspace with a mailbox whose newsletter is added, and its Panel 1 put back to fill. */
async function readyToTurnOn(workspaceId = WORKSPACE_ID): Promise<{ panelId: string }> {
  const panelId = workspaceId === WORKSPACE_ID ? await keepingPanelOne() : await aPanelIn(workspaceId);
  await connectGmail('anna@example.com', workspaceId);
  mailboxHolds([newsletter('n1', 'Data Notes <news@datanotes.example>')]);
  await addsEvery(await looksThroughTheMailbox(workspaceId), workspaceId);
  return { panelId };
}

const turnOn = (panel: Record<string, unknown>, extra: Record<string, unknown> = {}, workspaceId = WORKSPACE_ID) =>
  post('turn_on_digest', { wants: WANTS, most: 10, outside: 2, categories: ['Agents', 'Tooling'], timeZone: TIME_ZONE, panel, ...extra }, workspaceId);

const stored = () =>
  inTheStore((sql) => ({
    digests: [...sql.exec<{ workspace_id: string; panel_id: string | null; turned_on_at: string | null; wants: string; most: number; outside: number; categories: string; time_zone: string }>('SELECT * FROM digests')],
    panels: [...sql.exec<{ id: string; name: string; dashboard_id: string; grouped_by: string | null; never_propose: number; kind: string }>('SELECT id, name, dashboard_id, grouped_by, never_propose, kind FROM panels WHERE deleted_at IS NULL')],
    dashboards: [...sql.exec<{ id: string; name: string; workspace_id: string }>('SELECT id, name, workspace_id FROM dashboards WHERE deleted_at IS NULL')],
  }));

describe('Reading digest', () => {
  describe('Turning on stores the whole digest or none', () => {
    it('turns on with a Panel that is there, which it leaves as it was', async () => {
      const { panelId } = await readyToTurnOn();
      const before = (await stored()).panels.find((one) => one.id === panelId)!;

      const answer = await turnOn({ kind: 'existing', panelId });

      expect(answer.status).toBe(200);
      const after = await stored();
      expect(after.digests).toMatchObject([{ workspace_id: WORKSPACE_ID, panel_id: panelId, wants: WANTS, most: 10, outside: 2, time_zone: TIME_ZONE }]);
      expect(after.digests[0]!.turned_on_at).not.toBeNull();
      expect(JSON.parse(after.digests[0]!.categories)).toEqual(['Agents', 'Tooling']);
      expect(after.panels.find((one) => one.id === panelId)).toEqual(before);
      expect((await pageOf()).body.digest).toMatchObject({ on: true, paused: null, panelId });
    });

    it('turns on with a new Panel named Digest on a Dashboard that is there, grouped by date and not offered Items from the Inbox', async () => {
      await readyToTurnOn();
      const panelId = nextId();

      const answer = await turnOn({ kind: 'new', panelId, dashboardId: DASHBOARD_ID });

      expect(answer.status).toBe(200);
      const after = await stored();
      expect(after.panels.find((one) => one.id === panelId)).toMatchObject({ name: 'Digest', dashboard_id: DASHBOARD_ID, grouped_by: 'date', never_propose: 1, kind: 'items' });
      expect(after.digests[0]!.panel_id).toBe(panelId);
    });

    it('turns on with a new Panel on a new Dashboard, whose own first Panel it uses', async () => {
      await readyToTurnOn();
      const panelId = nextId();
      const dashboardId = nextId();

      const answer = await turnOn({ kind: 'new-dashboard', panelId, dashboardId, dashboardName: 'Reading' });

      expect(answer.status).toBe(200);
      const after = await stored();
      expect(after.dashboards.find((one) => one.id === dashboardId)).toMatchObject({ name: 'Reading', workspace_id: WORKSPACE_ID });
      expect(after.panels.filter((one) => one.dashboard_id === dashboardId)).toMatchObject([{ id: panelId, name: 'Digest', grouped_by: 'date', never_propose: 1 }]);
      expect((await pageOf()).body.panels.map((one) => one.label)).toContain('Reading › Digest');
    });

    it('names the Panel Digest 2 where Digest is already taken on the Dashboard', async () => {
      await readyToTurnOn();
      expect((await post('add_panel', { dashboardId: DASHBOARD_ID, panelId: nextId(), name: 'Digest' })).status).toBe(200);
      const panelId = nextId();

      await turnOn({ kind: 'new', panelId, dashboardId: DASHBOARD_ID });

      expect((await stored()).panels.find((one) => one.id === panelId)!.name).toBe('Digest 2');
    });

    it('sent twice is one digest and one Panel, whether the second carries the same command or a new one', async () => {
      await readyToTurnOn();
      const panelId = nextId();
      const panel = { kind: 'new', panelId, dashboardId: DASHBOARD_ID };
      const commandId = nextId();

      await turnOn(panel, { commandId });
      await turnOn(panel, { commandId });
      await turnOn(panel);

      const after = await stored();
      expect(after.digests).toHaveLength(1);
      expect(after.panels.filter((one) => one.name.startsWith('Digest'))).toHaveLength(1);
    });

    it('leaves a second Workspace with a digest of its own', async () => {
      await alsoWorkspaces();
      const here = await readyToTurnOn();
      const there = await readyToTurnOn('ws-atlas');

      expect((await turnOn({ kind: 'existing', panelId: here.panelId })).status).toBe(200);
      expect((await turnOn({ kind: 'existing', panelId: there.panelId }, { wants: 'only the Atlas things' }, 'ws-atlas')).status).toBe(200);

      expect((await stored()).digests.map((one) => [one.workspace_id, one.wants]).sort()).toEqual([
        ['ws-1', WANTS],
        ['ws-atlas', 'only the Atlas things'],
      ]);
      expect((await pageOf('ws-atlas')).body.digest?.wants).toBe('only the Atlas things');
    });
  });

  describe('A refusal to turn on leaves nothing behind', () => {
    const nothingMade = async (before: Awaited<ReturnType<typeof stored>>) => {
      const after = await stored();
      expect(after.digests).toEqual([]);
      expect(after.panels).toEqual(before.panels);
      expect(after.dashboards).toEqual(before.dashboards);
    };

    it('refuses no words, however many spaces', async () => {
      await readyToTurnOn();
      const before = await stored();

      const answer = await turnOn({ kind: 'new', panelId: nextId(), dashboardId: DASHBOARD_ID }, { wants: '   ' });

      expect(answer.status).toBe(400);
      expect(((await answer.json()) as { error: string }).error).toBe('Say what you want to read first');
      await nothingMade(before);
    });

    it('refuses with no newsletter added', async () => {
      await keepingPanelOne();
      await connectGmail();
      mailboxHolds([newsletter('n1', 'Data Notes <news@datanotes.example>')]);
      await looksThroughTheMailbox();
      const before = await stored();

      const answer = await turnOn({ kind: 'new', panelId: nextId(), dashboardId: DASHBOARD_ID });

      expect(answer.status).toBe(400);
      expect(((await answer.json()) as { error: string }).error).toBe('Add a place or a newsletter first');
      await nothingMade(before);
    });

    it('refuses a Filter, and a Panel or Dashboard of another Workspace', async () => {
      await alsoWorkspaces();
      await readyToTurnOn();
      const elsewhere = await aPanelIn('ws-atlas');
      const filter = nextId();
      expect((await post('add_panel', { dashboardId: DASHBOARD_ID, panelId: filter, name: 'Due soon', kind: 'filter' })).status).toBe(200);
      const before = await stored();

      const onAFilter = await turnOn({ kind: 'existing', panelId: filter });
      const onAnotherPanel = await turnOn({ kind: 'existing', panelId: elsewhere });
      const onAnotherDashboard = await turnOn({ kind: 'new', panelId: nextId(), dashboardId: 'ws-atlas-dashboard-1' });
      // A Filter named as the id of the Panel to make is not a way round it.
      const filterAsNew = await turnOn({ kind: 'new', panelId: filter, dashboardId: DASHBOARD_ID });

      expect([onAFilter.status, onAnotherPanel.status, onAnotherDashboard.status, filterAsNew.status]).toEqual([400, 404, 404, 400]);
      await nothingMade(before);
    });

    it('refuses a new Dashboard whose name is taken, and makes no Panel for it', async () => {
      await readyToTurnOn();
      const before = await stored();
      const taken = before.dashboards[0]!.name;

      const answer = await turnOn({ kind: 'new-dashboard', panelId: nextId(), dashboardId: nextId(), dashboardName: taken });

      expect(answer.status).toBe(409);
      await nothingMade(before);
    });

    it('refuses the second number above the first, and a time zone nobody knows', async () => {
      const { panelId } = await readyToTurnOn();
      const before = await stored();

      const tooMany = await turnOn({ kind: 'existing', panelId }, { most: 3, outside: 4 });
      const noZone = await turnOn({ kind: 'existing', panelId }, { timeZone: 'Mars/Olympus' });
      const farTooMany = await turnOn({ kind: 'existing', panelId }, { most: 31 });

      expect([tooMany.status, noZone.status, farTooMany.status]).toEqual([400, 400, 400]);
      await nothingMade(before);
    });

    it('refuses another Workspace’s newsletter, and finds it nowhere', async () => {
      await alsoWorkspaces();
      await readyToTurnOn();
      const [source] = (await pageOf()).body.sources;

      const answer = await post('set_newsletter_read', { sourceId: source!.id, read: true }, 'ws-atlas');

      expect(answer.status).toBe(404);
      expect((await pageOf('ws-atlas')).body.sources).toEqual([]);
    });
  });

  describe('The command log holds no words and no names', () => {
    it('keeps what the person wrote and the Dashboard they named out of the log, and every name and subject a look found', async () => {
      await readyToTurnOn();
      await turnOn({ kind: 'new-dashboard', panelId: nextId(), dashboardId: nextId(), dashboardName: 'Reading' });

      const logged = await inTheStore((sql) => [...sql.exec<{ name: string; payload: string }>("SELECT name, payload FROM commands WHERE name IN ('turn_on_digest', 'look_for_newsletters', 'set_newsletter_read')")]);

      const said = logged.map((row) => row.payload).join('\n');
      expect(logged.map((row) => row.name)).toContain('turn_on_digest');
      for (const secret of [WANTS, 'Agents', 'Tooling', 'Data Notes', 'datanotes', 'Issue n1']) expect(said).not.toContain(secret);
    });
  });
});

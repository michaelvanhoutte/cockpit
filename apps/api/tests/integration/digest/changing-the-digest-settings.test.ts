import { afterEach, beforeEach, describe, expect, inject, it } from 'vitest';
import { applyD1Migrations, env } from 'cloudflare:test';
import { DASHBOARD_ID, WORKSPACE_ID, inTheStore, keepingPanelOne, seedRegister, startFromEmpty } from '../seed.js';
import { issuerIsForgotten, issuerIsReachable } from '../issuer.js';
import { addsEvery, connectGmail, daysAgo, holdTheQueue, looksThroughTheMailbox, mailboxHolds, nextId, pageOf, post, releaseTheQueue } from './digest-world.js';

/**
 * Integration level: the reading digest's settings, changed one at a time, through the real routes and store ("Reading
 * digest: there is nowhere to say what to read…", issue 2445): two tabs, the second number kept under the first, another
 * Panel, off and on again, a Panel deleted and a Workspace deleted.
 */

let panelId: string;
let mailbox: string;

beforeEach(async () => {
  await applyD1Migrations(env.DB, inject('migrations'));
  await startFromEmpty();
  await seedRegister();
  holdTheQueue();
  await issuerIsReachable();
  panelId = await keepingPanelOne();
  mailbox = await connectGmail();
  mailboxHolds([{ id: 'n1', from: 'Data Notes <news@datanotes.example>', at: daysAgo(2), subject: 'Issue n1', newsletter: true }]);
  await addsEvery(await looksThroughTheMailbox());
});

afterEach(() => {
  releaseTheQueue();
  issuerIsForgotten();
});

const turnedOn = (extra: Record<string, unknown> = {}) =>
  post('turn_on_digest', { wants: 'agents in practice', most: 10, outside: 2, categories: [], timeZone: 'Europe/Brussels', panel: { kind: 'existing', panelId }, ...extra });

const digest = async () => (await pageOf()).body.digest!;

describe('Reading digest', () => {
  describe('Settings change one at a time', () => {
    beforeEach(async () => {
      expect((await turnedOn()).status).toBe(200);
    });

    it('keeps both where two tabs change different settings', async () => {
      await post('set_digest_settings', { wants: 'only the tools' });
      await post('set_digest_settings', { categories: ['Tools'] });

      expect(await digest()).toMatchObject({ wants: 'only the tools', categories: ['Tools'], most: 10, outside: 2 });
    });

    it('keeps the last where two tabs change the same setting', async () => {
      await post('set_digest_settings', { most: 12 });
      await post('set_digest_settings', { most: 7 });

      expect((await digest()).most).toBe(7);
    });

    it('lowers the second number with the first where the first goes under it', async () => {
      await post('set_digest_settings', { most: 5, outside: 4 });

      const answer = await post('set_digest_settings', { most: 3 });

      expect(answer.status).toBe(200);
      expect(await digest()).toMatchObject({ most: 3, outside: 3 });
    });

    it('refuses the second number above the first, and leaves both', async () => {
      const answer = await post('set_digest_settings', { outside: 11 });

      expect(answer.status).toBe(400);
      expect(await digest()).toMatchObject({ most: 10, outside: 2 });
    });

    it('refuses words emptied, however many spaces, and keeps the ones it has', async () => {
      const answer = await post('set_digest_settings', { wants: '   ' });

      expect(answer.status).toBe(400);
      expect((await digest()).wants).toBe('agents in practice');
    });

    it('refuses a change that says nothing changed', async () => {
      expect((await post('set_digest_settings', {})).status).toBe(400);
    });

    it('picks another Panel, or makes a new one on a Dashboard', async () => {
      const other = nextId();
      expect((await post('add_panel', { dashboardId: DASHBOARD_ID, panelId: other, name: 'Reading' })).status).toBe(200);
      await post('set_digest_settings', { panel: { kind: 'existing', panelId: other } });
      expect((await digest()).panelId).toBe(other);

      const made = nextId();
      await post('set_digest_settings', { panel: { kind: 'new', panelId: made, dashboardId: DASHBOARD_ID } });

      expect((await digest()).panelId).toBe(made);
      const row = await inTheStore((sql) => [...sql.exec<{ name: string; grouped_by: string }>('SELECT name, grouped_by FROM panels WHERE id = ?', made)][0]);
      expect(row).toEqual({ name: 'Digest', grouped_by: 'date' });
    });

    it('turns off keeping everything, and on again as the same digest with the same newsletters added', async () => {
      const before = await inTheStore((sql) => [...sql.exec<{ id: string; created_at: string }>('SELECT id, created_at FROM digests')][0]!);

      expect((await post('turn_off_digest', {})).status).toBe(200);
      const off = await digest();
      expect(off).toMatchObject({ on: false, wants: 'agents in practice', panelId });
      expect((await pageOf()).body.sources.map((one) => one.added)).toEqual([true]);

      expect((await turnedOn({ wants: 'agents, again' })).status).toBe(200);

      expect(await digest()).toMatchObject({ on: true, wants: 'agents, again' });
      const after = await inTheStore((sql) => [...sql.exec<{ id: string; created_at: string }>('SELECT id, created_at FROM digests')]);
      expect(after).toEqual([before]);
    });

    it('is paused where its Panel is deleted, on again where it comes back, and on again where another is picked', async () => {
      expect((await post('delete_panel', { panelId })).status).toBe(200);
      expect(await digest()).toMatchObject({ on: true, paused: 'panel-deleted' });

      await inTheStore((sql) => sql.exec('UPDATE panels SET deleted_at = NULL WHERE id = ?', panelId));
      expect((await digest()).paused).toBeNull();

      const other = nextId();
      await post('add_panel', { dashboardId: DASHBOARD_ID, panelId: other, name: 'Reading' });
      await post('delete_panel', { panelId });
      expect((await digest()).paused).toBe('panel-deleted');
      await post('set_digest_settings', { panel: { kind: 'existing', panelId: other } });
      expect(await digest()).toMatchObject({ on: true, paused: null, panelId: other });
    });

    it('is paused with no mailbox left, and on again once one is connected', async () => {
      await post('disconnect_source_account', { sourceAccountId: mailbox });
      expect(await digest()).toMatchObject({ on: true, paused: 'no-mailbox' });

      await connectGmail();

      expect((await digest()).paused).toBeNull();
    });

    it('is off where its Workspace is deleted, and kept', async () => {
      expect((await post('delete_workspace', {})).status).toBe(200);

      const rows = await inTheStore((sql) => [...sql.exec<{ workspace_id: string; turned_on_at: string | null }>('SELECT workspace_id, turned_on_at FROM digests')]);
      expect(rows).toEqual([{ workspace_id: WORKSPACE_ID, turned_on_at: null }]);
    });
  });

  describe('Settings need a digest to change', () => {
    it('refuses a change and turning off before it was ever turned on', async () => {
      expect([(await post('set_digest_settings', { most: 5 })).status, (await post('turn_off_digest', {})).status]).toEqual([404, 404]);
    });
  });
});

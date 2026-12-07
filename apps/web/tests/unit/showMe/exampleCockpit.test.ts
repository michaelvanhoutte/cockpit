import { describe, expect, it } from 'vitest';
import { workspaceSnapshotSchema, type WorkspaceSnapshot } from '@cockpit/shared';
import { LIVES, SHARED_ITEM, exampleCache, snapshotOf } from '../../../src/showMe/exampleCockpit';

/**
 * F1: the example Cockpit *Show me* draws is made on the device from fixed
 * content, whatever the account holds. What the person sees of it is
 * tests/unit/components/ShowMe.test.tsx; this is the content and the cache it
 * is held in.
 */

const NOW = new Date('2026-12-07T09:00:00.000Z');

const read = (cache: ReturnType<typeof exampleCache>, workspaceId: string) =>
  cache.getQueryData<WorkspaceSnapshot>(['snapshot', workspaceId])!;

describe('Onboarding', () => {
  describe('the example is the same whatever the account holds', () => {
    it('is made from fixed content, with no read of the account to copy from', () => {
      // `exampleCache` takes the time and nothing else: there is no account's read to shape it on.
      const cache = exampleCache(NOW);

      expect(LIVES.map((life) => life.name)).toEqual(['Work', 'Private']);
      expect(cache.getQueryCache().getAll().map((query) => query.queryKey)).toEqual(
        LIVES.map((life) => ['snapshot', life.id]),
      );
    });

    it('holds Work and Private with five Dashboards and fifteen Panels between them', () => {
      const cache = exampleCache(NOW);
      const work = read(cache, 'example-work');
      const home = read(cache, 'example-private');

      expect(work.workspace.name).toBe('Work');
      expect(work.dashboards.map((one) => one.name)).toEqual(['Project Falcon', 'Hiring']);
      expect(home.workspace.name).toBe('Private');
      expect(home.dashboards.map((one) => one.name)).toEqual(['Admin', 'Volleyball club', 'Podcast']);
      expect(work.panels.length + home.panels.length).toBe(15);
      const podcast = home.dashboards[2]!;
      expect(home.panels.filter((panel) => panel.dashboardId === podcast.id).map((panel) => panel.name)).toEqual([
        'Guests',
        'Topics',
        'Locations',
      ]);
    });

    it('files the episode with Sarah as one Item in two Panels', () => {
      const home = read(exampleCache(NOW), 'example-private');

      const episode = home.items.filter((item) => item.title === SHARED_ITEM);
      expect(episode).toHaveLength(1);
      const panelsHoldingIt = home.filings
        .filter((filing) => filing.itemId === episode[0]!.id)
        .map((filing) => home.panels.find((panel) => panel.id === filing.panelId)!.name);
      expect(panelsHoldingIt.sort()).toEqual(['Guests', 'Locations']);
    });

    it('leaves the mail in each Workspace’s Inbox, filed nowhere', () => {
      const work = read(exampleCache(NOW), 'example-work');
      const filed = new Set(work.filings.map((filing) => filing.itemId));

      const inbox = work.items.filter((item) => !filed.has(item.id)).map((item) => item.title);
      expect(inbox).toEqual(LIVES[0]!.mail);
    });

    it('is complete as a Workspace’s read is, and the same on every build', () => {
      const first = snapshotOf(LIVES[1]!, NOW);

      // Through the shared schema again: nothing the screen expects is missing.
      expect(workspaceSnapshotSchema.parse(first)).toEqual(first);
      expect(snapshotOf(LIVES[1]!, NOW)).toEqual(first);
    });

    it('gives every Item an id of its own, in both Workspaces', () => {
      const ids = LIVES.flatMap((life) => snapshotOf(life, NOW).items.map((item) => item.id));

      expect(new Set(ids).size).toBe(ids.length);
    });
  });
});

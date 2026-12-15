import { describe, expect, it } from 'vitest';
import type { Dashboard, FoundItem, Panel } from '@cockpit/shared';
import { groupFoundItems, panelsByDashboard } from '../../src/phoneFind';

/**
 * F1: how the phone's Find groups what it found ("Phone shell: the bottom bar,
 * the Dashboards sheet and Find", issue 2328). What matches is
 * packages/shared/tests/unit/domain/find-item.test.ts, and what the screen
 * draws and does on a tap is tests/unit/components/PhoneShell.test.tsx.
 */

const dashboard = (id: string, name: string) => ({ id, name }) as Dashboard;
const panel = (id: string, dashboardId: string, name: string) => ({ id, dashboardId, name }) as Panel;
const found = (itemId: string, here: boolean) => ({ itemId, title: itemId, where: '', panel: null, here }) as FoundItem;

const DASHBOARDS = [dashboard('today', 'Today'), dashboard('later', 'Later'), dashboard('empty', 'Empty')];
const PANELS = [
  panel('plan', 'today', 'Plan'),
  panel('review', 'later', 'Review the plan'),
  panel('notes', 'later', 'Notes'),
];

describe('Phone shell', () => {
  describe('the Items tab groups what matched by whether it is on the open Dashboard', () => {
    it('puts this Dashboard’s Items in one group and the rest in the other, each in the order found', () => {
      const groups = groupFoundItems([found('a', false), found('b', true), found('c', false), found('d', true)]);

      expect(groups.here.map((one) => one.itemId)).toEqual(['b', 'd']);
      expect(groups.elsewhere.map((one) => one.itemId)).toEqual(['a', 'c']);
    });

    it('leaves a group empty where nothing matched in it', () => {
      expect(groupFoundItems([found('a', true)])).toEqual({ here: [found('a', true)], elsewhere: [] });
    });
  });

  describe('the Panels tab groups the Panels whose name has the words by their Dashboard', () => {
    it('lists the open Dashboard first and the others in tab order, leaving out a Dashboard with no match', () => {
      const groups = panelsByDashboard(DASHBOARDS, PANELS, 'plan', 'later');

      expect(groups.map((group) => [group.dashboard.id, group.panels.map((one) => one.id)])).toEqual([
        ['later', ['review']],
        ['today', ['plan']],
      ]);
    });

    it('matches any case and ignores the space round the words', () => {
      expect(panelsByDashboard(DASHBOARDS, PANELS, '  NOTES ', 'today').map((group) => group.dashboard.id)).toEqual(['later']);
    });

    it('lists every Panel under its Dashboard while nothing is typed', () => {
      expect(panelsByDashboard(DASHBOARDS, PANELS, '', 'today').map((group) => group.panels.length)).toEqual([1, 2]);
    });

    it('finds nothing for a name no Panel has', () => {
      expect(panelsByDashboard(DASHBOARDS, PANELS, 'zzz', 'today')).toEqual([]);
    });
  });
});

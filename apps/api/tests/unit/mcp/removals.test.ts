import { describe, expect, it } from 'vitest';
import type { Removal, Restoral } from '@cockpit/shared';
import { tellRemoval, tellRestoral } from '../../../src/mcp/removals.js';

/**
 * L1: how edit_panels and edit_dashboards tell a delete and a restore ("MCP structure tools: a Panel or Dashboard
 * deleted over MCP can't be put back…", issue 2317), from what the account's store answered. That the store answers
 * these facts is tests/integration/http/mcp-delete-restore.test.ts.
 */

const removal = (over: Partial<Removal> = {}): Removal => ({ panels: [], toInbox: [], toInboxCount: 0, stagesCleared: [], stagesClearedCount: 0, ...over });
const restoral = (over: Partial<Restoral> = {}): Restoral => ({
  name: 'Deals',
  where: 'Sales',
  place: 'row',
  noRecord: false,
  stagesBack: [],
  stagesBackCount: 0,
  stagesLeft: [],
  stagesLeftCount: 0,
  offRestored: [],
  offRestoredCount: 0,
  ...over,
});
const PANEL = { kind: 'restore_panel', field: 'panel', id: 'p-1' } as const;

describe('MCP connections', () => {
  describe('a delete\'s reply names what went with it and the id to restore it by', () => {
    it('names the Items back in the Inbox and the stages cleared', () => {
      expect(tellRemoval(removal({ toInbox: ['Call Anna', 'Offer'], toInboxCount: 2, stagesCleared: [{ item: 'Offer', stage: 'Draft' }], stagesClearedCount: 1 }), PANEL)).toBe(
        '2 Items went back to the Inbox: "Call Anna" and "Offer". It cleared 1 stage: "Offer" was in "Draft". Restore it with restore_panel, panel p-1, which puts all of that back as it was, unless it was changed since.',
      );
    });

    it('says no Item went back to the Inbox, rather than leaving it unsaid', () => {
      expect(tellRemoval(removal(), PANEL)).toMatch(/^No Item went back to the Inbox\. Restore it with restore_panel, panel p-1/);
    });

    it('counts what it does not name past the most a reply names', () => {
      const said = tellRemoval(removal({ toInbox: ['a', 'b'], toInboxCount: 25, stagesCleared: [{ item: 'a', stage: 'Draft' }], stagesClearedCount: 30 }), PANEL);

      expect(said).toContain('25 Items went back to the Inbox: "a", "b" and 23 more.');
      expect(said).toContain('It cleared 30 stages: "a" was in "Draft"; and 29 more.');
    });

    it('names a deleted Dashboard\'s Panels', () => {
      expect(tellRemoval(removal({ panels: ['Deals', 'Calls'] }), { kind: 'restore_dashboard', field: 'dashboard', id: 'd-1' })).toMatch(/^Its Panels went with it: "Deals" and "Calls"\./);
    });
  });

  describe('a restore\'s reply says where it went back and each thing the person changed since', () => {
    it('says the Panel is back in its row with the stages it put back', () => {
      expect(tellRestoral('Panel', 'p-1', restoral({ stagesBack: [{ item: 'Offer', stage: 'Draft' }], stagesBackCount: 1 }))).toBe(
        'Restored the Panel "Deals" (id p-1) to the Dashboard "Sales", back in its row, where it sat. It put back 1 stage: "Offer" in "Draft".',
      );
    });

    it('says a Panel deleted before Cockpit kept a record is at the foot with no stages', () => {
      expect(tellRestoral('Panel', 'p-1', restoral({ place: 'foot', noRecord: true }))).toBe(
        'Restored the Panel "Deals" (id p-1) to the Dashboard "Sales", at the foot of the Dashboard. It was deleted before Cockpit kept a record of where a Panel sat and of the stages its delete cleared, so it is at the foot with no stages put back.',
      );
    });

    it('says the rename, the stages left and the Items that came off', () => {
      const said = tellRestoral('Panel', 'p-1', restoral({ name: 'Deals (2)', renamedFrom: 'Deals', place: 'own_row', stagesLeft: ['Offer'], stagesLeftCount: 1, offRestored: [{ item: 'Call Anna', panel: 'Deals (2)', on: 'Hiring' }], offRestoredCount: 1 }));

      expect(said).toContain('in a row of its own where its row was');
      expect(said).toContain('"Deals" was taken there since, so it is now called "Deals (2)", as the app renames a moved Panel.');
      expect(said).toContain('"Offer" was changed since the delete');
      expect(said).toContain('"Call Anna" stayed on "Hiring", which follows other stages, and came off "Deals (2)".');
    });

    it('counts the Items that came off past those it names', () => {
      expect(tellRestoral('Panel', 'p-1', restoral({ offRestored: [{ item: 'Call Anna', panel: 'Deals', on: 'Hiring' }], offRestoredCount: 31 }))).toContain(
        '"Call Anna" stayed on "Hiring", which follows other stages, and came off "Deals". 30 more Items stayed on a Panel that follows other stages and came off the restored Panel.',
      );
    });

    it('says a Panel restored to a Dashboard nobody has arranged is among its Panels, claiming neither the foot nor a lost record', () => {
      const { place: _none, ...unplaced } = restoral();

      expect(tellRestoral('Panel', 'p-1', unplaced)).toBe('Restored the Panel "Deals" (id p-1) to the Dashboard "Sales", among its Panels in the order they were made, as nobody has arranged that Dashboard.');
    });

    it('says a Dashboard is back in its place among its tabs', () => {
      expect(tellRestoral('Dashboard', 'd-1', restoral({ name: 'Sales', where: 'Home' }))).toBe('Restored the Dashboard "Sales" (id d-1) to the Workspace "Home", in its place among its tabs, with its Panels and their Layout.');
    });

    it('says a restored Dashboard was renamed for a name taken since, without likening it to a move', () => {
      expect(tellRestoral('Dashboard', 'd-1', restoral({ name: 'Sales (2)', renamedFrom: 'Sales', where: 'Home' }))).toContain('"Sales" was taken there since, so it is now called "Sales (2)".');
    });
  });
});

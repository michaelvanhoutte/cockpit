import { describe, expect, it } from 'vitest';
import { describeNames, findPlace, type StructureNames } from '../../../src/domain/structure-read.js';

/**
 * L1: how a connected app names one Workspace or Dashboard to read ("MCP
 * structure tools: a connected app can't see how Cockpit is arranged", issue
 * 2312). That the refusal reaches the app is tests/integration/http/mcp-structure.test.ts.
 */

const ACCOUNT: StructureNames[] = [
  { id: 'ws-home', name: 'Home', colour: '#6f62b5', dashboards: [{ id: 'd-day', name: 'Day to day' }, { id: 'd-work-home', name: 'Work' }] },
  { id: 'ws-work', name: 'Work', colour: '#3a72c8', dashboards: [{ id: 'd-sales', name: 'Sales' }, { id: 'd-day-2', name: 'Day to day' }] },
];

describe('MCP connections', () => {
  describe('a place an app asks to read is matched exactly, and one that matches none or several is refused with the names there are', () => {
    it.each([
      { situation: 'a Workspace by its name in another case', scope: 'HOME', found: { workspaceId: 'ws-home', dashboardId: null } },
      { situation: 'a Dashboard by its name', scope: 'sales', found: { workspaceId: 'ws-work', dashboardId: 'd-sales' } },
      { situation: 'a Dashboard by its id', scope: 'd-sales', found: { workspaceId: 'ws-work', dashboardId: 'd-sales' } },
      { situation: 'a Workspace by its id', scope: 'ws-work', found: { workspaceId: 'ws-work', dashboardId: null } },
      { situation: 'a Dashboard two Workspaces share, as Workspace ▸ Dashboard', scope: 'work ▸ Day to day', found: { workspaceId: 'ws-work', dashboardId: 'd-day-2' } },
    ])('finds $situation', ({ scope, found }) => {
      expect(findPlace(ACCOUNT, scope)).toEqual({ ok: true, ...found });
    });

    it('refuses a name nothing has, listing every Workspace with its Dashboards', () => {
      const answer = findPlace(ACCOUNT, 'Sale');
      expect(answer).toEqual({
        ok: false,
        refusal: 'Nothing is called "Sale". The Workspaces and their Dashboards are "Home": "Day to day", "Work"; "Work": "Sales", "Day to day".',
      });
    });

    it('refuses a Dashboard name two Workspaces share, naming each with its Workspace and id', () => {
      const answer = findPlace(ACCOUNT, 'Day to day');
      expect(answer.ok).toBe(false);
      const refusal = !answer.ok ? answer.refusal : '';
      expect(refusal).toContain('the Dashboard "Home ▸ Day to day" (id d-day)');
      expect(refusal).toContain('the Dashboard "Work ▸ Day to day" (id d-day-2)');
    });

    it('refuses a name a Workspace and a Dashboard both have, rather than guessing which is meant', () => {
      const answer = findPlace(ACCOUNT, 'Work');
      expect(answer.ok).toBe(false);
      const refusal = !answer.ok ? answer.refusal : '';
      expect(refusal).toContain('the Workspace "Work" (id ws-work)');
      expect(refusal).toContain('the Dashboard "Home ▸ Work" (id d-work-home)');
    });

    it('says there is nothing to read where the account has no Workspace', () => {
      expect(findPlace([], 'Home')).toEqual({ ok: false, refusal: 'Nothing is called "Home". There are no Workspaces yet.' });
    });
  });

  describe('a refusal lists at most the first hundred names and says how many it left out', () => {
    it('says a Workspace past the cap has Dashboards, never that it has none', () => {
      const many = Array.from({ length: 101 }, (_, i) => ({ id: `d${i}`, name: `D${i}` }));
      const told = describeNames([
        { id: 'a', name: 'A', colour: '#000', dashboards: many },
        { id: 'b', name: 'B', colour: '#000', dashboards: [{ id: 'x', name: 'X' }, { id: 'y', name: 'Y' }, { id: 'z', name: 'Z' }] },
      ]);

      expect(told).toContain('"A": "D0"');
      expect(told).toContain('"B": 3 Dashboards not listed');
      expect(told).not.toContain('"B": no Dashboards');
    });
  });
});

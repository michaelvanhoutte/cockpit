import { describe, expect, it } from 'vitest';
import type { WorkspaceSnapshot } from '@cockpit/shared';
import type { CommandArgs } from '../../src/api/queries';
import { drawnAhead } from '../../src/drawnAhead';
// Fetched by a Workspace holding Items in Items, and by Panel settings; here, loaded with the cases that draw them.
import '../../src/childrenDrawnAhead';
import '../../src/stagesDrawn';

/**
 * F1: "One flow per Item: children on a board look as if they follow its
 * stages" (issue 1993): a change that would clear an Item's stage is drawn with
 * the stage gone at once, as the store clears it, and a refusal draws the copy
 * as it was (the queue stops drawing the change). The store's own clearing is
 * apps/api/tests/integration/http/one-flow.test.ts.
 */

const AT = '2026-11-22T09:00:00.000Z';
const OFFSITE = '11111111-1111-7111-8111-000000000001';
const PARENT = '11111111-1111-7111-8111-000000000002';
const QUIZ = '11111111-1111-7111-8111-0000000000a1';
const TWIN = '11111111-1111-7111-8111-0000000000a2';
const PLAIN = '11111111-1111-7111-8111-0000000000a3';
const BESLIST = '11111111-1111-7111-8111-0000000000b1';

const envelope = { commandId: 'c1', issuedAt: AT, workspaceId: 'ws-work' };
const panel = (id: string, stageListId: string | null) => ({ id, name: id === QUIZ ? 'Quiz' : 'Other', kind: 'items', stageListId, dashboardId: 'd' });
const item = (id: string, over: Record<string, unknown> = {}) => ({ id, title: id === OFFSITE ? 'Offsite' : 'Parent', completedAt: null, startedAt: null, stageId: null, ...over });

const snapshot = (over: Record<string, unknown> = {}) =>
  ({
    workspace: { id: 'ws-work' },
    items: [item(OFFSITE, { startedAt: AT, stageId: BESLIST }), item(PARENT, { childrenCount: 0, childrenDone: 0 })],
    filings: [{ itemId: OFFSITE, panelId: QUIZ, position: 0 }],
    panels: [panel(QUIZ, 'quiz-list'), panel(TWIN, 'quiz-list'), panel(PLAIN, null)],
    children: [],
    stageLists: [{ id: 'quiz-list', stages: [{ id: BESLIST, name: 'Beslist', deleted: false }], endings: [] }],
    ...over,
  }) as unknown as WorkspaceSnapshot;

const TWO = [{ id: 'd' }, { id: 'elsewhere' }];
const stageOf = (copy: WorkspaceSnapshot) => copy.items.find((one) => one.id === OFFSITE)?.stageId ?? null;
const draw = (copy: WorkspaceSnapshot, change: unknown) => drawnAhead(copy, change as CommandArgs);

describe('Panels', () => {
  describe('a stage the store would clear is drawn gone at once', () => {
    it('when the Item is put inside a parent, which it stays In progress under', () => {
      const drawn = draw(snapshot(), {
        name: 'put_inside',
        payload: { ...envelope, parentId: PARENT, childIds: [OFFSITE], order: [OFFSITE], leaves: [{ itemId: OFFSITE, panelId: QUIZ }] },
      });

      expect(stageOf(drawn)).toBeNull();
      expect(drawn.items.find((one) => one.id === OFFSITE)?.startedAt).toBe(AT);
    });

    it('when the Item is moved to a Panel without stages', () => {
      const drawn = draw(snapshot(), {
        name: 'move_item_to_panel',
        payload: { ...envelope, itemId: OFFSITE, panelId: PLAIN, order: [OFFSITE], fromPanelIds: [QUIZ] },
      });

      expect(stageOf(drawn)).toBeNull();
    });

    it('when the Item is taken off the last Panel of its list', () => {
      expect(stageOf(draw(snapshot(), { name: 'remove_item_from_panel', payload: { ...envelope, itemId: OFFSITE, panelId: QUIZ } }))).toBeNull();
    });

    it('when the Panel it follows the stage on is deleted', () => {
      expect(stageOf(draw(snapshot(), { name: 'delete_panel', payload: { ...envelope, panelId: QUIZ } }))).toBeNull();
    });

    it('when the Dashboard its only Panel of the list is on is deleted', () => {
      const drawn = draw(snapshot({ dashboards: TWO, layouts: [] }), { name: 'delete_dashboard', payload: { ...envelope, dashboardId: 'd' } });

      expect(stageOf(drawn)).toBeNull();
    });

    it('when the Panel it is on is given no stages', () => {
      const drawn = draw(snapshot(), { name: 'set_panel_stages', payload: { ...envelope, panelId: QUIZ, stages: { use: 'none' } } });

      expect(stageOf(drawn)).toBeNull();
    });
  });

  describe('a stage the store keeps is drawn kept', () => {
    it('when the Item is moved to a Panel that follows the same list', () => {
      const drawn = draw(snapshot(), {
        name: 'move_item_to_panel',
        payload: { ...envelope, itemId: OFFSITE, panelId: TWIN, order: [OFFSITE], fromPanelIds: [QUIZ] },
      });

      expect(stageOf(drawn)).toBe(BESLIST);
    });

    it('when the Item is taken off one of two Panels of its list', () => {
      const copy = snapshot({
        filings: [
          { itemId: OFFSITE, panelId: QUIZ, position: 0 },
          { itemId: OFFSITE, panelId: TWIN, position: 0 },
        ],
      });

      expect(stageOf(draw(copy, { name: 'remove_item_from_panel', payload: { ...envelope, itemId: OFFSITE, panelId: QUIZ } }))).toBe(BESLIST);
    });

    it('when another Dashboard is deleted', () => {
      expect(stageOf(draw(snapshot({ dashboards: TWO, layouts: [] }), { name: 'delete_dashboard', payload: { ...envelope, dashboardId: 'elsewhere' } }))).toBe(BESLIST);
    });

    it('when a Panel it is not on is deleted', () => {
      expect(stageOf(draw(snapshot(), { name: 'delete_panel', payload: { ...envelope, panelId: PLAIN } }))).toBe(BESLIST);
    });
  });

  describe('a refused change is drawn as it was', () => {
    it('with the stage still there: the queue stops drawing the change, and the copy it draws over is untouched', () => {
      const copy = snapshot();

      draw(copy, { name: 'remove_item_from_panel', payload: { ...envelope, itemId: OFFSITE, panelId: QUIZ } });

      expect(stageOf(copy)).toBe(BESLIST);
    });
  });
});

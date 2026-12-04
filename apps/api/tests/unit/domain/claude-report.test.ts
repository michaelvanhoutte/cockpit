import { describe, expect, it } from 'vitest';
import { itemStatus, type Item, type StageGroup } from '@cockpit/shared';
import { endingForNotDoing, itemFollowingReport, reportEndsTheRun } from '../../../src/domain/claude-report.js';
import { captureItem } from '../../../src/domain/items.js';

/**
 * L1: what a report from Claude does to the Item it was sent on ("Send to
 * Claude: a finished or dropped task never reaches the Item", issue 2142). That
 * the store writes it in the same transaction as the Run is
 * tests/integration/http/report-by-conversation.test.ts's.
 */

const MADE = '2026-12-03T10:00:00.000Z';
const REPORTED = '2026-12-03T11:00:00.000Z';
const request = { commandId: '018f0000-0000-7000-8000-000000000001', workspaceId: 'ws-work' };

function anItem(overrides: Partial<Item> = {}): Item {
  return {
    ...captureItem({ ...request, issuedAt: MADE, itemId: '018f0000-0000-7000-8000-000000000002', message: 'Draft the reply to the landlord' }, 'tenant-default'),
    ...overrides,
  };
}

const toDo = () => anItem();
const inProgress = () => anItem({ startedAt: MADE });
const finished = () => anItem({ completedAt: MADE });

const reported = (item: Item, stage: 'on_it' | 'ready' | 'needs_you' | 'done' | 'dropped', outcome?: 'later' | 'not_doing', endingId: string | null = null) =>
  itemFollowingReport(item, { ...request, issuedAt: REPORTED, stage, ...(outcome ? { outcome } : {}) }, endingId);

const statusAfter = (item: Item, change: Item | null) => itemStatus(change ?? item);

describe('Agents', () => {
  describe('the Item follows what Claude reports, the way the form would set it', () => {
    it.each([
      { situation: 'On it, on a To do Item', item: toDo(), stage: 'on_it' as const, becomes: 'in_progress' },
      { situation: 'On it, on an Item already In progress', item: inProgress(), stage: 'on_it' as const, becomes: 'in_progress', unchanged: true },
      { situation: 'On it, on an Item already Done', item: finished(), stage: 'on_it' as const, becomes: 'done', unchanged: true },
      { situation: 'Needs you, on an In progress Item', item: inProgress(), stage: 'needs_you' as const, becomes: 'in_progress', unchanged: true },
      { situation: 'Ready, on an In progress Item', item: inProgress(), stage: 'ready' as const, becomes: 'in_progress', unchanged: true },
      { situation: 'Done, on an In progress Item', item: inProgress(), stage: 'done' as const, becomes: 'done' },
      { situation: 'Done, on a To do Item', item: toDo(), stage: 'done' as const, becomes: 'done' },
      { situation: 'Done, on an Item already Done', item: finished(), stage: 'done' as const, becomes: 'done', unchanged: true },
      { situation: 'Dropped with no outcome, on an In progress Item', item: inProgress(), stage: 'dropped' as const, becomes: 'to_do' },
      { situation: 'Dropped as later, on an In progress Item', item: inProgress(), stage: 'dropped' as const, outcome: 'later' as const, becomes: 'to_do' },
      { situation: 'Dropped with no outcome, on an Item set Done by hand since', item: finished(), stage: 'dropped' as const, becomes: 'done', unchanged: true },
      { situation: 'Dropped as not doing, on an In progress Item', item: inProgress(), stage: 'dropped' as const, outcome: 'not_doing' as const, becomes: 'done' },
    ])('$situation', ({ item, stage, outcome, becomes, unchanged }) => {
      const change = reported(item, stage, outcome);

      expect(statusAfter(item, change)).toBe(becomes);
      expect(change === null).toBe(unchanged ?? false);
    });

    it('leaves a dismissed Item alone whatever Claude says', () => {
      const dismissed = anItem({ deletedAt: MADE });

      expect(['on_it', 'done', 'dropped'].map((stage) => reported(dismissed, stage as 'done'))).toEqual([null, null, null]);
    });

    it('closes a task that is not to be done with the ending chosen, keeping the Item Done', () => {
      const change = reported(inProgress(), 'dropped', 'not_doing', '018f0000-0000-7000-8000-0000000000e1');

      expect(change).toMatchObject({ completedAt: REPORTED, endingId: '018f0000-0000-7000-8000-0000000000e1' });
    });

    it('holds no stage on an Item it closes, as one closed by hand does not', () => {
      const atAStep = anItem({ startedAt: MADE, stageId: '018f0000-0000-7000-8000-0000000000f1' });

      expect(reported(atAStep, 'done')).toMatchObject({ completedAt: REPORTED, stageId: null });
      expect(reported(atAStep, 'dropped', 'not_doing')).toMatchObject({ completedAt: REPORTED, stageId: null });
    });

    it('still moves an Item a device with a fast clock changed after the report’s own time', () => {
      const edited = anItem({ startedAt: MADE, updatedAt: '2026-12-03T11:00:05.000Z' });

      expect(reported(edited, 'done')).toMatchObject({ completedAt: edited.updatedAt });
      expect(reported(edited, 'dropped')).toMatchObject({ startedAt: null, completedAt: null });
    });

    it('puts a dropped task back to To do with no stage left over', () => {
      const change = reported(anItem({ startedAt: MADE, stageId: '018f0000-0000-7000-8000-0000000000f1' }), 'dropped');

      expect(change).toMatchObject({ startedAt: null, stageId: null, completedAt: null });
    });
  });

  describe('only Done and Dropped end the Run', () => {
    it.each([
      { stage: 'on_it' as const, ends: false },
      { stage: 'needs_you' as const, ends: false },
      { stage: 'ready' as const, ends: false },
      { stage: 'done' as const, ends: true },
      { stage: 'dropped' as const, ends: true },
    ])('$stage ends the Run: $ends', ({ stage, ends }) => {
      expect(reportEndsTheRun(stage)).toBe(ends);
    });
  });

  describe('a task that is not to be done closes as one of the kinds of Done the Item’s Panels offer', () => {
    const rejected = { id: 'e-rejected', name: 'Rejected' };
    const cancelled = { id: 'e-cancelled', name: 'Cancelled' };
    const one: StageGroup[] = [{ panel: null, stages: [cancelled, rejected] }];
    const two: StageGroup[] = [
      { panel: 'Hiring', stages: [rejected] },
      { panel: 'Home', stages: [cancelled] },
    ];

    it.each([
      { situation: 'Panels with no kinds of Done, no ending named', offered: [], named: undefined, closes: { ok: true, endingId: null } },
      { situation: 'Panels with no kinds of Done, an ending named anyway', offered: [], named: 'Cancelled', closes: { ok: true, endingId: null } },
      { situation: 'an ending named among the Panel’s', offered: one, named: 'Cancelled', closes: { ok: true, endingId: 'e-cancelled' } },
      { situation: 'an ending named in other letters and with spaces', offered: one, named: '  rejected ', closes: { ok: true, endingId: 'e-rejected' } },
      { situation: 'an ending of the Item’s other Panel', offered: two, named: 'Cancelled', closes: { ok: true, endingId: 'e-cancelled' } },
    ])('closes $situation', ({ offered, named, closes }) => {
      expect(endingForNotDoing(offered, named)).toEqual(closes);
    });

    it.each([
      { situation: 'kinds offered and none named', named: undefined },
      { situation: 'an ending the Panels do not offer', named: 'Abandoned' },
    ])('is refused for $situation, naming the kinds so Claude can send again with one', ({ named }) => {
      expect(endingForNotDoing(one, named)).toEqual({
        ok: false,
        refusal: expect.stringContaining('"Cancelled", "Rejected"'),
      });
    });
  });
});

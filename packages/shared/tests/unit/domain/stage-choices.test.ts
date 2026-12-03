import { describe, expect, it } from 'vitest';
import {
  closeAs,
  closedPillText,
  endingChoicesOf,
  endingIsOffered,
  endingChosen,
  endingFilterChoices,
  pressEnding,
  endingNamed,
  sharedStageChoices,
  stageChoicesOf,
  stageNamed,
  statusLabel,
  itemStatusLabel,
  statusGroupName,
  type Filing,
  type Panel,
  type StageGroup,
} from '../../../src/index.js';
import type { StageList } from '../../../src/stages.js';

/**
 * "Board view: an Item's step in a process can't be recorded" (issue 1895): an
 * Item's stage choices come from the Panels it is filed on, never from where it
 * is looked at, so they are a pure function of the Workspace's read.
 */

type PanelIn = Pick<Panel, 'id' | 'name' | 'kind' | 'stageListId'>;
const panel = (id: string, name: string, stageListId: string | null, kind: Panel['kind'] = 'items'): PanelIn => ({ id, name, kind, stageListId });
const filed = (itemId: string, ...panelIds: string[]): Pick<Filing, 'itemId' | 'panelId'>[] => panelIds.map((panelId) => ({ itemId, panelId }));
const list = (id: string, ...names: (string | { name: string; deleted: true })[]): StageList => ({
  id,
  stages: names.map((name) => (typeof name === 'string' ? { id: `${id}-${name}`, name, deleted: false } : { id: `${id}-${name.name}`, name: name.name, deleted: true })),
});
const offered = (groups: StageGroup[]) => groups.map((group) => ({ under: group.panel, stages: group.stages.map((stage) => stage.name) }));

const JOBS = list('jobs', 'Applied', 'Screening', 'Interview', 'Offer');
const PROJECTS = list('projects', 'Drafting', 'Review');

describe('Panels', () => {
  describe('an Item’s stage choices are the stages of the Panels it is filed on', () => {
    it.each([
      {
        situation: 'filed on one Panel with stages',
        panels: [panel('p1', 'Job search', 'jobs')],
        filings: filed('item', 'p1'),
        offers: [{ under: null, stages: ['Applied', 'Screening', 'Interview', 'Offer'] }],
      },
      {
        situation: 'filed on two linked Panels',
        panels: [panel('p1', 'Job search', 'jobs'), panel('p2', 'Recruiters', 'jobs')],
        filings: filed('item', 'p1', 'p2'),
        offers: [{ under: null, stages: ['Applied', 'Screening', 'Interview', 'Offer'] }],
      },
      {
        situation: 'filed on a Panel with stages and one without',
        panels: [panel('p1', 'Today', null), panel('p2', 'Job search', 'jobs')],
        filings: filed('item', 'p1', 'p2'),
        offers: [{ under: null, stages: ['Applied', 'Screening', 'Interview', 'Offer'] }],
      },
      {
        situation: 'filed on two Panels with different lists',
        panels: [panel('p1', 'Job search', 'jobs'), panel('p2', 'Writing', 'projects')],
        filings: filed('item', 'p1', 'p2'),
        offers: [
          { under: 'Job search', stages: ['Applied', 'Screening', 'Interview', 'Offer'] },
          { under: 'Writing', stages: ['Drafting', 'Review'] },
        ],
      },
      {
        situation: 'filed on no Panel with stages',
        panels: [panel('p1', 'Today', null), panel('p2', 'Job search', 'jobs')],
        filings: filed('item', 'p1'),
        offers: [],
      },
      {
        situation: 'opened from a Filter panel with stages of its own',
        panels: [panel('f1', 'Due soon', 'projects', 'filter'), panel('p1', 'Job search', 'jobs')],
        filings: [...filed('item', 'p1'), ...filed('item', 'f1')],
        offers: [{ under: null, stages: ['Applied', 'Screening', 'Interview', 'Offer'] }],
      },
      {
        situation: 'a deleted stage in a list',
        panels: [panel('p1', 'Job search', 'withdrawn')],
        filings: filed('item', 'p1'),
        lists: [list('withdrawn', 'Applied', { name: 'Screening', deleted: true }, 'Offer')],
        offers: [{ under: null, stages: ['Applied', 'Offer'] }],
      },
      {
        situation: 'filed on a Panel whose stages are all deleted',
        panels: [panel('p1', 'Job search', 'withdrawn')],
        filings: filed('item', 'p1'),
        lists: [list('withdrawn', { name: 'Applied', deleted: true })],
        offers: [],
      },
    ])('$situation', ({ panels, filings, lists, offers }) => {
      expect(offered(stageChoicesOf('item', filings, panels, lists ?? [JOBS, PROJECTS]))).toEqual(offers);
    });
  });

  describe('several Items share stage choices only where each has the same ones', () => {
    const one: StageGroup[] = [{ panel: null, stages: [{ id: 'a', name: 'Applied' }] }];
    const other: StageGroup[] = [{ panel: null, stages: [{ id: 'd', name: 'Drafting' }] }];

    it.each([
      { situation: 'the same choices', each: [one, one], shared: one },
      { situation: 'different choices', each: [one, other], shared: [] },
      { situation: 'one with stages and one with none', each: [one, []], shared: [] },
    ])('$situation', ({ each, shared }) => {
      expect(sharedStageChoices(each)).toEqual(shared);
    });
  });

  describe('a stage is named from whichever list holds it, a deleted one included', () => {
    it.each([
      { situation: 'a live stage', id: 'jobs-Interview', named: 'Interview' },
      { situation: 'a deleted stage', id: 'gone-Old', named: 'Old', lists: [list('gone', { name: 'Old', deleted: true })] },
      { situation: 'no stage', id: null, named: null },
      { situation: 'an id no list holds', id: 'nowhere', named: null },
    ])('$situation', ({ id, named, lists }) => {
      expect(stageNamed(id, lists ?? [JOBS])).toBe(named);
    });
  });
});

/**
 * "Endings: closing an Item records nothing about how it ended" (issue 1956):
 * whether closing asks, what it lists and which endings a close is accepted with
 * are a pure function of the Workspace's read, shared by every place an Item is
 * closed and by the Worker's refusal.
 */
const withEndings = (id: string, ...names: (string | { name: string; deleted: true })[]): StageList => ({
  id,
  stages: [],
  endings: names.map((name) => (typeof name === 'string' ? { id: `${id}-${name}`, name, deleted: false } : { id: `${id}-${name.name}`, name: name.name, deleted: true })),
});
const INTERVIEWS = withEndings('interviews', 'Rejected', 'Withdrew', { name: 'Old', deleted: true });
const OTHER = withEndings('other', 'Shipped');

describe('Triage', () => {
  describe('closing asks for an ending exactly when the Item’s Panels offer some, and lists them', () => {
    it.each([
      {
        situation: 'filed on a Panel with endings, which are listed live and in order',
        panels: [panel('p1', 'Interviews', 'interviews')],
        filings: filed('item', 'p1'),
        asks: [{ under: null, stages: ['Rejected', 'Withdrew'] }],
      },
      {
        situation: 'filed on two Panels with different endings, each under its Panel’s name',
        panels: [panel('p1', 'Interviews', 'interviews'), panel('p2', 'Projects', 'other')],
        filings: filed('item', 'p1', 'p2'),
        asks: [
          { under: 'Interviews', stages: ['Rejected', 'Withdrew'] },
          { under: 'Projects', stages: ['Shipped'] },
        ],
      },
      {
        situation: 'filed on two linked Panels, once',
        panels: [panel('p1', 'Interviews', 'interviews'), panel('p2', 'Recruiters', 'interviews')],
        filings: filed('item', 'p1', 'p2'),
        asks: [{ under: null, stages: ['Rejected', 'Withdrew'] }],
      },
      {
        situation: 'filed on Panels without endings',
        panels: [panel('p1', 'Today', null), panel('p2', 'Jobs', 'jobs')],
        filings: filed('item', 'p1', 'p2'),
        asks: [],
      },
      {
        situation: 'on a Panel with endings that it is not filed on',
        panels: [panel('p1', 'Interviews', 'interviews')],
        filings: filed('other-item', 'p1'),
        asks: [],
      },
    ])('$situation', ({ panels, filings, asks }) => {
      expect(offered(endingChoicesOf('item', filings, panels, [INTERVIEWS, OTHER, JOBS]))).toEqual(asks);
    });

    it('an Item inside another is offered no ending, on a Panel with endings too', () => {
      const panels = [panel('p1', 'Interviews', 'interviews')];
      expect(endingChoicesOf('item', filed('item', 'p1'), panels, [INTERVIEWS], new Set(['item']))).toEqual([]);
    });

    it.each([
      { situation: 'no endings on offer closes plain, asking nothing', choices: [], closes: { how: 'plain' } },
      {
        situation: 'one ending on offer closes with it, asking nothing',
        choices: [{ panel: null, stages: [{ id: 'e1', name: 'Cancelled' }] }],
        closes: { how: 'with', endingId: 'e1' },
      },
      {
        situation: 'several endings on offer ask, listing them',
        choices: [{ panel: null, stages: [{ id: 'e1', name: 'Cancelled' }, { id: 'e2', name: 'Hired' }] }],
        closes: { how: 'ask', groups: [{ panel: null, stages: [{ id: 'e1', name: 'Cancelled' }, { id: 'e2', name: 'Hired' }] }] },
      },
      {
        situation: 'one ending in each of two lists asks, since there is a choice',
        choices: [
          { panel: 'Interviews', stages: [{ id: 'e1', name: 'Cancelled' }] },
          { panel: 'Projects', stages: [{ id: 'e2', name: 'Shipped' }] },
        ],
        closes: {
          how: 'ask',
          groups: [
            { panel: 'Interviews', stages: [{ id: 'e1', name: 'Cancelled' }] },
            { panel: 'Projects', stages: [{ id: 'e2', name: 'Shipped' }] },
          ],
        },
      },
    ])('$situation', ({ choices, closes }) => {
      expect(closeAs(choices)).toEqual(closes);
    });

    it('the selection bar asks only where every picked Item has the same endings', () => {
      const panels = [panel('p1', 'Interviews', 'interviews'), panel('p2', 'Projects', 'other')];
      const filings = [...filed('a', 'p1'), ...filed('b', 'p1'), ...filed('c', 'p2')];
      const each = (...ids: string[]) => ids.map((id) => endingChoicesOf(id, filings, panels, [INTERVIEWS, OTHER]));

      expect(offered(sharedStageChoices(each('a', 'b')))).toEqual([{ under: null, stages: ['Rejected', 'Withdrew'] }]);
      expect(sharedStageChoices(each('a', 'c'))).toEqual([]);
    });
  });

  describe('an ending is accepted only when a Panel the Item is filed on offers it', () => {
    const choices = endingChoicesOf('item', filed('item', 'p1'), [panel('p1', 'Interviews', 'interviews')], [INTERVIEWS, OTHER]);

    it.each([
      { situation: 'an ending from the Panel’s list', id: 'interviews-Rejected', accepted: true },
      { situation: 'an ending from another Panel’s list', id: 'other-Shipped', accepted: false },
      { situation: 'a deleted ending', id: 'interviews-Old', accepted: false },
      { situation: 'an id no list holds', id: 'nowhere', accepted: false },
    ])('$situation', ({ id, accepted }) => {
      expect(endingIsOffered(id, choices)).toBe(accepted);
    });

    it('an Item filed on no Panel with endings is offered none', () => {
      expect(endingIsOffered('interviews-Rejected', endingChoicesOf('item', filed('item', 'p1'), [panel('p1', 'Today', null)], [INTERVIEWS]))).toBe(false);
    });
  });

  describe('the pill names the ending and the day it closed, and no stage', () => {
    it.each([
      { situation: 'an ending', closed: { ending: 'Rejected', day: '21 Nov' }, says: 'Rejected · 21 Nov' },
      { situation: 'no ending', closed: { ending: null, day: '21 Nov' }, says: 'Done' },
    ])('$situation', ({ closed, says }) => {
      expect(closedPillText(closed)).toBe(says);
    });

    it.each([
      { situation: 'a live ending', id: 'interviews-Rejected', named: 'Rejected' },
      { situation: 'a deleted ending', id: 'interviews-Old', named: 'Old (deleted)' },
      { situation: 'none', id: null, named: null },
      { situation: 'an id no list holds', id: 'nowhere', named: null },
    ])('a closed Item’s $situation reads $named', ({ id, named }) => {
      expect(endingNamed(id, [INTERVIEWS])).toBe(named);
    });
  });
});

// "Endings: All items and connected apps can't see how an Item ended" (issue 1957).
describe('Triage', () => {
  // "Item status: a closed Item's ending shows nowhere but a hidden All items column" (issue 2135).
  describe('an Item’s status is named by its most specific step', () => {
    const lists = [
      {
        id: 'list',
        stages: [
          { id: 'interview', name: 'Interview', deleted: false },
          { id: 'screening', name: 'Screening', deleted: true },
        ],
        endings: [
          { id: 'cancelled', name: 'Cancelled', deleted: false },
          { id: 'rejected', name: 'Rejected', deleted: true },
        ],
      },
    ];
    const OPEN = { startedAt: null, completedAt: null, stageId: null, endingId: null };
    const STARTED = '2026-09-08T09:00:00.000Z';
    const DONE = '2026-09-09T09:00:00.000Z';

    it.each([
      { situation: 'not started, not finished', item: OPEN, reads: 'To do' },
      { situation: 'started, no stage', item: { ...OPEN, startedAt: STARTED }, reads: 'In progress' },
      { situation: 'started at a stage', item: { ...OPEN, startedAt: STARTED, stageId: 'interview' }, reads: 'Interview' },
      { situation: 'at a stage since deleted', item: { ...OPEN, startedAt: STARTED, stageId: 'screening' }, reads: 'Screening (deleted)' },
      { situation: 'at a stage no list holds', item: { ...OPEN, startedAt: STARTED, stageId: 'gone' }, reads: 'In progress' },
      { situation: 'finished, no ending', item: { ...OPEN, startedAt: STARTED, completedAt: DONE }, reads: 'Done' },
      { situation: 'finished with an ending', item: { ...OPEN, completedAt: DONE, endingId: 'cancelled' }, reads: 'Cancelled' },
      { situation: 'finished with an ending since deleted', item: { ...OPEN, completedAt: DONE, endingId: 'rejected' }, reads: 'Rejected (deleted)' },
      {
        situation: 'finished, a stage stored from before this change, no ending',
        item: { ...OPEN, startedAt: STARTED, completedAt: DONE, stageId: 'interview' },
        reads: 'Done',
      },
      { situation: 'finished with an ending no list holds', item: { ...OPEN, completedAt: DONE, endingId: 'unknown' }, reads: 'Done' },
    ])('$situation reads $reads', ({ item, reads }) => {
      expect(itemStatusLabel(item, lists)).toBe(reads);
    });

    it('reads plain To do, In progress or Done where it is given no lists', () => {
      expect(statusLabel({ status: 'in_progress', stage: 'interview' }, undefined)).toBe('In progress');
      expect(statusLabel({ status: 'done', ending: 'cancelled' }, undefined)).toBe('Done');
      expect(statusLabel({ status: 'to_do' }, undefined)).toBe('To do');
    });
  });

  describe('its group is To do, In progress or Done whatever the step', () => {
    it.each([
      { step: 'a stage', status: 'in_progress' as const, group: 'In progress' },
      { step: 'an ending', status: 'done' as const, group: 'Done' },
      { step: 'no step', status: 'to_do' as const, group: 'To do' },
    ])('$step is in $group', ({ status, group }) => {
      expect(statusGroupName(status)).toBe(group);
    });
  });
});

describe('Dashboards', () => {
  describe('All items’ Ending filter offers the Workspace’s endings and Done, no ending', () => {
    it('lists each live ending in list order, one choice for the endings of one name, then Done, no ending', () => {
      const shared = withEndings('shared', 'Rejected');
      expect(endingFilterChoices([INTERVIEWS, OTHER, shared], [])).toEqual([
        { value: 'interviews-Rejected', label: 'Rejected', ids: ['interviews-Rejected', 'shared-Rejected'] },
        { value: 'interviews-Withdrew', label: 'Withdrew', ids: ['interviews-Withdrew'] },
        { value: 'other-Shipped', label: 'Shipped', ids: ['other-Shipped'] },
        { value: 'none', label: 'Done, no ending', ids: ['none'] },
      ]);
    });

    it('presses and unpresses every ending of one name together', () => {
      const [rejected] = endingFilterChoices([INTERVIEWS, withEndings('shared', 'Rejected')], []);
      const on = pressEnding(['interviews-Withdrew'], rejected!);
      expect(on).toEqual(['interviews-Withdrew', 'interviews-Rejected', 'shared-Rejected']);
      expect(endingChosen(on, rejected!)).toBe(true);
      expect(pressEnding(on, rejected!)).toEqual(['interviews-Withdrew']);
    });

    it('reads a choice as pressed, and clears all of it, while only some of its endings are chosen', () => {
      const [rejected] = endingFilterChoices([INTERVIEWS, withEndings('shared', 'Rejected')], []);
      expect(endingChosen(['interviews-Rejected'], rejected!)).toBe(true);
      expect(pressEnding(['interviews-Rejected'], rejected!)).toEqual([]);
    });

    it('still offers Done, no ending once chosen where no list has an ending left', () => {
      expect(endingFilterChoices([JOBS], [], ['none'])).toEqual([{ value: 'none', label: 'Done, no ending', ids: ['none'] }]);
    });

    it('keeps a deleted ending that is already chosen on offer, so the choice can be undone', () => {
      expect(endingFilterChoices([INTERVIEWS], [], ['interviews-Old']).map((choice) => choice.label)).toEqual([
        'Rejected',
        'Withdrew',
        'Old (deleted)',
        'Done, no ending',
      ]);
    });

    it('lists a deleted ending, marked, only while a held Item was closed with it', () => {
      expect(endingFilterChoices([INTERVIEWS], [{ endingId: 'interviews-Old' }]).map((choice) => choice.label)).toEqual([
        'Rejected',
        'Withdrew',
        'Old (deleted)',
        'Done, no ending',
      ]);
      expect(endingFilterChoices([INTERVIEWS], []).map((choice) => choice.label)).toEqual(['Rejected', 'Withdrew', 'Done, no ending']);
    });

    it('offers nothing where no list has an ending', () => {
      expect(endingFilterChoices([JOBS], [])).toEqual([]);
      expect(endingFilterChoices(undefined, [])).toEqual([]);
    });
  });
});

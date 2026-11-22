import { describe, expect, it } from 'vitest';
import { sharedStageChoices, stageChoicesOf, stageNamed, type Filing, type Panel, type StageGroup } from '../../../src/index.js';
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

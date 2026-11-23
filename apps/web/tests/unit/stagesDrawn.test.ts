import { describe, expect, it } from 'vitest';
import type { WorkspaceSnapshot } from '@cockpit/shared';
import type { PanelStages } from '@cockpit/shared/stages';
import { drawnAhead } from '../../src/drawnAhead';
import '../../src/stagesDrawn';
import { aPanel, aWorkspace } from './support/savedReads';

/**
 * F1: a Panel's stages drawn the moment Panel settings is saved ("Board view: a
 * Panel has no stages of its own", issue 1894), through the drawing Panel
 * settings' chunk registers. What the store keeps is
 * apps/api/tests/integration/http/panel-stages.test.ts.
 */

const JOBS = aPanel({ id: 'jobs', name: 'Job search', stageListId: 'list-jobs' });
const RECRUITERS = aPanel({ id: 'recruiters', name: 'Recruiters' });
const held = (): WorkspaceSnapshot =>
  aWorkspace([], {
    panels: [JOBS, RECRUITERS],
    stageLists: [
      {
        id: 'list-jobs',
        stages: [
          { id: 'st-applied', name: 'Applied', deleted: false },
          { id: 'st-offer', name: 'Offer', deleted: false },
        ],
      },
    ],
  });

const set = (panelId: string, stages: PanelStages, workspaceId = 'ws-work') =>
  drawnAhead(held(), {
    name: 'set_panel_stages',
    payload: { commandId: 'c-1', issuedAt: '2026-11-21T10:00:00.000Z', workspaceId, panelId, stages },
  });

const listOf = (snapshot: WorkspaceSnapshot, panelId: string) => {
  const listId = snapshot.panels.find((panel) => panel.id === panelId)?.stageListId ?? null;
  return snapshot.stageLists?.find((list) => list.id === listId) ?? null;
};

describe('Panels', () => {
  describe('a Panel’s stages show the moment its settings are saved', () => {
    it('draws the endings sent, keeping one left out marked deleted, and leaves the endings alone when none are sent', () => {
      const withEndings = (): WorkspaceSnapshot => {
        const snapshot = held();
        snapshot.stageLists = [{ ...snapshot.stageLists![0]!, endings: [{ id: 'en-rejected', name: 'Rejected', deleted: false }] }];
        return snapshot;
      };
      const send = (stages: PanelStages) =>
        drawnAhead(withEndings(), {
          name: 'set_panel_stages',
          payload: { commandId: 'c-1', issuedAt: '2026-11-21T10:00:00.000Z', workspaceId: 'ws-work', panelId: 'jobs', stages },
        });
      const steps = [{ id: 'st-applied', name: 'Applied' }];

      const added = send({ use: 'own', listId: 'list-jobs', stages: steps, endings: [{ id: 'en-withdrew', name: ' Withdrew ' }] });
      const untouched = send({ use: 'own', listId: 'list-jobs', stages: steps });

      expect(listOf(added, 'jobs')?.endings).toEqual([
        { id: 'en-withdrew', name: 'Withdrew', deleted: false },
        { id: 'en-rejected', name: 'Rejected', deleted: true },
      ]);
      expect(listOf(untouched, 'jobs')?.endings).toEqual([{ id: 'en-rejected', name: 'Rejected', deleted: false }]);
    });

    it('shows a list of its own on the Panel, in the order saved', () => {
      const drawn = set('recruiters', { use: 'own', listId: 'list-new', stages: [{ id: 'st-a', name: 'Pitched' }, { id: 'st-b', name: 'Won' }] });

      expect(listOf(drawn, 'recruiters')?.stages.map((stage) => stage.name)).toEqual(['Pitched', 'Won']);
      expect(listOf(drawn, 'jobs')?.id).toBe('list-jobs');
    });

    it('shows an edit of a list on every Panel using it, a stage left out kept and marked deleted', () => {
      const linked = { ...held(), panels: [JOBS, { ...RECRUITERS, stageListId: 'list-jobs' }] };

      const drawn = drawnAhead(linked, {
        name: 'set_panel_stages',
        payload: {
          commandId: 'c-1',
          issuedAt: '2026-11-21T10:00:00.000Z',
          workspaceId: 'ws-work',
          panelId: 'recruiters',
          stages: { use: 'own', listId: 'list-jobs', stages: [{ id: 'st-offer', name: 'Offer made' }] },
        },
      });

      expect(listOf(drawn, 'jobs')?.stages).toEqual([
        { id: 'st-offer', name: 'Offer made', deleted: false },
        { id: 'st-applied', name: 'Applied', deleted: true },
      ]);
    });

    it('shows Same as as the other Panel’s list, and None as no list', () => {
      expect(listOf(set('recruiters', { use: 'same', panelId: 'jobs' }), 'recruiters')?.id).toBe('list-jobs');
      expect(listOf(set('jobs', { use: 'none' }), 'jobs')).toBeNull();
    });

    it('leaves a Workspace the change is not about as it was', () => {
      const before = held();

      expect(set('jobs', { use: 'none' }, 'ws-other')).toEqual(before);
    });
  });
});

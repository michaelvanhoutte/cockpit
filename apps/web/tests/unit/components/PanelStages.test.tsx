import { describe, expect, it, vi } from 'vitest';
import { createEvent, fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { Panel } from '@cockpit/shared';
import type { PanelStages, StageList } from '@cockpit/shared/stages';
import PanelSettingsQuestion from '../../../src/components/PanelSettingsQuestion';

/**
 * F1: *Stages* in Panel settings ("Board view: a Panel has no stages of its
 * own", issue 1894) - which of None, its own list or Same as it opens on, what
 * editing the list does to the form, and what Save hands the board. That the
 * board sends it as a change of its own is PanelBoard.test.tsx; what the store
 * keeps of it is apps/api/tests/integration/http/panel-stages.test.ts.
 */

function aPanel(id: string, name: string, over: Partial<Panel> = {}): Panel {
  return {
    id,
    tenantId: 'tenant',
    dashboardId: 'today',
    name,
    kind: 'items',
    neverPropose: false,
    filter: null,
    sort: null,
    columns: null,
    ...over,
  };
}

const JOBS_LIST: StageList = {
  id: 'list-jobs',
  stages: [
    { id: 'st-applied', name: 'Applied', deleted: false },
    { id: 'st-screening', name: 'Screening', deleted: false },
    { id: 'st-gone', name: 'Phone call', deleted: true },
    { id: 'st-interview', name: 'Interview', deleted: false },
  ],
};
const LEADS_LIST: StageList = { id: 'list-leads', stages: [{ id: 'st-met', name: 'Met', deleted: false }] };

const jobs = aPanel('jobs', 'Job search', { stageListId: 'list-jobs' });
const recruiters = aPanel('recruiters', 'Recruiters', { stageListId: 'list-jobs' });
const leads = aPanel('leads', 'Leads', { stageListId: 'list-leads' });
const plain = aPanel('plain', 'Reading');

function ask(panel: Panel, panels: Panel[], lists: StageList[] = [JOBS_LIST, LEADS_LIST]) {
  const onSave = vi.fn<(changes: { stages?: PanelStages }) => void>();
  render(
    <PanelSettingsQuestion panel={panel} open onSave={onSave} onCancel={vi.fn()} panelsInWorkspace={panels} stageLists={lists} />,
  );
  // The form opens on its first tab, so Stages is switched to.
  fireEvent.click(screen.getByRole('tab', { name: 'Stages' }));
  const stagesSection = () => screen.getByRole('region', { name: 'Stages' });
  const stageNames = () =>
    within(within(stagesSection()).getByRole('list', { name: 'Steps in order' }))
      .getAllByRole('textbox')
      .map((box) => (box as HTMLInputElement).value);
  const save = async () => {
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    return onSave.mock.calls.at(-1)?.[0];
  };
  return { onSave, stagesSection, stageNames, save, user: userEvent.setup() };
}

describe('Panels', () => {
  describe('Stages in Panel settings: none, a list of its own, or the same as another Panel', () => {
    it.each([
      { situation: 'a Panel of items', panel: plain, shows: true },
      { situation: 'a Filter panel', panel: aPanel('due', 'Due soon', { kind: 'filter' }), shows: true },
    ])('the section shows on $situation: $shows', ({ panel, shows }) => {
      ask(panel, [panel]);

      expect(screen.queryByRole('region', { name: 'Stages' }) !== null).toBe(shows);
    });

    it('a Panel with no stages opens on None, and saving it sends no stages', async () => {
      const { save } = ask(plain, [plain, jobs]);

      expect(screen.getByRole('radio', { name: 'None — one In progress column' })).toBeChecked();
      await userEvent.type(screen.getByRole('textbox', { name: 'Name' }), ' list');
      expect(await save()).not.toHaveProperty('stages');
    });

    it('gives a Panel its own stages: added, named, and sent in order between To do and Done', async () => {
      const { save, stagesSection, stageNames, user } = ask(plain, [plain]);

      await user.click(screen.getByRole('radio', { name: 'Its own stages' }));
      await user.click(screen.getByRole('button', { name: '+ Add step' }));
      await user.keyboard('Applied');
      await user.click(screen.getByRole('button', { name: '+ Add step' }));
      await user.keyboard('Offer');

      expect(stageNames()).toEqual(['Applied', 'Offer']);
      expect(within(stagesSection()).getByText('In progress, between To do and Done')).toBeVisible();
      const sent = (await save())?.stages;
      expect(sent).toEqual({ use: 'own', listId: expect.any(String), stages: [{ id: expect.any(String), name: 'Applied' }, { id: expect.any(String), name: 'Offer' }] });
    });

    it('shows Steps and Endings side by side, each with its own add button, and sends endings added with Save', async () => {
      const { save, stagesSection, user } = ask(plain, [plain]);
      await user.click(screen.getByRole('radio', { name: 'Its own stages' }));
      await user.click(within(stagesSection()).getByRole('button', { name: '+ Add step' }));
      await user.keyboard('Applied');

      const endings = within(screen.getByRole('group', { name: 'Endings' }));
      expect(endings.getByText('Kinds of Done')).toBeVisible();
      await user.click(endings.getByRole('button', { name: '+ Add ending' }));
      await user.keyboard('Rejected');
      await user.click(endings.getByRole('button', { name: '+ Add ending' }));
      await user.keyboard('Withdrew');

      expect(endings.getAllByRole('textbox').map((box) => (box as HTMLInputElement).value)).toEqual(['Rejected', 'Withdrew']);
      expect((await save())?.stages).toEqual({
        use: 'own',
        listId: expect.any(String),
        stages: [{ id: expect.any(String), name: 'Applied' }],
        endings: [
          { id: expect.any(String), name: 'Rejected' },
          { id: expect.any(String), name: 'Withdrew' },
        ],
      });
    });

    it('opens on the endings a list has, leaves its deleted ones out, and sends no endings when only a step changed', async () => {
      const own = aPanel('jobs', 'Job search', { stageListId: 'list-jobs' });
      const withEndings: StageList = {
        ...JOBS_LIST,
        endings: [
          { id: 'en-rejected', name: 'Rejected', deleted: false },
          { id: 'en-old', name: 'Ghosted', deleted: true },
        ],
      };
      const { save, user } = ask(own, [own], [withEndings, LEADS_LIST]);
      const endings = within(screen.getByRole('group', { name: 'Endings' }));
      expect(endings.getAllByRole('textbox').map((box) => (box as HTMLInputElement).value)).toEqual(['Rejected']);

      await user.type(screen.getByRole('textbox', { name: 'Stage 1' }), '!');

      const sent = (await save())?.stages as { endings?: unknown };
      expect(sent).toEqual(expect.objectContaining({ use: 'own', listId: 'list-jobs' }));
      expect(sent).not.toHaveProperty('endings');
    });

    it('renames and deletes an ending in place, sending the ending list whole under its own ids', async () => {
      const own = aPanel('jobs', 'Job search', { stageListId: 'list-jobs' });
      const withEndings: StageList = {
        ...JOBS_LIST,
        endings: [
          { id: 'en-rejected', name: 'Rejected', deleted: false },
          { id: 'en-withdrew', name: 'Withdrew', deleted: false },
        ],
      };
      const { save, user } = ask(own, [own], [withEndings]);

      const first = screen.getByRole('textbox', { name: 'Ending 1' });
      await user.clear(first);
      await user.type(first, 'Turned down');
      await user.click(screen.getByRole('button', { name: 'Delete Withdrew' }));

      expect(((await save())?.stages as { endings: unknown }).endings).toEqual([{ id: 'en-rejected', name: 'Turned down' }]);
    });

    it('stops Save on two endings of one name or an ending with no name', async () => {
      const { user } = ask(plain, [plain]);
      await user.click(screen.getByRole('radio', { name: 'Its own stages' }));
      await user.click(screen.getByRole('button', { name: '+ Add step' }));
      await user.keyboard('Applied');
      const add = screen.getByRole('button', { name: '+ Add ending' });
      await user.click(add);
      await user.keyboard('Rejected');
      await user.click(add);
      await user.keyboard('rejected');

      expect(screen.getByText('Stages: Two endings are called rejected.')).toBeVisible();
      expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();
    });

    it('renames a stage in place, keeping its id, and leaves a deleted one out of what it sends', async () => {
      const own = aPanel('jobs', 'Job search', { stageListId: 'list-jobs' });
      const { save, stageNames, user } = ask(own, [own]);
      expect(screen.getByRole('radio', { name: 'Its own stages' })).toBeChecked();
      expect(stageNames()).toEqual(['Applied', 'Screening', 'Interview']);

      const second = screen.getByRole('textbox', { name: 'Stage 2' });
      await user.clear(second);
      await user.type(second, 'Phone screen');
      await user.click(screen.getByRole('button', { name: 'Delete Applied' }));

      expect(await save()).toEqual(
        expect.objectContaining({
          stages: {
            use: 'own',
            listId: 'list-jobs',
            stages: [
              { id: 'st-screening', name: 'Phone screen' },
              { id: 'st-interview', name: 'Interview' },
            ],
          },
        }),
      );
    });

    it.each([
      {
        situation: 'with the arrow keys on its handle',
        move: async (user: ReturnType<typeof userEvent.setup>) => {
          screen.getByRole('button', { name: 'Move Interview' }).focus();
          await user.keyboard('{ArrowUp}{ArrowUp}');
        },
      },
      {
        situation: 'by dragging its handle onto the first stage',
        move: async () => {
          // One transfer for the whole gesture, as a browser's is: jsdom has no DataTransfer.
          const held = new Map<string, string>();
          const dataTransfer = { effectAllowed: '', setData: (type: string, value: string) => held.set(type, value), get types() { return [...held.keys()]; } };
          const handle = screen.getByRole('button', { name: 'Move Interview' });
          fireEvent(handle, Object.assign(createEvent.dragStart(handle), { dataTransfer }));
          const first = screen.getByRole('textbox', { name: 'Stage 1' }).closest('li')!;
          fireEvent.dragOver(first, { dataTransfer });
          fireEvent.drop(first, { dataTransfer });
        },
      },
    ])('puts a stage in another place $situation', async ({ move }) => {
      const own = aPanel('jobs', 'Job search', { stageListId: 'list-jobs' });
      const { save, stageNames, user } = ask(own, [own]);

      await move(user);

      expect(stageNames()).toEqual(['Interview', 'Applied', 'Screening']);
      expect((await save())?.stages).toEqual(
        expect.objectContaining({ stages: [expect.objectContaining({ id: 'st-interview' }), expect.anything(), expect.anything()] }),
      );
    });

    it('Same as offers the Workspace’s other Panels with stages, never this one or one without', () => {
      ask(leads, [leads, jobs, plain]);

      const offered = within(screen.getByRole('combobox', { name: 'Same stages as' }))
        .getAllByRole('option')
        .filter((option) => !(option as HTMLOptionElement).disabled)
        .map((option) => option.textContent);
      expect(offered).toEqual(['Job search']);
    });

    it('with no other Panel having stages, Same as cannot be chosen', () => {
      ask(plain, [plain, aPanel('other', 'Other')], []);

      expect(screen.getByRole('radio', { name: 'Same as' })).toBeDisabled();
      expect(screen.getByRole('combobox', { name: 'Same stages as' })).toBeDisabled();
    });

    it('choosing Same as a Panel shows its list and sends that Panel', async () => {
      const { save, stageNames, user } = ask(plain, [plain, leads, jobs]);

      await user.selectOptions(screen.getByRole('combobox', { name: 'Same stages as' }), 'Job search');

      expect(screen.getByRole('radio', { name: 'Same as' })).toBeChecked();
      expect(stageNames()).toEqual(['Applied', 'Screening', 'Interview']);
      expect(screen.getByText(/Also used by/)).toHaveTextContent('Also used by Job search · editing here changes both.');
      expect((await save())?.stages).toEqual({ use: 'same', panelId: 'jobs' });
    });

    it('a shared list opens on Same as with Also used by, and an edit there is sent for every Panel using it', async () => {
      const { save, user } = ask(recruiters, [jobs, recruiters, leads]);

      expect(screen.getByRole('radio', { name: 'Same as' })).toBeChecked();
      expect(screen.getByRole('combobox', { name: 'Same stages as' })).toHaveValue('jobs');
      expect(screen.getByText(/Also used by/)).toHaveTextContent('Also used by Job search · editing here changes both.');
      await user.click(screen.getByRole('button', { name: '+ Add step' }));
      await user.keyboard('Offer');

      expect((await save())?.stages).toEqual({
        use: 'own',
        listId: 'list-jobs',
        stages: [
          { id: 'st-applied', name: 'Applied' },
          { id: 'st-screening', name: 'Screening' },
          { id: 'st-interview', name: 'Interview' },
          { id: expect.any(String), name: 'Offer' },
        ],
      });
    });

    it('a linked Panel switched to Its own stages starts with a copy of the names, as new stages of a new list', async () => {
      const { save, stageNames, user } = ask(recruiters, [jobs, recruiters]);

      await user.click(screen.getByRole('radio', { name: 'Its own stages' }));

      expect(stageNames()).toEqual(['Applied', 'Screening', 'Interview']);
      expect(screen.queryByText(/Also used by/)).toBeNull();
      const sent = (await save())?.stages;
      expect(sent).toEqual(expect.objectContaining({ use: 'own', listId: expect.not.stringMatching(/^list-jobs$/) }));
      expect(sent?.use === 'own' && sent.stages.map((stage) => stage.name)).toEqual(['Applied', 'Screening', 'Interview']);
      expect(sent?.use === 'own' && sent.stages.some((stage) => stage.id.startsWith('st-'))).toBe(false);
    });

    it('a linked Panel switched to Its own stages by way of None still starts with a copy of the names', async () => {
      const { save, stageNames, user } = ask(recruiters, [jobs, recruiters]);

      await user.click(screen.getByRole('radio', { name: 'None — one In progress column' }));
      await user.click(screen.getByRole('radio', { name: 'Its own stages' }));

      expect(stageNames()).toEqual(['Applied', 'Screening', 'Interview']);
      const sent = (await save())?.stages;
      expect(sent).toEqual(expect.objectContaining({ use: 'own', listId: expect.not.stringMatching(/^list-jobs$/) }));
      expect(sent?.use === 'own' && sent.stages.some((stage) => stage.id.startsWith('st-'))).toBe(false);
    });

    it('a Panel that never had stages, choosing Its own after looking at Same as, starts with none', async () => {
      const { user } = ask(plain, [plain, jobs]);

      await user.selectOptions(screen.getByRole('combobox', { name: 'Same stages as' }), 'Job search');
      await user.click(screen.getByRole('radio', { name: 'None — one In progress column' }));
      await user.click(screen.getByRole('radio', { name: 'Its own stages' }));

      expect(screen.getByRole('radio', { name: 'Its own stages' })).toBeChecked();
      expect(screen.queryAllByRole('textbox', { name: /^Stage \d/ })).toHaveLength(0);
    });

    it('Enter in a stage name goes on to the next, and after the last adds one, without saving the form', async () => {
      const own = aPanel('jobs', 'Job search', { stageListId: 'list-jobs' });
      const { onSave, stageNames, user } = ask(own, [own]);

      // Renamed first, so a form that did submit on Enter would save.
      await user.click(screen.getByRole('textbox', { name: 'Stage 2' }));
      await user.keyboard(' call{Enter}');
      expect(screen.getByRole('textbox', { name: 'Stage 3' })).toHaveFocus();
      expect(onSave).not.toHaveBeenCalled();
      await user.keyboard('{Enter}Offer{Enter}{Enter}');

      expect(stageNames()).toEqual(['Applied', 'Screening call', 'Interview', 'Offer', '']);
      expect(onSave).not.toHaveBeenCalled();
    });

    it('deleting a stage puts the focus on the stage that takes its place', async () => {
      const own = aPanel('jobs', 'Job search', { stageListId: 'list-jobs' });
      const { user } = ask(own, [own]);

      await user.click(screen.getByRole('button', { name: 'Delete Screening' }));

      expect(screen.getByRole('textbox', { name: 'Stage 2' })).toHaveValue('Interview');
      expect(screen.getByRole('textbox', { name: 'Stage 2' })).toHaveFocus();
    });

    it('deleting the only stage puts the focus on + Add step', async () => {
      const { user } = ask(leads, [leads]);

      await user.click(screen.getByRole('button', { name: 'Delete Met' }));

      expect(screen.getByRole('button', { name: '+ Add step' })).toHaveFocus();
    });

    it('None takes the Panel’s stages off it', async () => {
      const own = aPanel('jobs', 'Job search', { stageListId: 'list-jobs' });
      const { save, user } = ask(own, [own]);

      await user.click(screen.getByRole('radio', { name: 'None — one In progress column' }));

      expect((await save())?.stages).toEqual({ use: 'none' });
    });

    it.each([
      { situation: 'two stages share a name', type: 'interview', says: 'Two stages are called interview.' },
      { situation: 'a stage has no name', type: '', says: 'Every stage needs a name.' },
    ])('cannot be saved while $situation, and says why', async ({ type, says }) => {
      const own = aPanel('jobs', 'Job search', { stageListId: 'list-jobs' });
      const { onSave, user } = ask(own, [own]);

      await user.click(screen.getByRole('button', { name: '+ Add step' }));
      if (type) await user.keyboard(type);

      expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();
      expect(screen.getByText(`Stages: ${says}`)).toBeVisible();
      expect(onSave).not.toHaveBeenCalled();
    });

    it('cannot be saved while a stage name holds a tab, as one pasted from a spreadsheet, and says why', async () => {
      const own = aPanel('jobs', 'Job search', { stageListId: 'list-jobs' });
      const { onSave } = ask(own, [own]);

      fireEvent.change(screen.getByRole('textbox', { name: 'Stage 1' }), { target: { value: 'Applied\tInterview' } });

      expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();
      expect(screen.getByText('Stages: A stage name can’t hold tabs or line breaks.')).toBeVisible();
      expect(onSave).not.toHaveBeenCalled();
    });

    it('a rename saves, sending no stages, when Stages is left alone on a list that reads as no stages', async () => {
      const unread = aPanel('jobs', 'Job search', { stageListId: 'list-unread' });
      const { save, user } = ask(unread, [unread], [{ id: 'list-unread', stages: [] }]);

      await user.type(screen.getByRole('textbox', { name: 'Name' }), ' 2');

      expect(screen.queryByText('Add a stage, or choose None.')).toBeNull();
      expect(await save()).toEqual({ name: 'Job search 2' });
    });

    it('a step dragged over an ending is not accepted there, and moves nothing in either column', () => {
      const own = aPanel('jobs', 'Job search', { stageListId: 'list-jobs' });
      const withEndings: StageList = {
        ...JOBS_LIST,
        endings: [
          { id: 'en-rejected', name: 'Rejected', deleted: false },
          { id: 'en-withdrew', name: 'Withdrew', deleted: false },
        ],
      };
      const { stageNames } = ask(own, [own], [withEndings]);
      const held = new Map<string, string>();
      const dataTransfer = { effectAllowed: '', setData: (type: string, value: string) => held.set(type, value), get types() { return [...held.keys()]; } };
      const handle = screen.getByRole('button', { name: 'Move Interview' });
      fireEvent(handle, Object.assign(createEvent.dragStart(handle), { dataTransfer }));
      const ending = screen.getByRole('textbox', { name: 'Ending 1' }).closest('li')!;

      const accepted = !fireEvent.dragOver(ending, { dataTransfer });
      fireEvent.drop(ending, { dataTransfer });

      expect(accepted).toBe(false);
      expect(stageNames()).toEqual(['Applied', 'Screening', 'Interview']);
      expect(screen.getAllByRole('textbox', { name: /^Ending \d$/ }).map((box) => (box as HTMLInputElement).value)).toEqual(['Rejected', 'Withdrew']);
    });

    it('a drop with no stage in the air, after a drag that was let go elsewhere, moves nothing', () => {
      const own = aPanel('jobs', 'Job search', { stageListId: 'list-jobs' });
      const { stageNames } = ask(own, [own]);
      const handle = screen.getByRole('button', { name: 'Move Interview' });
      fireEvent(handle, Object.assign(createEvent.dragStart(handle), { dataTransfer: { effectAllowed: '', setData: () => {}, types: [] } }));
      fireEvent.dragEnd(handle);

      const first = screen.getByRole('textbox', { name: 'Stage 1' }).closest('li')!;
      fireEvent.drop(first, { dataTransfer: { types: ['text/plain'] } });

      expect(stageNames()).toEqual(['Applied', 'Screening', 'Interview']);
    });

    it('leaves the stages alone when only the name changed', async () => {
      const { save, user } = ask(recruiters, [jobs, recruiters]);

      await user.type(screen.getByRole('textbox', { name: 'Name' }), ' 2');

      expect(await save()).toEqual({ name: 'Recruiters 2' });
    });
  });
});

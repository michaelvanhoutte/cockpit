import { describe, expect, it, vi } from 'vitest';
import { createEvent, fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { Panel } from '@cockpit/shared';
import { STAGES_AT_MOST, type PanelStages, type StageList } from '@cockpit/shared/stages';
import PanelSettingsQuestion from '../../../src/components/PanelSettingsQuestion';
import StageLossQuestion from '../../../src/components/StageLossQuestion';
import { forgetStageQuestion } from '../../../src/stageQuestion';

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

/** Every row the section draws, top to bottom: the locked rows by their words, the stages by their name boxes. */
function columns(section: HTMLElement) {
  return [...section.querySelectorAll<HTMLElement>('svg[aria-label="Fixed"], input[aria-label^="Stage "]')].map((node) =>
    node instanceof HTMLInputElement ? node.value : node.parentElement!.textContent!,
  );
}

/** The whole column as drawn, top to bottom: locked rows, section labels, name boxes and add buttons, by their words. */
function oneColumn(section: HTMLElement) {
  const column = within(section).getByRole('group', { name: 'Stages in order' });
  return [...column.querySelectorAll<HTMLElement>('svg[aria-label="Fixed"], [data-section-label], input[aria-label^="Stage "], input[aria-label^="Ending "], button[data-add]')].map(
    (node) => (node instanceof HTMLInputElement ? node.value : node.matches('svg') ? `🔒 ${node.parentElement!.textContent!}` : node.textContent!),
  );
}

function ask(panel: Panel, panels: Panel[], lists: StageList[] = [JOBS_LIST, LEADS_LIST], stageLossLine?: (stages: PanelStages) => string | null) {
  const onSave = vi.fn<(changes: { stages?: PanelStages }) => void>();
  render(
    <>
      <PanelSettingsQuestion panel={panel} open onSave={onSave} onCancel={vi.fn()} panelsInWorkspace={panels} stageLists={lists} stageLossLine={stageLossLine} />
      <StageLossQuestion />
    </>,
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
    it('the section shows on a Panel of items', () => {
      ask(plain, [plain]);

      expect(screen.getByRole('region', { name: 'Stages' })).toBeVisible();
    });

    it('a Filter panel has no Stages tab: it draws To do, In progress and Done ("One flow per Item", issue 1993)', () => {
      const filter = aPanel('due', 'Due soon', { kind: 'filter' });
      render(<PanelSettingsQuestion panel={filter} open onSave={vi.fn()} onCancel={vi.fn()} panelsInWorkspace={[filter]} stageLists={[JOBS_LIST]} />);

      expect(screen.queryByRole('tab', { name: 'Stages' })).toBeNull();
      expect(screen.queryByRole('region', { name: 'Stages' })).toBeNull();
    });

    describe('Save asks first where the stages it saves would clear an Item’s stage ("One flow per Item", issue 1993)', () => {
      const clears = vi.fn((_stages: PanelStages): string | null => 'Saving these Stages clears the stages of 3 Items on Job search (Applied).');

      it('names the count, keeps the form open on Cancel and saves nothing', async () => {
        forgetStageQuestion();
        const { onSave, user } = ask(jobs, [jobs], [JOBS_LIST], clears);
        await user.click(screen.getByRole('radio', { name: 'None — one In progress column' }));

        await user.click(screen.getByRole('button', { name: 'Save' }));

        expect(await screen.findByText('Saving these Stages clears the stages of 3 Items on Job search (Applied).')).toBeVisible();
        await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Cancel' }));
        expect(onSave).not.toHaveBeenCalled();
        expect(screen.getByRole('tab', { name: 'Stages' })).toBeVisible();
      });

      it('saves on Continue', async () => {
        forgetStageQuestion();
        const { onSave, user } = ask(jobs, [jobs], [JOBS_LIST], clears);
        await user.click(screen.getByRole('radio', { name: 'None — one In progress column' }));

        await user.click(screen.getByRole('button', { name: 'Save' }));
        await user.click(await screen.findByRole('button', { name: 'Continue' }));

        expect(onSave).toHaveBeenCalledOnce();
        expect(onSave.mock.calls[0]![0].stages).toEqual({ use: 'none' });
      });

      it('asks nothing where the stages clear none', async () => {
        forgetStageQuestion();
        const { onSave, user } = ask(jobs, [jobs], [JOBS_LIST], () => null);
        await user.click(screen.getByRole('radio', { name: 'None — one In progress column' }));

        await user.click(screen.getByRole('button', { name: 'Save' }));

        expect(screen.queryByRole('button', { name: 'Continue' })).toBeNull();
        expect(onSave).toHaveBeenCalledOnce();
      });
    });

    it('a Panel with no stages opens on None, and saving it sends no stages', async () => {
      const { save } = ask(plain, [plain, jobs]);

      expect(screen.getByRole('radio', { name: 'None — one In progress column' })).toBeChecked();
      await userEvent.type(screen.getByRole('textbox', { name: 'Name' }), ' list');
      expect(await save()).not.toHaveProperty('stages');
    });

    it('gives a Panel its own stages: added, named, and sent, with only the stages in it', async () => {
      const { save, stagesSection, stageNames, user } = ask(plain, [plain]);

      await user.click(screen.getByRole('radio', { name: 'Its own stages' }));
      await user.click(screen.getByRole('button', { name: '+ Add step' }));
      await user.keyboard('Applied');
      await user.click(screen.getByRole('button', { name: '+ Add step' }));
      await user.keyboard('Offer');

      expect(stageNames()).toEqual(['Applied', 'Offer']);
      expect(columns(stagesSection())).toEqual(['To do', 'Applied', 'Offer', 'Done']);
      const sent = (await save())?.stages;
      expect(sent).toEqual({ use: 'own', listId: expect.any(String), stages: [{ id: expect.any(String), name: 'Applied' }, { id: expect.any(String), name: 'Offer' }] });
    });

    it('shows Steps and Endings each with its own add button, and sends endings added with Save', async () => {
      const { save, stagesSection, user } = ask(plain, [plain]);
      await user.click(screen.getByRole('radio', { name: 'Its own stages' }));
      await user.click(within(stagesSection()).getByRole('button', { name: '+ Add step' }));
      await user.keyboard('Applied');

      const endings = within(screen.getByRole('group', { name: 'Endings' }));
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

    it('draws every column of the board in order, To do first and Done last, for its own stages', () => {
      const own = aPanel('jobs', 'Job search', { stageListId: 'list-jobs' });
      const { stagesSection } = ask(own, [own]);
      expect(columns(stagesSection())).toEqual(['To do', 'Applied', 'Screening', 'Interview', 'Done']);
    });

    it('Same as draws the shared list between the same locked To do and Done', () => {
      const { stagesSection } = ask(recruiters, [jobs, recruiters, leads]);
      expect(columns(stagesSection())).toEqual(['To do', 'Applied', 'Screening', 'Interview', 'Done']);
    });

    it('Same as a Panel whose list has steps and endings shows the same one column, locked rows included', async () => {
      const withEndings: StageList = {
        ...JOBS_LIST,
        endings: [
          { id: 'en-cancelled', name: 'Cancelled', deleted: false },
          { id: 'en-done', name: 'Done', deleted: false },
        ],
      };
      const { stagesSection, user } = ask(plain, [plain, jobs], [withEndings]);

      await user.selectOptions(screen.getByRole('combobox', { name: 'Same stages as' }), 'Job search');

      expect(oneColumn(stagesSection())).toEqual([
        '🔒 To do',
        'In progress',
        'Applied',
        'Screening',
        'Interview',
        '+ Add step',
        'Done',
        'Cancelled',
        'Done',
        '+ Add ending',
      ]);
    });

    it('None draws three locked rows: To do, In progress, Done', () => {
      const { stagesSection } = ask(plain, [plain, jobs]);
      expect(columns(stagesSection())).toEqual(['To do', 'In progress', 'Done']);
      expect(within(stagesSection()).queryByRole('list', { name: 'Steps in order' })).toBeNull();
      const titles = ['To do', 'In progress', 'Done'].map((name) => within(stagesSection()).getByText(name).closest('div')!.title);
      expect(titles).toEqual([
        'Every board starts with To do',
        'The one column between To do and Done while this panel has no stages',
        'Every board ends with Done',
      ]);
    });

    it('its own stages on a Panel with none yet draws locked To do, In progress and Done with an add under each of the last two', async () => {
      const { stagesSection, user } = ask(plain, [plain]);
      await user.click(screen.getByRole('radio', { name: 'Its own stages' }));
      expect(oneColumn(stagesSection())).toEqual(['🔒 To do', '🔒 In progress', '+ Add step', '🔒 Done', '+ Add ending']);
    });

    it('Stages is one column in the Status menu’s order: To do, In progress with its steps and + Add step, Done with its endings and + Add ending', () => {
      const withEndings: StageList = {
        ...JOBS_LIST,
        endings: [
          { id: 'en-cancelled', name: 'Cancelled', deleted: false },
          { id: 'en-done', name: 'Done', deleted: false },
        ],
      };
      const own = aPanel('jobs', 'Job search', { stageListId: 'list-jobs' });
      const { stagesSection } = ask(own, [own], [withEndings]);

      expect(oneColumn(stagesSection())).toEqual([
        '🔒 To do',
        'In progress',
        'Applied',
        'Screening',
        'Interview',
        '+ Add step',
        'Done',
        'Cancelled',
        'Done',
        '+ Add ending',
      ]);
    });

    it('steps but no endings show a locked Done with + Add ending under it', () => {
      const own = aPanel('jobs', 'Job search', { stageListId: 'list-jobs' });
      const { stagesSection } = ask(own, [own]);

      expect(oneColumn(stagesSection()).slice(-2)).toEqual(['🔒 Done', '+ Add ending']);
    });

    it('deleting every step is refused as it was, and the column shows a locked In progress', async () => {
      const { user } = ask(leads, [leads]);

      await user.click(screen.getByRole('button', { name: 'Delete Met' }));

      expect(screen.getByText('Stages: Add a stage, or choose None.')).toBeVisible();
      expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();
      expect(oneColumn(screen.getByRole('region', { name: 'Stages' })).slice(0, 3)).toEqual(['🔒 To do', '🔒 In progress', '+ Add step']);
    });

    it('a step dropped on an ending under Done is not accepted and stays among the steps', () => {
      const own = aPanel('jobs', 'Job search', { stageListId: 'list-jobs' });
      const withEndings: StageList = { ...JOBS_LIST, endings: [{ id: 'en-rejected', name: 'Rejected', deleted: false }] };
      const { stageNames, stagesSection } = ask(own, [own], [withEndings]);
      const held = new Map<string, string>();
      const dataTransfer = { effectAllowed: '', setData: (type: string, value: string) => held.set(type, value), get types() { return [...held.keys()]; } };
      const handle = screen.getByRole('button', { name: 'Move Interview' });
      fireEvent(handle, Object.assign(createEvent.dragStart(handle), { dataTransfer }));
      const endings = within(stagesSection()).getByRole('list', { name: 'Endings in order' });
      const ending = within(endings).getByRole('listitem');

      const accepted = !fireEvent.dragOver(ending, { dataTransfer });
      fireEvent.drop(ending, { dataTransfer });

      expect(accepted).toBe(false);
      expect(stageNames()).toEqual(['Applied', 'Screening', 'Interview']);
      expect(within(endings).getAllByRole('textbox').map((box) => (box as HTMLInputElement).value)).toEqual(['Rejected']);
    });

    it('at the most stages the add is gone, and Done is still drawn after the last step, outside the steps’ list', () => {
      const full: StageList = { id: 'list-full', stages: Array.from({ length: STAGES_AT_MOST }, (_, at) => ({ id: `st-${at}`, name: `Step ${at + 1}`, deleted: false })) };
      const own = aPanel('full', 'Full', { stageListId: 'list-full' });
      const { stagesSection } = ask(own, [own], [full]);
      const scrolling = within(stagesSection()).getByRole('list', { name: 'Steps in order' });
      expect(scrolling.contains(within(stagesSection()).getByText('Done'))).toBe(false);
      expect(columns(stagesSection()).at(-1)).toBe('Done');
      expect(within(stagesSection()).queryByRole('button', { name: '+ Add step' })).toBeNull();
    });

    it('says the columns of the panel when it is a board', () => {
      const { stagesSection } = ask(plain, [plain]);
      expect(within(stagesSection()).getByText('The columns of this panel when it is a board.')).toBeVisible();
    });

    it('a locked row shows a lock and no name box, ×, or handle, and says why it is fixed', () => {
      const own = aPanel('jobs', 'Job search', { stageListId: 'list-jobs' });
      const { stagesSection } = ask(own, [own]);
      const row = within(stagesSection()).getByText('To do').closest('div')!;
      expect(within(row).getByRole('img', { name: 'Fixed' })).toBeVisible();
      expect(within(row).queryByRole('textbox')).toBeNull();
      expect(within(row).queryByRole('button')).toBeNull();
      expect(row).toHaveAttribute('title', 'Every board starts with To do');
      expect(within(stagesSection()).getByText('Done').closest('div')).toHaveAttribute('title', 'Every board ends with Done');
    });

    it('Arrow Up on the first stage’s handle and Arrow Down on the last’s move nothing', async () => {
      const own = aPanel('jobs', 'Job search', { stageListId: 'list-jobs' });
      const { stagesSection, stageNames, user } = ask(own, [own]);
      screen.getByRole('button', { name: 'Move Applied' }).focus();
      await user.keyboard('{ArrowUp}');
      screen.getByRole('button', { name: 'Move Interview' }).focus();
      await user.keyboard('{ArrowDown}');
      expect(stageNames()).toEqual(['Applied', 'Screening', 'Interview']);
      expect(columns(stagesSection())).toEqual(['To do', 'Applied', 'Screening', 'Interview', 'Done']);
    });
  });
});

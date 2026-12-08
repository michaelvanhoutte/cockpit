import { describe, expect, it } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { RewriteHistoryEntry } from '@cockpit/shared';
import { WhatCockpitChangedOnAnItem } from '../../../src/components/WhatCockpitChangedList';
import { dueDateLabel } from '../../../src/dueDate';

/**
 * F1: what the Item form's Suggestions tab draws from the changes it is handed
 * ("Rename Rewrite history to Smart refinements, and show each field's change",
 * issue 614; "Show what Cockpit changed on the item itself, and name it for what
 * it is", issue 690). The form hands the tab only the times Cockpit changed
 * something (`changesOn`). Which rows a refinement records, and what it records
 * in them, is apps/api/tests/integration/http/rewrite-history.test.ts against a
 * real store.
 */
const ITEM_ID = '11111111-1111-7111-8111-000000000001';
const COMPLIANCE = { id: 'p-compliance', name: 'Compliance', dashboardName: 'Day to day' };
const VALIDATION = { id: 'p-validation', name: 'Validation', dashboardName: 'Quality' };

let nextId = 0;

/** A capture's refinement that changed nothing, unless told otherwise. */
function aRefinement(overrides: Partial<RewriteHistoryEntry> = {}): RewriteHistoryEntry {
  nextId += 1;
  return {
    id: `refinement-${nextId}`,
    itemId: ITEM_ID,
    titleBefore: 'call ann re q3 numbers',
    titleAfter: null,
    descriptionBefore: 'call ann re q3 numbers',
    descriptionAfter: null,
    proposedPanelName: null,
    status: 'rewritten',
    message: 'proposed in English',
    attemptedAt: '2026-10-01T09:00:00.000Z',
    looksAt: 'texts-and-panel',
    suggestedPanelBefore: null,
    suggestedPanelAfter: null,
    prioritySet: null,
    dueDateSet: null,
    workspaceSet: null,
    panelsFiledOn: [],
    ...overrides,
  };
}

/** The tab as the form draws it for one change. */
function showing(entry: RewriteHistoryEntry) {
  render(<WhatCockpitChangedOnAnItem changes={[entry]} error={null} loading={false} onRetry={() => {}} />);
  return screen.getByRole('listitem');
}

/** Opens the one change, and answers its lines as the field each names and what it says. */
async function openTheRow(row: HTMLElement) {
  await userEvent.setup().click(within(row).getByRole('button'));
  return within(within(row).getByLabelText('What changed'))
    .getAllByRole('term')
    .map((term) => ({ field: term.textContent, says: term.nextElementSibling as HTMLElement }));
}

describe('Suggestions', () => {
  describe('closed, a change says in one sentence what it changed, and why and when', () => {
    it.each([
      {
        situation: 'one field changed',
        entry: aRefinement({ titleAfter: 'Call Ann about the Q3 numbers' }),
        says: 'Changed the title',
      },
      {
        situation: 'two fields changed',
        entry: aRefinement({ titleAfter: 'Call Ann', descriptionAfter: 'Call Ann about the Q3 numbers.' }),
        says: 'Changed the title and description',
      },
      {
        situation: 'three fields changed',
        entry: aRefinement({
          titleAfter: 'Call Ann',
          descriptionAfter: 'Call Ann about the Q3 numbers.',
          suggestedPanelAfter: COMPLIANCE,
        }),
        says: 'Changed the title, description and suggested panel',
      },
    ])('$situation', ({ entry, says }) => {
      const row = showing(entry);

      expect(within(row).getByText(says)).toBeVisible();
    });

    it.each([
      { situation: 'captured', looksAt: 'texts-and-panel' as const, why: 'When you captured it' },
      { situation: 'another item edited', looksAt: 'texts' as const, why: 'After you edited another item' },
      { situation: 'another item filed', looksAt: 'panel' as const, why: 'After you filed another item' },
      { situation: 'the Item was split', looksAt: 'description' as const, why: 'After you split it' },
      { situation: 'a rewrite was asked for', looksAt: 'rewrite' as const, why: 'After you asked for a rewrite' },
    ])('says why: $situation', ({ looksAt, why }) => {
      const row = showing(aRefinement({ looksAt, titleAfter: 'Call Ann', suggestedPanelAfter: COMPLIANCE }));

      expect(within(row).getByText(new RegExp(`^${why} ·`))).toBeVisible();
    });
  });

  describe('opened, a change lists one line per field it looked at, marked changed or unchanged, and leaves out the fields it did not look at', () => {
    it('strikes through what a changed field was, then gives what it became', async () => {
      const row = showing(aRefinement({ titleAfter: 'Call Ann about the Q3 numbers' }));

      const [title] = await openTheRow(row);
      expect(title!.field).toBe('Title');
      expect(within(title!.says).getByRole('deletion')).toHaveTextContent('call ann re q3 numbers');
      expect(within(title!.says).getByRole('insertion')).toHaveTextContent('Call Ann about the Q3 numbers');
    });

    it('gives a field whose text came back identical as unchanged', async () => {
      const row = showing(aRefinement({ titleAfter: 'Call Ann', descriptionAfter: 'call ann re q3 numbers' }));

      const [, description] = await openTheRow(row);
      expect(description!.field).toBe('Description');
      expect(description!.says).toHaveTextContent('call ann re q3 numbers · unchanged');
      expect(within(description!.says).queryByRole('deletion')).toBeNull();
    });

    it('says None for a description that was empty before', async () => {
      const row = showing(aRefinement({ descriptionBefore: null, descriptionAfter: 'Call Ann about the Q3 numbers.' }));

      const [, description] = await openTheRow(row);
      expect(within(description!.says).getByRole('deletion')).toHaveTextContent('None');
      expect(within(description!.says).getByRole('insertion')).toHaveTextContent('Call Ann about the Q3 numbers.');
    });

    it('lists only the suggested panel for a refresh after a filing', async () => {
      const row = showing(aRefinement({ looksAt: 'panel', suggestedPanelBefore: COMPLIANCE, suggestedPanelAfter: VALIDATION }));

      const lines = await openTheRow(row);
      expect(lines.map((line) => line.field)).toEqual(['Suggested panel']);
      expect(within(lines[0]!.says).getByRole('deletion')).toHaveTextContent('Day to day ▸ Compliance');
      expect(within(lines[0]!.says).getByRole('insertion')).toHaveTextContent('Quality ▸ Validation');
    });

    it('names a suggested panel deleted since as a deleted panel', async () => {
      const row = showing(
        aRefinement({ looksAt: 'panel', suggestedPanelBefore: { id: 'p-gone', name: null, dashboardName: null }, suggestedPanelAfter: null }),
      );

      const [panel] = await openTheRow(row);
      expect(within(panel!.says).getByRole('deletion')).toHaveTextContent('a deleted panel');
      expect(within(panel!.says).getByRole('insertion')).toHaveTextContent('None');
    });
  });

  /** "Read a priority you say when you capture" (issue 1076). */
  describe('a change lists the priority it set from what the note said, and no priority where it set none', () => {
    it.each([
      { situation: 'it set High', prioritySet: 'high' as const, says: 'Changed the title and priority', priority: 'High' },
      { situation: 'it set none', prioritySet: null, says: 'Changed the title', priority: null },
    ])('$situation', async ({ prioritySet, says, priority }) => {
      const row = showing(aRefinement({ titleAfter: 'Call Bob', prioritySet }));

      expect(within(row).getByText(says)).toBeVisible();
      const lines = await openTheRow(row);
      const line = lines.find((candidate) => candidate.field === 'Priority');
      if (priority === null) {
        expect(line).toBeUndefined();
      } else {
        expect(within(line!.says).getByRole('deletion')).toHaveTextContent('None');
        expect(within(line!.says).getByRole('insertion')).toHaveTextContent(priority);
      }
    });
  });

  /** "Read a due date you say when you capture, on your own calendar" (issue 1077). */
  describe('a change lists the due date it set from what the note said, and no due date where it set none', () => {
    it.each([
      { situation: 'it set Friday', dueDateSet: '2026-10-16', says: 'Changed the title and due date', due: dueDateLabel('2026-10-16') },
      { situation: 'it set none', dueDateSet: null, says: 'Changed the title', due: null },
    ])('$situation', async ({ dueDateSet, says, due }) => {
      const row = showing(aRefinement({ titleAfter: 'Send Anna the Q3 numbers', dueDateSet }));

      expect(within(row).getByText(says)).toBeVisible();
      const lines = await openTheRow(row);
      const line = lines.find((candidate) => candidate.field === 'Due date');
      if (due === null) {
        expect(line).toBeUndefined();
      } else {
        expect(within(line!.says).getByRole('deletion')).toHaveTextContent('None');
        expect(within(line!.says).getByRole('insertion')).toHaveTextContent(due);
      }
    });
  });

  /** "Settle an Any workspace capture in the workspace you name" (issue 1078). */
  describe('a change lists the workspace it settled the item in, and no workspace where it settled none', () => {
    it.each([
      { situation: 'it settled it in Home', workspaceSet: 'Home', settled: 'Home' },
      { situation: 'it settled none', workspaceSet: null, settled: null },
    ])('$situation', async ({ workspaceSet, settled }) => {
      const row = showing(aRefinement({ titleAfter: 'Call Bob', workspaceSet }));

      const lines = await openTheRow(row);
      const line = lines.find((candidate) => candidate.field === 'Workspace');
      if (settled === null) {
        expect(line).toBeUndefined();
      } else {
        expect(within(line!.says).getByRole('deletion')).toHaveTextContent('Any workspace');
        expect(within(line!.says).getByRole('insertion')).toHaveTextContent(settled);
      }
    });
  });

  /** "List the panels a capture was filed on in What Cockpit changed" (issue 1117). */
  describe('a change lists the panels it filed the item on, and no panels where it filed none', () => {
    it.each([
      { situation: 'it filed it on two', panelsFiledOn: ['Admin & money', 'This week'], filed: 'Admin & money, This week' },
      { situation: 'it filed none', panelsFiledOn: [] as string[], filed: null },
    ])('$situation', async ({ panelsFiledOn, filed }) => {
      const row = showing(aRefinement({ titleAfter: 'Call Bob', panelsFiledOn }));

      const lines = await openTheRow(row);
      const line = lines.find((candidate) => candidate.field === 'Panels');
      if (filed === null) {
        expect(line).toBeUndefined();
      } else {
        expect(within(line!.says).getByRole('deletion')).toHaveTextContent('None');
        expect(within(line!.says).getByRole('insertion')).toHaveTextContent(filed);
      }
    });
  });

  describe('a change recorded before this shipped shows what it has and says what it lacks', () => {
    it('gives no reason why, its title change as recorded, and the suggested panel as not recorded', async () => {
      const row = showing(aRefinement({ looksAt: null, titleAfter: 'Call Ann about the Q3 numbers', proposedPanelName: 'Compliance' }));

      expect(within(row).getByText('Changed the title')).toBeVisible();
      for (const why of ['When you captured it', 'After you edited another item', 'After you filed another item']) {
        expect(within(row).queryByText(new RegExp(why))).toBeNull();
      }
      const lines = await openTheRow(row);
      expect(lines.map((line) => line.field)).toEqual(['Title', 'Description', 'Suggested panel']);
      expect(within(lines[0]!.says).getByRole('insertion')).toHaveTextContent('Call Ann about the Q3 numbers');
      expect(lines[2]!.says).toHaveTextContent('not recorded');
    });
  });
});

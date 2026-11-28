import { describe, expect, it } from 'vitest';
import { buildSuggestAFiling, DESCRIPTION_SHOWN, ITEM_DESCRIPTION_SHOWN, type ItemOffered, type PanelOffered } from '../../../../src/ai/prompts/suggest-a-filing.v1.js';
import type { FilingChoice } from '../../../../src/domain/filing-decisions.js';

/**
 * L1: what the suggestion call carries is a pure function of the note and what
 * is read beside it. Whether the model ranks the three ways well is the
 * contract tier's (`tests/contract/suggest-a-filing.v1.test.ts`); that the job
 * reads those from the store is the integration tier's.
 */

const NOTE = { capturedMessage: 'get the cidr ranges from tom', title: 'Get the CIDR ranges from Tom', description: null };
const PANELS: PanelOffered[] = [
  { id: '018f0000-0000-7000-8000-000000000001', name: 'Errands', categories: [] },
  { id: '018f0000-0000-7000-8000-000000000002', name: 'Suppliers', categories: ['Quotes', 'Invoices'] },
];
const ITEMS: ItemOffered[] = [
  { id: '018f0000-0000-7000-8000-000000000101', title: 'Plan the Lisbon offsite', description: 'For the Ghent site.', panelName: 'Errands', fromSource: false },
  { id: '018f0000-0000-7000-8000-000000000102', title: 'Offer from the garage', description: null, panelName: null, fromSource: true },
];
const A_DECISION: FilingChoice = {
  kind: 'panel',
  note: 'gdpr retention question for legal',
  chosenId: PANELS[1]!.id,
  chosenName: 'Suppliers',
  suggested: { kind: 'panel', id: PANELS[0]!.id, name: 'Errands' },
  decidedAt: '2026-09-01T09:00:00.000Z',
};

describe('Triage', () => {
  describe('the call for a waiting note carries its Panels, its past filings and the open Items nearest it, and nothing else of the account', () => {
    const prompt = buildSuggestAFiling(NOTE, PANELS, [A_DECISION], ITEMS);

    it("keeps the rules identical for every account, and the account's own after them", () => {
      const bare = buildSuggestAFiling(NOTE, [], [], []);
      const { instructions, stable, recent } = prompt.system;

      expect(instructions).toBe(bare.system.instructions);
      for (const own of ['Errands', 'Suppliers', 'gdpr retention question']) {
        expect(stable).toContain(own);
        expect(instructions).not.toContain(own);
      }
      expect(recent).toContain('Plan the Lisbon offsite');
      expect(instructions).not.toContain('Lisbon');
    });

    it('lists the category headings a Panel shows beside it, and none for a Panel that shows none', () => {
      expect(prompt.system.stable).toContain(`${PANELS[1]!.id}: Suppliers (category headings: "Quotes", "Invoices")`);
      expect(prompt.system.stable).toContain(`${PANELS[0]!.id}: Errands\n`);
    });

    it('says where each open Item is filed, and marks one from a source as never a merge target', () => {
      expect(prompt.system.recent).toContain('on Errands');
      expect(prompt.system.recent).toContain('in the inbox; from a source, so never a merge target');
    });

    it('tells the model about the three ways, the nine and the three of a kind', () => {
      const { instructions } = prompt.system;

      for (const way of ['panel:', 'parent:', 'merge:']) expect(instructions).toContain(way);
      expect(instructions).toContain('at most 9 suggestions and at most 3 of any one way');
    });

    it('carries the same schema for every note, and says how sure each suggestion is', () => {
      const schema = prompt.schema as {
        properties: { suggestions: { items: { properties: Record<string, { enum?: string[] }>; required: string[] } } };
      };
      const entry = schema.properties.suggestions.items;

      // No id list: it would differ per note and break the shared cache; the reader holds the answer to what was offered.
      expect(entry.properties.target!.enum).toBeUndefined();
      expect(entry.properties.kind!.enum).toEqual(['panel', 'parent', 'merge']);
      expect(entry.properties.sureness!.enum).toEqual(['sure', 'likely', 'maybe']);
      expect(entry.required).toEqual(['kind', 'target', 'category', 'reason', 'sureness']);
    });

    it("shows a long description only as far as it is read, and clips an Item's to a line", () => {
      const long = buildSuggestAFiling(
        { ...NOTE, description: 'x'.repeat(DESCRIPTION_SHOWN + 500) },
        PANELS,
        [],
        [{ ...ITEMS[0]!, description: 'y'.repeat(ITEM_DESCRIPTION_SHOWN + 200) }],
      );

      expect(long.message).toContain('x'.repeat(DESCRIPTION_SHOWN));
      expect(long.message).not.toContain('x'.repeat(DESCRIPTION_SHOWN + 1));
      expect(long.system.recent).toContain('y'.repeat(ITEM_DESCRIPTION_SHOWN));
      expect(long.system.recent).not.toContain('y'.repeat(ITEM_DESCRIPTION_SHOWN + 1));
    });

    /**
     * "Inbox filing suggestions: Cockpit learns only from Panel filings" (issue 2038): each choice is shown by its
     * way, and by whether it was what was suggested first.
     */
    describe('shows each past choice by its way and whether it followed what was suggested first', () => {
      const history = (...choices: FilingChoice[]) => buildSuggestAFiling(NOTE, PANELS, choices, ITEMS).system.stable;
      const choice = (over: Partial<FilingChoice>): FilingChoice => ({ ...A_DECISION, ...over });

      it('reads a sub-task that followed the top suggestion as accepted', () => {
        const stable = history(
          choice({ kind: 'parent', note: 'send tom my feedback', chosenId: ITEMS[0]!.id, chosenName: 'Plan the Lisbon offsite', suggested: { kind: 'parent', id: ITEMS[0]!.id, name: 'Plan the Lisbon offsite' } }),
        );

        expect(stable).toContain('"send tom my feedback" — put inside the item "Plan the Lisbon offsite" as a sub-task (accepted the suggestion)');
      });

      it('reads a Panel choice where extra information was suggested first as overridden, naming both', () => {
        const stable = history(
          choice({ kind: 'panel', note: 'use the ghent dentist', chosenId: PANELS[0]!.id, chosenName: 'Errands', suggested: { kind: 'merge', id: ITEMS[0]!.id, name: 'Plan the Lisbon offsite' } }),
        );

        expect(stable).toContain('you suggested extra information for "Plan the Lisbon offsite", but it was filed on Errands instead');
      });

      it('reads the same Item suggested as a sub-task and chosen as extra information as overridden', () => {
        const stable = history(
          choice({ kind: 'merge', note: 'tom prefers email', chosenId: ITEMS[0]!.id, chosenName: 'Plan the Lisbon offsite', suggested: { kind: 'parent', id: ITEMS[0]!.id, name: 'Plan the Lisbon offsite' } }),
        );

        expect(stable).toContain('you suggested a sub-task of "Plan the Lisbon offsite", but it was merged into the item "Plan the Lisbon offsite" as extra information instead');
      });

      it('says nothing was suggested where nothing was, and where there are no choices yet', () => {
        expect(history(choice({ suggested: null }))).toContain('(nothing was suggested)');
        expect(history()).toContain('Decision history: (nothing filed yet)');
      });
    });

    it('asks Haiku 4.5 with no effort, which that model refuses', () => {
      expect(prompt).toMatchObject({ version: 'v1', model: 'claude-haiku-4-5', effort: null });
    });
  });
});

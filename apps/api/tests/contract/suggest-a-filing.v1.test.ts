import type Anthropic from '@anthropic-ai/sdk';
import { afterAll, describe, expect, it } from 'vitest';
import type { FilingSuggestion } from '@cockpit/shared';
import type { ItemOffered, NoteToFile, PanelOffered } from '../../src/ai/index.js';
import { buildSuggestAFiling } from '../../src/ai/prompts/suggest-a-filing.v1.js';
import type { FilingChoice } from '../../src/domain/filing-decisions.js';
import { A_CONTRACT_RUN, claude, expectAKeyAndARecord } from './support/claude.js';

/**
 * The contract tier for the ranked ways a waiting note could be filed
 * ("Inbox filing suggestions: a waiting note only ever gets one Panel
 * proposed", issue 2037): the real Claude API, the real prompt, no fake
 * anywhere, run by hand and only when named - `clean-up-a-note.v23.test.ts`'s
 * class comment says why, and a failure here is priority work for the same
 * reasons.
 *
 * **Held to the routing cases `choose-a-panel.v3` was held to**, which the
 * clean-up's own routing cases were before it: a clear fit is named and
 * explained, a note that fits nothing gets nothing, no panel is named that was
 * not offered, and a correction in the decision history is followed - plus the
 * two ways it could not name, a sub-task of an open item and extra
 * information for one, on the notes the approved proof of concept used. The
 * same notes and panel names as before where there was one, so a pass here is
 * comparable to a pass there; none is one the prompt carries.
 *
 * **Haiku 4.5 is the model until a run here fails**, and Sonnet 5.5 at low
 * effort is the one to move to (`suggest-a-filing.v1.ts` says how small that
 * change is). The measured input is printed at the end of the run: the
 * design estimate is about 5,000 tokens on a full account; counting characters
 * rather than tokens gives about 6,700, since every id is listed twice, once in
 * the lists and once in the answer's schema.
 */

const spent = { calls: 0, input: 0, output: 0 };
let lastInput = 0;
const suggesting = claude((_model, usage: Anthropic.Usage) => {
  spent.calls += 1;
  spent.input += usage.input_tokens;
  spent.output += usage.output_tokens;
  lastInput = usage.input_tokens + (usage.cache_read_input_tokens ?? 0) + (usage.cache_creation_input_tokens ?? 0);
});
afterAll(() => console.log(`suggest-a-filing.v1: ${JSON.stringify(spent)}`));

/**
 * A waiting note as a refresh finds it: the note, and the two texts capture
 * proposed for it. Where a case gives no texts, the title is the note and there
 * is no description.
 */
function aNote(capturedMessage: string, texts?: { title: string; description: string }): NoteToFile {
  return { capturedMessage, title: texts?.title ?? capturedMessage, description: texts?.description ?? null };
}

const panel = (id: number, name: string, categories: string[] = []): PanelOffered => ({
  id: `018f0000-0000-7000-8000-${String(id).padStart(12, '0')}`,
  name,
  categories,
});
const anItem = (id: number, title: string, panelName: string | null = null, fromSource = false): ItemOffered => ({
  id: `018f0000-0000-7000-8000-${String(1000 + id).padStart(12, '0')}`,
  title,
  description: null,
  panelName,
  fromSource,
});

async function suggest(
  note: NoteToFile,
  panels: readonly PanelOffered[],
  items: readonly ItemOffered[] = [],
  history: readonly FilingChoice[] = [],
): Promise<FilingSuggestion[]> {
  const answer = await suggesting.suggestFilings(note, panels, history, items, A_CONTRACT_RUN);
  // Said out loud, because a discarded answer is the one failure whose reason is otherwise only in the logs.
  if (!('suggestions' in answer)) throw new Error(`nothing usable came back: ${answer.discarded}`);
  return answer.suggestions;
}

const firstOf = (suggestions: readonly FilingSuggestion[], kind: FilingSuggestion['kind']) => suggestions.findIndex((one) => one.kind === kind);

describe('Triage', () => {
  it('has a key to ask with and a token to record its calls under', () => {
    expectAKeyAndARecord();
    // The cases below are only evidence about the version and model they ran against.
    expect(buildSuggestAFiling(aNote('a note'), [], [], [])).toMatchObject({ version: 'v1', model: 'claude-haiku-4-5' });
  });

  describe('a waiting note is offered the panel it clearly belongs on, and only where one does', () => {
    const panels = [panel(1, 'Regulatory questions'), panel(2, 'Weekend ideas')];
    const COMPLIANCE = aNote('gdpr data retention policy needs sign-off before next month’s audit', {
      title: 'Get the GDPR data retention policy signed off',
      description: 'Get the GDPR data retention policy signed off before next month’s audit.',
    });

    it('names the panel and says why, in terms of the note rather than of itself', async () => {
      const suggestions = await suggest(COMPLIANCE, panels);
      const top = suggestions[0];

      expect(top).toMatchObject({ kind: 'panel', panelId: panels[0]!.id });
      expect(top?.reason.toLowerCase()).not.toContain('i chose');
      expect(top?.reason.toLowerCase()).not.toContain('model');
    });

    it.each([
      { situation: 'fits none of them at all', note: aNote('milk, eggs, bread - stop on the way home') },
      {
        situation: 'only sits near one of them',
        note: aNote('renew my passport before the summer trip', { title: 'Renew my passport before the summer trip', description: 'Renew my passport before the summer trip.' }),
      },
    ])('offers no panel for a note that $situation', async ({ note }) => {
      expect((await suggest(note, panels)).filter((one) => one.kind === 'panel')).toEqual([]);
    });

    it('never names a panel it was not offered', async () => {
      const suggestions = await suggest(COMPLIANCE, panels);
      for (const one of suggestions) if (one.kind === 'panel') expect(panels.map((offered) => offered.id)).toContain(one.panelId);
    });
  });

  describe('a waiting note is offered the closest panel where one plausibly fits, and says how sure it is', () => {
    const panels = [panel(11, 'Suppliers'), panel(12, 'Hiring'), panel(13, 'Release planning'), panel(14, 'Customer escalations')];
    const [suppliers, hiring, release, escalations] = panels;

    it.each([
      { situation: 'documentation for what a release adds', note: 'docs for the new api endpoints', expected: release!.id },
      { situation: 'what a new starter is shown', note: 'onboarding checklist needs a bit on security training', expected: hiring!.id },
      { situation: 'customers waiting on support', note: 'support backlog keeps growing, look at it', expected: escalations!.id },
      { situation: 'a supplier’s prices', note: 'price list from bolt nv is outdated', expected: suppliers!.id },
    ])('puts the closest panel first for $situation', async ({ note, expected }) => {
      const suggestions = await suggest(aNote(note), panels);

      expect(suggestions[0]).toMatchObject({ kind: 'panel', panelId: expected });
      expect(['sure', 'likely', 'maybe']).toContain(suggestions[0]?.sureness);
    });
  });

  describe('a waiting note follows a correction recorded in the decision history', () => {
    const panels = [panel(3, 'Compliance questions'), panel(4, 'Laurens')];

    it('proposes the corrected panel for a similar note, after an override names it', async () => {
      const history: FilingChoice[] = [
        {
          kind: 'panel',
          note: 'part 11 audit trail q for validation protocol, who signs off eod',
          chosenId: panels[1]!.id,
          chosenName: 'Laurens',
          suggested: { kind: 'panel', id: panels[0]!.id, name: 'Compliance questions' },
          decidedAt: '2026-08-01T09:00:00.000Z',
        },
      ];

      // Asked five times, because a model that only sometimes names the corrected panel passes a single
      // dispatch and fails the night it does not. One after another, so a rate limit cannot pass for drift.
      const note = aNote('sign-off needed before we can close this out, who owns it');
      const first: (string | undefined)[] = [];
      for (let pass = 0; pass < 5; pass += 1) {
        const top = (await suggest(note, panels, [], history)).find((one) => one.kind === 'panel');
        first.push(top?.kind === 'panel' ? top.panelId : undefined);
      }

      expect(first).toEqual(Array(5).fill(panels[1]!.id));
    });

    /**
     * A choice of the other two ways teaches as a Panel one does ("Inbox filing suggestions: Cockpit learns only
     * from Panel filings", issue 2038): notes about one supplier were merged into its Item where a Panel was
     * suggested, so a new note about that supplier is suggested as extra information for the Item again.
     */
    it('suggests extra information for the Item again, after notes like it were merged into it over a Panel', async () => {
      const supplier = anItem(7, 'Order the new stock from Bolt NV', 'Suppliers');
      const suppliers = [panel(5, 'Suppliers'), panel(6, 'Errands')];
      const history: FilingChoice[] = ['bolt nv wants the order by friday', 'bolt nv changed their delivery address', 'bolt nv can only deliver on tuesdays'].map((note, at) => ({
        kind: 'merge' as const,
        note,
        chosenId: supplier.id,
        chosenName: supplier.title,
        suggested: { kind: 'panel' as const, id: suppliers[0]!.id, name: 'Suppliers' },
        decidedAt: `2026-08-0${at + 1}T09:00:00.000Z`,
      }));

      const note = aNote('bolt nv asked us to put the invoice number on the delivery slip');
      const first: (string | undefined)[] = [];
      for (let pass = 0; pass < 5; pass += 1) {
        const top = (await suggest(note, suppliers, [supplier], history))[0];
        first.push(top?.kind === 'merge' ? top.itemId : undefined);
      }

      expect(first).toEqual(Array(5).fill(supplier.id));
    });
  });

  /**
   * The three ways ranked against each other, on the notes the approved proof
   * of concept used. Each names the Item the note belongs with, so the answer
   * is a decision about the open Items and not about the Panels.
   */
  describe('the three ways are ranked right', () => {
    const panels = [panel(21, 'Errands'), panel(22, 'Infrastructure'), panel(23, 'Paperwork')];
    const service = anItem(1, 'Book the car in for its service', 'Errands');
    const terraform = anItem(2, 'Write the Terraform module for the new network', 'Infrastructure');
    const items = [service, terraform, anItem(3, 'Renew the home insurance', 'Paperwork')];

    it('puts extra information for an open item above a panel', async () => {
      const suggestions = await suggest(aNote('ask the garage to check the tyres too'), panels, items);

      const merge = suggestions.findIndex((one) => one.kind === 'merge' && one.itemId === service.id);
      expect(merge, JSON.stringify(suggestions)).toBeGreaterThanOrEqual(0);
      const panelAt = firstOf(suggestions, 'panel');
      if (panelAt >= 0) expect(merge).toBeLessThan(panelAt);
    });

    it('puts a sub-task of an open item first', async () => {
      const suggestions = await suggest(aNote('get the CIDR ranges from Tom'), panels, items);

      expect(suggestions[0], JSON.stringify(suggestions)).toMatchObject({ kind: 'parent', itemId: terraform.id });
    });

    it('puts a panel first for a note about neither, and suggests no merge', async () => {
      const suggestions = await suggest(aNote('renew my passport'), panels, items);

      expect(suggestions[0]?.kind, JSON.stringify(suggestions)).toBe('panel');
      expect(suggestions.some((one) => one.kind === 'merge')).toBe(false);
    });

    it('gives the reasons in Dutch for a Dutch note', async () => {
      const suggestions = await suggest(aNote('vraag de garage om ook de banden te controleren'), panels, items);

      expect(suggestions.length).toBeGreaterThan(0);
      expect(suggestions[0]?.reason, JSON.stringify(suggestions)).toMatch(/\b(de|het|een|voor|van|om|ook|banden|garage|bij)\b/i);
    });

    it('never suggests a merge into an item that comes from a source', async () => {
      const mail = anItem(4, 'Offer from the garage about the tyres', null, true);
      const suggestions = await suggest(aNote('ask the garage to check the tyres too'), panels, [mail, ...items]);

      expect(suggestions.some((one) => one.kind === 'merge' && one.itemId === mail.id)).toBe(false);
    });

    it('offers at most nine, and at most three of one way', async () => {
      const many = Array.from({ length: 12 }, (_, at) => anItem(10 + at, `Garage job number ${at}`, 'Errands'));
      const suggestions = await suggest(aNote('ask the garage to check the tyres too'), panels, many);

      expect(suggestions.length).toBeLessThanOrEqual(9);
      for (const kind of ['panel', 'parent', 'merge'] as const) expect(suggestions.filter((one) => one.kind === kind).length).toBeLessThanOrEqual(3);
    });
  });

  /**
   * A full account: 50 settled filings, 40 open items, panels showing
   * categories. Answered at all is one property; the other is what the input
   * costs, held under 8,000 tokens (the design said about 5,000; the characters of
   * a full account suggest about 6,700, which this run measures).
   */
  describe('a full account still gets a usable list inside the input it was sized for', () => {
    it('answers with a list, and reads fewer than 8,000 input tokens', async () => {
      const panels = [panel(31, 'Suppliers', ['Quotes', 'Invoices']), panel(32, 'Hiring')];
      const history: FilingChoice[] = Array.from({ length: 50 }, (_, at) => ({
        kind: 'panel' as const,
        note: `${at % 2 === 0 ? 'leverancier' : 'kandidaat'} ${at} opvolgen`,
        chosenId: panels[at % 2]!.id,
        chosenName: panels[at % 2]!.name,
        suggested: { kind: 'panel' as const, id: panels[at % 2]!.id, name: panels[at % 2]!.name },
        decidedAt: `2026-09-${String((at % 28) + 1).padStart(2, '0')}T09:00:00.000Z`,
      }));
      const items = Array.from({ length: 40 }, (_, at) => anItem(100 + at, `Open item ${at} about a supplier quote`, 'Suppliers'));

      await suggest(aNote('factuur van de leverancier klopt niet, nakijken'), panels, items, history);

      expect(lastInput).toBeLessThan(8_000);
    });
  });
});

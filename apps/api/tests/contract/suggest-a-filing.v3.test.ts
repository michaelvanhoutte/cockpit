import type Anthropic from '@anthropic-ai/sdk';
import { afterAll, describe, expect, it } from 'vitest';
import type { FilingSuggestion } from '@cockpit/shared';
import type { ItemOffered, NoteToFile, PanelOffered, SimilarNote } from '../../src/ai/index.js';
import { buildSuggestAFiling } from '../../src/ai/prompts/suggest-a-filing.v3.js';
import { companyPartOf } from '../../src/domain/addresses.js';
import { A_CONTRACT_RUN, claude, expectAKeyAndARecord } from './support/claude.js';

/**
 * The contract tier for where a waiting note could be filed ("Inbox filing
 * suggestions: the suggestion ignores where similar notes sit and what Panels
 * hold", issue 2128; an email's addresses since "Inbox filing suggestions: a
 * Gmail email's addresses are dropped when it is brought in…", issue 2168):
 * the real Claude API, the real prompt, no fake anywhere,
 * run by hand and only when named - `clean-up-a-note.v25.test.ts`'s class
 * comment says why.
 *
 * **How often the answer is right is the scoring command's** (`pnpm
 * filings:score` on a restored production copy), which this cannot replace:
 * these are the properties the prompt was written to get, on made-up notes.
 * Claude's answer is checked as read, before the job's rules (`settleFilings`).
 * The measured input is printed at the end of the run.
 */

const spent = { calls: 0, input: 0, output: 0 };
let lastInput = 0;
const suggesting = claude((_model, usage: Anthropic.Usage) => {
  spent.calls += 1;
  spent.input += usage.input_tokens;
  spent.output += usage.output_tokens;
  lastInput = usage.input_tokens + (usage.cache_read_input_tokens ?? 0) + (usage.cache_creation_input_tokens ?? 0);
});
afterAll(() => console.log(`suggest-a-filing.v3: ${JSON.stringify(spent)}`));

function aNote(capturedMessage: string, title = capturedMessage): NoteToFile {
  return { capturedMessage, title, description: null };
}

const panel = (id: number, name: string, dashboard: string, holds: string[] = []): PanelOffered => ({
  id: `018f0000-0000-7000-8000-${String(id).padStart(12, '0')}`,
  name,
  dashboard,
  categories: [],
  holds,
});
const anItem = (id: number, title: string, panelName: string | null = null): ItemOffered => ({
  id: `018f0000-0000-7000-8000-${String(1000 + id).padStart(12, '0')}`,
  title,
  description: null,
  panelName,
  fromSource: false,
});

async function suggest(
  note: NoteToFile,
  panels: readonly PanelOffered[],
  similar: readonly SimilarNote[] = [],
  items: readonly ItemOffered[] = [],
  addresses: readonly string[] = [],
): Promise<FilingSuggestion[]> {
  // The weighed list is the similar notes counted once each, as the lookup counts them with no time between.
  const votes = new Map<string, number>();
  for (const one of similar) for (const id of one.panelIds) votes.set(id, (votes.get(id) ?? 0) + 1);
  const total = [...votes.values()].reduce((sum, count) => sum + count, 0);
  const lookup = [...votes].sort((a, b) => b[1] - a[1]).map(([panelId, count]) => ({ panelId, share: count / total }));
  // The note's addresses with nothing filed from them yet: the store's read for an email from somebody new.
  const seen = addresses.map((address) => ({ address, company: companyPartOf(address), panelIds: [] }));
  const companies = [...new Set(seen.flatMap((one) => (one.company ? [one.company] : [])))].map((company) => ({ company, panelIds: [] }));
  const answer = await suggesting.suggestFilings(note, { panels, similar, lookup, addresses: seen, companies, items }, A_CONTRACT_RUN);
  if (!('suggestions' in answer)) throw new Error(`nothing usable came back: ${answer.discarded}`);
  return answer.suggestions;
}

const firstPanel = (list: readonly FilingSuggestion[]) => list.find((one) => one.kind === 'panel');

describe('Triage', () => {
  it('has a key to ask with and a token to record its calls under', () => {
    expectAKeyAndARecord();
    expect(buildSuggestAFiling(aNote('a note'), { panels: [], similar: [], lookup: [], addresses: [], companies: [], items: [] })).toMatchObject({
      version: 'v3',
      model: 'claude-sonnet-5-5',
    });
  });

  describe('an email from a company is offered the Panel named after it, before anything from it was filed', () => {
    it('names Cubigo among the Panels for an email from @cubigo.com whose words name no customer', async () => {
      const cubigo = panel(41, 'Cubigo', 'Customers', ['Kick-off for the resident app']);
      // Six Panels, so naming three is a choice: Cubigo has to be picked, not merely left in.
      const panels = [
        panel(42, 'Day to day', 'Work', ['Expense report for October', 'Call the accountant back']),
        panel(43, 'Acme', 'Customers', ['Renewal of the Acme licence']),
        cubigo,
        panel(44, 'Hiring', 'Work', ['Book interviews for the backend role']),
        panel(45, 'Reading', 'Learning', ['Shape Up']),
        panel(46, 'Weekend ideas', 'Home', ['Cycle to Bruges']),
      ];

      const list = await suggest(aNote('Can we move our Thursday call to Friday at 10?', 'Move the Thursday call to Friday'), panels, [], [], ['bart@cubigo.com']);

      expect(list.filter((one) => one.kind === 'panel').map((one) => (one.kind === 'panel' ? one.panelId : null)), JSON.stringify(list)).toContain(cubigo.id);
    });
  });

  describe('a waiting note is offered the Panel it belongs on, with three ranked and none made up', () => {
    const panels = [panel(1, 'Regulatory questions', 'Work', ['Is the audit trail Part 11 compliant?']), panel(2, 'Weekend ideas', 'Home', ['Cycle to Bruges']), panel(3, 'Groceries', 'Home', ['Oat milk'])];

    it('names the Panel first and says why, in terms of the note rather than of itself, and names only Panels offered', async () => {
      const list = await suggest(aNote('gdpr data retention policy needs sign-off before next month’s audit'), panels);

      expect(firstPanel(list)).toMatchObject({ panelId: panels[0]!.id });
      expect(firstPanel(list)?.reason.toLowerCase()).not.toContain('i chose');
      expect(list.filter((one) => one.kind === 'panel')).toHaveLength(3);
      for (const one of list) if (one.kind === 'panel') expect(panels.map((offered) => offered.id)).toContain(one.panelId);
    });

    it('gives the reasons in Dutch for a Dutch note', async () => {
      const list = await suggest(aNote('vraag de garage om ook de banden te controleren'), [panel(4, 'Klusjes', 'Thuis', ['Auto naar de keuring']), ...panels]);

      expect(firstPanel(list)?.reason, JSON.stringify(list)).toMatch(/\b(de|het|een|voor|van|om|ook|banden|garage|bij|auto)\b/i);
    });
  });

  describe('two Panels of one name are told apart by what they hold and where similar notes sit', () => {
    const homeTasks = panel(11, 'Tasks', 'Home', ['Fix the gutter', 'Call the plumber about the boiler']);
    const hiringTasks = panel(12, 'Tasks', 'Hiring', ['Send the offer letter to Anna', 'Book interviews for the backend role']);

    it('puts the Hiring Tasks first for a hiring note', async () => {
      const list = await suggest(aNote('schedule a second interview with the data engineer candidate'), [homeTasks, hiringTasks], [
        { title: 'Book interviews for the backend role', panelIds: [hiringTasks.id] },
      ]);

      expect(firstPanel(list), JSON.stringify(list)).toMatchObject({ panelId: hiringTasks.id });
    });
  });

  describe('a note is filed by what kind of thing it is, read from the words captured, not only its topic', () => {
    const toRead = panel(21, 'To read', 'Learning', ['The bitter lesson (incompleteideas.net)', 'Attention is all you need']);
    const agentsWork = panel(22, 'Agents', 'Work', ['Write the eval harness for the triage agent', 'Fix the retry loop in the planner']);

    it('puts an article about agents on the reading Panel, though its title reads like the work', async () => {
      const list = await suggest(aNote('nice read for later https://www.example.com/building-effective-agents', 'Building effective agents'), [agentsWork, toRead], [
        { title: 'Write the eval harness for the triage agent', panelIds: [agentsWork.id] },
        { title: 'The bitter lesson (incompleteideas.net)', panelIds: [toRead.id] },
      ]);

      expect(firstPanel(list), JSON.stringify(list)).toMatchObject({ panelId: toRead.id });
    });
  });

  describe('an open Item is named only where the note plainly belongs with it', () => {
    const panels = [panel(31, 'Errands', 'Home', ['Renew the passport']), panel(32, 'Infrastructure', 'Work', ['Patch the VPN gateway'])];
    const terraform = anItem(1, 'Write the Terraform module for the new network', 'Infrastructure');

    it('names a sub-task of the open Item it is part of', async () => {
      const list = await suggest(aNote('get the CIDR ranges from Tom for the new network module'), panels, [], [terraform, anItem(2, 'Renew the home insurance', 'Errands')]);

      expect(list.some((one) => one.kind === 'parent' && one.itemId === terraform.id), JSON.stringify(list)).toBe(true);
    });

    it('names no Item for a note about none of them', async () => {
      const list = await suggest(aNote('renew my passport'), panels, [], [terraform]);

      expect(list.filter((one) => one.kind !== 'panel'), JSON.stringify(list)).toEqual([]);
    });
  });

  describe('a full account still gets a usable answer inside the input it was sized for', () => {
    it('answers, and reads fewer than 8,000 input tokens', async () => {
      const titles = (word: string) => Array.from({ length: 6 }, (_, at) => `${word} follow-up number ${at} with a longer title than most`);
      const panels = Array.from({ length: 30 }, (_, at) => panel(100 + at, `Panel ${at}`, `Dashboard ${at % 5}`, titles(`topic ${at}`)));
      const similar = Array.from({ length: 25 }, (_, at) => ({ title: `topic ${at} follow-up from last week, a note of ordinary length`, panelIds: [panels[at]!.id] }));
      const items = Array.from({ length: 40 }, (_, at) => anItem(100 + at, `Open item ${at} about a supplier quote`, 'Panel 1'));

      await suggest(aNote('factuur van de leverancier klopt niet, nakijken'), panels, similar, items);

      expect(lastInput).toBeLessThan(8_000);
    });
  });
});

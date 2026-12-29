import { afterAll, describe, expect, it } from 'vitest';
import type { MergeBrief, ReplyBrief } from '../../src/ai/index.js';
import type { NoteToFile } from '../../src/ai/index.js';
import { readItemsTool } from '../../src/assistant/read-items.js';
import type { PlaceTreeWorkspace } from '../../src/domain/spoken-path.js';
import { A_CONTRACT_RUN, claude, hasAKey } from './support/claude.js';

/**
 * The contract tier's check on Claude: **one call per prompt, on an ordinary
 * note, asserting only that the answer parses into that prompt's result** - the
 * request is accepted and what comes back is what the code reads. It runs on
 * every contract run, a pull request touching the AI layer and the weekly one
 * alike, because it is about five calls (`.github/workflows/contract.yml`). A
 * red check here means the API or the parsing moved, never the model's
 * judgement: what each prompt is held to is the behaviour suite beside it
 * (`clean-up-a-note.v26.test.ts` and the others), which runs only when it is
 * named and costs about a hundred calls.
 *
 * **Every prompt in `src/ai/prompts/` has a check here, named by its versioned
 * file** (`scripts/lib/contract-selection.test.mjs`), so a prompt added or
 * moved to a new version without one fails `pnpm test:scripts`.
 */

const spent = { calls: 0, input: 0, cacheRead: 0, cacheWrite: 0, output: 0 };
const asking = claude((_model, usage) => {
  spent.calls += 1;
  spent.input += usage.input_tokens;
  spent.cacheRead += usage.cache_read_input_tokens ?? 0;
  spent.cacheWrite += usage.cache_creation_input_tokens ?? 0;
  spent.output += usage.output_tokens;
});
afterAll(() => console.log(`one-call: ${JSON.stringify(spent)}`));

const NOTE = 'call the dentist tomorrow to book a check-up';
const PANELS = [
  { id: '018f0000-0000-7000-8000-000000000001', name: 'Errands' },
  { id: '018f0000-0000-7000-8000-000000000002', name: 'Work' },
];
const TREE: PlaceTreeWorkspace[] = [
  {
    id: 'home',
    name: 'Home',
    dashboards: [{ id: 'home-day', name: 'Day to day', panels: [{ id: 'errands', name: 'Errands', kind: 'items' }] }],
  },
];

describe('Capture', () => {
  hasAKey();

  it('clean-up-a-note.v26 answers with a proposal, not a discard', async () => {
    const answer = await asking.cleanUpNote(NOTE, [], null, { date: '2026-10-13', weekday: 'Tuesday' }, A_CONTRACT_RUN);
    expect(answer, JSON.stringify(answer)).toHaveProperty('proposal');
  });

  it('resolve-a-place.v1 answers with the places it read', async () => {
    const answer = await asking.resolvePlace('for home, errands', TREE, A_CONTRACT_RUN);
    expect(answer, JSON.stringify(answer)).toHaveProperty('named');
  });
});

describe('Capture', () => {
  hasAKey();

  it('summarise-a-page.v1 answers with a page, or with that it cannot be read', async () => {
    const answer = await asking.summarisePage('https://example.com/', '', A_CONTRACT_RUN);
    expect(answer, JSON.stringify(answer)).toSatisfy((read: object) => 'page' in read || 'notReadable' in read);
  });
});

describe('Reading digest', () => {
  hasAKey();

  it('split-a-newsletter.v1 answers with stories, not a discard', async () => {
    const answer = await asking.splitNewsletter(
      {
        name: 'Data Notes',
        subject: 'Data Notes: two charts that lied',
        text: 'Why a log scale hid the real outage [1]. A dashboard showed a small dip; on a plain scale it was a third of all requests.\n\nA leaked key in a notebook [2]. The team found it by searching for a pattern.',
        links: ['https://example.com/log-scale', 'https://example.com/leaked-key'],
      },
      A_CONTRACT_RUN,
    );
    expect(answer, JSON.stringify(answer)).toHaveProperty('stories');
  });

  it('choose-stories.v3 answers with a choice for every new story, not a discard', async () => {
    const answer = await asking.chooseStories(
      {
        wants: 'practical experience with coding agents',
        atMost: 2,
        outsideAtMost: 1,
        categories: ['AI agents', 'Security'],
        earlier: 1,
        liked: ['A kit that keeps agent shells apart'],
        disliked: ['A startup raises a round'],
        stories: [
          { title: 'A sandbox for agent shells', summary: null },
          { title: 'Agents get a safer shell', summary: 'A kit runs every command an agent issues in a sandbox.' },
          { title: 'A leaked key in a notebook', summary: 'The team found it by searching for a pattern.' },
        ],
      },
      A_CONTRACT_RUN,
    );
    expect(answer, JSON.stringify(answer)).toHaveProperty('entries');
  });

  it('suggest-places.v1 answers with places, not a discard', async () => {
    const answer = await asking.suggestPlaces(
      { wants: 'practical experience with coding agents', listed: [{ name: 'Hacker News', address: 'https://news.ycombinator.com/' }] },
      A_CONTRACT_RUN,
    );
    expect(answer, JSON.stringify(answer)).toHaveProperty('places');
  });

  it('summarise-a-story.v2 fetches a public article and answers with its summary in plain words', async () => {
    // A fetch that fails (as Haiku 5.5's did through dynamic filtering) answers `notReadable`, so a summary is what proves the fetch ran.
    const answer = await asking.summariseAStory('https://ladybird.org/posts/alpha/', A_CONTRACT_RUN);
    expect(answer, JSON.stringify(answer)).toHaveProperty('summary');
  });
});

describe('Triage', () => {
  hasAKey();

  it('suggest-a-filing.v3 answers with a list of suggestions, not a discard', async () => {
    const note: NoteToFile = { capturedMessage: NOTE, title: 'Book a dentist check-up', description: null };
    const panels = PANELS.map((panel) => ({ ...panel, dashboard: 'Home', categories: [], holds: [] }));
    const answer = await asking.suggestFilings(note, { panels, similar: [], lookup: [], addresses: [], companies: [], items: [] }, A_CONTRACT_RUN);
    expect(answer, JSON.stringify(answer)).toHaveProperty('suggestions');
  });
});

describe('Agents', () => {
  hasAKey();

  it('restate-an-item.v2 answers with the item restated, not a discard', async () => {
    const answer = await asking.restateAnItem(
      { title: 'Mail the corrected invoice for September', description: 'The VAT number on the first one was wrong.' },
      A_CONTRACT_RUN,
    );
    expect(answer, JSON.stringify(answer)).toHaveProperty('restated');
  });

  it('label-an-ask.v1 answers with a label, not a discard', async () => {
    const answer = await asking.labelAnAsk(
      { line: 'scope this feature:', request: 'Let a Filter panel show what is due next week', labels: [] },
      A_CONTRACT_RUN,
    );
    expect(answer, JSON.stringify(answer)).toHaveProperty('label');
  });
});

describe('Triage', () => {
  hasAKey();

  it('draft-a-reply.v1 answers with a body, not a discard', async () => {
    const brief: ReplyBrief = {
      title: 'Plan a dinner with Steven Noels',
      description: 'Tuesday or Thursday evening, in Ghent',
      points: 'Thursday works for me, only after 8pm',
      messages: [{ by: 'them', from: 'Steven Noels', at: '2026-10-01T08:00:00.000Z', text: 'Shall we have dinner again? Tuesday or Thursday?' }],
    };
    const answer = await asking.writeAReply(brief, A_CONTRACT_RUN);
    expect(answer, JSON.stringify(answer)).toHaveProperty('body');
  });

  it('merge-items.v1 answers with a description, not a discard', async () => {
    const brief: MergeBrief = {
      title: 'Make dentist appointment',
      description: null,
      words: ['Make dentist appointment', 'Dr. Peeters, before March', 'make sure I use the Ghent dentist'],
      held: 3,
    };
    const answer = await asking.mergeItems(brief, A_CONTRACT_RUN);
    expect(answer, JSON.stringify(answer)).toHaveProperty('description');
  });

  it('tidy-a-description.v1 answers with a description, not a discard', async () => {
    const answer = await asking.tidyADescription({ title: 'Pay the rent', description: 'pay the rent before friday' }, A_CONTRACT_RUN);
    expect(answer, JSON.stringify(answer)).toHaveProperty('description');
  });

  it('rewrite-a-description.v1 answers with a description, not a discard', async () => {
    const description = 'Pay the rent before friday.\n\n## Ferry\n\nBook the ferry for the 7:45 boat.';
    const answer = await asking.rewriteADescription({ title: 'Pay the rent', description }, A_CONTRACT_RUN);
    expect(answer, JSON.stringify(answer)).toHaveProperty('description');
  });

  it('propose-a-split.v3 answers with cards, not a discard', async () => {
    const answer = await asking.proposeASplit(
      {
        title: 'Things for the weekend',
        blocks: [
          { id: 'p0', kind: 'paragraph', text: 'Pay the rent before Friday.' },
          { id: 'p1', kind: 'paragraph', text: 'Book the ferry to Texel for the 07:45 boat.' },
        ],
      },
      A_CONTRACT_RUN,
    );
    expect(answer, JSON.stringify(answer)).toHaveProperty('cards');
  });
});

describe('Assistant', () => {
  hasAKey();

  it('assistant.v6 answers with words or a lookup, and says what it cost', async () => {
    const heard: string[] = [];
    const costs: number[] = [];
    const answer = await asking.answer({
      accountName: A_CONTRACT_RUN.accountName,
      said: [{ replyPosition: 1, role: 'person', content: [{ type: 'text', text: 'Say hello in one word.' }] }],
      tools: [readItemsTool],
      last: false,
      heard: (_block, text) => heard.push(text),
      cost: async (dollars) => void costs.push(dollars),
      signal: new AbortController().signal,
    });
    expect(answer, JSON.stringify(answer)).toMatchObject({ ended: 'done', content: [{ type: 'text', text: heard.join('') }] });
    expect(costs).toEqual([expect.any(Number)]);
  });
});

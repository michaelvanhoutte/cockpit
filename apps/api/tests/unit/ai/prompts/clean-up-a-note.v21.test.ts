import { describe, expect, it } from 'vitest';
import { NOTE_MARKER } from '@cockpit/connector-teams';
import { GUIDANCE_FAITHFUL_TEXT } from '@cockpit/shared';
import { buildCleanUpANote, EMAIL_SUBJECT_MARKER } from '../../../../src/ai/prompts/clean-up-a-note.v21.js';
import type { DecisionHistoryEntry } from '../../../../src/domain/decision-history.js';
import type { TextCorrectionEntry, WhatStood } from '../../../../src/domain/text-corrections.js';

/**
 * L1: rendering the two sections is a pure decision over already-derived,
 * already-windowed values - the derivation itself is `deriveWhatStood`/
 * `deriveWhatStoodForPrompt` (tests/unit/domain/text-corrections.test.ts),
 * and what the store reads and hands to this prompt is proved against a real
 * store in apps/api/tests/integration/http/note-cleanup.test.ts ("Cap the
 * text-learning prompt to the last 30 days, and drop rules and pinned
 * examples as inputs", issue 451).
 */

const A_STOOD_SAMPLE: WhatStood = { proposedTotal: 10, correctedTotal: 2, sample: ['A title that stood'] };

function systemFor(corrections: readonly TextCorrectionEntry[], stood: WhatStood | null): string {
  return whole(buildCleanUpANote({ panels: [], history: [], recentlyCaptured: [] }, corrections, stood, null));
}

/** The system prompt as the model reads it, its three parts in order. */
function whole(prompt: ReturnType<typeof buildCleanUpANote>): string {
  return [prompt.system.instructions, prompt.system.stable, prompt.system.recent].join('\n\n');
}

const A_CORRECTION: TextCorrectionEntry = {
  itemId: 'item-1',
  capturedMessage: 'novi bellen over de levering',
  proposedTitle: 'Novi bellen over de levering',
  proposedDescription: null,
  settledTitle: 'Novy bellen over de levering',
  settledDescription: null,
  recordedAt: '2026-09-09T10:00:00.000Z',
};

const A_DECISION: DecisionHistoryEntry = {
  capturedMessage: 'gdpr retention question for legal',
  itemTitle: 'Ask legal about GDPR retention',
  proposedPanelId: 'panel-2',
  proposedPanelName: 'Contracts',
  proposedPanelReason: 'a legal question',
  chosenPanelId: 'panel-2',
  chosenPanelName: 'Contracts',
  decidedAt: '2026-09-01T09:00:00.000Z',
};

describe('Capture', () => {
  /**
   * Issue 584: the part of what a proposal is told that no account and no
   * note changes has to come first and read identically every time, or no two
   * calls can share it at the cache rate. Checked across an account with
   * nothing and one with something in every input, since any one input
   * leaking into it would be enough to split it.
   */
  describe('what a proposal is told reads the same for every account, until its own record begins', () => {
    const built = [
      // An account with nothing yet.
      buildCleanUpANote({ panels: [], history: [], recentlyCaptured: [] }, [], null, null),
      // An account with something in every input.
      buildCleanUpANote(
        { panels: [{ id: 'panel-2', name: 'Legal questions' }], history: [A_DECISION], recentlyCaptured: ['still waiting to be filed'] },
        [A_CORRECTION],
        A_STOOD_SAMPLE,
        null,
      ),
    ];

    it('opens with the same rules and worked examples, whatever the account has', () => {
      expect(built[1]!.system.instructions).toBe(built[0]!.system.instructions);
      expect(built[0]!.system.instructions).toContain('Examples.');
      expect(built[0]!.system.instructions).toContain('Note: call jan');
    });

    it("carries each of the account's own panels, history, captures and corrections after the rules", () => {
      const { instructions, stable, recent } = built[1]!.system;
      for (const own of ['Legal questions', 'gdpr retention question', 'Novy bellen over de levering', 'A title that stood']) {
        expect(stable).toContain(own);
        expect(instructions).not.toContain(own);
      }
      expect(recent).toContain('still waiting to be filed');
      expect(instructions).not.toContain('still waiting to be filed');
    });
  });

  describe('What a proposal reads about how this account writes', () => {
    it('carries nothing at all, rather than a placeholder, when the account has neither corrections nor what stood', () => {
      const system = systemFor([], null);
      expect(system).not.toContain('Corrections');
      expect(system).not.toContain('What stood');
      // Never claims evidence exists with nothing following it - neither in
      // the section's own intro nor in the fixed rules ahead of it.
      expect(system).not.toContain('you have proposed in the last 30 days');
      expect(system).not.toContain('were received');
    });

    it('introduces the evidence it carries, only once it actually carries some', () => {
      const correction: TextCorrectionEntry = {
        itemId: 'item-1',
        capturedMessage: 'bel novy',
        proposedTitle: 'Call Novy',
        proposedDescription: null,
        settledTitle: 'Novy bellen',
        settledDescription: null,
        recordedAt: '2026-09-09T10:00:00.000Z',
      };
      expect(systemFor([correction], null)).toContain('you have proposed in the last 30 days');
      expect(systemFor([], A_STOOD_SAMPLE)).toContain('you have proposed in the last 30 days');
    });

    it('renders a correction naming both what was proposed and what was settled on', () => {
      const correction: TextCorrectionEntry = {
        itemId: 'item-1',
        capturedMessage: 'bel novy',
        proposedTitle: 'Call Novy',
        proposedDescription: null,
        settledTitle: 'Novy bellen',
        settledDescription: null,
        recordedAt: '2026-09-09T10:00:00.000Z',
      };

      const system = systemFor([correction], null);

      expect(system).toContain('bel novy');
      expect(system).toContain('Call Novy');
      expect(system).toContain('Novy bellen');
    });

    it('renders every correction handed to it, with no cap of its own - the caller already windowed them', () => {
      const corrections = Array.from({ length: 60 }, (_, i) => ({
        itemId: `item-${i}`,
        capturedMessage: `correction ${i}`,
        proposedTitle: 'Proposed',
        proposedDescription: null,
        settledTitle: `Settled ${i}`,
        settledDescription: null,
        recordedAt: `2026-02-${String((i % 28) + 1).padStart(2, '0')}T00:00:00.000Z`,
      }));

      const system = systemFor(corrections, null);

      for (const correction of corrections) expect(system).toContain(correction.settledTitle);
    });

    it('renders the ratio and a sample of what stood, when the caller hands one in', () => {
      const system = systemFor([], A_STOOD_SAMPLE);

      expect(system).toContain('2 of 10 proposed texts were corrected');
      expect(system).toContain('A title that stood');
    });
  });

  /**
   * The note is Markdown, and the message keeps what it uses ("Keep a note's
   * formatting when Cockpit rewrites it", issue 756). Whether the model
   * obeys is the contract tier's; this holds that the prompt says it.
   */
  describe("every reading is told to keep the note's formatting", () => {
    it('says so, without allowing headings or bullets the note lacks', () => {
      const { instructions } = buildCleanUpANote({ panels: [], history: [], recentlyCaptured: [] }, [], null, null).system;

      expect(instructions).toContain('keep them on the same words in the message');
      expect(instructions).toContain('no headings and no bullet points unless the note itself was a list');
      expect(instructions).toContain('keep its items as that list, one to a line');
    });
  });

  /**
   * "Read a priority you say when you capture" (issue 1076). Whether the model
   * obeys is not testable below the browser and is not held anywhere; this
   * holds that the prompt asks for it, and what shape the answer may take.
   */
  describe('every reading is told to take a priority only from words the note says', () => {
    const prompt = buildCleanUpANote({ panels: [], history: [], recentlyCaptured: [] }, [], null, null);

    it('asks for a stated priority, forbids reading tone, and takes the words it read out of the title', () => {
      const { instructions } = prompt.system;

      expect(instructions).toContain('"urgent"');
      expect(instructions).toContain('"no rush"');
      expect(instructions).toContain('Never read one from tone');
      expect(instructions).toContain('where the note says nothing about its priority, leave the priority out');
      expect(instructions).toContain('leave the words you read it from out of the title; the message keeps them');
    });

    it('lets the answer carry a priority of low, normal or high, and leave it out', () => {
      const schema = prompt.schema as { properties: Record<string, { enum?: string[] }>; required: string[] };

      expect(schema.properties.priority?.enum).toEqual(['low', 'normal', 'high']);
      expect(schema.required).not.toContain('priority');
    });
  });

  /**
   * "Item Next action: a captured note's next step stays buried in its text"
   * (issue 1791). Whether the model obeys is the contract tier's; this holds
   * that the prompt asks for a next step only from words that state one, and
   * that the answer may leave it out.
   */
  describe('every reading is told to take a next action only from words the note says', () => {
    const prompt = buildCleanUpANote({ panels: [], history: [], recentlyCaptured: [] }, [], null, null);

    it('asks for a stated next step, forbids making one up, and says the language and the length', () => {
      const { instructions } = prompt.system;

      expect(instructions).toContain('give that as its next action');
      expect(instructions).toContain('Never make one up from what the work usually needs');
      expect(instructions).toContain('where the note states no next step, leave the next action out');
      expect(instructions).toContain('in the language named above, at most 200 characters');
    });

    it('lets the answer carry a next action and leave it out', () => {
      const schema = prompt.schema as { properties: Record<string, { type?: string }>; required: string[] };

      expect(schema.properties.nextAction?.type).toBe('string');
      expect(schema.required).not.toContain('nextAction');
    });
  });

  /**
   * "Propose the closest Panel at capture, and draw a less certain one dashed"
   * (issue 1107). Whether the model then names the closest Panel is the
   * contract tier's; this holds that it is asked to, and how sure it is.
   */
  describe('every reading is told to name the closest panel, and how sure it is', () => {
    const prompt = buildCleanUpANote({ panels: [{ id: 'panel-2', name: 'Legal questions' }], history: [], recentlyCaptured: [] }, [], null, null);

    it('asks for the closest panel wherever one plausibly fits, and none only where none does', () => {
      const { instructions } = prompt.system;

      expect(instructions).toContain('Name the closest panel wherever one plausibly fits');
      expect(instructions).toContain('Name none only for a note that fits none of the panels at all');
      expect(instructions).not.toContain('a panel is not owed a note merely for being the closest match');
    });

    it('makes the answer say clear or closest beside every panel it names', () => {
      const panel = (prompt.schema as { properties: { panel: { properties: Record<string, { enum?: string[] }>; required: string[] } } })
        .properties.panel;

      expect(panel.properties.fit?.enum).toEqual(['clear', 'closest', '']);
      expect(panel.required).toContain('fit');
    });
  });
  /**
   * "Read a due date you say when you capture, on your own calendar" (issue
   * 1077). Whether the model counts the days right is the contract tier's;
   * this holds that it is told the day, and asked for a date only then.
   */
  describe('a due date is asked for only where the day the note was captured on is known', () => {
    const ROUTING_NONE = { panels: [], history: [], recentlyCaptured: [] };
    const withADay = buildCleanUpANote(ROUTING_NONE, [], null, { date: '2026-10-13', weekday: 'Tuesday' });
    const withNone = buildCleanUpANote(ROUTING_NONE, [], null, null);

    it.each([
      { situation: 'the day is known', prompt: withADay, told: 'Captured on: Tuesday 2026-10-13', asked: true },
      { situation: 'no day is known', prompt: withNone, told: 'Captured on: (not known', asked: false },
    ])('when $situation', ({ prompt, told, asked }) => {
      const schema = prompt.schema as { properties: Record<string, unknown>; required: string[] };

      expect(prompt.system.recent).toContain(told);
      expect('dueDate' in schema.properties).toBe(asked);
      expect(schema.required).not.toContain('dueDate');
    });

    it('drops a time, leaves an unclear day out, and takes the words it read out of the title', () => {
      const { instructions } = withADay.system;

      expect(instructions).toContain('give the day alone');
      expect(instructions).toContain('"end of the month"');
      expect(instructions).toContain('leave the due date out');
      // The day itself is never in the part every note shares.
      expect(withNone.system.instructions).toBe(instructions);
    });
  });

  /**
   * "File a capture on the panels you name, read from the spoken path" (issue
   * 1116). The clean-up reads only the words saying where the note goes; which
   * places they mean is a second call's (`resolve-a-place.v1`). Whether the
   * model lifts the right words out is the contract tier's.
   */
  describe('a reading lifts out the words saying where the note goes, and is shown no workspace', () => {
    const prompt = buildCleanUpANote({ panels: [], history: [], recentlyCaptured: [] }, [], null, null);

    it('shows no workspace, and asks for the place words or none', () => {
      const schema = prompt.schema as { properties: Record<string, unknown>; required: string[] };

      expect(whole(prompt)).not.toContain('Workspaces:');
      expect('workspace' in schema.properties).toBe(false);
      expect('place' in schema.properties).toBe(true);
      expect(schema.required).not.toContain('place');
      expect(prompt.system.instructions).toContain('where the note says nothing about where it goes, leave the place out');
    });

    it('takes every word it used - priority, date and place - out of the title, and keeps them in the message', () => {
      const { instructions } = prompt.system;
      const rules = {
        priority: 'leave the words you read it from out of the title; the message keeps them',
        'due date': 'leave the words you read it from out of the title; the message keeps them',
        place: 'leave its words out of the title; the message keeps them',
      };

      for (const [field, leave] of Object.entries(rules)) {
        const sentence = instructions.split('\n').find((line) => line.includes(`Once you have read a ${field}`));
        expect(sentence, `the rule for the ${field}`).toContain(leave);
      }
    });
  });

  /**
   * "Cut what cleaning up a captured note costs" (issue 887): consecutive
   * captures read back at the cache rate whatever they share from the start,
   * so what changes least has to come first and read identically. The cache
   * itself is the contract tier's; this holds the order the prompt is built in.
   */
  describe('what a reading is told runs from what changes least to what changes most', () => {
    const ROUTING = {
      panels: [{ id: 'panel-2', name: 'Legal questions' }],
      history: [A_DECISION],
      recentlyCaptured: ['still waiting to be filed'],
    };
    const ANOTHER_DECISION: DecisionHistoryEntry = {
      ...A_DECISION,
      capturedMessage: 'vendor invoice query',
      decidedAt: '2026-09-02T09:00:00.000Z',
    };
    const ANOTHER_CORRECTION: TextCorrectionEntry = { ...A_CORRECTION, itemId: 'item-2', capturedMessage: 'mail priya' };
    const base = buildCleanUpANote(ROUTING, [A_CORRECTION], A_STOOD_SAMPLE, null).system;

    it('two captures with the same history and corrections and different recent notes are identical up to the recent notes', () => {
      const later = buildCleanUpANote({ ...ROUTING, recentlyCaptured: ['another one waiting'] }, [A_CORRECTION], A_STOOD_SAMPLE, null).system;

      expect(later.instructions).toBe(base.instructions);
      expect(later.stable).toBe(base.stable);
      expect(later.recent).not.toBe(base.recent);
      expect(base.stable).not.toContain('still waiting to be filed');
    });

    it('a filing added to the history changes it and what follows, and leaves the rules and the Panels alone', () => {
      const filed = buildCleanUpANote({ ...ROUTING, history: [A_DECISION, ANOTHER_DECISION] }, [A_CORRECTION], A_STOOD_SAMPLE, null).system;
      const untilTheHistory = base.stable.slice(0, base.stable.indexOf('Decision history'));

      expect(filed.instructions).toBe(base.instructions);
      expect(untilTheHistory).toContain('Legal questions');
      expect(filed.stable.startsWith(untilTheHistory)).toBe(true);
      expect(filed.stable).not.toBe(base.stable);
      expect(filed.stable).toContain('vendor invoice query');
    });

    it('a correction added changes the corrections and what follows, and leaves the rules and the history alone', () => {
      const corrected = buildCleanUpANote(ROUTING, [A_CORRECTION, ANOTHER_CORRECTION], A_STOOD_SAMPLE, null).system;
      const untilTheCorrections = base.stable.slice(0, base.stable.indexOf('You are also given this account'));

      expect(corrected.instructions).toBe(base.instructions);
      expect(untilTheCorrections).toContain('gdpr retention question');
      expect(corrected.stable.startsWith(untilTheCorrections)).toBe(true);
      expect(corrected.stable).not.toBe(base.stable);
      expect(corrected.stable).toContain('mail priya');
      expect(corrected.recent).toBe(base.recent);
    });

    it('an account with no history and no corrections is sent no empty block, and no heading over nothing', () => {
      const bare = buildCleanUpANote({ panels: [], history: [], recentlyCaptured: [] }, [], null, null).system;

      for (const part of Object.values(bare)) expect(part.trim()).not.toBe('');
      expect(bare.stable).not.toContain('Corrections');
      expect(bare.stable).not.toContain('What stood');
    });
  });

  /**
   * The Teams connector stores a person's note inside the captured message
   * after a marker line, and the prompt has to quote that same line to tell
   * the sender's words from the person's ("Read the note you type when you save
   * a Teams message to Cockpit", issue 1340). Held here because the two live in
   * packages that may not import each other.
   */
  describe("the reading knows the line a Teams save puts before the person's own words", () => {
    it('quotes the marker the Teams connector writes, in the rules every account shares', () => {
      const { instructions } = buildCleanUpANote({ panels: [], history: [], recentlyCaptured: [] }, [], null, null).system;

      expect(instructions).toContain(`"${NOTE_MARKER}"`);
    });

    it("says the person's words win and the sender's still count for what the person left unsaid", () => {
      const { instructions } = buildCleanUpANote({ panels: [], history: [], recentlyCaptured: [] }, [], null, null).system;

      expect(instructions).toContain("the person's words decide it");
      expect(instructions).toContain("Where the person's words say nothing about a field, the sender's words still decide it");
    });
  });

  /**
   * An email Item is read with its subject as the first line of the note
   * ("Mail Items: an email whose only text is a phone signature is titled with that signature…", issue 1836); what builds that note is `noteAsRead`
   * (tests/unit/ai/note-texts.test.ts). Held here is that the rules every
   * account shares tell the model what that first line is.
   */
  describe('the reading adds no action the note does not state, and takes words about saving the note as no part of the work', () => {
    const empty = { panels: [], history: [], recentlyCaptured: [] };
    const instructionsFor = (one: string) => buildCleanUpANote(empty, [], null, null).system.instructions.includes(one);

    it('says so in the rules every account shares, beside the title rule ("Capture reading: a note that names a thing, like Categorie: Natuur, is retitled as a task", issue 1984)', () => {
      const { instructions } = buildCleanUpANote(empty, [], null, null).system;

      expect(instructions).toContain('never add an action the note does not state');
      expect(instructions).toContain('"Categorie: Natuur" stays "Categorie: Natuur"');
      expect(instructions).toContain('"bel jan morgen" is still "Jan bellen"');
      expect(instructions).toContain('Words asking for the note itself to be saved');
      expect(instructions).toContain('"zet in Cockpit"');
      expect(instructions).toContain('leave them out of the title, the message and the next action');
      expect(instructions).toContain('"maak een afspraak bij de tandarts") stays');
    });

    it('keeps both sentences out of what an account or a note changes', () => {
      const withOwn = buildCleanUpANote({ panels: [{ id: 'p', name: 'Quiz' }], history: [], recentlyCaptured: ['x'] }, [], null, null);

      for (const sentence of ['never add an action the note does not state', 'Words asking for the note itself to be saved']) {
        expect(instructionsFor(sentence)).toBe(true);
        expect(withOwn.system.stable).not.toContain(sentence);
        expect(withOwn.system.recent).not.toContain(sentence);
      }
    });
  });

  describe("the reading knows an email's first line is its subject", () => {
    it("says the subject is the sender's own name for the email, read with the text, in the rules every account shares", () => {
      const { instructions } = buildCleanUpANote({ panels: [], history: [], recentlyCaptured: [] }, [], null, null).system;

      expect(instructions).toContain(`"${EMAIL_SUBJECT_MARKER}"`);
      expect(instructions).toContain("the sender's own name for the email");
      expect(instructions).toContain('A note that does not begin with that marker has no subject');
      expect(instructions).toContain('Read the subject and the text together as one note');
    });
  });
});

describe('Capture', () => {
  describe('the clean-up is the next prompt version, and carries the one rule for words a person wrote', () => {
    it('is v21 and tells the model to keep the meaning and leave an unclear phrase as typed', () => {
      const prompt = buildCleanUpANote({ panels: [], history: [], recentlyCaptured: [] }, [], null, null);

      expect(prompt.version).toBe('v21');
      expect(prompt.system.instructions).toContain(GUIDANCE_FAITHFUL_TEXT);
      expect(GUIDANCE_FAITHFUL_TEXT).toContain('leave a phrase whose meaning is unclear exactly as it was typed');
    });
  });
});

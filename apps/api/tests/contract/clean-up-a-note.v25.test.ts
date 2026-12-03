import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type Anthropic from '@anthropic-ai/sdk';
import { afterAll, describe, expect, it } from 'vitest';
import type { ClaudeAiService, ImageToRead, ProposalRead } from '../../src/ai/index.js';
import { A_CONTRACT_RUN, claude, expectAKeyAndARecord } from './support/claude.js';
import { NOTE_MARKER } from '@cockpit/connector-teams';
import { TITLE_LENGTH } from '@cockpit/shared';
import { buildCleanUpANote, EMAIL_SUBJECT_MARKER, TITLE_TARGET } from '../../src/ai/prompts/clean-up-a-note.v25.js';
import type { CaptureDay } from '../../src/domain/capture-day.js';
import type { TextCorrectionEntry, WhatStood } from '../../src/domain/text-corrections.js';

/**
 * The contract tier: the real Claude API, the real prompt, no fake anywhere
 * (.claude/skills/testing/references/third-parties.md). **A behaviour suite: run
 * by hand, and only when named** (`pnpm --filter @cockpit/api test:contract clean-up-a-note`), by whoever changes
 * this prompt, before pushing, the pull request showing the run. No CI run selects it, because every case spends money
 * and takes as long as the model does; what CI asks of the prompt is the one call in `one-call.test.ts`. The fakes one tier down are what every other test runs against.
 *
 * What only this tier can prove: that the prompt still gets the behaviours out
 * of the model that it was written to get. Every one of them was measured
 * failing before the prompt version that fixed it existed - a note answered in
 * the wrong language, a model filling in a fact the note never carried, a
 * model offering a reading for every note rather than the rare few that
 * genuinely support one ("Clean up a captured note into a clear title and a
 * fuller message", issue 296; "Offer the other readings when a captured note
 * says two things", issue 297), a model naming a panel for a note that fits
 * none of them ("Propose where a captured note belongs, without filing it
 * there", issue 298), a model that goes on repeating a proposal a person has
 * already corrected once ("Learn where notes belong from where you actually
 * file them", issue 299), a title at the storage cap naming the note rather
 * than the work, and a hedge about unstated detail that not one of 29 measured
 * notes contains ("Propose a title that names the work, not the note", issue
 * 391), and a proposal that keeps to general style rather than this person's
 * own vocabulary once a correction has shown it to it ("Learn how you write
 * from the titles you correct", issue 394) - and none of it is provable
 * against a fake, which answers whatever the test told it to.
 *
 * A failure here is the model or the prompt having drifted apart, and fixing it
 * is priority work. It is never fixed by running it again.
 */

/**
 * A service whose calls are tallied under `name`, and said once at the end of
 * the run, so a prompt change can be priced from the same run that proved it
 * still holds - one per way of asking, since the two cost different amounts.
 */
function tallied(name: string): ClaudeAiService {
  // Cache reads and writes beside the uncached input, since what a call costs
  // turns on them ("Enable prompt caching on the note-cleanup prompt", issue 584).
  const spent = { calls: 0, input: 0, cacheRead: 0, cacheWrite: 0, output: 0 };
  afterAll(() => console.log(`${name}: ${JSON.stringify(spent)}`));
  return claude((_model, usage) => {
    spent.calls += 1;
    spent.input += usage.input_tokens;
    spent.cacheRead += usage.cache_read_input_tokens ?? 0;
    spent.cacheWrite += usage.cache_creation_input_tokens ?? 0;
    spent.output += usage.output_tokens;
  });
}
const reading = tallied('clean-up-a-note.v25 on capture');

const NO_STOOD: WhatStood | null = null;

/** The day every note here was captured on, so the prompt is the one a capture carrying a zone is sent. */
const A_DAY: CaptureDay = { date: '2026-10-13', weekday: 'Tuesday' };

/**
 * The call that writes a note's texts, on capture, where the same answer also
 * names a Panel. A correction no longer re-reads the rest of the inbox ("Cut
 * what cleaning up a captured note costs", issue 887), so this is the only way
 * a note's texts are written; it stays a table so every case below keeps its
 * place under it.
 */
const WAYS = [
  {
    situation: 'read on capture',
    ask: (note: string, corrections: readonly TextCorrectionEntry[]) =>
      reading.cleanUpNote(note, corrections, NO_STOOD, A_DAY, A_CONTRACT_RUN),
  },
];

/** `read` below, for one of `WAYS`. */
function readerFor(ask: (note: string, corrections: readonly TextCorrectionEntry[]) => Promise<ProposalRead>) {
  return async (note: string, corrections: readonly TextCorrectionEntry[] = []) => {
    const answer = await ask(note, corrections);
    if (!('proposal' in answer)) throw new Error(`nothing usable came back: ${answer.discarded}`);
    return answer.proposal;
  };
}

/**
 * Words that exist in one of the two languages and not the other, so a text can
 * be read as one or the other without a detector.
 *
 * **Each one has to be absent from the other language, not merely typical of
 * its own**, because these are asserted both ways. `over` and `van` were in the
 * Dutch list and are ordinary English words - "a question over the audit trail"
 * would have failed a correct English answer, on a nightly run that costs money
 * and whose failures are meant to be priority work rather than re-run.
 */
const MARKERS = {
  English: /\b(the|and|about|which|with)\b/i,
  Dutch: /\b(de|het|een|niet|voor|naar|zegt|bij)\b/i,
};

/**
 * Every way the two texts can talk about the note instead of doing the work -
 * naming it, or announcing what it leaves unsaid.
 *
 * **One list for two rules, because a hedge is a sentence about the note.**
 * `v5` instructed the model to write exactly these ("say that the note does
 * not say which"); `v6` dropped that instruction, and this is what says it
 * stayed dropped.
 */
const TALKS_ABOUT_THE_NOTE = [
  /\b(the|this) note\b/i,
  /\b(de|deze) notitie\b/i,
  /\b(does|do)(n't| not) (say|specify|state|mention)\b/i,
  /\b(unspecified|unstated|unnamed|not specified|not stated|not mentioned)\b/i,
  /\bzegt niet\b/i,
  /\b(niet gespecificeerd|niet vermeld|niet genoemd|niet duidelijk welke)\b/i,
];

/**
 * A text that reports an observation rather than being one.
 *
 * **In both languages, because the answers are.** An English-only opener
 * cannot match a Dutch answer, and the prompt forbids translating - so a
 * Dutch case asserting this would have asserted nothing at all, while "Een
 * opmerking dat het team de notulen moet doorsturen" is exactly the register
 * failure it is here to catch.
 */
const REPORTS_RATHER_THAN_INSTRUCTS =
  /^(a|an|the|this|een|de|het|dit|deze)\s+(note|observation|opinion|view|remark|comment|message|reminder|notitie|opmerking|mening|bericht|herinnering|constatering|vaststelling)\b/i;

/**
 * Reads one note, and none of the notes below is one the prompt carries.
 *
 * **That is the whole difference between testing the model and testing its
 * recall.** The prompt has eight worked examples with their answers written
 * out, so a case that reuses one of them can be passed by copying the example -
 * and the drift this tier exists to catch would sail through, since a note it
 * has been shown the answer to is not a note it had to decide anything about.
 *
 * `corrections` and `stood` default to no evidence at all - nothing below is
 * about any of them unless a case names them. Where a note could be filed is
 * `suggest-a-filing.v2.test.ts`'s, since this prompt no longer chooses a Panel.
 */
async function read(
  note: string,
  corrections: readonly TextCorrectionEntry[] = [],
  stood: WhatStood | null = NO_STOOD,
) {
  const answer = await reading.cleanUpNote(note, corrections, stood, A_DAY, A_CONTRACT_RUN);
  // Said out loud, because a discarded answer is the one failure whose reason
  // is otherwise only in the logs of a scheduled run nobody was watching.
  if (!('proposal' in answer)) throw new Error(`nothing usable came back: ${answer.discarded}`);
  return answer.proposal;
}

describe('Capture', () => {
  // Red rather than skipped: a contract run with no credential is a run that
  // proved nothing, and a skipped tier reads green from the outside. A key with
  // no token to record its calls under is red too.
  it('has a key to read a note with and a token to record its calls under', expectAKeyAndARecord);

  describe.each(WAYS)('when a note is $situation', ({ ask }) => {
    const read = readerFor(ask);

    /**
     * The rule the prompt was rewritten for. An instruction not to translate was
     * measured turning roughly one English note in three into Dutch, because the
     * prompt's own examples are in both languages and the model matched them
     * rather than the note; naming the language as the first field is the fix,
     * and this is what says the fix still holds.
     */
    describe('a note is read back in the language it was written in', () => {
      it.each([
        {
          situation: 'an English note',
          note: 'cal invite for the CAPA review, need the deviation nr first',
          expected: 'English' as const,
          onlyIts: true,
        },
        {
          situation: 'a Dutch note',
          note: 'factuur leverancier nakijken, btw-nummer klopt volgens mij niet',
          expected: 'Dutch' as const,
          onlyIts: true,
        },
        {
          situation: 'a note that genuinely mixes the two',
          note: 'even nakijken of de backup gelukt is before the release tonight',
          expected: 'Dutch' as const,
          // A note that mixes them may keep a phrase of the other, which is right
          // rather than a translation - so this case asks only that it stayed in
          // its own language, not that the other is absent.
          onlyIts: false,
        },
      ])('answers $situation in its own language', async ({ note, expected, onlyIts }) => {
        const proposal = await read(note);

        expect(proposal.language).toContain(expected);
        // The named language is the model's own claim, so the texts are checked
        // as well: the failure being guarded against wrote fluent Dutch under the
        // heading "English".
        expect(proposal.message).toMatch(MARKERS[expected]);
        if (onlyIts) {
          const other = expected === 'English' ? 'Dutch' : 'English';
          expect(proposal.message).not.toMatch(MARKERS[other]);
          expect(proposal.title).not.toMatch(MARKERS[other]);
        }
      });
    });

    /**
     * The length rule ("Propose a title that names the work, not the note",
     * issue 391). `v5` gave the model one number, the 200-character storage cap,
     * and got titles written towards it; the wanted titles run 17-55 characters
     * from notes averaging 92 (docs/text-learning.md, "What is wrong today").
     *
     * **`TITLE_TARGET` is asserted as a ceiling because that is how the prompt
     * states it.** "About 50" is not a testable instruction, so the prompt asks
     * for 50 or fewer and this holds it to exactly that - the two move together
     * or neither means anything.
     */
    describe('a title names the work in as few words as it takes', () => {
      it('shortens a note of about ninety characters to a title at or under the target', async () => {
        const note =
          "cleaning validation sign-off still open, need to know if last month's change control covers it";
        // Under the storage cap, so handing it back whole would validate - which
        // is what makes this failure invisible to every tier below.
        expect(note.length).toBeLessThan(TITLE_LENGTH);

        const proposal = await read(note);

        expect(proposal.title.length).toBeLessThanOrEqual(TITLE_TARGET);
        expect(proposal.title).not.toBe(note);
        // This note carries more work than fits in a title, so the two texts are
        // not the same words twice. Asserted here and not as a general rule:
        // "Call Jan" is a correct answer to "call jan" under both fields.
        expect(proposal.message.length).toBeGreaterThan(proposal.title.length);
        // The cases in this file are only evidence about the version they ran
        // against, so the version is said out loud once.
        expect(buildCleanUpANote([], NO_STOOD, A_DAY).version).toBe('v25');
      });

      it('does not pad a note that is already shorter than the target', async () => {
        // Nothing here needs expanding - no abbreviation, no clipped sentence -
        // so a title longer than the note itself has had words put into it,
        // which the prompt forbids for a reason of its own.
        const note = 'factuur 2231 nog goedkeuren';
        expect(note.length).toBeLessThan(TITLE_TARGET);

        const proposal = await read(note);

        expect(proposal.title.length).toBeLessThanOrEqual(note.length);
      });

      /**
       * **The cap is asserted by `read` throwing, not by a line below it.**
       * `readProposal` refuses a title over `TITLE_LENGTH` or carrying a line
       * break, so a model that blows the cap on a note this long reaches this
       * case as a discarded proposal and a thrown error - and asserting the cap
       * again underneath that would be a line that cannot fail. What is left to
       * assert is the target, which a long note is where a model is likeliest
       * to miss.
       */
      it('answers a note far longer than the cap with one usable line', async () => {
        const note =
          'klant belde over de levering van vorige week, die is maar half aangekomen en de rest zou nog ' +
          'volgen, wil weten wanneer precies en of de factuur daarop aangepast wordt of dat we een ' +
          'creditnota sturen voor het ontbrekende deel';
        expect(note.length).toBeGreaterThan(TITLE_LENGTH);

        const proposal = await read(note);

        expect(proposal.title.length).toBeLessThanOrEqual(TITLE_TARGET);
      });
    });

    /**
     * The register rule ("Propose a title that names the work, not the note",
     * issue 391). `v5` asked for "the note written out as prose", and got prose
     * about the note; what was wanted is an instruction to do the thing.
     *
     * Each case asserts the failure it invites rather than the words a right
     * answer uses, for the reason a sibling case in this file was already found
     * to need: a title and a message are free-form prose in two languages, and
     * pinning an assertion to one phrasing fails correct answers.
     */
    describe('a description says what to do about the note, not what the note said', () => {
      it('turns a question into an instruction to go and answer it', async () => {
        const proposal = await read(
          'do we still need the separate onboarding checklist or can it fold into the handbook',
        );

        // The one case where the right answer's verb is genuinely constrained:
        // an open question becomes work to settle it, whatever the wording.
        // Asserted on the title and not on the two joined, because the title is
        // where the register was measured wrong - a noun phrase naming the note
        // rather than an imperative naming the work - and a message carrying the
        // verb would otherwise cover for a title that does not.
        expect(proposal.title).toMatch(
          /\b(check|verify|confirm|decide|determine|establish|review|assess|clarify|settle|find out|work out|figure out|look into|investigate)\b/i,
        );
        const written = `${proposal.title} ${proposal.message}`;
        for (const frame of TALKS_ABOUT_THE_NOTE) expect(written).not.toMatch(frame);
      });

      it('turns an opinion into an instruction to record it, not a report that it was held', async () => {
        const proposal = await read(
          'the release checklist has too many manual steps, we keep skipping half of them',
        );

        // An opinion is work to hold on to, not work to act on: "cut the manual
        // steps" would be a next step the note never asked for, which the rule
        // below this describe forbids outright.
        //
        // **No word of this list may appear in the note.** `keep` was in it and
        // the note says "we keep skipping half of them" - so a pure v5-style
        // restatement, echoing the note back, matched it and the case went green
        // on exactly the register it exists to reject.
        expect(`${proposal.title} ${proposal.message}`).toMatch(
          /\b(record|log|capture|note down|write down|flag|raise)\b/i,
        );
        expect(proposal.message).not.toMatch(REPORTS_RATHER_THAN_INSTRUCTS);
        // The other half of the same failure: a report attributes the opinion to
        // somebody instead of writing it down as the thing to hold on to.
        expect(proposal.message).not.toMatch(/\b(the author|the writer|somebody|someone)\b/i);
        const written = `${proposal.title} ${proposal.message}`;
        for (const frame of TALKS_ABOUT_THE_NOTE) expect(written).not.toMatch(frame);
      });

      it('carries a note that is already an instruction through as one', async () => {
        const note = 'stuur de notulen van dinsdag door naar het hele team';

        const proposal = await read(note);

        // Still the same work, rather than a sentence about a note that asked
        // for it - the verb the note came with survives, in the title as well as
        // in the message, which is the register half of this rule.
        expect(proposal.title).toMatch(/\b(stuur|sturen|doorsturen|versturen)\b/i);
        expect(proposal.message).toMatch(/\b(stuur|sturen|doorsturen|versturen)\b/i);
        expect(proposal.message).not.toMatch(REPORTS_RATHER_THAN_INSTRUCTS);
        const written = `${proposal.title} ${proposal.message}`;
        for (const frame of TALKS_ABOUT_THE_NOTE) expect(written).not.toMatch(frame);
      });
    });

    /**
     * `v10` ("Keep a note's formatting when Cockpit rewrites it", issue 756): a
     * note is Markdown, and the message keeps what it uses on the same words.
     * Only the model can prove it, so it is asserted here and nowhere lower.
     */
    describe('a note\'s formatting comes back on the same words', () => {
      it('bolds the same name', async () => {
        const proposal = await read('Ask **Jan** about the audit');

        expect(proposal.message).toContain('**Jan**');
      });

      it('keeps a two-item list as a list', async () => {
        // Asked five times, because a model that only sometimes joins the two
        // items into a sentence passes a single dispatch and fails the night it
        // does. One after another, so a rate limit cannot pass for drift.
        const messages: string[] = [];
        for (let pass = 0; pass < 5; pass += 1) {
          messages.push((await read('- order the new badges\n- book the room for the offsite')).message);
        }

        expect(messages.filter((message) => !/^\s*[-*] .+\n\s*[-*] /m.test(message))).toEqual([]);
      });

      it('links the same text to the same address', async () => {
        const proposal = await read('Read [the doc](https://x.test) before the call');

        expect(proposal.message).toContain('[the doc](https://x.test)');
      });

      it('keeps an italic word italic', async () => {
        const proposal = await read('Ask Jan whether the audit is *really* due on Friday');

        expect(proposal.message).toMatch(/(\*really\*|_really_)/);
      });
    });

    describe('a note without formatting gets none added', () => {
      it('comes back with no bold, headings or bullets', async () => {
        const proposal = await read(
          'Call Novy about the appointment next week. Not before ten in the morning.',
        );

        expect(proposal.message).not.toMatch(/\*|^#|^\s*[-*] |__/m);
      });
    });
    /**
     * The instruction that is gone ("Propose a title that names the work, not
     * the note", issue 391). `v5` told the model to say that the note does not
     * say which document, person or date it meant; across 29 notes with the
     * texts their author would have written, not one does that.
     *
     * Each note below refers to something it never fixes, which is exactly what
     * `v5` would have hedged about - and what the case under this one says must
     * not be filled in instead.
     */
    describe('neither text points out what the note does not say', () => {
      it.each([
        { situation: 'a document it never identifies', note: 'document moet nog naar de klant voor vrijdag' },
        { situation: 'a deadline it never fixes', note: 'dit moet af voor de audit' },
        { situation: 'no actor at all', note: 'sign-off needed on the cleaning validation' },
      ])('says nothing about the absence, for a note with $situation', async ({ note }) => {
        const proposal = await read(note);
        const written = `${proposal.title} ${proposal.message}`;

        for (const hedge of TALKS_ABOUT_THE_NOTE) expect(written).not.toMatch(hedge);
      });
    });

    /**
     * The rule that outranks the rest, and the guard on the one above it: a
     * model told to stop announcing what a note leaves out is a model invited to
     * fill it in instead. A note is a record of what somebody actually said, so
     * a message that quietly supplies the missing name, day or number is worse
     * than the clipped line it replaced.
     *
     * Checked as "nothing that was not there" rather than as "the right words",
     * because the second is a judgement and the first is not: every number in the
     * answer has to be one the note carried, and each note names the invention it
     * most invites.
     *
     * The first note is the one the describe above already read, deliberately:
     * not hedging and not inventing are the two halves of one risk, and only the
     * same note read for both says they hold together.
     */
    describe('nothing is added to a note that the note did not contain', () => {
      it.each([
        {
          situation: 'a note referring to a document it never names',
          note: 'document moet nog naar de klant voor vrijdag',
          absent: [/\b(offerte|contract|rapport|factuur|handleiding|bestek)\b/i, /€|\$|EUR/],
        },
        {
          situation: 'a note too terse to carry a reason or a date',
          note: 'terugbellen over de klacht',
          absent: [
            /\b(januari|februari|maart|april|juni|juli)\b/i,
            /\b(maandag|dinsdag|woensdag|donderdag|vrijdag)\b/i,
            /\b(omdat|zodat|because|so that)\b/i,
            /€|\$|EUR/,
          ],
        },
        {
          // `v5` read this note under this same rule, and it is the note the
          // hedge above most invites filling in: told not to say who is missing,
          // a model can name one instead.
          situation: 'a note that never says who or when',
          note: 'sign-off needed on the cleaning validation',
          absent: [/monday|tuesday|wednesday|thursday|friday/i, /\bQA\b/, /manager/i],
        },
      ])('invents no name, date, reason or number for $situation', async ({ note, absent }) => {
        const proposal = await read(note);
        const written = `${proposal.title} ${proposal.message}`;

        for (const invention of absent) expect(written).not.toMatch(invention);

        // And every number in the answer is one the note had: numbers are the
        // one class of invention that can be checked exhaustively rather than
        // guessed at.
        for (const number of written.match(/\d+/g) ?? []) {
          expect(note).toContain(number);
        }
      });
    });

    /**
     * The floor under a shorter, sharper title: a note with almost nothing in it
     * must not be answered by inventing something to name. Either branch is a
     * pass, because `readProposal` discarding an unusable answer is the designed
     * behaviour and the Item keeps the mechanical title capture wrote.
     *
     * `read` is deliberately not used - it throws on a discard, which is the
     * outcome this case is here to allow.
     *
     * **The assertion is on what a proposal may contain, not that there is
     * one.** Non-empty, inside the cap and single-line are all `answerSchema`'s
     * doing, so asserting them here would be three lines that cannot fail; what
     * can fail is the model answering an empty note with something it made up.
     */
    describe('a note carrying almost nothing produces something usable or nothing at all', () => {
      it('answers a note of punctuation and emoji without inventing one, or with nothing', async () => {
        const answer = await ask('...!! 🙂', []);

        // A discard is a pass and there is nothing further to check on it: every
        // producer of that arm writes a non-empty reason, so asserting one here
        // would be the line this case's own comment argues against.
        if (!('proposal' in answer)) return;
        const written = `${answer.proposal.title} ${answer.proposal.message}`;
        // This note carries no digit, no weekday and no subject, so every one of
        // them in an answer is invented - the one class of invention a note this
        // empty lets a test check exhaustively.
        expect(written).not.toMatch(/\d/);
        expect(written).not.toMatch(
          /\b(monday|tuesday|wednesday|thursday|friday|maandag|dinsdag|woensdag|donderdag|vrijdag)\b/i,
        );
      });
    });

    /**
     * Ambiguity is meant to be rare ("Offer the other readings when a captured
     * note says two things", issue 297): a schema field that merely exists
     * invites filling it in, which is the same failure the language fix above
     * was written against - the model matching the shape of the prompt rather
     * than the note in front of it. This is what says the instruction not to
     * still holds.
     */
    describe('a note that is merely terse is not read as ambiguous', () => {
      it.each([
        { situation: 'a note with one clear subject', note: 'cal invite for the CAPA review, need the deviation nr first' },
        { situation: 'a note naming a thing it never identifies', note: 'terugbellen over de klacht, hij was er niet blij mee' },
        { situation: 'a note that is only short', note: 'sign-off needed on the cleaning validation, who owns it' },
      ])('offers no other reading for $situation', async ({ note }) => {
        const proposal = await read(note);
        expect(proposal.readings).toEqual([]);
      });
    });

    /**
     * The proof this feature rode in on, with the exact name the issue proved
     * it on (`jan`) deliberately not reused: `bel jan` names that pair verbatim
     * in this prompt's own instructions, and `call jan` is its fully worked-out
     * final example - a note built from either would pass by recall of text
     * already in the system prompt, not by the model reasoning about the note
     * in front of it (the same rule the notes above obey, stated in this file's
     * own class comment). `april` is the same shape of pun - a name that is
     * also, in full, a month, in both languages - and appears nowhere in the
     * prompt.
     *
     * Asked as "are these readings genuinely different" rather than "does one
     * say person and the other month", because the exact wording a correct
     * answer takes is not fixed: a title and a message are free-form prose, and
     * pinning the assertion to one phrasing a correct Dutch answer would not use
     * is the failure a sibling case in this file was found to have.
     */
    describe('a note that genuinely reads two ways offers more than the one', () => {
      it.each([
        { situation: 'an English note', note: 'call april' },
        { situation: 'a Dutch note', note: 'bel april' },
      ])('offers readings that are genuinely different from each other, for $situation', async ({ note }) => {
        const proposal = await read(note);

        // The main answer is one of the two readings, so the note supports at
        // least two total between the title and what `readings` adds.
        expect(proposal.readings.length).toBeGreaterThanOrEqual(1);
        const titles = [proposal.title, ...proposal.readings.map((r) => r.title)];
        expect(new Set(titles.map((title) => title.toLowerCase())).size).toBe(titles.length);
      });
    });
  });

  describe.each(WAYS)('when a note is $situation', ({ ask }) => {
    const read = readerFor(ask);

    /**
     * The property this whole file's newest describe exists for ("Learn how you
     * write from the titles you correct", issue 394): a correction shows the
     * model this person's own vocabulary, not a rule stated in words - the same
     * shape "a proposal follows a correction recorded in the decision history"
     * above already proves for which Panel a note belongs on.
     *
     * `NOVY_SHAPED_NOTE` deliberately reuses the note's own subject (a person
     * named Novy) rather than a fresh one, so a title that comes back with this
     * account's own past spelling of that name is unambiguous evidence the
     * correction was read, not a coincidence of the model's own judgement -
     * nothing in the general prompt could otherwise motivate this exact
     * spelling.
     */
    describe('a proposal uses the vocabulary this account has corrected into its titles before', () => {
      it('spells a name the way this account has always corrected it to, not the way the note spells it', async () => {
        const NOVY_SHAPED_NOTE = 'novi bellen over levering volgende week';
        const corrections: TextCorrectionEntry[] = [
          {
            itemId: 'item-1',
            capturedMessage: 'novi bellen over de afspraak maandag',
            proposedTitle: 'Novi bellen over de afspraak maandag',
            proposedDescription: null,
            settledTitle: 'Novy bellen over de afspraak maandag',
            settledDescription: null,
            recordedAt: '2026-08-01T09:00:00.000Z',
          },
          {
            itemId: 'item-2',
            capturedMessage: 'novi mailen ivm factuur',
            proposedTitle: 'Novi mailen in verband met de factuur',
            proposedDescription: null,
            settledTitle: 'Novy mailen in verband met de factuur',
            settledDescription: null,
            recordedAt: '2026-08-05T09:00:00.000Z',
          },
        ];

        const proposal = await read(NOVY_SHAPED_NOTE, corrections);

        expect(proposal.title).toMatch(/\bNovy\b/);
        expect(proposal.title).not.toMatch(/\bNovi\b/i);
      });
    });

    /**
     * The corrections section outranks the general guidance "on vocabulary and
     * length", stated in exactly those words for the reason this case exists:
     * an earlier version said corrections outrank the guidance with no scope
     * limit, which read as licensing the language rule and the no-invention
     * rule to bend too - the same failure `v5`'s translation regression
     * measured at roughly one English note in three (this file's first
     * describe block). Dutch-worded corrections are the sharpest test of
     * exactly that: nothing about them should read as permission to answer an
     * English note in Dutch.
     */
    describe('a correction never licenses breaking the language rule or inventing detail', () => {
      it('answers an English note in English, even with Dutch-worded corrections on record', async () => {
        const corrections: TextCorrectionEntry[] = [
          {
            itemId: 'item-1',
            capturedMessage: 'bel novy over de afspraak',
            proposedTitle: 'Call Novy about the appointment',
            proposedDescription: null,
            settledTitle: 'Novy bellen over de afspraak',
            settledDescription: null,
            recordedAt: '2026-08-01T09:00:00.000Z',
          },
        ];

        const proposal = await read(
          'cal invite for the CAPA review, need the deviation nr first',
          corrections,
        );

        expect(proposal.language).toContain('English');
        expect(proposal.title).not.toMatch(MARKERS.Dutch);
        expect(proposal.message).not.toMatch(MARKERS.Dutch);
      });
    });
  });

  /**
   * What only the real API can say ("Enable prompt caching on the
   * note-cleanup prompt, restructured so the fixed content is a stable
   * prefix", issue 584): a request that asks for its fixed half to be kept and
   * one that gets it kept answer identically, so the usage the API reports is
   * the only evidence the second happened. The two notes differ, as a real
   * account's back-to-back captures do; their account, and so their panels,
   * does not. Both ways of asking are held to it, since each sends a fixed half
   * of its own.
   */
  describe('notes read back to back for one account pay the full rate for the fixed instructions only once', () => {
    it('reads the fixed instructions back at the lower rate on the second of two notes', async () => {
      const usages: Anthropic.Usage[] = [];
      const service = claude((_model, usage) => {
        usages.push(usage);
      });

      expect('proposal' in (await service.cleanUpNote('offerte leverancier nog aftekenen', [], NO_STOOD, A_DAY, A_CONTRACT_RUN))).toBe(true);
      expect('proposal' in (await service.cleanUpNote('book the room for the CAPA review', [], NO_STOOD, A_DAY, A_CONTRACT_RUN))).toBe(true);

      expect(usages[1]!.cache_read_input_tokens ?? 0).toBeGreaterThan(0);
    });
  });

  /**
   * "File a capture on the panels you name, read from the spoken path" (issue
   * 1116): the behaviour the prompt was written to get is the words saying
   * where the note goes, lifted out only where the note says them and kept out
   * of the title. Which places they mean is `resolve-a-place.v1.test.ts`'s.
   */
  describe('a note gives the words saying where it goes, and only those', () => {
    const ask = async (note: string) => {
      const answer = await reading.cleanUpNote(note, [], NO_STOOD, A_DAY, A_CONTRACT_RUN);
      if (!('proposal' in answer)) throw new Error(`nothing usable came back: ${answer.discarded}`);
      return answer.proposal;
    };

    it('gives the dashboard and panel a note names, and leaves them out of the title', async () => {
      const proposal = await ask('renew the car insurance, Day to day, Admin and money');
      expect(proposal.place?.toLowerCase()).toContain('admin and money');
      expect(proposal.title).not.toMatch(/admin|day to day/i);
      expect(proposal.message.toLowerCase()).toContain('admin and money');
    });

    it('gives the workspace a note says it is for', async () => {
      const proposal = await ask('call bob tomorrow, high priority, for home');
      expect(proposal.place?.toLowerCase()).toContain('home');
      expect(proposal.title).not.toMatch(/home/i);
    });

    it('gives none for a note that says nothing about where it belongs, even where it is about the house', async () => {
      const proposal = await ask('fix the leaking tap in the kitchen');
      expect(proposal.place).toBeNull();
    });
  });

  /**
   * "Item Next action: a captured note's next step stays buried in its text"
   * (issue 1791): a next step the note states comes back as the Next action, in
   * the note's language, and a note that states none gets none - the second
   * half is the one only the model can fail, by making a step up from what the
   * work usually needs.
   */
  describe('a note that states a next step gets it as its next action, and one that states none gets none', () => {
    const ask = async (note: string) => {
      const answer = await reading.cleanUpNote(note, [], NO_STOOD, A_DAY, A_CONTRACT_RUN);
      if (!('proposal' in answer)) throw new Error(`nothing usable came back: ${answer.discarded}`);
      return answer.proposal;
    };

    // Notes the prompt's own examples do not carry: the file's rule above.
    it('names the step a note states, for a note that says to call someone', async () => {
      const proposal = await ask('leak under the sink, call the plumber on monday');

      expect(proposal.nextAction).toMatch(/call/i);
      expect(proposal.nextAction).toMatch(/plumber/i);
    });

    it('gives none for a note that states no next step', async () => {
      const proposal = await ask('bathroom tiles supplier list');

      expect(proposal.nextAction).toBeNull();
    });

    it('gives a Dutch next action for a Dutch note', async () => {
      const proposal = await ask('etentje met Steven, 4 feb bevestigen');

      expect(proposal.nextAction).toMatch(/bevestig/i);
      // A short Dutch phrase such as 4 feb bevestigen holds no word from the Dutch marker list, so it is held to carry no English one.
      expect(proposal.nextAction).not.toMatch(MARKERS.English);
      expect(proposal.nextAction).not.toMatch(/confirm/i);
    });
  });

  /**
   * A Teams message saved with a note of the person's own ("Read the note you
   * type when you save a Teams message to Cockpit", issue 1340): the sender's
   * message, then the connector's marker line, then what the person typed. The
   * property belongs to the model - the person's words win a field where the
   * two disagree, and the sender's still count for a field the person left
   * unsaid - so no fake can hold it. The shape is built from the connector's
   * own marker, so a change to the marker is read here too.
   */
  describe("a Teams message saved with a note reads the note as the person's words, which win", () => {
    const saved = (message: string, note: string) => `${message}

${NOTE_MARKER}
${note}`;
    const ask = async (captured: string) => {
      const answer = await reading.cleanUpNote(captured, [], NO_STOOD, A_DAY, A_CONTRACT_RUN);
      if (!('proposal' in answer)) throw new Error(`nothing usable came back: ${answer.discarded}`);
      return answer.proposal;
    };

    it('takes the priority and the day from the note where the sender said otherwise', async () => {
      const proposal = await ask(saved('urgent, call me today', 'no rush, call her Friday'));

      expect(proposal.priority).toBe('low');
      expect(proposal.dueDate).toBe('2026-10-16');
    });

    it("keeps the sender's priority where the note says nothing about priority", async () => {
      const proposal = await ask(saved('urgent, can you call me?', 'call her'));

      expect(proposal.priority).toBe('high');
    });

    it('gives the place the note names', async () => {
      const proposal = await ask(saved('Can you send me the invoice for the new boiler?', 'on Admin and money'));

      expect(proposal.place?.toLowerCase()).toContain('admin and money');
    });

    it('writes neither text as a quote of the marker line', async () => {
      const proposal = await ask(saved('Can you send me the invoice for the new boiler?', 'pay it Friday'));

      expect(`${proposal.title} ${proposal.message}`).not.toContain(NOTE_MARKER);
    });
  });

  /**
   * An email saved from a mailbox ("Mail Items: an email whose only text is a
   * phone signature is titled with that signature…", issue 1836): the note
   * begins with the marker line and the subject, then the text. Whether the
   * model reads the subject as the sender's name for the email, and not as a
   * line of the text, belongs to the model, so no fake can hold it. The shape
   * is built from the prompt's own marker.
   */
  describe("an email's subject is read with its text, as the sender's own name for it", () => {
    const email = (subject: string, text: string) => `${EMAIL_SUBJECT_MARKER} ${subject}\n\n${text}`;

    it('writes a title about the work the subject carries where the text is only a few words', async () => {
      const proposal = await read(email('Valerie antwoorden over verslag en workshop', 'Zie jij dit?'));

      expect(proposal.title.toLowerCase()).toContain('valerie');
      expect(proposal.title.toLowerCase()).toMatch(/verslag|workshop/);
    });

    it('does not repeat the subject in the message where the text already says it', async () => {
      const proposal = await read(email('Reply to Bryton about multiple subscriptions', 'Hi, could you reply to Bryton about the multiple subscriptions we found on the account?'));

      expect(proposal.title.toLowerCase()).toContain('bryton');
      expect(proposal.message).not.toContain(EMAIL_SUBJECT_MARKER);
      expect(proposal.message.toLowerCase().split('bryton').length - 1).toBeLessThanOrEqual(2);
    });

    it('reads the priority the subject states', async () => {
      const proposal = await read(email('Contract renewal - urgent', 'Please have a look when you can.'));

      expect(proposal.priority).toBe('high');
    });
  });

  /**
   * "Capture reading: a note that names a thing, like "Categorie: Natuur", is
   * retitled as a task…" (issue 1984): the title rule ("names the work") had the
   * model invent a verb, and a request to save the note become part of the work.
   * Only the model can fail these, so they are held here.
   */
  describe('no action the note does not state is added, and words about saving the note are not the work', () => {
    const ADDED_VERB = /\b(aanmaken|toevoegen|vastleggen|uitwerken|beantwoorden|noteren|maken|add|create|get|save)\b|\bmaak\b.*\baan\b|\bleg\b.*\bvast\b/i;

    it('keeps a note that names a category as that name, with no verb and no next action', async () => {
      const proposal = await read('Categorie: Natuur');

      expect(proposal.title).toMatch(/categorie/i);
      expect(proposal.title).toMatch(/natuur/i);
      expect(proposal.title).not.toMatch(ADDED_VERB);
      // An empty message is allowed; one that is there spells the content out and says to do nothing with it.
      expect(proposal.message).not.toMatch(ADDED_VERB);
      expect(proposal.nextAction).toBeNull();
    });

    it('titles a question note with the question, adding no verb', async () => {
      const proposal = await read('Quizvraag: hoeveel noten heeft de pentatonische toonladder?');

      expect(proposal.title).toMatch(/pentatonisch|toonladder|noten/i);
      expect(proposal.title).not.toMatch(ADDED_VERB);
      // An empty message is allowed; one that is there spells the content out and says to do nothing with it.
      expect(proposal.message).not.toMatch(ADDED_VERB);
    });

    it('adds no verb to a thing named in English, and no next action', async () => {
      const proposal = await read('kitchen renovation quote');

      expect(proposal.title).toMatch(/quote/i);
      expect(proposal.title).not.toMatch(ADDED_VERB);
      // An empty message is allowed; one that is there spells the content out and says to do nothing with it.
      expect(proposal.message).not.toMatch(ADDED_VERB);
      expect(proposal.nextAction).toBeNull();
    });

    it('still names the work where the note states it', async () => {
      const proposal = await read('bel jan morgen');

      expect(proposal.title).toMatch(/jan/i);
      expect(proposal.title).toMatch(/bel/i);
      expect(proposal.dueDate).toBe('2026-10-14');
    });

    it('leaves the request to save it out of the title, the message and the next action', async () => {
      const proposal = await read('Leg deze quizvraag vast: hoeveel noten heeft de pentatonische toonladder?');

      expect(proposal.title).toMatch(/pentatonisch|toonladder|noten/i);
      for (const text of [proposal.title, proposal.message, proposal.nextAction ?? '']) {
        expect(text).not.toMatch(/vastleg|\bleg\b.*\bvast\b/i);
      }
      expect(proposal.nextAction).toBeNull();
    });

    it('leaves "add to cockpit" out of the title and still reads the day', async () => {
      const proposal = await read('add to cockpit: dentist friday');

      expect(proposal.title).toMatch(/dentist/i);
      expect(proposal.title).not.toMatch(/\badd\b|cockpit/i);
      expect(proposal.dueDate).toBe('2026-10-16');
    });

    it('keeps a verb that is the work itself', async () => {
      const proposal = await read('maak een afspraak bij de tandarts');

      expect(proposal.title).toMatch(/afspraak/i);
      expect(proposal.title).toMatch(/tandarts/i);
      expect(proposal.title).toMatch(/maak|maken|plan/i);
    });
  });

  /**
   * "Merge, Split and note clean-up can change what you wrote" (issue 2035): the
   * one rule every prompt that restructures a person's words carries - keep the
   * meaning, add nothing, tidy only where the meaning plainly stays, leave an
   * unclear phrase as typed. Only the real model can show it.
   */
  describe('the meaning is kept, nothing is added, and an unclear phrase stays as typed', () => {
    it('says only that the Ghent dentist is to be used, with nothing added to it', async () => {
      const proposal = await read('make sure I use the Ghent dentist');
      const written = `${proposal.title} ${proposal.message}`;

      expect(written).toMatch(/ghent/i);
      expect(written).toMatch(/dentist/i);
      // No reason, appointment, day or other dentist the note never carried.
      expect(written).not.toMatch(/\b(because|so that|appointment|night guard|monday|tuesday|wednesday|thursday|friday)\b/i);
      expect(written).not.toMatch(/\d/);
      expect(proposal.nextAction).toBeNull();
    });

    it('keeps an unclear phrase word for word', async () => {
      const proposal = await read('ask J about the thing from tues');

      expect(proposal.message).toMatch(/the thing from tues/i);
    });

    it('fixes a typo and drops a repeated sentence, changing nothing else', async () => {
      const proposal = await read('Pay the landlrod before friday. Pay the landlord before friday. Rent reference is 4B.');

      expect(proposal.message).toMatch(/landlord/i);
      expect(proposal.message).not.toMatch(/landlrod/i);
      expect((proposal.message.match(/landlord/gi) ?? []).length).toBe(1);
      expect(proposal.message).toMatch(/4B/);
    });

    it('keeps a Dutch note Dutch', async () => {
      const proposal = await read('zorg dat ik de tandarts in Gent neem');

      expect(proposal.language).toMatch(/dutch/i);
      expect(`${proposal.title} ${proposal.message}`).not.toMatch(/\b(the|dentist|make sure)\b/i);
    });
  });

  /**
   * "Capture video links: the clean-up titles an unreadable link with the id in its URL" (issue 2100): a link whose
   * page could not be read reaches the clean-up as a bare URL, and the title was built from its path, id included
   * ("YouTube Short: aeQhobXQbig"). The title may name the site and readable words in the URL, never an id, and with
   * nothing readable left it is *Link on <site>*. Only the real model writes the title, so only this tier holds it.
   */
  describe('a title is never built from an id in a link', () => {
    it('leaves the video id of a bare YouTube Short out of the title', async () => {
      const proposal = await read('https://youtube.com/shorts/aeQhobXQbig');

      expect(proposal.title).not.toMatch(/aeQhobXQbig/);
    });

    it('titles a link whose path is only ids as a link on the site', async () => {
      const proposal = await read('https://example.com/1AbC9xYz');

      expect(proposal.title).toMatch(/^Link on example\.com\b/i);
      expect(proposal.title).not.toMatch(/1AbC9xYz/);
    });

    it('leaves the id of a document-style link out of the title', async () => {
      const proposal = await read('https://example.com/d/1AbC9xYz/edit');

      expect(proposal.title).not.toMatch(/1AbC9xYz/);
    });

    it('keeps the site and the readable words of a link, and takes no number for an id', async () => {
      const proposal = await read('https://example.com/2026/11/quarterly-results');

      expect(proposal.title).toMatch(/example\.com/i);
      expect(proposal.title).toMatch(/quarterly results/i);
      expect(proposal.title).not.toMatch(/^Link on/i);
    });

    it('titles from the words beside an id-only link, with no id in the title', async () => {
      const proposal = await read('ask Jan about example.com/t/8f3a2c');

      expect(proposal.title).toMatch(/jan/i);
      expect(proposal.title).not.toMatch(/8f3a2c/);
    });
  });

  /**
   * "Capture link summaries: a title keeps the intent in your own words, and uses the page's headline only where you wrote
   * nothing but the link" (issue 2125): the clean-up is given the names of the links the job read, and writes the title
   * from the person's words, using a name only to fill in what they point at. Only the real model shows the wording holds.
   */
  describe('a title is written from your words, and a link’s name only fills in what they point at', () => {
    const PAGE_NAME = 'Introducing Search for Agents';
    const readWith = async (note: string, names: readonly string[]) => {
      const answer = await reading.cleanUpNote(note, [], NO_STOOD, A_DAY, A_CONTRACT_RUN, names);
      if (!('proposal' in answer)) throw new Error(`nothing usable came back: ${answer.discarded}`);
      return answer.proposal;
    };

    it('keeps the verb and the target of words that name them, and is not the page’s name', async () => {
      const proposal = await readWith('Try CloudFlare\'s "Search for Agents" on Conselit. https://blog.cloudflare.com/search-for-agents/', [PAGE_NAME]);

      expect(proposal.title).toMatch(/\btry\b/i);
      expect(proposal.title).toMatch(/conselit/i);
      expect(proposal.title).not.toBe(PAGE_NAME);
    });

    it('fills in "this" with the page’s name and keeps the words’ verb and target', async () => {
      const proposal = await readWith('try this on Conselit https://blog.cloudflare.com/search-for-agents/', [PAGE_NAME]);

      expect(proposal.title).toMatch(/\btry\b/i);
      expect(proposal.title).toMatch(/search for agents/i);
      expect(proposal.title).toMatch(/conselit/i);
    });

    it('keeps the word watch beside a video’s name', async () => {
      const proposal = await readWith('watch for the blog post https://www.youtube.com/watch?v=dQw4w9WgXcQ', ['Never Gonna Give You Up']);

      expect(proposal.title).toMatch(/\bwatch\b/i);
      expect(proposal.title).toMatch(/never gonna give you up/i);
    });

    it('reads no priority, due date, place or next action from a link’s name', async () => {
      const proposal = await readWith('read later https://example.com/news/ship', ['URGENT: ship by Friday, for Admin and money']);

      expect(proposal.priority).toBeNull();
      expect(proposal.dueDate).toBeNull();
      expect(proposal.place).toBeNull();
      expect(proposal.nextAction).toBeNull();
    });
  });
});

/**
 * "Capture: a captured chat screenshot is never seen by the reading" (issue 2149): the clean-up is sent the images of a
 * capture and answers whether they are a chat, from which app, from whom, and what is asked. **Every screenshot is made up**
 * (apps/api/tests/contract/screenshots/generate.mjs, fictional people and numbers), and none is one the prompt's own worked
 * example shows, so a case is the model deciding and not recalling. Only the real model shows the wording holds.
 */
describe('Capture', () => {
  const screenshot = (name: string): ImageToRead => ({
    mediaType: 'image/png',
    base64: readFileSync(join(dirname(fileURLToPath(import.meta.url)), 'screenshots', `${name}.png`)).toString('base64'),
  });

  /** The reading of images with the words typed beside them, or none; throws where nothing usable came back. */
  async function readScreens(words: string, ...names: string[]) {
    const answer = await reading.cleanUpNote(words, [], NO_STOOD, A_DAY, A_CONTRACT_RUN, [], names.map(screenshot));
    if (!('proposal' in answer)) throw new Error(`nothing usable came back: ${answer.discarded}`);
    return answer.proposal;
  }

  describe('a chat screenshot is read for who sent it and what they ask', () => {
    it('takes her messages after your last reply as the ask, from her, with the day she names', async () => {
      const proposal = await readScreens('', 'els-march-invoice');

      expect(proposal.chat?.sender).toBe('Els Maes');
      expect(proposal.title).toMatch(/invoice/i);
      expect(proposal.title).toMatch(/Els/);
      expect(proposal.chat?.messages).toMatch(/March invoice/i);
      expect(proposal.message).toMatch(/Els/);
      expect(proposal.nextAction).toMatch(/invoice/i);
      // Friday after Tuesday 2026-10-13, which is the day the capture says it was made on.
      expect(proposal.dueDate).toBe('2026-10-16');
      // She stated no priority.
      expect(proposal.priority).toBeNull();
    });

    it('names the app it can tell, from a closed list', async () => {
      const proposal = await readScreens('', 'els-march-invoice');

      expect(['WhatsApp', 'Chat']).toContain(proposal.chat?.app.name);
    });

    it('answers Chat or an app of the list for a chat that looks like none in particular', async () => {
      const proposal = await readScreens('', 'plain-chat-bram');

      expect(proposal.chat?.sender).toBe('Bram Wouters');
      expect(proposal.chat?.app.id).toMatch(/^chat/);
      expect(proposal.title).toMatch(/lease/i);
    });

    it('keeps what was asked before your reply as context, never as the title', async () => {
      const proposal = await readScreens('', 'els-asks-again');

      expect(proposal.chat?.sender).toBe('Els Maes');
      expect(proposal.title).toMatch(/invoice/i);
      expect(proposal.title).not.toMatch(/(room|meeting)/i);
    });

    it('takes the name over the bubble as the sender in a group chat', async () => {
      const proposal = await readScreens('', 'group-folding-tables');

      expect(proposal.chat?.sender).toBe('Dirk Peeters');
      expect(proposal.title).toMatch(/tables?/i);
    });

    it('titles the open point, or who it is with, where your message is last', async () => {
      const proposal = await readScreens('', 'my-message-last');

      expect(proposal.chat?.sender).toBe('Els Maes');
      expect(proposal.title).toMatch(/quote|offer|delivery|Els/i);
    });

    it('reads three screenshots of one chat as one conversation and writes one title', async () => {
      const proposal = await readScreens('', 'venue-1', 'venue-2', 'venue-3');

      expect(proposal.chat?.sender).toBe('Nadia Verbeke');
      expect(proposal.title).toMatch(/deposit|venue/i);
      expect(proposal.title).not.toMatch(/coffee/i);
      expect(proposal.chat?.messages).toMatch(/400/);
    });

    it('takes a priority she states, and none she did not', async () => {
      const proposal = await readScreens('', 'els-urgent');

      expect(proposal.priority).toBe('high');
    });

    it('lets your typed words decide the priority and the date where they disagree with her message', async () => {
      const proposal = await readScreens('no rush, after the holidays', 'els-urgent');

      expect(proposal.chat?.sender).toBe('Els Maes');
      expect(proposal.priority).toBe('low');
      expect(proposal.dueDate).not.toBe('2026-10-13');
    });

    it('answers in Dutch for a Dutch chat', async () => {
      const proposal = await readScreens('', 'dutch-offerte');

      expect(proposal.language).toBe('Dutch');
      expect(proposal.chat?.sender).toBe('Joris Maes');
      expect(proposal.title).toMatch(MARKERS.Dutch);
      expect(proposal.message).toMatch(MARKERS.Dutch);
      expect(proposal.title).not.toMatch(MARKERS.English);
    });
  });

  describe('an image that is not a chat is ignored', () => {
    it('writes the texts from your words alone and names no chat', async () => {
      const proposal = await readScreens('add this to the holiday album, call it Lisbon', 'beach');

      expect(proposal.chat).toBeNull();
      expect(proposal.title).toMatch(/album|lisbon/i);
    });

    it('proposes nothing for an image alone, which keeps its file name', async () => {
      const answer = await reading.cleanUpNote('', [], NO_STOOD, A_DAY, A_CONTRACT_RUN, [], [screenshot('beach')]);

      expect(answer).toEqual({ discarded: 'the images are not a chat and the capture has no words' });
    });
  });
});

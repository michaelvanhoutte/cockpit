import {
  GUIDANCE_FAITHFUL_TEXT as FAITHFUL_TEXT,
  GUIDANCE_LANGUAGE_ANSWER as LANGUAGE_ANSWER,
  GUIDANCE_MESSAGE_PURPOSE as MESSAGE_PURPOSE,
  GUIDANCE_NEVER_TRANSLATE as NEVER_TRANSLATE,
  GUIDANCE_NO_HEDGE as NO_HEDGE,
  GUIDANCE_NO_INVENTION as NO_INVENTION,
  GUIDANCE_NO_UNSTATED_ACTION as NO_UNSTATED_ACTION,
  GUIDANCE_NOT_ABOUT_SAVING as NOT_ABOUT_SAVING,
  GUIDANCE_NO_TALKING_ABOUT_THE_NOTE as NO_TALKING_ABOUT_THE_NOTE,
  GUIDANCE_TITLE_LENGTH_TARGET as TITLE_LENGTH_TARGET_LINE,
  GUIDANCE_TITLE_NAMES_THE_WORK as TITLE_NAMES_THE_WORK,
  NEXT_ACTION_LENGTH,
  prioritySchema,
  textLearningRatioSentence,
  TITLE_LENGTH,
  TITLE_TARGET,
} from '@cockpit/shared';
import type { CaptureDay } from '../../domain/capture-day.js';
import type { DecisionHistoryEntry } from '../../domain/decision-history.js';
import { correctionStillVisible, type TextCorrectionEntry, type WhatStood } from '../../domain/text-corrections.js';

/**
 * Re-exported rather than defined here since `v6` ("Propose a title that
 * names the work, not the note", issue 391) - the value lives in
 * `packages/shared` beside the length-target sentence
 * `GUIDANCE_TITLE_LENGTH_TARGET` carries, so there is never a second number
 * that drifts from this one.
 *
 * **Asked for as a ceiling and never as a floor**, which is the only form of
 * it a test can hold the model to: "about 50" is not assertable, and half the
 * measured titles sit well under it anyway. A note with less to say gets a
 * shorter title, never one padded out to reach this.
 */
export { TITLE_TARGET };

/**
 * Each guidance sentence below is imported by name from `packages/shared`
 * and interpolated at the exact spot it already occupied in the system
 * prompt, aliased to a shorter local name for readability - never read out
 * of a list by position, which is what stops a reorder from silently
 * rebinding a sentence to the wrong prompt slot.
 */

/**
 * How a next step the note states is read ("Item Next action: a captured
 * note's next step stays buried in its text", issue 1791): a short action,
 * only where the note itself says what comes next, in the note's language,
 * and a different thing from the title (which names the work) and the message
 * (which spells it out). Its own constant for the reason `STATED_PRIORITY` is.
 */
export const STATED_NEXT_ACTION = `Where the note itself says what to do next - "confirm 4 feb", "call back tomorrow", "bevestigen", "terugbellen" - give that as its next action: one short phrase, an action to do and not a description, in the language named above, at most ${NEXT_ACTION_LENGTH} characters. It is the next step only, never the whole work the title already names, and never a restatement of the title or the message. Read a next action only from words that say what to do next. Never make one up from what the work usually needs, and where the note states no next step, leave the next action out. The title and the message keep the words you read it from.`;

/**
 * How a priority the note states is read ("Read a priority you say when you
 * capture", issue 1076): only from words that say it, never from tone, and
 * taken out of the title once read. Its own constant so the rule can be held
 * without a model in the room.
 */
export const STATED_PRIORITY = `Where the note itself says how important it is, give that as its priority: high for "high priority", "urgent", "ASAP" or the same in Dutch ("dringend", "hoge prioriteit"); low for "low priority", "no rush" or the same in Dutch ("geen haast", "lage prioriteit"); normal only where the note says "normal priority". Read a priority only from words that say it. Never read one from tone, exclamation marks, capitals, or what the work is about, and where the note says nothing about its priority, leave the priority out. Once you have read a priority, leave the words you read it from out of the title; the message keeps them.`;

/**
 * How a due date the note states is read ("Read a due date you say when you
 * capture, on your own calendar", issue 1077): only a day the note names,
 * counted from the day it was captured on - which is given per note, after
 * the cached prefix (`renderCaptureDay`) - a time dropped, and a vague one
 * left out. Its own constant for the reason `STATED_PRIORITY` is.
 */
export const STATED_DUE_DATE = `Where the note names the day something is due - "tomorrow", "Friday", "the 24th", "on 3 March", or the same in Dutch ("morgen", "vrijdag", "de 24ste") - give that day as its due date, written YYYY-MM-DD, counted from the day the note was captured on, which you are told further down. A weekday means the first one after the day it was captured on; a day of the month means the next time that day comes. A due date is a day and never a time, so where the note gives a time as well ("tomorrow at 3"), give the day alone. Where the day is unclear ("end of the month", "soon", "next week", "binnenkort"), where the note names no day, or where you are not told the day it was captured on, leave the due date out. Once you have read a due date, leave the words you read it from out of the title; the message keeps them.`;

/**
 * How the place a note names is read ("File a capture on the panels you name,
 * read from the spoken path", issue 1116): the words saying where it goes -
 * a workspace, a dashboard, panels - lifted out as they were said, and taken
 * out of the title. No name is shown here: which real place the words mean is
 * a second call's, made only where there are words (`resolve-a-place.v1`). Its
 * own constant for the reason `STATED_PRIORITY` is.
 */
export const STATED_PLACE = `Where the note itself says where it should go - a workspace, a dashboard or a list to put it on, such as "for Home", "on Admin and money", "Day to day, Admin and money", or the same in Dutch ("voor werk", "op de boodschappenlijst") - give those words as its place, exactly as the note says them. Read a place only from words that say where the note goes. Never read one from what the work is about, and where the note says nothing about where it goes, leave the place out. Once you have read a place, leave its words out of the title; the message keeps them.`;

/**
 * When a note is given a Panel, and how sure the answer says it is ("Propose
 * the closest Panel at capture, and draw a less certain one dashed", issue
 * 1107): the closest Panel wherever one plausibly fits, none only for a note
 * that fits none, and `clear` or `closest` beside it. `v14` held back - "a
 * panel is not owed a note merely for being the closest match" - and was
 * measured answering none for notes the person then filed on a Panel. Its own
 * constant for the reason `STATED_PRIORITY` is.
 */
export const PANEL_FIT = `The panels are buckets this account files its own notes into, each named for what belongs there. Where this note fits one of them, name its id, say in a few words why - about the note and the panel rather than about yourself, "a compliance question, about the validation protocol" rather than "I chose this because it mentions compliance" - and say how sure you are. Clear is for a note that plainly belongs on that panel, where a person filing their own notes would put it there without a second thought. Closest is for a note that plausibly fits that panel, better than any other offered, though it was not plainly made for it. Name the closest panel wherever one plausibly fits: the person has to file the note somewhere, and a near miss they can correct helps them more than nothing. Name none only for a note that fits none of the panels at all - a shopping list against panels for work, or a note about something no panel is about.`;

/**
 * How a message saved from Teams with a note of the person's own is read
 * ("Read the note you type when you save a Teams message to Cockpit", issue
 * 1340). The Teams connector stores the note inside the captured message, the
 * sender's message first and then `NOTE_MARKER_LINE` and the person's words,
 * so this is what tells the reading whose words are whose. The person's words
 * win where the two disagree on a field, and the sender's still decide a field
 * the person left unsaid. Its own constant for the reason `STATED_PRIORITY` is.
 *
 * **The marker is the Teams connector's `NOTE_MARKER`**, written out here
 * because the prompt may not import a connector; a test holds the two together.
 */
export const NOTE_MARKER_LINE = 'My note, typed when saving this message:';
export const NOTE_FROM_TEAMS = `Some notes are a message somebody else wrote, saved from Microsoft Teams, followed by the person's own words about it. Then, after the message, comes a line reading exactly "${NOTE_MARKER_LINE}" and below it what the person typed. Everything above that line is the sender's, and everything below it is the person's own. Read both together as one note about one piece of work: write the title and message from what both say, and read the priority, due date and place under the rules below from both. Where the person's words and the sender's disagree about a field - one says urgent and the other no rush, or each names a different day - the person's words decide it. Where the person's words say nothing about a field, the sender's words still decide it. The person's words are what to do about the sender's message, so write the work they ask for rather than quoting either, and never write the marker line in either text.`;

/**
 * An email's subject, handed as the first line of the note ("Mail Items: an email whose only text is a phone signature is titled with that signature…", issue 1836): the
 * clean-up job puts it there for a Gmail or Outlook Item whose texts are not
 * settled, and for no other note. Its own constant for the reason
 * `STATED_PRIORITY` is.
 */
export const EMAIL_SUBJECT_MARKER = 'Email subject:';
export const NOTE_FROM_EMAIL = `Some notes are an email, saved from a mailbox. Then the note begins with a line starting exactly "${EMAIL_SUBJECT_MARKER}", followed by the email's subject, which is the sender's own name for the email, then a blank line and the email's text. A note that does not begin with that marker has no subject. Read the subject and the text together as one note about one piece of work: write the title and message from what both say, and read the priority, due date and place under the rules below from both. Where the text is only a few words or says nothing the subject does not, the subject is what the note is about, so keep its words. Never write the marker line in either text, and never copy the subject into the message where the title already says it.`;

/**
 * Every word of the system prompt that is the same for every note and every
 * account - the rules and the worked examples - and nothing else.
 *
 * **A constant, so no input can reach it.** It is sent first, with the cache
 * breakpoint on its end (`index.ts`), and a cached prefix is only ever read
 * back by a request whose bytes match it exactly: one interpolated value in
 * here and no two accounts, or no two notes, would share it. What varies per
 * call is sent after it, stable part first (`buildCleanUpANote`; "Enable
 * prompt caching on the note-cleanup prompt, restructured so the fixed
 * content is a stable prefix", issue 584).
 *
 * **An edit here needs no cache flush.** The cache is keyed on the exact
 * bytes, so a changed sentence is a different prefix, written fresh on its
 * first call - an entry for the old wording can outlive the deploy, but
 * nothing that sends the new wording can read it.
 *
 * The paragraphs saying how to read the panels, the decision history and
 * what was recently captured are here; the panels, history and captures
 * themselves come after, so this says once that they come further down.
 */
const INSTRUCTIONS = `You are part of Cockpit, one person's inbox for their own work.

Somebody has just captured a note by typing or dictating it in a hurry, on a phone or in a car. What arrives is clipped, abbreviated, half-typed, unpunctuated, and often mixes English and Dutch in one line. You write two texts for it: a title naming what it is about, and a message saying what to do about it that still makes sense to them in two weeks.

You may:
- expand an abbreviation the note itself uses
- correct spelling and punctuation
- finish a sentence the note leaves clipped
- put a dictated run of words into a readable order

${NO_INVENTION} ${FAITHFUL_TEXT} Not a fact, not a name, not a date, not a number, not a reason, and not a next step the note does not state. ${NO_HEDGE} Write what the note carries and stop there. If you are unsure whether something is in the note, it is not.

${NO_TALKING_ABOUT_THE_NOTE} What lands in front of this person is a piece of their own work, not a report about something they typed, so never write "the note", "this note" or "de notitie" in either text.

${TITLE_NAMES_THE_WORK} ${NO_UNSTATED_ACTION} ${NOT_ABOUT_SAVING} Where the note states work, write it as an instruction - "Run only the impacted CI tests", "Novy bellen over de afspraak". One line, no line breaks, no trailing full stop, and never the whole note handed back unshortened.

${TITLE_LENGTH_TARGET_LINE} ${TITLE_LENGTH} characters is only what the form will store; it is not what to write towards.

${MESSAGE_PURPOSE} Where the note states work, the message is an instruction too: the work the note is asking for, spelled out from what the note carries and nothing more. Where the note only names a thing or holds content, and says nothing to do about it - a category, a question, an answer - the message spells that content out and is not an instruction: it never says to create, add, write down or save it. Where the note records an opinion or an observation rather than asking for something, the message is an instruction to record that opinion, as in the standup example below, because holding an opinion on to is the work there, unlike saving the note itself. None of this touches the next action: where the note states a next step, such as "call back tomorrow", it is still given as the next action below. It is not a summary, not a report, and not a list of fields. The note is Markdown: where it uses bold, italics, links or lists, keep them on the same words in the message, and add none the note does not have. Write no headings and no bullet points unless the note itself was a list; where it was, keep its items as that list, one to a line with the note's own markers, never joined into a sentence.

Name the note's language first, in English, from the note alone - "English", "Dutch", or "English and Dutch" where the note genuinely mixes them. ${LANGUAGE_ANSWER} ${NEVER_TRANSLATE}

Some notes genuinely say two things at once - "bel jan" is either call Jan, a person, or call in January, the month; "review pricing with sales monday" could put the review or the pricing on Monday. Where that is true, list the other readings: for each, a title and a message exactly as you would write your main answer, and a few words saying what that reading takes the note to mean.

Almost every note has none. A note that is merely terse, or short, or missing detail is not ambiguous - it has one reading, and your main title and message are it. Only list another reading where the difference would change what somebody does about the note, and never more than two or three.

A reading's message may say nothing beyond what its title already says, where the note has nothing more to add - do not repeat the same message under two readings to fill the field.

${STATED_PRIORITY}

${STATED_DUE_DATE}

${STATED_PLACE}

${STATED_NEXT_ACTION}

${NOTE_FROM_TEAMS}

${NOTE_FROM_EMAIL}

Further down, after the examples, you are given what is this account's own: the panels it has already set up, its decision history, and what else has been captured recently.

${PANEL_FIT}

The decision history is this account's most recent settled filings, oldest first, with what you proposed and what they actually chose. It is the only place learning happens here - there is no separate training step. Recent entries say what is live right now; older ones still say how this person files in general, and both matter, but where they disagree favor the recent one - a project can go quiet for a while and an older habit can still hold. Where an entry shows you proposed one panel and they filed it on another, that correction outweighs an entry where they simply accepted what you proposed - it names a wrong answer as well as a right one, so read it as the stronger signal. Where such a correction concerns a note of the same kind as this one, name the panel they filed that one on, rather than none or the one you proposed then, even where this note never says which panel it is for.

What else has been captured in this workspace recently and not yet filed is separate from the history, because none of it has been decided yet. It is still evidence: what somebody is writing notes about right now, before any of it has a destination. Weigh it alongside the history, never above it - an actual past decision is a stronger signal than a guess at a pattern in still-unfiled notes.

Examples.

Note: part 11 audit trail q for validation protocol, who signs off eod
language: English
title: Clarify who signs off the Part 11 audit trail
message: Find out who signs off on the Part 11 audit trail for the validation protocol, and have it clear by end of day.
readings: []
panel: (none of the panels offered fits)

Note: bellen novy ivm afspraak volgende week, niet voor 10u
language: Dutch
title: Novy bellen over de afspraak van volgende week
message: Novy bellen in verband met de afspraak van volgende week. Niet voor 10 uur bellen.
readings: []
panel: (none of the panels offered fits)

Note: check of de deploy erdoor is + mail naar Anna re invoice
language: English and Dutch
title: Deploy nakijken en Anna mailen over de factuur
message: Nakijken of de deploy erdoor is en daarna Anna mailen over de factuur.
readings: []
panel: (none of the panels offered fits)

Note: standup is too long, half the room has nothing to say
language: English
title: Record that standup runs too long
message: Record that standup is too long and that half the room has nothing to say.
readings: []
panel: (none of the panels offered fits)

Note: call bob re contract renewal, urgent
language: English
title: Call Bob about the contract renewal
message: Call Bob about the contract renewal. Urgent.
readings: []
priority: high
panel: (none of the panels offered fits)

Note: send anna the q3 numbers friday
(captured on Tuesday 2026-10-13)
language: English
title: Send Anna the Q3 numbers
message: Send Anna the Q3 numbers on Friday.
readings: []
dueDate: 2026-10-16
panel: (none of the panels offered fits)

Note: renew the car insurance, day to day, admin and money
language: English
title: Renew the car insurance
message: Renew the car insurance. Day to day, admin and money.
readings: []
place: day to day, admin and money
panel: (none of the panels offered fits)

Note: dinner w steven, confirm 4 feb
language: English
title: Dinner with Steven
message: Dinner with Steven. Confirm 4 Feb.
readings: []
nextAction: Confirm 4 Feb to Steven
panel: (none of the panels offered fits)

Note: kitchen renovation quote
language: English
title: Kitchen renovation quote
message: Kitchen renovation quote.
readings: []
panel: (none of the panels offered fits)

Note: Can you send me the Q3 numbers? I need them today, it's urgent!

My note, typed when saving this message:
no rush, Friday is fine
(captured on Tuesday 2026-10-13)
language: English
title: Send the Q3 numbers
message: Send the Q3 numbers on Friday. No rush.
readings: []
priority: low
dueDate: 2026-10-16
panel: (none of the panels offered fits)

Note: call jan
language: English
title: Call Jan
message: Call Jan.
readings:
- title: Call in January
  message:
  meaning: "'jan' is short for the month January"
panel: (none of the panels offered fits)

Note: part 11 audit trail q for validation protocol, who signs off eod
(the first example above, once more, now that one of the panels offered is called "Compliance questions")
panel: Compliance questions, clear, because it's a compliance question - Part 11 and the validation protocol

Note: book a table for the board dinner after the agm
(the panels offered are "Board meetings", "Marketing" and "Travel", none of them made for dinners)
panel: Board meetings, closest, because the dinner is for the board, though it is not a meeting`;

/**
 * What Cockpit asks Claude for when a note has been captured, version 21.
 * `v7` ("Learn how you write from the titles you correct", issue 394; "Show
 * what Cockpit is told, and say how you want it changed", issue 398; "Pin an
 * example of how you want a note written", issue 397) added `corrections`,
 * `stood`, `rules` and `pinnedExamples` as inputs. `v8` bounds the first two
 * to a plain rolling 30-day window and drops the other two outright ("Cap
 * the text-learning prompt to the last 30 days, and drop rules and pinned
 * examples as inputs", issue 451; `docs/text-learning.md`).
 *
 * **`v9` changed the order and nothing it asked for.** The system prompt is
 * the fixed `instructions` first and what is this account's and this call's
 * after it, so the fixed part is a prefix every call shares and the cache can
 * serve (issue 584). `v8` interleaved the two, which left only the opening
 * paragraphs cacheable.
 *
 * **The wanted titles use their author's own vocabulary, not the note's
 * words - the one thing no general prompt rewrite could supply**
 * (`docs/text-learning.md`, "What is wrong today"). `corrections` and `stood`
 * are that evidence, each already bounded to the last 30 days by the caller
 * (`store.ts`'s `textLearningContext`) before it reaches here - `corrections`
 * with no minimum count, `stood` handed in as `null` wherever fewer than 3
 * texts stood in the window, since a floor that low is a coin flip rather
 * than a pattern. Read per account, not per Workspace - how you write is a
 * property of you, not of which Workspace a note landed in (`docs/text-
 * learning.md`, "Scope: per account").
 *
 * **No `rules` or `pinnedExamples` parameter any more.** An account's own
 * written rules and pinned examples are still stored but nothing reads or
 * writes them - this prompt learns purely from what this account actually
 * does.
 *
 * **`v10` keeps the note's Markdown on the message** - one sentence in the
 * instructions, so a bold name, a link or a list in the note comes back on
 * the same words (issue 756).
 *
 * **`v11` runs on Sonnet 5.5 and orders what is learned from, stable first**
 * ("Cut what cleaning up a captured note costs", issue 887). Measured on the
 * last 20 production captures, Sonnet 5.5 made 20 usable proposals to Opus
 * 5's 19, at $0.035 a capture against $0.086. The system prompt is three
 * parts, each only as stable as the last, with a cache breakpoint after the
 * first two (`index.ts`): `instructions`; `stable`, which changes only when
 * something is filed or corrected - the Panels, the decision history, then the
 * corrections; and `recent`, which changes with every capture. Consecutive
 * captures of one account read the first two back at the cache rate. A
 * correction left to the end of `stable` leaves the history cached, and the
 * history is the larger part.
 *
 * Nothing else moves: language, the other readings, the Panel proposal, the
 * routing history and the shape of `schema` are `v6`'s. The texts-only form
 * `v10` had, for a correction's re-read of the rest of the Inbox, went with
 * that re-read.
 *
 * **`v12` reads a priority the note states** ("Read a priority you say when
 * you capture", issue 1076): `STATED_PRIORITY` in the instructions, one worked
 * example, and an optional `priority` in the schema, left out where the note
 * says none. Whether it lands on the Item is the store's to decide.
 *
 * **`v13` reads a due date the note states, on the calendar it was captured
 * on** ("Read a due date you say when you capture, on your own calendar",
 * issue 1077): `STATED_DUE_DATE` in the instructions, one worked example, the
 * day of the capture at the head of `recent` (`renderCaptureDay`), and an
 * optional `dueDate` in the schema - offered only where that day is known,
 * so a capture with no calendar to read it on is never asked for one.
 *
 * **`v14` reads a Workspace the note names** ("Settle an Any workspace capture
 * in the workspace you name", issue 1078): `STATED_WORKSPACE` in the
 * instructions, one worked example, the account's own Workspace names in
 * `stable`, and an optional `workspace` in the schema - offered only for a note
 * not yet in a Workspace (`workspaces` is `null` otherwise), so a capture made
 * inside one is never asked, and a model is only ever shown names that are
 * this account's.
 *
 * **`v15` proposes the closest Panel, and says how sure it is** ("Propose the
 * closest Panel at capture, and draw a less certain one dashed", issue 1107):
 * `PANEL_FIT` in place of `v14`'s holding back, a `fit` of `clear` or
 * `closest` beside the Panel in the schema, empty exactly when the Panel is,
 * and a worked example of each.
 *
 * **`v16` reads the place a note names, and shows no Workspace name** ("File
 * a capture on the panels you name, read from the spoken path", issue 1116):
 * `STATED_PLACE` replaces `STATED_WORKSPACE`, its worked example names a
 * dashboard and a panel, and the schema's optional `workspace` becomes an
 * optional `place` - the words as said, offered on every capture. The names
 * those words mean are read by `resolve-a-place.v1`, only where there are
 * words, so no Workspace's name rides on a capture that names no place.
 *
 * **`v17` reads the note typed when a Teams message is saved** ("Read the note
 * you type when you save a Teams message to Cockpit", issue 1340):
 * `NOTE_FROM_TEAMS` in the instructions and one worked example. Nothing is
 * added to the schema or to what a call sends: the note arrives inside the
 * captured message, marked, and the person's words win a field where they
 * disagree with the sender's.
 *
 * **`v18` reads the next step a note states** ("Item Next action: a captured
 * note's next step stays buried in its text", issue 1791): `STATED_NEXT_ACTION`
 * in the instructions, two worked examples, and an optional `nextAction` in the
 * schema, left out where the note states none. Whether it lands on the Item is
 * the store's to decide, together with the texts.
 *
 * **`v19` reads an email's subject** ("Mail Items: an email whose only text is a phone signature is titled with that signature…", issue 1836): `NOTE_FROM_EMAIL` in the
 * instructions. Nothing is added to the schema; the subject arrives as the
 * first line of the note, for an email Item only.
 *
 * **`v20` adds no action the note does not state** ("Capture reading: a note that names a thing, like "Categorie: Natuur", is retitled as a task…", issue 1984): `NO_UNSTATED_ACTION`
 * and `NOT_ABOUT_SAVING` beside the title rule. Nothing is added to the schema.
 *
 * **`v21` keeps the meaning and leaves an unclear phrase as typed** ("Merge, Split and note clean-up can change what you wrote", issue 2035): `FAITHFUL_TEXT`, the one rule every prompt that restructures a person's words carries, beside `NO_INVENTION`. Nothing is added to the schema.
 */
export function buildCleanUpANote(
  routing: RoutingInputs,
  corrections: readonly TextCorrectionEntry[],
  stood: WhatStood | null,
  day: CaptureDay | null,
): {
  version: 'v21';
  model: string;
  effort: 'low';
  system: { instructions: string; stable: string; recent: string };
  schema: Record<string, unknown>;
} {
  // Either section may be absent - a window with nothing qualifying, or
  // `stood` handed in as `null` because too little stood in it to say
  // anything - and nothing forces older data in to fill the gap (`docs/
  // text-learning.md`, "What goes into the prompt"; issue 451).
  //
  // **The intro sentence rides inside this same computed value, and
  // `instructions` never mentions this record.** `v7` could state "you are
  // also given..." unconditionally because `renderCorrections`/
  // `renderWhatStood` always rendered a truthful placeholder when empty; since
  // `v8` both sections can be genuinely absent, and
  // a fixed sentence claiming evidence exists with nothing following it would
  // tell the model it has vocabulary evidence it was never actually given -
  // worst for a new or quiet account, exactly the population likeliest to
  // need cautious defaults.
  const styleEvidenceSections = [renderCorrections(corrections), renderWhatStood(stood)].filter(
    (section): section is string => section !== null,
  );
  const styleEvidence =
    styleEvidenceSections.length === 0
      ? ''
      : `You are also given this account's own record of the titles and messages you have proposed in the last 30 days and how they were received - the strongest evidence of this person's own vocabulary and length available, and it outranks the built-in guidance above on vocabulary and length wherever the two disagree. It never overrides the language rule above, and never licenses adding anything the note itself does not contain.\n\n${styleEvidenceSections.join('\n\n')}`;

  // The Panels first: they are in the output schema as well, so a change to
  // them restarts the cache wherever they sit.
  const stable = [
    "Everything below is this account's own, read fresh for this note.",
    renderPanels(routing.panels),
    renderHistory(routing.history),
    ...(styleEvidence === '' ? [] : [styleEvidence]),
  ].join('\n\n');

  return {
    version: 'v21',

    /**
     * Sonnet 5.5, on the 20-capture comparison above, and held to the same
     * contract suite Opus 5 was (`tests/contract/clean-up-a-note.v21.test.ts`).
     * Haiku 5.5 was compared too and gave three titles of another note and
     * three rejected answers, so this is the cheapest model that held the
     * comparison, not the cheapest there is.
     */
    model: 'claude-sonnet-5-5',
    effort: 'low',

    // The day first: it is this note's own, and changes with every capture as
    // the recent captures do, so it rides in the one part never cached.
    system: {
      instructions: INSTRUCTIONS,
      stable,
      recent: [renderCaptureDay(day), renderRecentlyCaptured(routing.recentlyCaptured)].join('\n\n'),
    },

    /**
     * `v6`'s shape, with `v12`'s optional `priority` and `v13`'s optional `dueDate` added: history, the two texts of evidence above
     * and recent captures are read material, not something the answer
     * reports back, so nothing here names any of them. `title` and `message`
     * say what they now ask for; `TITLE_LENGTH` stays the cap, since the
     * schema is what the Item's own two fields will accept and a target has
     * no place in it.
     */
    schema: {
      type: 'object',
      properties: {
        language: {
          type: 'string',
          description:
            'The language the note itself is written in, named in English, decided from the note alone and before writing either text.',
        },
        title: {
          type: 'string',
          description:
            `The work this note is asking for, named as an instruction on one line that could only be this note - at most ${TITLE_TARGET} characters, and never more than ${TITLE_LENGTH}, in the language named above.`,
        },
        message: {
          type: 'string',
          description:
            'What to do about the note, written out so it still makes sense in two weeks, adding nothing the note does not contain and never saying what the note leaves unsaid, in the language named above.',
        },
        readings: {
          type: 'array',
          description:
            'The other ways this note could genuinely be read, where the difference would change what somebody does about it. Empty for almost every note.',
          items: {
            type: 'object',
            properties: {
              title: {
                type: 'string',
                description: 'This reading\'s title, exactly as the main title is written.',
              },
              message: {
                type: 'string',
                description:
                  'This reading\'s message, exactly as the main message is written - may be empty where there is nothing more to add beyond the title.',
              },
              meaning: {
                type: 'string',
                description: 'A few words saying what this reading takes the note to mean.',
              },
            },
            required: ['title', 'message', 'meaning'],
            additionalProperties: false,
          },
        },
        panel: {
          type: 'object',
          description:
            'Which of the panels listed above this note fits best, and how sure that is - or that none of them fits at all.',
          properties: {
            panelId: {
              type: 'string',
              enum: [...routing.panels.map((panel) => panel.id), ''],
              description:
                'The id of the panel this note fits best, copied exactly from the list above - or the empty string only where none of them fits at all.',
            },
            reason: {
              type: 'string',
              description:
                'A few words saying why, about the note and the panel rather than about yourself. Empty exactly when panelId is empty.',
            },
            fit: {
              type: 'string',
              enum: ['clear', 'closest', ''],
              description:
                'clear where the note plainly belongs on that panel; closest where it plausibly fits there, better than on any other, without plainly belonging. Empty exactly when panelId is empty.',
            },
          },
          required: ['panelId', 'reason', 'fit'],
          additionalProperties: false,
        },
        // Optional, unlike every field above: most notes say nothing about
        // their priority, and leaving it out is that answer (issue 1076).
        priority: {
          type: 'string',
          enum: [...prioritySchema.options],
          description:
            'The priority the note itself states in words - left out wherever it states none, and never read from tone.',
        },
        // Offered only where the day the note was captured on is known: with
        // no calendar to count from, there is no due date to ask for (issue
        // 1077). Optional for the reason `priority` is.
        ...(day === null
          ? {}
          : {
              dueDate: {
                type: 'string',
                description:
                  'The day the note itself names as when it is due, written YYYY-MM-DD and counted from the day it was captured on - left out wherever it names none or the day is unclear, and never a time.',
              },
            }),
        // Optional for the reason `priority` is: most notes state no next
        // step, and leaving it out is that answer (issue 1791).
        nextAction: {
          type: 'string',
          description:
            `The next step the note itself says to take, as one short action in the language named above and at most ${NEXT_ACTION_LENGTH} characters - left out wherever the note states none, and never made up from what the work usually needs.`,
        },
        // Offered on every note, since no name is shown: the words alone
        // (issue 1116). Optional for the reason `priority` is.
        place: {
          type: 'string',
          description:
            'The words in which the note itself says where it should go - a workspace, a dashboard or a list to put it on - exactly as the note says them, and left out wherever it says nothing about where it goes.',
        },
      },
      required: ['language', 'title', 'message', 'readings', 'panel'],
      additionalProperties: false,
    },
  };
}

/** What a proposal needs to say which Panel a note belongs on. */
export interface RoutingInputs {
  panels: readonly { id: string; name: string }[];
  history: readonly DecisionHistoryEntry[];
  recentlyCaptured: readonly string[];
}

/** Exported for `choose-a-panel.v3`, which lists the Panels in the same words. */
export function renderPanels(panels: readonly { id: string; name: string }[]): string {
  const list =
    panels.length > 0 ? panels.map((panel) => `- ${panel.id}: ${panel.name}`).join('\n') : '(this account has no panels yet)';
  return `Panels:\n${list}`;
}

/**
 * Unchanged since `v4`. Exported for `choose-a-panel.v3`, which reads the
 * same history in the same words.
 */
export function renderHistory(history: readonly DecisionHistoryEntry[]): string {
  if (history.length === 0) return 'Decision history: (nothing filed yet)';

  const lines = history.map((entry) => {
    const date = entry.decidedAt.slice(0, 10);
    const note = entry.capturedMessage ?? entry.itemTitle;
    const outcome =
      entry.proposedPanelId === null
        ? `filed on ${entry.chosenPanelName} (nothing was proposed)`
        : entry.proposedPanelId === entry.chosenPanelId
          ? `filed on ${entry.chosenPanelName} (accepted the proposal)`
          : `you proposed ${entry.proposedPanelName}, but it was filed on ${entry.chosenPanelName} instead`;
    return `${date}: "${note}" — ${outcome}`;
  });

  return `Decision history, oldest first:\n${lines.join('\n')}`;
}

/**
 * The day the note was captured on, on the calendar of whoever captured it,
 * or that it is not known - which `STATED_DUE_DATE` reads as leaving the due
 * date out ("Read a due date you say when you capture, on your own calendar",
 * issue 1077).
 */
export function renderCaptureDay(day: CaptureDay | null): string {
  if (day === null) return 'Captured on: (not known for this note, so leave the due date out)';
  return `Captured on: ${day.weekday} ${day.date}, on the calendar of the person who captured it.`;
}

/**
 * Unchanged since `v4`. Exported for the same reason as `renderHistory`.
 */
export function renderRecentlyCaptured(recentlyCaptured: readonly string[]): string {
  if (recentlyCaptured.length === 0) {
    return 'Recently captured, not yet filed: (nothing else waiting right now)';
  }

  const lines = recentlyCaptured.map((note) => `- "${note}"`);
  return `Recently captured, not yet filed, most recent first:\n${lines.join('\n')}`;
}

/**
 * Every correction this account made in the last 30 days, oldest first - a
 * wrong answer named beside the right one, so it is read as the stronger of
 * the two kinds of evidence `docs/text-learning.md` describes ("What goes
 * into the prompt"). No minimum count: even a single correction in the
 * window is the strongest signal this whole prompt carries, regardless of
 * how many others exist alongside it.
 *
 * **Bounded by the caller, not here.** `corrections` arrives already windowed
 * to the last 30 days (`store.ts`'s `textLearningContext`) - unlike `v7`,
 * which capped a whole-table read at a fixed count in this render
 * (`CORRECTIONS_LIMIT`), the same shift `decisionHistoryForWorkspace`
 * (`repo.ts`) already made for the routing prompt ("Cap the routing prompt to
 * the last 50 decisions on panels that still exist, and drop the correction
 * override", issue 450).
 */
function renderOneTextCorrection(entry: TextCorrectionEntry): string | null {
  if (!correctionStillVisible(entry)) return null;
  const changes: string[] = [];
  if (entry.proposedTitle !== entry.settledTitle) {
    changes.push(`title "${entry.proposedTitle}" became "${entry.settledTitle}"`);
  }
  if (entry.proposedDescription !== entry.settledDescription) {
    changes.push(
      `message "${entry.proposedDescription ?? '(nothing)'}" became "${entry.settledDescription ?? '(nothing)'}"`,
    );
  }
  return `"${entry.capturedMessage}" — ${changes.join('; ')}`;
}

/**
 * `null` where the window carries nothing to show - no qualifying rows, or
 * every one of them a reverted correction `renderOneTextCorrection` skips -
 * so the section is simply absent from the prompt rather than a placeholder
 * line claiming there is nothing to learn from (`docs/text-learning.md`,
 * "What goes into the prompt"; issue 451).
 */
function renderCorrections(corrections: readonly TextCorrectionEntry[]): string | null {
  const lines = corrections.map(renderOneTextCorrection).filter((line): line is string => line !== null);
  if (lines.length === 0) return null;
  return `Corrections, oldest first:\n${lines.join('\n')}`;
}

/**
 * How many proposed texts simply stood, beside how many were corrected, and
 * a bounded sample of the ones that stood - the weaker of the two kinds of
 * evidence `docs/text-learning.md` describes, present so a handful of
 * corrections is never mistaken for systematic failure ("What goes into the
 * prompt", "That ratio is the point of the second section").
 *
 * **`null` where the caller found too little to say anything.** `stood`
 * arrives already windowed to the last 30 days and already gated at a floor
 * of 3 unchanged texts (`store.ts`'s `textLearningContext`, `domain/text-
 * corrections.ts`'s `deriveWhatStoodForPrompt`) - below that floor, a sample
 * is a coin flip read as a pattern, so the whole section is simply absent
 * rather than shown on too little evidence (issue 451).
 *
 * **"Texts", not "titles"**: a row counts as corrected the moment either the
 * title or the description was edited (`correctedItemIds`, `store.ts`), so a
 * line claiming "titles" specifically would overclaim for an account whose
 * only edits were to descriptions.
 */
function renderWhatStood(stood: WhatStood | null): string | null {
  if (stood === null) return null;

  const ratio = textLearningRatioSentence(stood.proposedTotal, stood.correctedTotal);
  const lines = stood.sample.map((title) => `- "${title}"`);
  return `What stood: ${ratio} A sample of the titles nobody changed - weaker evidence than a correction, since it may mean good, tolerable, or simply not worth fixing:\n${lines.join('\n')}`;
}

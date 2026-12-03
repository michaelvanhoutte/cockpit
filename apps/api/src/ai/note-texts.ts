import { asNextAction, chatAppNamed, cutTo, itemDescriptionSchema, itemTitleSchema, nextActionSchema, prioritySchema, TITLE_LENGTH, type ChatApp, type Priority } from '@cockpit/shared';
import { z } from 'zod';
import { EMAIL_SUBJECT_MARKER } from './prompts/clean-up-a-note.v25.js';
import type { PlaceNamed } from '../domain/spoken-path.js';

/**
 * The texts Cockpit proposes for a captured note, and the reading of an
 * answer that decides whether they may be used at all ("Clean up a captured
 * note into a clear title and a fuller message", issue 296; "Offer the other
 * readings when a captured note says two things", issue 297).
 *
 * Pure and here rather than beside the call in `index.ts`, because this is the
 * half that decides something: every way an answer can be unusable ends in the
 * Item keeping the mechanical title capture gave it, and that is a branch worth
 * proving without a model in the room.
 */

/**
 * The note as the clean-up reads it ("Mail Items: an email whose only text is a phone signature is titled with that signature…", issue 1836): for an Item of a source
 * whose titles are subjects (`sourcesTitledBySubject`) with its texts neither
 * settled nor proposed, its subject - the Item's title, still the one it
 * arrived with, unless it is the source's no-subject title - on a line of its
 * own starting `EMAIL_SUBJECT_MARKER`, then a blank line. Any other note
 * is read as captured. **Read only, never stored**: the
 * captured note and the description stay the email's own words.
 */
export function noteAsRead(
  item: { source: string; title: string; textsSettledAt: string | null; textsProposedAt: string | null },
  capturedMessage: string,
  titledBySubject: ReadonlyMap<string, string>,
): string {
  const noSubject = titledBySubject.get(item.source);
  // Only while the title is still the arrival one: a proposal already written (a retry) or settled texts make it Cockpit's or the person's.
  if (noSubject === undefined || item.textsSettledAt !== null || item.textsProposedAt !== null) return capturedMessage;
  if (!item.title.trim() || item.title === noSubject) return capturedMessage;
  return `${EMAIL_SUBJECT_MARKER} ${item.title}\n\n${capturedMessage}`;
}

/**
 * One other way the note could be read, in the model's own field names -
 * `message` rather than `description`, matching `NoteTexts` below. `index.ts`
 * is what translates a usable one onto the wire shape the Item's own form
 * uses (`ItemReading`, in `@cockpit/shared`).
 */
export interface ReadingCandidate {
  title: string;
  message: string;
  /** A few words saying what this reading takes the note to mean. */
  meaning: string;
}

/**
 * What the images of a capture turned out to be, where they are a chat ("Capture: a captured chat screenshot is never seen by
 * the reading", issue 2149): the app, from the closed list or *Chat*, the sender the screenshot showed (null where it showed
 * none) and the sender's messages as written.
 */
export interface ChatRead {
  app: ChatApp;
  sender: string | null;
  messages: string;
}

/** What comes back, once it is known to be usable. */
export interface NoteTexts {
  /** The language the model named for itself before writing either text. */
  language: string;
  title: string;
  message: string;
  /** The other ways the note could be read, where the model genuinely found any. */
  readings: ReadingCandidate[];
  /** The priority the note stated, or null where it stated none ("Read a priority you say when you capture", issue 1076). */
  priority: Priority | null;
  /** The day the note named as due, `YYYY-MM-DD`, or null where it named none ("Read a due date you say when you capture, on your own calendar", issue 1077). */
  dueDate: string | null;
  /** The words in which the note said where it goes, as it said them, or null where it said none ("File a capture on the panels you name, read from the spoken path", issue 1116). Which places they mean is a second call's to read. */
  place: string | null;
  /** The next step the note states, or null where it states none or the answer cannot be used ("Item Next action: a captured note's next step stays buried in its text", issue 1791). */
  nextAction: string | null;
  /** What the images were, or null where none were sent or they are not a chat. */
  chat: ChatRead | null;
}

/**
 * The shape the main proposal's two texts have to be, in the words the fields
 * they land in already use: `set_title` and `set_description` are what a
 * person edits these two with, so a proposal that would not fit their schemas
 * is one the form could not have accepted either.
 *
 * `min(1)` on both because a proposal with nothing in it is not a proposal,
 * and because `itemTitleSchema` deliberately allows the empty string - a
 * person is allowed to clear a title, and Cockpit is not allowed to propose
 * that they should.
 *
 * **`readings` is deliberately not a field of this schema.** It is read
 * separately, below, and nothing about its shape can refuse the title and
 * message here: a note is cleaned up whether or not the rarer ask on the same
 * call came back usable, exactly as it was before that ask existed ("Offer
 * the other readings when a captured note says two things", issue 297).
 */
const answerSchema = z.object({
  language: z.string().trim().min(1),
  title: itemTitleSchema.refine((title) => title.length > 0, {
    message: 'a proposed title has to name the note',
  }),
  message: itemDescriptionSchema.min(1),
});

/**
 * The rules one reading has to obey, once the shape above says it has the
 * three fields at all.
 *
 * **The same rule the title above obeys, and the message may say nothing at
 * all.** A reading exists to offer a different title; where the note has
 * nothing more to add beyond that, an empty message is the honest answer, not
 * a discarded one - unlike the main proposal, which is the one reading
 * Cockpit is confident enough to write onto the Item unasked, and so has to
 * justify itself with more than a title alone.
 */
const readingSchema = z.object({
  title: itemTitleSchema.refine((title) => title.length > 0, {
    message: 'a reading has to name the note',
  }),
  message: itemDescriptionSchema,
  meaning: z.string().trim().min(1),
});

/**
 * Either the proposal, or why there is not one.
 *
 * A reason rather than a bare null: every one of these means the Item silently
 * keeps its mechanical title, so the only place the difference between "the
 * model refused", "the answer was not JSON" and "the title was too long" can be
 * seen is the logs.
 */
export type ProposalRead = { proposal: NoteTexts } | { discarded: string };

/**
 * Reads what came back, and refuses it rather than repairing it.
 *
 * **Nothing here trims, cuts or fills in.** Repairing a model's answer would
 * make the one rule that outranks the rest unenforceable: a title cut to 200
 * characters is still whatever the model decided to say, and the point of
 * validating is to be able to fall back to the text capture wrote, which is
 * known to contain only what was typed.
 *
 * **Nothing about `readings` can discard the title and message.** The two are
 * read by `answerSchema` alone; `readings` is read afterwards, from the same
 * parsed object, and stands or falls entirely on its own - missing, not an
 * array, or holding something that is not even an object all read as "none
 * found" rather than as a reason to throw away an otherwise usable proposal.
 * The one thing this call is already relied on for must not become fragile
 * to the rarer thing riding along with it.
 *
 * **A reading that will not fit is dropped on its own, not sunk with the
 * others.** Each candidate in `readings` is checked against `readingSchema`
 * by itself, so one that would not fit the boxes it would land in is simply
 * not among them, and the readings that do fit are unaffected ("A reading
 * survives the same trip its title does", issue 297).
 *
 */
export function readProposal(raw: unknown, images?: { wordless: boolean }): ProposalRead {
  if (typeof raw !== 'string') return { discarded: 'the answer carried no text' };

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { discarded: 'the answer was not JSON' };
  }

  const read = answerSchema.safeParse(parsed);
  if (!read.success) {
    return { discarded: `the answer was not a proposal: ${read.error.issues.map((i) => `${i.path.join('.') || '(root)'}: ${i.message}`).join('; ')}` };
  }

  const candidates =
    typeof parsed === 'object' && parsed !== null
      ? (parsed as Record<string, unknown>).readings
      : undefined;
  const readings = (Array.isArray(candidates) ? candidates : []).flatMap((candidate) => {
    const usable = readingSchema.safeParse(candidate);
    return usable.success ? [usable.data] : [];
  });

  // Read on its own: a priority outside the three is no
  // priority, never a reason to discard the texts beside it (issue 1076).
  const priority =
    typeof parsed === 'object' && parsed !== null
      ? (prioritySchema.safeParse((parsed as Record<string, unknown>).priority).data ?? null)
      : null;

  // The same for a due date: anything but a calendar day - a time, a word,
  // a date that does not exist - is no due date (issue 1077).
  const dueDate =
    typeof parsed === 'object' && parsed !== null
      ? (z.iso.date().safeParse((parsed as Record<string, unknown>).dueDate).data ?? null)
      : null;

  // And the place words: any non-empty text here - which places they mean,
  // if any, is read by a second call and decided against the account's own
  // (issue 1116).
  const place =
    typeof parsed === 'object' && parsed !== null
      ? (z.string().trim().min(1).safeParse((parsed as Record<string, unknown>).place).data ?? null)
      : null;

  // And the Next action: missing, blank, not text or over its 200 characters
  // is none, never a reason to discard the title and message, and never cut
  // to fit, which could leave half a sentence (issue 1791).
  const nextAction =
    typeof parsed === 'object' && parsed !== null
      ? asNextAction(nextActionSchema.safeParse((parsed as Record<string, unknown>).nextAction).data)
      : null;

  // What the images were, read on its own as the rest are: only where images were sent, and a chat only where it says so.
  const chat = images === undefined ? null : readChat(typeof parsed === 'object' && parsed !== null ? (parsed as Record<string, unknown>).chat : undefined);
  // A capture of images alone has nothing to be titled from where they are not a chat: its file name stays (issue 2149).
  if (images?.wordless && chat === null) return { discarded: 'the images are not a chat and the capture has no words' };

  return { proposal: { ...read.data, readings, priority, dueDate, place, nextAction, chat } };
}

/**
 * The chat the answer names, or null where it says the images are not one or does not say. An app outside the closed list, or
 * one not given, is *Chat*; a sender that is blank is none, and one over a title's length is cut, as a name is anywhere.
 */
function readChat(answered: unknown): ChatRead | null {
  if (typeof answered !== 'object' || answered === null) return null;
  const chat = answered as Record<string, unknown>;
  if (chat.isChat !== true) return null;
  const sender = typeof chat.sender === 'string' ? cutTo(chat.sender.trim(), TITLE_LENGTH) : '';
  return {
    app: chatAppNamed(chat.app),
    sender: sender === '' ? null : sender,
    messages: typeof chat.messages === 'string' ? chat.messages.trim() : '',
  };
}

/** The names a note's place words mean, or why nothing usable came back. */
export type PlaceRead = { named: PlaceNamed } | { discarded: string };

const placeAnswerSchema = z.object({
  workspace: z.string(),
  dashboard: z.string(),
  panels: z.array(z.string()),
});

/**
 * Reads a place answer (`resolve-a-place.v1`): empty names read as none, and
 * an answer that is not one at all is discarded, which files nothing. Whether
 * a name is one of the account's, and where it points, is
 * `resolveSpokenPath`'s to decide, so nothing here checks a name against a
 * list.
 */
export function readPlace(raw: unknown): PlaceRead {
  if (typeof raw !== 'string') return { discarded: 'the answer carried no text' };

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { discarded: 'the answer was not JSON' };
  }

  const read = placeAnswerSchema.safeParse(parsed);
  if (!read.success) return { discarded: 'the answer was not a place' };
  const named = (name: string) => (name.trim() === '' ? null : name.trim());
  return {
    named: {
      workspace: named(read.data.workspace),
      dashboard: named(read.data.dashboard),
      panels: read.data.panels.map((panel) => panel.trim()).filter((panel) => panel !== ''),
    },
  };
}

/**
 * The length a title is written towards - shared with the prompt
 * (`clean-up-a-note.v21.ts`, which re-exports it) so the guidance line built
 * from it can never read a different number than the one actually sent to
 * the model.
 */
export const TITLE_TARGET = 50;

/**
 * The sentences the note-cleanup prompt is built from, each a named constant
 * `clean-up-a-note.v21.ts` imports and interpolates into the spot in the system
 * prompt it occupies.
 *
 * **Named constants, not an array read by position.** A reorder, insertion or
 * deletion of an array silently rebinds an unrelated sentence to a prompt slot,
 * or interpolates `undefined` into a live model call, with nothing at compile
 * time able to catch it. A named export can only ever bind to the name a caller
 * asked for; deleting one is a compile error at every import site.
 */
export const GUIDANCE_NO_INVENTION = 'You may not add anything the note does not contain.';
/**
 * The one rule for every text Cockpit writes from words a person wrote ("Merge,
 * Split and note clean-up can change what you wrote", issue 2035), stated once
 * and written into each prompt that restructures them: capture's clean-up, a
 * parent's story and Split's card titles.
 */
export const GUIDANCE_FAITHFUL_TEXT =
  'Keep the meaning of what was written. Add no fact, step or date that is not in it, and no topic the words do not carry. Tidy it - spelling, joining sentences, removing a repeated sentence - only where the meaning plainly stays the same, and leave a phrase whose meaning is unclear exactly as it was typed, word for word, rather than guess what it means.';
export const GUIDANCE_NO_HEDGE =
  "Where the note refers to something it never states - a document, a person, a decision, a deadline - leave it exactly as the note left it: do not choose one, and do not say that the note never says which.";
export const GUIDANCE_NO_TALKING_ABOUT_THE_NOTE = 'Neither text talks about the note.';
export const GUIDANCE_TITLE_NAMES_THE_WORK =
  'The title names the work in the fewest words that could only be this note.';
export const GUIDANCE_NO_UNSTATED_ACTION =
  'In the title and the message, never add an action the note does not state. A note that only names a thing - a category, a topic, a piece of content - is titled with that name ("Categorie: Natuur" stays "Categorie: Natuur", never "Categorie Natuur aanmaken"). A note that states work, or asks for something to be found out, decided or answered, keeps naming that work ("bel jan morgen" is still "Jan bellen"). A next step the note states is still given as its next action.';
export const GUIDANCE_NOT_ABOUT_SAVING =
  'Words asking for the note itself to be saved - "leg vast", "vastleggen", "voeg toe", "maak aan", "zet in Cockpit", "add to cockpit", "save this", "note this" - are not the work, because capturing it already did that: leave them out of the title, the message and the next action. A verb that is the actual work ("maak een afspraak bij de tandarts") stays.';
export const GUIDANCE_TITLE_LENGTH_TARGET = `Keep it to ${TITLE_TARGET} characters or fewer, and go well under that wherever the note carries less - a title is never padded out to reach a length.`;
export const GUIDANCE_MESSAGE_PURPOSE =
  'The message says what to do about the note, written out in full sentences so it makes sense again in two weeks.';
export const GUIDANCE_LANGUAGE_ANSWER = 'Then write the title and the message in that language.';
export const GUIDANCE_NEVER_TRANSLATE =
  'Never translate a note into another language, whatever language the examples below are in.';

/**
 * How many texts Cockpit has proposed and this account has looked at, and how
 * many of those were corrected - the same ratio `deriveWhatStood`
 * (`apps/api/src/domain/text-corrections.ts`) hands the prompt, rendered in
 * one place so the prompt can never say it two different ways.
 */
export function textLearningRatioSentence(proposedTotal: number, correctedTotal: number): string {
  return `${correctedTotal} of ${proposedTotal} proposed texts were corrected; the rest stood unchanged.`;
}

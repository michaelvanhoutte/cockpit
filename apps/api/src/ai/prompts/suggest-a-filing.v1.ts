import { FILING_SUGGESTIONS_MOST, FILING_SUGGESTIONS_MOST_OF_A_KIND, filingSurenessSchema } from '@cockpit/shared';
import { followedTheSuggestion, type FilingChoice, type FilingKind } from '../../domain/filing-decisions.js';

/**
 * The one waiting note ways of filing are being suggested for: what was
 * captured, and the two texts it carries now - proposed or, where somebody
 * edited them, theirs.
 */
export interface NoteToFile {
  capturedMessage: string;
  title: string;
  description: string | null;
}

/** A Panel the note could be filed on, with the category headings it already shows (none where it shows none). */
export interface PanelOffered {
  id: string;
  name: string;
  categories: readonly string[];
}

/**
 * An open Item the note could go inside or into: its words, where it is
 * filed (`null` for the Inbox) and whether it came from a source, which a note
 * cannot be merged into.
 */
export interface ItemOffered {
  id: string;
  title: string;
  description: string | null;
  panelName: string | null;
  fromSource: boolean;
}

/**
 * How much of a description the question carries. A description may run to
 * 60,000 characters and every waiting note is asked about again on every
 * settled filing, so all of it would be paid for over and over; what an Item
 * is about shows in its opening, which the title already carries.
 */
export const DESCRIPTION_SHOWN = 2_000;

/** How much of an open Item's description is listed beside its title: forty of them ride on every call. */
export const ITEM_DESCRIPTION_SHOWN = 160;

function shown(text: string, most: number): string {
  const one = text.replace(/\s+/g, ' ').trim();
  return one.length <= most ? one : `${one.slice(0, most)}…`;
}

/**
 * Every word of the system prompt that is the same for every note and every
 * account, and nothing else - so it can be the first cached prefix
 * (`index.ts`).
 */
const INSTRUCTIONS = `You are part of Cockpit, one person's inbox for their own work.

A note is waiting in their inbox. You suggest where it could be filed, best first, and nothing else: you do not rewrite the note.

There are three ways to file it:
- panel: the note becomes a task of its own on one of the panels. The panels are buckets this account files its own notes into, each named for what belongs there. Where a panel shows category headings, you may name one of them as the category.
- parent: the note becomes a sub-task of one of the open items, a piece of work that is part of that item. "Send company X my feedback on their proposal" is a sub-task of the item for company X.
- merge: the note is extra information for one of the open items, and becomes part of it. It adds a fact, a preference or a detail to work already tracked and is no work of its own: "make sure I use the Ghent dentist" is extra information for "Make dentist appointment". Never suggest a merge into an item marked as coming from a source.

Read the note as one piece of work; its title and description may have been corrected by the person themselves. Rank every suggestion on one scale, whichever way it files the note, so a sub-task can come first, a panel second and extra information third, whichever the note is. Give at most ${FILING_SUGGESTIONS_MOST} suggestions and at most ${FILING_SUGGESTIONS_MOST_OF_A_KIND} of any one way. The same item may be suggested both as a parent and as a merge. Suggest only what fits. Where nothing fits, answer with no suggestions at all, and never pad the list with a weak one to fill it.

Say how sure each suggestion is: ${filingSurenessSchema.options.join(', ')}. Sure is for a note that plainly belongs there, where a person filing their own notes would not think twice. Likely is for one that probably belongs there. Maybe is for a guess worth showing: the closest fit, though the note was not plainly made for it. Rank a sure suggestion above a likely one, and a likely one above a maybe.

Give each suggestion a reason of a few words, about the note and where it goes rather than about yourself, in the language of the note: "a compliance question, about the validation protocol" rather than "I chose this because it mentions compliance". Name a category only for a panel that shows category headings, and copy one of its headings exactly; otherwise leave the category empty.

After these instructions you are given what is this account's own: the panels it has set up, its decision history, and the open items nearest the note in meaning.

The decision history is this account's most recent settled filings, oldest first, of all three ways: a task on a panel, a sub-task of an item and extra information for an item, each with what was suggested first and what they actually chose. It is the only place learning happens here - there is no separate training step. Recent entries say what is live right now; older ones still say how this person files in general, and both matter, but where they disagree favor the recent one - a project can go quiet for a while and an older habit can still hold. Where an entry shows one way or place was suggested and they chose another, that correction outweighs an entry where they simply accepted what was suggested - it names a wrong answer as well as a right one, so read it as the stronger signal. It also shows which way this person files notes like these: one they put inside an item rather than on a panel, or merged into one, says how they read that kind of note.

The open items are the ones nearest the note in meaning, not every open item there is, so a suggestion is never owed to one of them.`;

/**
 * What Cockpit asks Claude when a waiting note needs ranked ways of being
 * filed: a task on a Panel, a sub-task of an open Item, or extra information
 * for one ("Inbox filing suggestions: a waiting note only ever gets one Panel
 * proposed", issue 2037). Version 1; it replaces `choose-a-panel`, which could
 * only name a Panel, and the Panel half of `clean-up-a-note`.
 *
 * Sent in the three parts `clean-up-a-note` is: `instructions`, then `stable`,
 * the Panels and the decision history, which change only on a filing, then
 * `recent`, the open Items, which change with every note. The note is the user
 * message, so every note of one refresh shares the first two, and the schema names no Item id, which would differ per note and so break that sharing. Haiku 4.5 caches
 * nothing under 4,096 tokens, so the first two pay off only once an account has
 * a long enough history.
 */
export function buildSuggestAFiling(
  note: NoteToFile,
  panels: readonly PanelOffered[],
  history: readonly FilingChoice[],
  items: readonly ItemOffered[],
): {
  version: 'v1';
  model: string;
  effort: null;
  system: { instructions: string; stable: string; recent: string };
  message: string;
  schema: Record<string, unknown>;
} {
  return {
    version: 'v1',

    /**
     * Haiku 4.5, at $1/$5 per million tokens: the cheapest model that held
     * `choose-a-panel`'s routing contract cases, tried first for the same
     * reason and held to those cases plus the sub-task and extra information
     * ones (`tests/contract/suggest-a-filing.v1.test.ts`). Sonnet 5.5 at
     * `effort: "low"` is the model to move to if a contract run fails them,
     * and is a change to this string and the line below, nothing more.
     *
     * **No `effort`**, which this model refuses, and no thinking, which it
     * does not do by default.
     */
    model: 'claude-haiku-4-5',
    effort: null,

    system: {
      instructions: INSTRUCTIONS,
      stable: ["Everything below is this account's own, read fresh for this note.", renderPanels(panels), renderHistory(history)].join('\n\n'),
      recent: renderItems(items),
    },

    // Each field quoted, so a note that itself runs over several lines cannot
    // pass for the lines after it.
    message: [
      `Captured note: ${JSON.stringify(note.capturedMessage)}`,
      `Title: ${JSON.stringify(note.title)}`,
      `Description: ${note.description ? JSON.stringify(shown(note.description, DESCRIPTION_SHOWN)) : '(none)'}`,
    ].join('\n'),

    schema: {
      type: 'object',
      properties: {
        suggestions: {
          type: 'array',
          description: `Up to ${FILING_SUGGESTIONS_MOST} ways to file the note, best first, ranked on one scale across all three ways. Empty where none fits.`,
          items: {
            type: 'object',
            properties: {
              kind: {
                type: 'string',
                enum: ['panel', 'parent', 'merge'],
                description: 'panel: a task of its own on a panel. parent: a sub-task of an open item. merge: extra information for an open item.',
              },
              target: {
                type: 'string',
                description: 'The id of the panel (for panel) or of the open item (for parent and merge), copied exactly from the lists above. The reader checks it against what was offered, so the schema stays the same for every note.',
              },
              category: {
                type: 'string',
                description: 'For panel only, one of the category headings that panel shows, copied exactly; otherwise the empty string.',
              },
              reason: {
                type: 'string',
                description: 'A few words saying why, about the note and where it goes rather than about yourself, in the language of the note.',
              },
              sureness: {
                type: 'string',
                enum: [...filingSurenessSchema.options],
                description: 'sure where the note plainly belongs there; likely where it probably does; maybe for a guess worth showing.',
              },
            },
            required: ['kind', 'target', 'category', 'reason', 'sureness'],
            additionalProperties: false,
          },
        },
      },
      required: ['suggestions'],
      additionalProperties: false,
    },
  };
}

function renderPanels(panels: readonly PanelOffered[]): string {
  if (panels.length === 0) return 'Panels: (this account has no panels that take notes)';
  const lines = panels.map(
    (panel) => `- ${panel.id}: ${panel.name}${panel.categories.length > 0 ? ` (category headings: ${panel.categories.map((heading) => JSON.stringify(heading)).join(', ')})` : ''}`,
  );
  return `Panels:\n${lines.join('\n')}`;
}

/** What a choice did, in the words a person files in: onto a panel, inside an item, or into one. */
function didWhat(kind: FilingKind, name: string): string {
  if (kind === 'panel') return `filed on ${name}`;
  const item = JSON.stringify(shown(name, 120));
  return kind === 'parent' ? `put inside the item ${item} as a sub-task` : `merged into the item ${item} as extra information`;
}

function suggestedAs(suggested: NonNullable<FilingChoice['suggested']>): string {
  if (suggested.kind === 'panel') return suggested.name;
  return `${suggested.kind === 'parent' ? 'a sub-task of' : 'extra information for'} ${JSON.stringify(shown(suggested.name, 120))}`;
}

/** The decision history, a line per choice: what was chosen, and whether it was what was suggested first. */
function renderHistory(history: readonly FilingChoice[]): string {
  if (history.length === 0) return 'Decision history: (nothing filed yet)';

  const lines = history.map((entry) => {
    const date = entry.decidedAt.slice(0, 10);
    const done = didWhat(entry.kind, entry.chosenName);
    const outcome =
      entry.suggested === null
        ? `${done} (nothing was suggested)`
        : followedTheSuggestion(entry)
          ? `${done} (accepted the suggestion)`
          : `you suggested ${suggestedAs(entry.suggested)}, but it was ${done} instead`;
    return `${date}: "${shown(entry.note, 300)}" — ${outcome}`;
  });

  return `Decision history, oldest first:\n${lines.join('\n')}`;
}

function renderItems(items: readonly ItemOffered[]): string {
  if (items.length === 0) return 'Open items nearest the note: (none)';
  const lines = items.map((item) => {
    const words = item.description ? ` - ${JSON.stringify(shown(item.description, ITEM_DESCRIPTION_SHOWN))}` : '';
    const place = item.panelName === null ? 'in the inbox' : `on ${item.panelName}`;
    return `- ${item.id}: ${JSON.stringify(shown(item.title, 200))}${words} (${place}${item.fromSource ? '; from a source, so never a merge target' : ''})`;
  });
  return `Open items nearest the note, nearest first:\n${lines.join('\n')}`;
}

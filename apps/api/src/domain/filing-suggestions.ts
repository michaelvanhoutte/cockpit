import type { FilingSuggestion } from '@cockpit/shared';
import { howAlike } from './duplicates.js';

/**
 * How many open Items a suggestion call reads beside the note ("Inbox filing
 * suggestions: a waiting note only ever gets one Panel proposed", issue 2037):
 * a bound on what Claude is sent, whatever the account's size.
 */
export const OPEN_ITEMS_READ = 40;

/** The most category headings listed beside one Panel. */
export const CATEGORIES_LISTED_PER_PANEL = 12;

/**
 * The notes placed most recently on the Workspace's Panels that a waiting note
 * is compared with, finished ones included ("Inbox filing suggestions: the
 * suggestion ignores where similar notes sit and what Panels hold", issue
 * 2128). A bound on a read that otherwise grows with every note ever finished
 * on a Panel; on the production copy it loses nothing.
 */
export const NOTES_COMPARED = 500;

/** How many of the most similar notes Claude is shown, each with the Panels it sits on. */
export const SIMILAR_NOTES_SHOWN = 25;

/** How many of a Panel's most recently placed notes Claude is shown, to say what the Panel is for. */
export const NOTES_SHOWN_PER_PANEL = 6;

/** The most ways a waiting note carries now: a Panel first, then two more. */
export const WAYS_KEPT = 3;

/**
 * The lookup's settings, the best of a sweep over the 200 filings before the
 * last 100 on the production copy: the 20 most similar notes vote, each with
 * its similarity to the 8th power (so a near twin outweighs many loose
 * matches), halved for every 14 days since it was placed where it sits.
 */
export const LOOKUP = { nearest: 20, power: 8, halfLifeDays: 14 } as const;

/** The reason a Panel the lookup alone put forward is shown with. */
export const LOOKUP_REASON = 'where notes like this one sit';

/** The reason the other Panel of the first one's name is shown with, where Claude gave it none. */
export const TWIN_REASON = 'the other Panel of that name';

/** A note on the Workspace's Panels, compared with the waiting one: its reading and each Panel it sits on, with when it was placed there. */
export interface PlacedNote {
  id: string;
  reading: readonly number[];
  sitsOn: readonly { panelId: string; since: string }[];
}

/** One Panel of the lookup's ranking, with its share of the whole vote. */
export interface LookupVote {
  panelId: string;
  share: number;
}

/** `placed` sorted by how alike each reads to `note`, most alike first, with that similarity. */
export function mostAlike<T extends PlacedNote>(note: readonly number[], placed: readonly T[]): { note: T; alike: number }[] {
  return placed
    .map((one) => ({ note: one, alike: howAlike(note, one.reading) }))
    .sort((a, b) => b.alike - a.alike || (a.note.id < b.note.id ? -1 : 1));
}

/**
 * Where the notes most like this one sit, as a ranking of Panels: each of the
 * `LOOKUP.nearest` most alike notes votes for every Panel it sits on, by its
 * similarity to the `LOOKUP.power` and halved for each `LOOKUP.halfLifeDays`
 * between when it was placed there and `at`. So a note moved onto a new Panel
 * teaches it at once, and one placed long ago weighs little. **No ranking
 * where no note is alike at all**, or none is placed.
 */
export function lookupRanking(alike: readonly { note: PlacedNote; alike: number }[], at: string): LookupVote[] {
  const weights = new Map<string, number>();
  const now = Date.parse(at);
  for (const { note, alike: similarity } of alike.slice(0, LOOKUP.nearest)) {
    for (const { panelId, since } of note.sitsOn) {
      const days = Math.max(0, (now - Date.parse(since)) / 86_400_000);
      const weight = Math.max(similarity, 0) ** LOOKUP.power * 0.5 ** (days / LOOKUP.halfLifeDays);
      weights.set(panelId, (weights.get(panelId) ?? 0) + weight);
    }
  }
  const total = [...weights.values()].reduce((sum, weight) => sum + weight, 0);
  if (total <= 0) return [];
  return [...weights]
    .filter(([, weight]) => weight > 0)
    .sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1))
    .map(([panelId, weight]) => ({ panelId, share: weight / total }));
}

/** The lookup's own ranking as ways to file the note, each a Guess, the first `most`: what is stored where Claude could not answer. */
export function guessFromLookup(lookup: readonly LookupVote[], most: number = WAYS_KEPT): FilingSuggestion[] {
  return lookup.slice(0, most).map((vote) => ({ kind: 'panel', panelId: vote.panelId, category: null, reason: LOOKUP_REASON, sureness: 'maybe' }));
}

/**
 * Claude's answer as the note will carry it ("Inbox filing suggestions: the
 * suggestion ignores where similar notes sit…", issue 2128):
 *
 * - **A Panel first**: Claude's first Panel, or where it named none the
 *   lookup's first, as a Guess. With neither, nothing is listed, not even an
 *   Item Claude was sure of.
 * - **Then, to three**: an Item only where Claude is Sure of it (the rest are
 *   dropped); the other Panel of the first one's name, where the Workspace has
 *   one, since two Panels of one name are the likeliest mix-up; the lookup's
 *   first, as a Guess where Claude left it out; Claude's other Panels; the
 *   lookup's others, as Guesses.
 * - **A Panel is Sure only where the lookup's first is the same Panel, its name
 *   is the only one of its kind among the Workspace's Panels, and Claude is not
 *   also sure the note goes inside or into an Item**; a Panel Claude was sure of
 *   otherwise is shown as Likely. Each condition takes out notes Sure was most
 *   often wrong on in the scoring command's replays.
 *
 * `panels` is what was offered, for their names.
 */
export function settleFilings(
  answer: readonly FilingSuggestion[],
  lookup: readonly LookupVote[],
  panels: readonly { id: string; name: string }[],
): FilingSuggestion[] {
  const named = (id: string) => panels.find((panel) => panel.id === id)?.name.trim().toLowerCase();
  const twinsOf = (id: string) => panels.filter((panel) => panel.id !== id && panel.name.trim().toLowerCase() === named(id)).map((panel) => panel.id);
  const [agreed] = lookup;
  const sureOfAnItem = answer.some((one) => one.kind !== 'panel' && one.sureness === 'sure');
  const earned = (one: FilingSuggestion): FilingSuggestion =>
    one.kind !== 'panel' || one.sureness !== 'sure' || (!sureOfAnItem && agreed?.panelId === one.panelId && twinsOf(one.panelId).length === 0)
      ? one
      : { ...one, sureness: 'likely' };

  const claudePanels = answer.filter((one) => one.kind === 'panel').map(earned);
  // The whole ranking, so the fill-up can reach past Panels already listed.
  const guesses = guessFromLookup(lookup, lookup.length);
  const [first, ...otherPanels] = claudePanels.length > 0 ? claudePanels : guesses;
  // No Panel from Claude or the lookup: nothing leads, so nothing is listed, an Item never first.
  if (first === undefined) return [];
  const kept: FilingSuggestion[] = [];
  const has = (one: FilingSuggestion) =>
    kept.some((other) => other.kind === one.kind && (other.kind === 'panel' ? other.panelId === (one as { panelId: string }).panelId : other.itemId === (one as { itemId: string }).itemId));
  const add = (one: FilingSuggestion | undefined) => {
    if (one && kept.length < WAYS_KEPT && !has(one)) kept.push(one);
  };
  add(first);
  for (const one of answer) if (one.kind !== 'panel' && one.sureness === 'sure') add(one);
  if (first.kind === 'panel') {
    const twins = twinsOf(first.panelId);
    const ranked = [...claudePanels, ...guesses].find((one) => one.kind === 'panel' && twins.includes(one.panelId));
    const twin = ranked ?? (twins[0] === undefined ? undefined : { kind: 'panel' as const, panelId: twins[0], category: null, reason: TWIN_REASON, sureness: 'maybe' as const });
    add(twin);
  }
  const lookupFirst = guesses[0];
  add(lookupFirst && (claudePanels.find((one) => one.kind === 'panel' && lookupFirst.kind === 'panel' && one.panelId === lookupFirst.panelId) ?? lookupFirst));
  for (const one of otherPanels) add(one);
  for (const one of guesses) add(one);
  return kept;
}

/** An open Item a note could be filed inside or into, with the meaning stored for it (`null` where nothing has read it). */
export interface OpenItemMeaning {
  id: string;
  reading: readonly number[] | null;
  updatedAt: string;
}

/**
 * The Items nearest the note in meaning, nearest first, at most `limit`.
 *
 * **Falls back to recency rather than failing**: with no meaning for the note,
 * or none for any Item, the most recently changed come instead, newest first.
 * An Item with no meaning where others have one ranks after every one that
 * has, newest first among themselves, so with forty read Items an Item the
 * reading has not reached yet is left out until it is read. Ties go to the more recently
 * changed Item, then the id, so the same Workspace always answers the same.
 */
export function nearestOpenItems<T extends OpenItemMeaning>(
  note: readonly number[] | null,
  candidates: readonly T[],
  limit: number = OPEN_ITEMS_READ,
): T[] {
  const newestFirst = (one: T, other: T) => (one.updatedAt < other.updatedAt ? 1 : one.updatedAt > other.updatedAt ? -1 : one.id < other.id ? -1 : 1);
  const read = note !== null && note.length > 0;
  const scored = candidates.map((candidate) => ({
    candidate,
    score: read && candidate.reading !== null && candidate.reading.length > 0 ? howAlike(note, candidate.reading) : null,
  }));
  return scored
    .sort((one, other) => {
      if (one.score !== null && other.score !== null && one.score !== other.score) return other.score - one.score;
      if ((one.score === null) !== (other.score === null)) return one.score === null ? 1 : -1;
      return newestFirst(one.candidate, other.candidate);
    })
    .slice(0, limit)
    .map((each) => each.candidate);
}

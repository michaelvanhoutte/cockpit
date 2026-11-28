import { FILING_SUGGESTIONS_MOST, FILING_SUGGESTIONS_MOST_OF_A_KIND, filingSuggestionSchema, filingSurenessSchema, itemCategorySchema, type FilingSuggestion } from '@cockpit/shared';
import { z } from 'zod';

/**
 * Either the ranked list a waiting note carries - empty where Claude found
 * nowhere to file it, which replaces whatever list it had - or why nothing
 * usable came back, which leaves the previous list standing ("Inbox filing
 * suggestions: a waiting note only ever gets one Panel proposed", issue 2037).
 */
export type FilingsRead = { suggestions: FilingSuggestion[] } | { discarded: string };

/** What `suggest-a-filing` was offered: the ids an answer may name, by what they are. */
export interface FilingsOffered {
  panelIds: ReadonlySet<string>;
  itemIds: ReadonlySet<string>;
  /** The headings each Panel was listed with; where given, a category not among them is read as none. */
  headings?: ReadonlyMap<string, readonly string[]>;
}

/** The heading as the Panel was listed with it, or null where the model made one up. */
function offeredHeading(offered: FilingsOffered, panelId: string, named: string): string | null {
  if (!offered.headings) return named;
  const wanted = named.trim().toLowerCase();
  return offered.headings.get(panelId)?.find((heading) => heading.trim().toLowerCase() === wanted) ?? null;
}

const answerSchema = z.object({ suggestions: z.array(z.unknown()) });

/** One entry as the model words it, before the kind decides what its target is. */
const entrySchema = z.object({
  kind: z.enum(['panel', 'parent', 'merge']),
  target: z.string(),
  category: z.string().optional(),
  reason: z.string(),
  sureness: filingSurenessSchema,
});

/**
 * Reads an answer, and refuses it rather than repairing it.
 *
 * **An answer that is not the schema is discarded**, not read as "nowhere
 * fits": reading it as an empty list would wipe a standing list on the
 * strength of a reply that said nothing. **An entry that does not fit is
 * dropped on its own**, as a reading is (`readProposal`): an unknown kind or
 * sureness, a target the call did not offer or of the wrong kind, a reason
 * left empty. The rest keep their order, which is the ranking, and the list is
 * cut to nine with at most three of a kind. The same target twice as the same
 * kind is kept once; the same Item as a parent and as a merge is kept twice.
 */
export function readFilingSuggestions(raw: unknown, offered: FilingsOffered): FilingsRead {
  if (typeof raw !== 'string') return { discarded: 'the answer carried no text' };

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { discarded: 'the answer was not JSON' };
  }
  const answer = answerSchema.safeParse(parsed);
  if (!answer.success) return { discarded: 'the answer was not a list of suggestions' };

  const kept: FilingSuggestion[] = [];
  const perKind = { panel: 0, parent: 0, merge: 0 };
  const seen = new Set<string>();
  for (const candidate of answer.data.suggestions) {
    if (kept.length >= FILING_SUGGESTIONS_MOST) break;
    const entry = entrySchema.safeParse(candidate);
    if (!entry.success) continue;
    const { kind, reason, sureness } = entry.data;
    const target = entry.data.target.trim();
    if (perKind[kind] >= FILING_SUGGESTIONS_MOST_OF_A_KIND || seen.has(`${kind}:${target}`)) continue;
    const category = itemCategorySchema.safeParse(entry.data.category ?? '');
    const suggestion = filingSuggestionSchema.safeParse(
      kind === 'panel'
        ? { kind, panelId: target, category: category.success ? offeredHeading(offered, target, category.data) : null, reason, sureness }
        : { kind, itemId: target, reason, sureness },
    );
    if (!suggestion.success) continue;
    if (!(kind === 'panel' ? offered.panelIds : offered.itemIds).has(target)) continue;
    seen.add(`${kind}:${target}`);
    perKind[kind] += 1;
    kept.push(suggestion.data);
  }
  return { suggestions: kept };
}

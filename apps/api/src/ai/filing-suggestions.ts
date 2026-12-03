import { filingSuggestionSchema, filingSurenessSchema, itemCategorySchema, type FilingSuggestion } from '@cockpit/shared';
import { z } from 'zod';
import { WAYS_KEPT } from '../domain/filing-suggestions.js';

/**
 * Either Claude's answer as suggestions - its Panels first, best first, then
 * the open Items it named, before the job applies its rules
 * (`settleFilings`) - or why nothing usable came back, which the job treats as
 * a failed call ("Inbox filing suggestions: the suggestion ignores where
 * similar notes sit…", issue 2128).
 */
export type FilingsRead = { suggestions: FilingSuggestion[] } | { discarded: string };

/** What `suggest-a-filing` was offered: each key the answer may name, to the id it stands for, and each Panel's headings. */
export interface FilingsOffered {
  panels: ReadonlyMap<string, string>;
  items: ReadonlyMap<string, string>;
  /** The headings each Panel was listed with, by id; where given, a category not among them is read as none. */
  headings?: ReadonlyMap<string, readonly string[]>;
}

/** The heading as the Panel was listed with it, or null where the model made one up. */
function offeredHeading(offered: FilingsOffered, panelId: string, named: string): string | null {
  if (!offered.headings) return named;
  const wanted = named.trim().toLowerCase();
  return offered.headings.get(panelId)?.find((heading) => heading.trim().toLowerCase() === wanted) ?? null;
}

const answerSchema = z.object({ panels: z.array(z.unknown()), items: z.array(z.unknown()) });

const panelSchema = z.object({ target: z.string(), category: z.string().optional(), reason: z.string(), sureness: filingSurenessSchema });
const itemSchema = z.object({ kind: z.enum(['parent', 'merge']), target: z.string(), reason: z.string(), sureness: filingSurenessSchema });

/**
 * Reads an answer, and refuses it rather than repairing it.
 *
 * **An answer that is not the schema is discarded**. **An entry that does not
 * fit is dropped on its own**: a key the call did not offer, an unknown kind or
 * sureness, a reason left empty. The rest keep their order, at most
 * `WAYS_KEPT` Panels and as many Items, each once.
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
  if (!answer.success) return { discarded: 'the answer was not a list of panels and items' };

  const panels: FilingSuggestion[] = [];
  for (const candidate of answer.data.panels) {
    if (panels.length >= WAYS_KEPT) break;
    const entry = panelSchema.safeParse(candidate);
    if (!entry.success) continue;
    const panelId = offered.panels.get(entry.data.target.trim());
    if (panelId === undefined || panels.some((one) => one.kind === 'panel' && one.panelId === panelId)) continue;
    const category = itemCategorySchema.safeParse(entry.data.category ?? '');
    const suggestion = filingSuggestionSchema.safeParse({
      kind: 'panel',
      panelId,
      category: category.success ? offeredHeading(offered, panelId, category.data) : null,
      reason: entry.data.reason,
      sureness: entry.data.sureness,
    });
    if (suggestion.success) panels.push(suggestion.data);
  }

  const items: FilingSuggestion[] = [];
  for (const candidate of answer.data.items) {
    if (items.length >= WAYS_KEPT) break;
    const entry = itemSchema.safeParse(candidate);
    if (!entry.success) continue;
    const itemId = offered.items.get(entry.data.target.trim());
    const kind = entry.data.kind;
    if (itemId === undefined || items.some((one) => one.kind !== 'panel' && one.kind === kind && one.itemId === itemId)) continue;
    const suggestion = filingSuggestionSchema.safeParse({ kind: entry.data.kind, itemId, reason: entry.data.reason, sureness: entry.data.sureness });
    if (suggestion.success) items.push(suggestion.data);
  }
  return { suggestions: [...panels, ...items] };
}

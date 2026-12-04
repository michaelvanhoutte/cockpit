import { useState } from 'react';
import { panelPlace, type RefinementScope, type RewriteHistoryEntry, type SuggestedPanel } from '@cockpit/shared';
import { changedFields, fieldChanged, fieldsLookedAt, type ChangedField } from '../cockpitChanges';
import { dateTimeLabel } from '../dateFormat';
import { LoadFailure } from './LoadFailure';
import { PRIORITY_LABELS } from '../priority';
import { dueDateLabel } from '../dueDate';

/**
 * What Cockpit changed, drawn: a time's words, and the before-and-after it
 * opens to ("Show what Cockpit changed on the item itself, and name it for what
 * it is", issue 690). Shared by the Inbox's window and by an item's own tab, and
 * loaded behind both - the form's initial code holds only what decides whether
 * there is a note (`cockpitChanges.ts`).
 */

const FIELD_LABEL: Record<ChangedField, string> = {
  title: 'Title',
  description: 'Description',
  suggestedPanel: 'Suggested panel',
  priority: 'Priority',
  dueDate: 'Due date',
  workspace: 'Workspace',
  panels: 'Panels',
};

export const WHY: Record<RefinementScope, string> = {
  'texts-and-panel': 'When you captured it',
  texts: 'After you edited another item',
  panel: 'After you filed another item',
  description: 'After you split it',
  rewrite: 'After you asked for a rewrite',
};

type FieldLine =
  | { field: ChangedField; kind: 'changed'; before: string; after: string }
  | { field: ChangedField; kind: 'unchanged'; value: string }
  | { field: ChangedField; kind: 'not-recorded' };

function textValue(text: string | null): string {
  return text ? text : 'None';
}

function panelValue(panel: SuggestedPanel | null): string {
  if (!panel) return 'None';
  return panel.name !== null && panel.dashboardName !== null
    ? panelPlace(panel.dashboardName, panel.name)
    : 'a deleted panel';
}

/** One field's line. */
function lineFor(entry: RewriteHistoryEntry, field: ChangedField): FieldLine {
  // Shown only where one was set, onto an item that had none.
  if (field === 'priority') {
    return { field, kind: 'changed', before: 'None', after: entry.prioritySet ? PRIORITY_LABELS[entry.prioritySet] : 'None' };
  }
  if (field === 'dueDate') {
    return { field, kind: 'changed', before: 'None', after: dueDateLabel(entry.dueDateSet) ?? 'None' };
  }
  if (field === 'workspace') {
    return { field, kind: 'changed', before: 'Any workspace', after: entry.workspaceSet ?? 'Any workspace' };
  }
  if (field === 'panels') {
    // Shown only where it filed the note, which it only does onto an item that was in none.
    return { field, kind: 'changed', before: 'None', after: entry.panelsFiledOn.join(', ') };
  }
  if (field === 'suggestedPanel') {
    if (entry.looksAt === null) return { field, kind: 'not-recorded' };
    return fieldChanged(entry, field)
      ? {
          field,
          kind: 'changed',
          before: panelValue(entry.suggestedPanelBefore),
          after: panelValue(entry.suggestedPanelAfter),
        }
      : { field, kind: 'unchanged', value: panelValue(entry.suggestedPanelBefore) };
  }
  const before = field === 'title' ? entry.titleBefore : entry.descriptionBefore;
  const after = field === 'title' ? entry.titleAfter : entry.descriptionAfter;
  return fieldChanged(entry, field)
    ? { field, kind: 'changed', before: textValue(before), after: textValue(after) }
    : { field, kind: 'unchanged', value: textValue(before) };
}

function linesFor(entry: RewriteHistoryEntry): FieldLine[] {
  return fieldsLookedAt(entry).map((field) => lineFor(entry, field));
}

function sentenceCase(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

function listed(words: string[]): string {
  return words.length === 1 ? words[0]! : `${words.slice(0, -1).join(', ')} and ${words.at(-1)}`;
}

/** What happened, in one sentence. */
export function whatHappened(entry: RewriteHistoryEntry, changed: ChangedField[]): string {
  if (entry.status === 'pending') return 'Working on it…';
  if (entry.status === 'failed') return `Failed: ${entry.message ?? 'no reason was given'}`;
  if (changed.length > 0) return `Changed the ${listed(changed.map((field) => FIELD_LABEL[field].toLowerCase()))}`;
  // A row from before what it looked at was recorded can have changed only
  // the Panel it never recorded - its own words say what it did.
  if (entry.status === 'left-as-is' || entry.looksAt === null) {
    return entry.message ? sentenceCase(entry.message) : 'Nothing changed';
  }
  return 'Nothing changed';
}

/** A line per field the attempt looked at: what it was and what it became, or that it is unchanged. */
export function FieldLines({ entry }: { entry: RewriteHistoryEntry }) {
  return (
    <dl aria-label="What changed" className="grid grid-cols-[8rem_1fr] gap-x-3 gap-y-2 py-1">
      {linesFor(entry).map((line) => (
        <div key={line.field} className="contents">
          <dt className="text-xs font-semibold uppercase tracking-wide text-ink-faint">{FIELD_LABEL[line.field]}</dt>
          <dd className="min-w-0 break-words">
            {line.kind === 'changed' ? (
              <>
                <p>
                  <del className="text-ink-faint">{line.before}</del>
                </p>
                <p className="text-ink">
                  <span className="text-ink-faint">→ </span>
                  <ins className="no-underline">{line.after}</ins>
                </p>
              </>
            ) : line.kind === 'unchanged' ? (
              <p className="text-ink-soft">
                {line.value} <span className="text-xs text-ink-faint">· unchanged</span>
              </p>
            ) : (
              <p className="text-ink-faint">not recorded</p>
            )}
          </dd>
        </div>
      ))}
    </dl>
  );
}

/**
 * The item form's tab: each time Cockpit changed something on this item, newest
 * first, each opening to its before-and-after. `changes` is already only the
 * times it did (`changesOn`); what has not arrived, or cannot be read, is said
 * here rather than leaving the tab blank.
 */
export function WhatCockpitChangedOnAnItem({
  changes,
  error,
  loading,
  onRetry,
  savedByAnOlderVersion = false,
  unavailableOffline = false,
  putBackId = null,
  onPutBack,
}: {
  changes: RewriteHistoryEntry[];
  error: unknown;
  loading: boolean;
  onRetry: () => void;
  /** This device saved the history in a shape this version can't read, and the server has not answered. */
  savedByAnOlderVersion?: boolean;
  /** Offline, and this history was never opened here to be saved. */
  unavailableOffline?: boolean;
  /** The row whose rewrite is still the description (`putBackOffer`): the only one that offers *Put back*. */
  putBackId?: string | null;
  onPutBack?: (entry: RewriteHistoryEntry) => void;
}) {
  const [open, setOpen] = useState<Set<string>>(new Set());
  if (savedByAnOlderVersion || unavailableOffline) {
    return (
      <div role="status">
        <p className="text-ink-soft">
          {savedByAnOlderVersion
            ? "Suggestions were saved by an older version and can't be loaded offline."
            : "Suggestions can't be loaded offline."}
        </p>
        <button type="button" onClick={onRetry} className="mt-2 rounded-md border border-shade/10 px-3 py-1.5 text-sm text-ink-soft hover:bg-accent-tint hover:text-accent-deep">
          Try again
        </button>
      </div>
    );
  }
  if (error) return <LoadFailure error={error} onRetry={onRetry} />;
  if (loading) return <p className="text-ink-faint">Looking for suggestions…</p>;
  if (changes.length === 0) {
    return <p className="text-ink-faint">Cockpit has not changed anything on this item.</p>;
  }
  return (
    <ul className="flex flex-col">
      {changes.map((entry) => {
        const isOpen = open.has(entry.id);
        return (
          <li key={entry.id} className="border-b border-shade/5 py-1.5 last:border-b-0">
            <button
              type="button"
              aria-expanded={isOpen}
              onClick={() =>
                setOpen((was) => {
                  const next = new Set(was);
                  if (next.has(entry.id)) next.delete(entry.id);
                  else next.add(entry.id);
                  return next;
                })
              }
              className="flex w-full items-baseline gap-2 text-left"
            >
              <span aria-hidden="true" className="w-3 shrink-0 text-ink-faint">
                {isOpen ? '▾' : '▸'}
              </span>
              <span className="min-w-0 flex-1 text-ink">
                {whatHappened(entry, changedFields(entry))}
                <span className="block text-xs text-ink-faint">
                  {entry.looksAt ? `${WHY[entry.looksAt]} · ` : ''}
                  {dateTimeLabel(entry.attemptedAt)}
                </span>
              </span>
            </button>
            {isOpen && <FieldLines entry={entry} />}
            {onPutBack && entry.id === putBackId && (
              <button
                type="button"
                onClick={() => onPutBack(entry)}
                className="ml-5 mt-1 rounded-md border border-shade/10 px-2 py-0.5 text-xs text-ink-soft hover:bg-accent-tint hover:text-accent-deep"
              >
                Put back
              </button>
            )}
          </li>
        );
      })}
    </ul>
  );
}

// The default export is what the form's lazy `import()` loads.
export default WhatCockpitChangedOnAnItem;

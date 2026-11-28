import type { FilingSuggestion, Item } from '@cockpit/shared';

/**
 * Pure handlers for the record of filing choices ("Inbox filing suggestions:
 * Cockpit learns only from Panel filings", issue 2038; architecture: domain
 * imports nothing from the other layers).
 *
 * One row per first filing of a note out of the Inbox, of any of the three
 * kinds, with what was suggested first, so an override is told apart from an
 * accept by comparing the two rather than by a flag that could drift from them.
 */

export type FilingKind = 'panel' | 'parent' | 'merge';

/** One row of `filing_decisions` (schema.ts), as `command-service.ts` writes it. */
export interface FilingDecisionRow {
  id: string;
  tenantId: string;
  workspaceId: string;
  itemId: string;
  kind: FilingKind;
  /** Exactly one of these two is set, and which is the kind: a Panel for `panel`, an Item for `parent` and `merge`. */
  chosenPanelId: string | null;
  chosenItemId: string | null;
  topSuggestion: FilingSuggestion | null;
  decidedAt: string;
}

/**
 * What the Item was suggested first, as it stands right now: the head of its
 * ranked list, or - for an Item proposed a Panel before lists existed - that
 * Panel. Null where nothing was suggested.
 */
export function topSuggestionOf(
  item: Pick<Item, 'filingSuggestions' | 'proposedPanelId' | 'proposedPanelReason'> & { proposedPanelFit?: Item['proposedPanelFit'] },
): FilingSuggestion | null {
  const top = item.filingSuggestions?.[0];
  if (top) return top;
  if (item.proposedPanelId) {
    return { kind: 'panel', panelId: item.proposedPanelId, category: null, reason: item.proposedPanelReason ?? 'proposed', sureness: item.proposedPanelFit === 'closest' ? 'likely' : 'sure' };
  }
  return null;
}

/**
 * The id a row is written under: the choosing command's own where it files one
 * note, which keeps every row traceable to the command that made it, and the
 * command's with the note's where it files several, since one id cannot be two
 * rows.
 */
export function decisionIdFor(commandId: string, itemId: string, severalNotes: boolean): string {
  return severalNotes ? `${commandId}:${itemId}` : commandId;
}

/**
 * The row a first filing onto a Panel writes, with the suggestion the note
 * carries now - read here, before the filing clears it.
 */
export function panelChoiceFor(
  item: Pick<Item, 'id' | 'tenantId' | 'filingSuggestions' | 'proposedPanelId' | 'proposedPanelReason'>,
  cmd: { commandId: string; workspaceId: string; issuedAt: string },
  chosenPanelId: string,
): FilingDecisionRow {
  return {
    id: cmd.commandId,
    tenantId: item.tenantId,
    workspaceId: cmd.workspaceId,
    itemId: item.id,
    kind: 'panel',
    chosenPanelId,
    chosenItemId: null,
    topSuggestion: topSuggestionOf(item),
    decidedAt: cmd.issuedAt,
  };
}

/** The row a note put inside an Item, or merged into one, writes. */
export function itemChoiceFor(
  kind: 'parent' | 'merge',
  note: Pick<Item, 'id' | 'tenantId' | 'filingSuggestions' | 'proposedPanelId' | 'proposedPanelReason'>,
  cmd: { commandId: string; workspaceId: string; issuedAt: string },
  chosenItemId: string,
  severalNotes: boolean,
): FilingDecisionRow {
  return {
    id: decisionIdFor(cmd.commandId, note.id, severalNotes),
    tenantId: note.tenantId,
    workspaceId: cmd.workspaceId,
    itemId: note.id,
    kind,
    chosenPanelId: null,
    chosenItemId,
    topSuggestion: topSuggestionOf(note),
    decidedAt: cmd.issuedAt,
  };
}

/** What the suggest prompt reads of one choice: what was chosen and what was suggested first, each by its name. */
export interface FilingChoice {
  kind: FilingKind;
  /** What the note said when it was captured, where it was written down; its title otherwise. */
  note: string;
  chosenId: string;
  chosenName: string;
  /** What was suggested first, or null where nothing was. */
  suggested: { kind: FilingKind; id: string; name: string } | null;
  decidedAt: string;
}

/** Whether the choice was what was suggested first: the same way, to the same Panel or Item. */
export function followedTheSuggestion(choice: Pick<FilingChoice, 'kind' | 'chosenId' | 'suggested'>): boolean {
  return choice.suggested !== null && choice.suggested.kind === choice.kind && choice.suggested.id === choice.chosenId;
}

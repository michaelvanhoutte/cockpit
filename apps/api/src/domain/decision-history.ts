/**
 * Pure handlers for the append-only decision history ("Learn where notes
 * belong from where you actually file them", issue 299; architecture §6.1:
 * domain imports nothing from the other layers).
 *
 * One entry per settled Panel filing: what was proposed and what was chosen, so
 * an override is told apart from an accept by comparing the two rather than by
 * a flag that could drift from them. **No longer written**: `filing_decisions`
 * records every filing now (`filing-decisions.ts`, issue 2038), and this record
 * is read only to fill the prompt up to fifty choices.
 */

/**
 * One entry as a routing proposal reads it back - joined to the note it was
 * about and the Panels it named.
 *
 * **Carries both a Panel's id and its name.** The id is what tells an accept
 * apart from an override - two Panels of one Workspace can share a display
 * name, since `panels_dashboard_live_folded_name` is unique only within one
 * dashboard (schema.ts) - and the name is what the prompt actually shows a
 * person's own words back to them as. Comparing names instead of ids would
 * misread an override as an accept the moment two same-named Panels exist.
 */
export interface DecisionHistoryEntry {
  capturedMessage: string | null;
  itemTitle: string;
  proposedPanelId: string | null;
  proposedPanelName: string | null;
  proposedPanelReason: string | null;
  chosenPanelId: string;
  chosenPanelName: string;
  decidedAt: string;
}

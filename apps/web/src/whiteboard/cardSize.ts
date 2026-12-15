import { uuidv7, type PanelCardSize } from '@cockpit/shared';
import { whyNotDone, type CommandArgs } from '../api/queries';
import type { Undoable } from '../undo';

/** A board's card size as the toolbar says it: a Panel that never had one is Standard. */
export function cardSizeOf(size: PanelCardSize | null | undefined): PanelCardSize {
  return size === 'wide' ? 'wide' : 'standard';
}

/** The other size, which one click on the toolbar's card-size button switches to. */
export function otherCardSize(size: PanelCardSize | null | undefined): PanelCardSize {
  return cardSizeOf(size) === 'wide' ? 'standard' : 'wide';
}

export const CARD_SIZE_NAMES: Record<PanelCardSize, string> = { standard: 'Standard', wide: 'Wide' };

export interface CardSizeDeps {
  workspaceId: string;
  send: (change: CommandArgs) => Promise<unknown>;
  offerToUndo: (change: Undoable) => void;
}

/**
 * Switches a whiteboard to the other card size ("Whiteboard cards: switch the card size with one button in the whiteboard
 * toolbar…", issue 2351, on the size of issue 2302). Every card is drawn at the new width at once and none moves; one Undo sends the
 * old size back, and a refusal takes the drawn size back and says the cards were not changed.
 */
export function switchCardSize(d: CardSizeDeps, panel: { id: string; name: string; cardSize?: PanelCardSize | null | undefined }): void {
  const was = cardSizeOf(panel.cardSize);
  const cardSize = otherCardSize(panel.cardSize);
  const named = CARD_SIZE_NAMES[cardSize];
  const envelope = () => ({ commandId: uuidv7(), issuedAt: new Date().toISOString(), workspaceId: d.workspaceId });
  const answer = d.send({ name: 'set_panel_settings', payload: { ...envelope(), panelId: panel.id, cardSize } });
  answer.catch((failure: unknown) => d.offerToUndo({ what: `Cards on “${panel.name}” were not made ${named}. ${whyNotDone(failure)}` }));
  d.offerToUndo({
    what: `Cards on “${panel.name}” made ${named}`,
    unlessRefused: answer,
    undo: () => d.send({ name: 'set_panel_settings', payload: { ...envelope(), panelId: panel.id, cardSize: was } }),
  });
}

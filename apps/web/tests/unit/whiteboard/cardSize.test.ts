import { describe, expect, it } from 'vitest';
import type { PanelCardSize } from '@cockpit/shared';
import type { CommandArgs } from '../../../src/api/queries';
import { CommandRefused } from '../../../src/api/client';
import type { Undoable } from '../../../src/undo';
import { switchCardSize } from '../../../src/whiteboard/cardSize';

/**
 * F1 for the whiteboard toolbar's card-size button ("Whiteboard cards: switch the card size with one button in the whiteboard
 * toolbar, not the Panel menu", issue 2351): what a click sends and what its Undo sends back. How the cards are drawn ahead is
 * `drawnAhead.test.ts`'s, what is stored the API's (panel-settings.test.ts), and the width in a browser the walk's
 * (tests/e2e/whiteboard-card-size.test.ts).
 */

const PLAN = { id: 'plan', name: 'Plan' };

function clicked(cardSize: PanelCardSize | null | undefined, send: (change: CommandArgs) => Promise<unknown> = () => Promise.resolve({ ok: true })) {
  const sent: CommandArgs[] = [];
  const offered: Undoable[] = [];
  switchCardSize(
    { workspaceId: 'ws', send: (change) => (sent.push(change), send(change)), offerToUndo: (change) => offered.push(change) },
    { ...PLAN, cardSize },
  );
  return { sent, offered };
}

describe('Whiteboard', () => {
  describe('a click on the card-size button switches the board to the other size, and one Undo puts it back', () => {
    it.each([
      { situation: 'a board never set', was: undefined, goes: 'wide', named: 'Wide' },
      { situation: 'a board set to nothing', was: null, goes: 'wide', named: 'Wide' },
      { situation: 'a Standard board', was: 'standard' as const, goes: 'wide', named: 'Wide' },
      { situation: 'a Wide board', was: 'wide' as const, goes: 'standard', named: 'Standard' },
    ])('sends the other size from $situation', ({ was, goes, named }) => {
      const { sent, offered } = clicked(was);

      expect(sent).toHaveLength(1);
      expect(sent[0]).toMatchObject({ name: 'set_panel_settings', payload: { workspaceId: 'ws', panelId: 'plan', cardSize: goes } });
      expect(offered.map((one) => one.what)).toEqual([`Cards on “Plan” made ${named}`]);
    });

    it.each([
      { situation: 'a board never set', was: undefined, back: 'standard' },
      { situation: 'a Wide board', was: 'wide' as const, back: 'wide' },
    ])('sends the size it had from the Undo on $situation', async ({ was, back }) => {
      const { sent, offered } = clicked(was);

      await offered[0]!.undo!();

      expect(sent).toHaveLength(2);
      expect(sent[1]).toMatchObject({ name: 'set_panel_settings', payload: { panelId: 'plan', cardSize: back } });
    });

    it('says the cards were not changed when the command is refused, and keeps the Undo only until the refusal', async () => {
      const { offered } = clicked('standard', () => Promise.reject(new CommandRefused(409, 'Not yours.')));
      await new Promise((resolve) => setTimeout(resolve, 0));

      expect(offered[0]!.unlessRefused).toBeInstanceOf(Promise);
      expect(offered.at(-1)!.what).toMatch(/^Cards on “Plan” were not made Wide\./);
    });
  });
});

import { itemLabel, type Item } from '@cockpit/shared';

import { deadlineOf } from './dueDate';

/**
 * What a phone's Panel card says of its Panel ("Phone shell: Panel cards that
 * open a Panel full screen", issue 2329): worked out over the rows the Panel
 * shows, which the Dashboard filter has already narrowed, so a card counts
 * exactly what the Panel would draw and asks for nothing.
 */
export interface PanelCardFacts {
  /** The Items the Panel shows. */
  count: number;
  /** How many more are set aside as later; none is not said. */
  later: number;
  /** How many of the shown Items are past their due date. */
  late: number;
  /** The Panel's first Item, as a row reads it; null where it holds none. */
  first: string | null;
  /** A whiteboard's card count in place of the Items; null for any other Panel. */
  cards: number | null;
}

/** How many of these Items are past their due date, counted as the row's own pill counts it. */
export function lateCount(rows: readonly Item[], now: number): number {
  return rows.filter((item) => deadlineOf(item.dueDate, now)?.level === 'over').length;
}

export function panelCardFacts(
  rows: readonly Item[],
  later: number,
  cards: number | null,
  now: number,
): PanelCardFacts {
  return {
    count: rows.length,
    later,
    late: lateCount(rows, now),
    first: rows[0] ? itemLabel(rows[0]) : null,
    cards,
  };
}

/** What a card says of a whiteboard: "1 card", "4 cards". */
export function cardsLabel(cards: number): string {
  return `${cards} ${cards === 1 ? 'card' : 'cards'}`;
}

/** The line above the cards: "2 Panels · 7 items · 1 late", the late part only where one is. */
export function listSummary(cardFacts: readonly PanelCardFacts[]): string {
  const items = cardFacts.reduce((sum, one) => sum + one.count, 0);
  const late = cardFacts.reduce((sum, one) => sum + one.late, 0);
  const panels = `${cardFacts.length} ${cardFacts.length === 1 ? 'Panel' : 'Panels'}`;
  const things = `${items} ${items === 1 ? 'item' : 'items'}`;
  return [panels, things, ...(late > 0 ? [`${late} late`] : [])].join(' · ');
}

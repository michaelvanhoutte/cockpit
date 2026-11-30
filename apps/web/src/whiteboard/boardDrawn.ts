import type { WorkspaceSnapshot } from '@cockpit/shared';
import { withFixedLineKinds, type BoardBox, type BoardCard, type BoardLine, type BoardLinkEnds, type ItemLink, type LineKind, type Whiteboards } from '@cockpit/shared/board';
import { drawInChunkWith, type Drawn } from '../drawnAhead';
import { whatRemovalTakes, withRestored, type Taken } from './boardDelete';

/**
 * A whiteboard Panel's own changes drawn the moment they are made ("Brainstorming:
 * give every Dashboard a whiteboard of its own", issue 1829; issue 1917), as the server will
 * make them, so a card dragged stays where it was let go and a box drawn is
 * there at once. Registered with the queue's drawing when the whiteboard's
 * chunk is fetched (`drawInChunkWith`); nothing is sent from a board before then.
 * Bringing a deleted box, link, kind or line back by its own Undo has no copy to
 * draw from and waits for the read; **a restore to board is the exception**, drawn
 * back at once from the rows the tab removed (`rememberWhatWasRemoved`).
 */

/**
 * The rows a Delete took off, kept by the id of the restore command that would put
 * them back, so its drawing has them once the read has dropped them from the held
 * copy. Few and small: the oldest goes past twenty.
 */
const removedByTab = new Map<string, Taken>();
export function rememberWhatWasRemoved(restoreCommandId: string, taken: Taken): void {
  removedByTab.set(restoreCommandId, taken);
  for (const old of [...removedByTab.keys()].slice(0, Math.max(0, removedByTab.size - 20))) removedByTab.delete(old);
}

export function boardDrawnAhead(snapshot: WorkspaceSnapshot, change: Drawn): WorkspaceSnapshot {
  if (!('workspaceId' in change.payload) || change.payload.workspaceId !== snapshot.workspace.id) return snapshot;
  // A read kept from the release before carries no links, kinds or lines.
  const was: Partial<Whiteboards> = snapshot.whiteboards ?? {};
  const boards: Whiteboards = {
    layouts: was.layouts ?? [],
    boxes: was.boxes ?? [],
    cards: was.cards ?? [],
    lineKinds: was.lineKinds ?? [],
    links: was.links ?? [],
    lines: was.lines ?? [],
    linkEnds: was.linkEnds ?? [],
  };
  /** One link's sides on one board set, the others left as they are: a row is made only to hold a side, as the server makes it. */
  const sidesSet = (all: BoardLinkEnds[], panelId: string, linkId: string, sides: Partial<Pick<BoardLinkEnds, 'from' | 'to'>>): BoardLinkEnds[] => {
    if (all.some((one) => one.panelId === panelId && one.linkId === linkId)) return all.map((one) => (one.panelId === panelId && one.linkId === linkId ? { ...one, ...sides } : one));
    if (!sides.from && !sides.to) return all;
    return [...all, { panelId, linkId, from: sides.from ?? null, to: sides.to ?? null }];
  };
  const cards = (update: (cards: BoardCard[]) => BoardCard[]) => ({ ...snapshot, whiteboards: { ...boards, cards: update(boards.cards) } });
  const boxes = (update: (boxes: BoardBox[]) => BoardBox[]) => ({ ...snapshot, whiteboards: { ...boards, boxes: update(boards.boxes) } });
  const box = (boxId: string, fields: Partial<BoardBox>) => boxes((all) => all.map((one) => (one.id === boxId ? { ...one, ...fields } : one)));
  const links = (update: (links: ItemLink[]) => ItemLink[]) => ({ ...snapshot, whiteboards: { ...boards, links: update(boards.links) } });
  const link = (linkId: string, fields: Partial<ItemLink>) => links((all) => all.map((one) => (one.id === linkId ? { ...one, ...fields } : one)));
  const kinds = (update: (kinds: LineKind[]) => LineKind[]) => ({ ...snapshot, whiteboards: { ...boards, lineKinds: update(boards.lineKinds) } });
  const lines = (update: (lines: BoardLine[]) => BoardLine[]) => ({ ...snapshot, whiteboards: { ...boards, lines: update(boards.lines) } });
  switch (change.name) {
    case 'place_card': {
      const { cardId, panelId, itemId, boxId, x, y } = change.payload;
      // Named by a tab of the release before, which the server refuses.
      if (panelId === undefined) return snapshot;
      // An Item already on that board keeps the card it has, as the server does.
      if (boards.cards.some((card) => card.panelId === panelId && card.itemId === itemId)) return snapshot;
      return cards((all) => [...all, { id: cardId, panelId, itemId, boxId, x, y }]);
    }
    case 'move_card': {
      const { cardId, boxId, x, y } = change.payload;
      return cards((all) => all.map((card) => (card.id === cardId ? { ...card, boxId, x, y } : card)));
    }
    case 'take_card_off':
      return cards((all) => all.filter((card) => card.id !== change.payload.cardId));
    case 'draw_box': {
      const { boxId, panelId, parentBoxId, label, colour, x, y, w, h } = change.payload;
      if (panelId === undefined || boards.boxes.some((one) => one.id === boxId)) return snapshot;
      return boxes((all) => [...all, { id: boxId, panelId, parentBoxId, label, colour, x, y, w, h, collapsed: false }]);
    }
    case 'move_box':
      return box(change.payload.boxId, { parentBoxId: change.payload.parentBoxId, x: change.payload.x, y: change.payload.y });
    case 'resize_box':
      return box(change.payload.boxId, { x: change.payload.x, y: change.payload.y, w: change.payload.w, h: change.payload.h });
    case 'rename_box':
      return box(change.payload.boxId, { label: change.payload.label });
    case 'set_box_colour':
      return box(change.payload.boxId, { colour: change.payload.colour });
    case 'set_box_collapsed':
      return box(change.payload.boxId, { collapsed: change.payload.collapsed });
    case 'delete_box': {
      // The box, every box inside it to any depth, and every card in any of them.
      const gone = new Set([change.payload.boxId]);
      for (let grew = true; grew; ) {
        grew = false;
        for (const one of boards.boxes) {
          if (one.parentBoxId && gone.has(one.parentBoxId) && !gone.has(one.id)) {
            gone.add(one.id);
            grew = true;
          }
        }
      }
      return {
        ...snapshot,
        whiteboards: {
          ...boards,
          boxes: boards.boxes.filter((one) => !gone.has(one.id)),
          cards: boards.cards.filter((card) => !card.boxId || !gone.has(card.boxId)),
        },
      };
    }
    // Links, line kinds and free lines ("Brainstorming: the whiteboard can't show how Items connect", issue 1831).
    case 'link_items': {
      const { linkId, fromItemId, toItemId, kindId, panelId, fromSide = null, toSide = null } = change.payload;
      // Either way round for a kind with no arrowhead, as the server counts the same link.
      const undirected = withFixedLineKinds(snapshot.workspace.id, boards.lineKinds).find((one) => one.id === kindId)?.arrow === false;
      const already = boards.links.some(
        (one) =>
          one.id === linkId ||
          (one.kindId === kindId && ((one.fromItemId === fromItemId && one.toItemId === toItemId) || (undirected && one.fromItemId === toItemId && one.toItemId === fromItemId))),
      );
      if (already) return snapshot;
      const linked = links((all) => [...all, { id: linkId, fromItemId, toItemId, kindId, label: null }]);
      // Drawn on the sides it was drawn between, on the board it was drawn on ("Whiteboard lines: a link ignores the dots it was drawn between…", issue 2067).
      if (panelId === undefined || (!fromSide && !toSide)) return linked;
      return { ...linked, whiteboards: { ...linked.whiteboards, linkEnds: sidesSet(boards.linkEnds ?? [], panelId, linkId, { from: fromSide, to: toSide }) } };
    }
    case 'move_link_end': {
      const { linkId, panelId, end, itemId, side } = change.payload;
      const moved = boards.links.find((one) => one.id === linkId);
      if (!moved) return snapshot;
      const ends = end === 'from' ? { fromItemId: itemId } : { toItemId: itemId };
      // Onto the Item at its other end the server refuses it, so nothing is drawn.
      if ((end === 'from' ? moved.toItemId : moved.fromItemId) === itemId) return snapshot;
      const relinked = links((all) => all.map((one) => (one.id === linkId ? { ...one, ...ends } : one)));
      return { ...relinked, whiteboards: { ...relinked.whiteboards, linkEnds: sidesSet(boards.linkEnds ?? [], panelId, linkId, { [end]: side }) } };
    }
    case 'set_link_kind':
      return link(change.payload.linkId, { kindId: change.payload.kindId });
    case 'set_link_label':
      return link(change.payload.linkId, { label: change.payload.label === '' ? null : change.payload.label });
    case 'unlink_items':
      return links((all) => all.filter((one) => one.id !== change.payload.linkId));
    case 'add_line_kind': {
      const { kindId, name, style, colour, arrow } = change.payload;
      if (boards.lineKinds.some((one) => one.id === kindId)) return snapshot;
      return kinds((all) => [...all, { id: kindId, name, style, colour, arrow, role: null }]);
    }
    case 'edit_line_kind': {
      const { kindId, name, style, colour, arrow } = change.payload;
      return kinds((all) => all.map((one) => (one.id === kindId && one.role === null ? { ...one, name, style, colour, arrow } : one)));
    }
    case 'delete_line_kind': {
      // Its links are drawn as Related from now on, as the read will say.
      const related = boards.lineKinds.find((one) => one.role === 'related');
      const gone = boards.lineKinds.find((one) => one.id === change.payload.kindId && one.role === null);
      if (!gone) return snapshot;
      return {
        ...snapshot,
        whiteboards: {
          ...boards,
          lineKinds: boards.lineKinds.filter((one) => one !== gone),
          links: related ? boards.links.map((one) => (one.kindId === gone.id ? { ...one, kindId: related.id } : one)) : boards.links,
        },
      };
    }
    case 'draw_line': {
      const { lineId, panelId, x1, y1, x2, y2, label, start = null, end = null } = change.payload;
      if (panelId === undefined || boards.lines.some((one) => one.id === lineId)) return snapshot;
      return lines((all) => [...all, { id: lineId, panelId, x1, y1, x2, y2, label, start, end }]);
    }
    // A free line's ends held to their dots ("Whiteboard lines: a free line drawn to a card's dot is left behind when the card moves…", issue 2066).
    case 'move_line_end': {
      const { lineId, end, x, y, held } = change.payload;
      const moved = end === 'start' ? { x1: x, y1: y, start: held } : { x2: x, y2: y, end: held };
      return lines((all) => all.map((one) => (one.id === lineId ? { ...one, ...moved } : one)));
    }
    case 'hold_ends': {
      const kept = new Map(change.payload.lines.map((one) => [one.lineId, one]));
      const held = lines((all) =>
        all.map((one) => {
          const sides = kept.get(one.id);
          if (!sides) return one;
          // Only an end still held keeps a side, as the server does.
          const start = sides.start && one.start ? { x1: sides.start.x, y1: sides.start.y, start: { ...one.start, side: sides.start.side } } : {};
          const end = sides.end && one.end ? { x2: sides.end.x, y2: sides.end.y, end: { ...one.end, side: sides.end.side } } : {};
          return { ...one, ...start, ...end };
        }),
      );
      // A link's side is kept where that end has one held on this board already, as the server does (issue 2067).
      const keptLinks = new Map((change.payload.links ?? []).map((one) => [one.linkId, one]));
      if (keptLinks.size === 0) return held;
      const { panelId } = change.payload;
      const ends = (boards.linkEnds ?? []).map((one) => {
        const sides = one.panelId === panelId ? keptLinks.get(one.linkId) : undefined;
        if (!sides) return one;
        return { ...one, ...(sides.from && one.from ? { from: sides.from } : {}), ...(sides.to && one.to ? { to: sides.to } : {}) };
      });
      return { ...held, whiteboards: { ...held.whiteboards, linkEnds: ends } };
    }
    case 'set_line_label':
      return lines((all) => all.map((one) => (one.id === change.payload.lineId ? { ...one, label: change.payload.label } : one)));
    case 'delete_line':
      return lines((all) => all.filter((one) => one.id !== change.payload.lineId));
    // A selection's removal and its Undo ("Whiteboard: Delete does nothing on several selected cards, boxes and lines…", issue 2058).
    case 'remove_from_board': {
      const taken = whatRemovalTakes(boards, change.payload.panelId, change.payload);
      const gone = (rows: readonly { id: string }[]) => new Set(rows.map((one) => one.id));
      const [cardIds, boxIds, linkIds, lineIds] = [gone(taken.cards), gone(taken.boxes), gone(taken.links), gone(taken.lines)];
      return {
        ...snapshot,
        whiteboards: {
          ...boards,
          cards: boards.cards.filter((one) => !cardIds.has(one.id)),
          boxes: boards.boxes.filter((one) => !boxIds.has(one.id)),
          links: boards.links.filter((one) => !linkIds.has(one.id)),
          lines: boards.lines.filter((one) => !lineIds.has(one.id)),
        },
      };
    }
    case 'restore_to_board': {
      const taken = removedByTab.get(change.payload.commandId);
      if (!taken) return snapshot;
      const back = withRestored(boards, taken, new Set(snapshot.items.map((item) => item.id)));
      return { ...snapshot, whiteboards: { ...boards, ...back } };
    }
    default:
      return snapshot;
  }
}

drawInChunkWith(boardDrawnAhead);

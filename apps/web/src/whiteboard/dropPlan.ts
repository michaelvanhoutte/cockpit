import type { BoardBox, BoardCard } from '@cockpit/shared/board';
import type { CommandArgs } from '../api/queries';
import { slideInside, type Frame, type Size } from './boxFit';
import { boxUnder, boxesWithin, relativeTo } from './layout';

/**
 * What letting go of dragged cards and boxes sends ("Whiteboard: a card dropped over a box's edge…", issue 2295), decided here
 * and pure: each lands in the innermost box under it (`boxUnder`, the box the drag outlined), slid fully inside it, the box grown
 * first where it is too small. The commands go in the order sent, `resize_box` ahead of the move that needs it, and `back` is the
 * one Undo: each thing at its old point, then each grown box at its old frame.
 */

/** A card or box being let go: its top left corner on the board itself and its size as drawn. */
export interface LetGo {
  kind: 'card' | 'box';
  id: string;
  topLeft: { x: number; y: number };
  size: Size;
}

export interface DropPlan {
  send: CommandArgs[];
  back: CommandArgs[];
  /** The cards and boxes that moved. */
  moved: Set<string>;
  /** The box the first thing that slid or grew a box landed in, which the Undo names; null where the drop was a plain move. */
  slidInto: BoardBox | null;
  grew: boolean;
}

type Envelope = { commandId: string; issuedAt: string; workspaceId: string };

export function planTheDrop(boxes: readonly BoardBox[], cards: readonly BoardCard[], letGo: readonly LetGo[], envelope: () => Envelope): DropPlan {
  const plan: DropPlan = { send: [], back: [], moved: new Set(), slidInto: null, grew: false };
  const grown = new Map<string, { was: Frame; now: Size }>();
  const backMoves: CommandArgs[] = [];
  for (const one of letGo) {
    const card = one.kind === 'card' ? cards.find((held) => held.id === one.id) : undefined;
    const box = one.kind === 'box' ? boxes.find((held) => held.id === one.id) : undefined;
    if (!card && !box) continue;
    const into = boxUnder(boxes, one.topLeft, box ? boxesWithin(boxes, box.id) : undefined);
    let place = into ? relativeTo(boxes, into, one.topLeft) : { x: Math.round(one.topLeft.x), y: Math.round(one.topLeft.y) };
    let changed = false;
    if (into) {
      const fit = slideInside(grown.get(into.id)?.now ?? into, one.size, place);
      changed = fit.grow !== null || fit.at.x !== place.x || fit.at.y !== place.y;
      place = fit.at;
      if (fit.grow) {
        grown.set(into.id, { was: grown.get(into.id)?.was ?? { x: into.x, y: into.y, w: into.w, h: into.h }, now: fit.grow });
        plan.send.push({ name: 'resize_box', payload: { ...envelope(), boxId: into.id, x: into.x, y: into.y, ...fit.grow } });
        plan.grew = true;
      }
    }
    const intoId = into?.id ?? null;
    if (card) {
      if (intoId === card.boxId && place.x === card.x && place.y === card.y) continue;
      plan.send.push({ name: 'move_card', payload: { ...envelope(), cardId: card.id, boxId: intoId, ...place } });
      if (changed) backMoves.push({ name: 'move_card', payload: { ...envelope(), cardId: card.id, boxId: card.boxId, x: card.x, y: card.y } });
    } else if (box) {
      if (intoId === box.parentBoxId && place.x === box.x && place.y === box.y) continue;
      plan.send.push({ name: 'move_box', payload: { ...envelope(), boxId: box.id, parentBoxId: intoId, ...place } });
      if (changed) backMoves.push({ name: 'move_box', payload: { ...envelope(), boxId: box.id, parentBoxId: box.parentBoxId, x: box.x, y: box.y } });
    }
    plan.moved.add(one.id);
    if (changed) plan.slidInto ??= into;
  }
  plan.back = [
    ...backMoves,
    ...[...grown].map(([boxId, { was }]): CommandArgs => ({ name: 'resize_box', payload: { ...envelope(), boxId, ...was } })),
  ];
  return plan;
}

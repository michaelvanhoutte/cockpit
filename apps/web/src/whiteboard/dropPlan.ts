import type { BoardBox, BoardCard } from '@cockpit/shared/board';
import type { CommandArgs } from '../api/queries';
import { slideGroup, type Frame, type Size } from './boxFit';
import { boxUnder, boxesWithin, relativeTo } from './layout';

/**
 * What letting go of dragged cards and boxes sends ("Whiteboard: a card dropped over a box's edge…", issue 2295), decided here
 * and pure: each lands in the innermost box under it (`boxUnder`, the box the drag outlined), the things landing in one box
 * slid fully inside it together, keeping their offsets, the box grown first where it is too small. The commands go in the order
 * sent, `resize_box` ahead of the first move into the box, and `back` is the one Undo: each thing that moved at its old point,
 * then each grown box at its old frame.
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
  // No box let go in this drop is a target of it: it is moving, and its old frame is not where it lands.
  const moving = new Set<string>();
  for (const one of letGo) if (one.kind === 'box') for (const id of boxesWithin(boxes, one.id)) moving.add(id);
  // Where each lands, relative to its box, and the shift and growth the things landing in one box share.
  const landing = letGo.map((one) => {
    const into = boxUnder(boxes, one.topLeft, moving);
    const place = into ? relativeTo(boxes, into, one.topLeft) : { x: Math.round(one.topLeft.x), y: Math.round(one.topLeft.y) };
    return { one, into, place };
  });
  const fits = new Map<string, ReturnType<typeof slideGroup>>();
  for (const into of new Set(landing.flatMap((l) => l.into ?? []))) {
    fits.set(into.id, slideGroup(into, landing.filter((l) => l.into?.id === into.id).map((l): Frame => ({ ...l.place, ...l.one.size }))));
  }
  const resized = new Map<string, Frame>();
  const backMoves: CommandArgs[] = [];
  for (const { one, into, place: raw } of landing) {
    const card = one.kind === 'card' ? cards.find((held) => held.id === one.id) : undefined;
    const box = one.kind === 'box' ? boxes.find((held) => held.id === one.id) : undefined;
    if (!card && !box) continue;
    const fit = into ? fits.get(into.id) : undefined;
    const place = fit ? { x: Math.round(raw.x + fit.shift.x), y: Math.round(raw.y + fit.shift.y) } : raw;
    const intoId = into?.id ?? null;
    const was = card ?? box!;
    const wasIn = card ? card.boxId : box!.parentBoxId;
    if (intoId === wasIn && place.x === was.x && place.y === was.y) continue;
    // The box grows only once something is sent into it, so a growth always has an Undo.
    if (into && fit?.grow && !resized.has(into.id)) {
      resized.set(into.id, { x: into.x, y: into.y, w: into.w, h: into.h });
      plan.send.push({ name: 'resize_box', payload: { ...envelope(), boxId: into.id, x: into.x, y: into.y, ...fit.grow } });
      plan.grew = true;
    }
    if (card) {
      plan.send.push({ name: 'move_card', payload: { ...envelope(), cardId: card.id, boxId: intoId, ...place } });
      backMoves.push({ name: 'move_card', payload: { ...envelope(), cardId: card.id, boxId: card.boxId, x: card.x, y: card.y } });
    } else {
      plan.send.push({ name: 'move_box', payload: { ...envelope(), boxId: box!.id, parentBoxId: intoId, ...place } });
      backMoves.push({ name: 'move_box', payload: { ...envelope(), boxId: box!.id, parentBoxId: box!.parentBoxId, x: box!.x, y: box!.y } });
    }
    plan.moved.add(one.id);
    if (into && fit && (fit.grow !== null || fit.shift.x !== 0 || fit.shift.y !== 0 || place.x !== raw.x || place.y !== raw.y)) plan.slidInto ??= into;
  }
  // A drop that slid or grew something puts all of what it moved back, a plain move has no Undo.
  plan.back = plan.slidInto
    ? [...backMoves, ...[...resized].map(([boxId, was]): CommandArgs => ({ name: 'resize_box', payload: { ...envelope(), boxId, ...was } }))]
    : [];
  return plan;
}

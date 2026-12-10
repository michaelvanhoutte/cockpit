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
  /** The Undo: what puts each moved thing, then each grown box, back. */
  back: CommandArgs[];
  /** For each of `back`, the index in `send` of the command it reverses. */
  backOf: number[];
  /** The cards and boxes that moved. */
  moved: Set<string>;
  /** The box the first thing that slid or grew a box landed in, which the Undo names; null where the drop was a plain move. */
  slidInto: BoardBox | null;
  grew: boolean;
}

type Envelope = { commandId: string; issuedAt: string; workspaceId: string };

export function planTheDrop(boxes: readonly BoardBox[], cards: readonly BoardCard[], letGo: readonly LetGo[], envelope: () => Envelope): DropPlan {
  const plan: DropPlan = { send: [], back: [], backOf: [], moved: new Set(), slidInto: null, grew: false };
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
  const resized = new Map<string, { was: Frame; at: number }>();
  const backMoves: { change: CommandArgs; of: number }[] = [];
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
      resized.set(into.id, { was: { x: into.x, y: into.y, w: into.w, h: into.h }, at: plan.send.length });
      plan.send.push({ name: 'resize_box', payload: { ...envelope(), boxId: into.id, x: into.x, y: into.y, ...fit.grow } });
      plan.grew = true;
    }
    const of = plan.send.length;
    if (card) {
      plan.send.push({ name: 'move_card', payload: { ...envelope(), cardId: card.id, boxId: intoId, ...place } });
      backMoves.push({ of, change: { name: 'move_card', payload: { ...envelope(), cardId: card.id, boxId: card.boxId, x: card.x, y: card.y } } });
    } else {
      plan.send.push({ name: 'move_box', payload: { ...envelope(), boxId: box!.id, parentBoxId: intoId, ...place } });
      backMoves.push({ of, change: { name: 'move_box', payload: { ...envelope(), boxId: box!.id, parentBoxId: box!.parentBoxId, x: box!.x, y: box!.y } } });
    }
    plan.moved.add(one.id);
    if (into && fit && (fit.grow !== null || fit.shift.x !== 0 || fit.shift.y !== 0 || place.x !== raw.x || place.y !== raw.y)) plan.slidInto ??= into;
  }
  // A drop that slid or grew something puts all of what it moved back, a plain move has no Undo.
  if (plan.slidInto) {
    const backs = [
      ...backMoves,
      ...[...resized].map(([boxId, { was, at }]) => ({ of: at, change: { name: 'resize_box', payload: { ...envelope(), boxId, ...was } } as CommandArgs })),
    ];
    plan.back = backs.map((one) => one.change);
    plan.backOf = backs.map((one) => one.of);
  }
  return plan;
}

/**
 * Puts a drop back as far as it landed, as `fileOnABoard`'s Undo does: only what was answered is reversed, a move that cannot be
 * put back does not stop the rest, and each grown box is sent back to its frame after. Throws the first refusal once all are tried.
 */
export async function undoTheDrop(plan: DropPlan, answers: readonly Promise<unknown>[], send: (change: CommandArgs) => Promise<unknown>): Promise<void> {
  const settled = await Promise.allSettled(answers);
  let failure: unknown;
  let failed = false;
  for (const [at, change] of plan.back.entries()) {
    if (settled[plan.backOf[at]!]?.status === 'rejected') continue;
    try {
      await send(change);
    } catch (refused) {
      if (!failed) failure = refused;
      failed = true;
    }
  }
  if (failed) throw failure;
}

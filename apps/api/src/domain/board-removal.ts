/**
 * What a Delete on a whiteboard's selection removes and what its Undo brings
 * back ("Whiteboard: Delete does nothing on several selected cards, boxes and
 * lines…", issue 2058), decided from facts the account store reads and hands in,
 * so the rules are tested without a database (architecture, "The account store
 * orchestrates a command; `domain/` decides it").
 */

export type BoardThing = 'card' | 'box' | 'link' | 'line';

/** What the store found for one named id: on the named Panel and not removed, removed already, or not this change's to name. */
export type WhatItIs = 'live' | 'removed' | 'foreign';

export interface NamedThing {
  kind: BoardThing;
  id: string;
  is: WhatItIs;
}

export interface TheRemoval {
  cardIds: string[];
  boxIds: string[];
  linkIds: string[];
  lineIds: string[];
}

export type RemovalDecision = { refused: { kind: BoardThing; id: string } } | { removes: TheRemoval };

const KINDS: readonly BoardThing[] = ['card', 'box', 'link', 'line'];

/**
 * All of it or none: one id that is not on that Panel of that Workspace refuses
 * the whole change, the first by kind (cards, boxes, links, lines). An id removed
 * already counts as done and is left out of what is written, as is an id named twice.
 */
export function decideRemoval(named: readonly NamedThing[]): RemovalDecision {
  for (const kind of KINDS) {
    const foreign = named.find((thing) => thing.kind === kind && thing.is === 'foreign');
    if (foreign) return { refused: { kind, id: foreign.id } };
  }
  const live = (kind: BoardThing) => [...new Set(named.filter((thing) => thing.kind === kind && thing.is === 'live').map((thing) => thing.id))];
  return { removes: { cardIds: live('card'), boxIds: live('box'), linkIds: live('link'), lineIds: live('line') } };
}

/** The same refusal for an Undo: what is named has to be on that Panel, removed or not. */
export function decideRestore(named: readonly NamedThing[]): { refused: { kind: BoardThing; id: string } } | null {
  const decision = decideRemoval(named);
  return 'refused' in decision ? decision : null;
}

/**
 * The boxes to bring back in the order that keeps each inside its parent: a box
 * whose parent is also being brought back comes after it, so the parent is live
 * by then, where the other way round it would be put on open space.
 */
export function boxesParentsFirst(boxes: readonly { id: string; parentBoxId: string | null }[]): string[] {
  const byId = new Map(boxes.map((box) => [box.id, box]));
  const depth = (id: string): number => {
    const seen = new Set<string>();
    let steps = 0;
    for (let at = byId.get(id)?.parentBoxId ?? null; at !== null && byId.has(at) && !seen.has(at); at = byId.get(at)!.parentBoxId) {
      seen.add(at);
      steps += 1;
    }
    return steps;
  };
  return [...byId.keys()].sort((a, b) => depth(a) - depth(b));
}

/**
 * Whether a link removed comes back: not while either Item is dismissed, nor
 * where the two are linked that way again. Shared by `restore_link` and
 * `restore_to_board`.
 */
export function linkComesBack(facts: { anItemDismissed: boolean; linkedAgain: boolean }): boolean {
  return !facts.anItemDismissed && !facts.linkedAgain;
}

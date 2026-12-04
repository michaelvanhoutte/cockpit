import {
  CHILDREN_ADDED_AT_ONCE,
  MERGED_WORDS_DID_NOT_FIT,
  TOO_LONG_TO_REWRITE,
  childIdsOf,
  itemLabel,
  mergedBlock,
  uuidv7,
  withBlockTakenOut,
  withBlocksAdded,
  workspaceIsDecided,
  type CommandResult,
  type FiledHow,
  type FilingSuggestion,
  type Item,
  type RewriteHistoryEntry,
  type WorkspaceSnapshot,
} from '@cockpit/shared';
import type { CommandArgs } from './api/queries';
import { addAsChildren } from './components/addAsChildren';
import { drawWordsAhead, keptBeforeMerging, rememberWhatWasMerged } from './mergeDrawn';
import { afterAsking } from './stageQuestion';
import { andTheirStages, lossesOf, stageLossLine } from './stageLoss';
import { suggestedTargetId, suggestionGroupKey } from './shownSuggestions';
import type { Undoable } from './undo';

/**
 * Filing a waiting note on the top of its suggestions, whichever of the three ways it names ("Inbox filing suggestions:
 * the row's chip, groups, Enter and File all only know a Panel", issue 2040). A Panel is the list's own move; this is
 * the other two, a sub-task put inside its Item and extra info merged into it, for one note or for a group of them.
 * Fetched on the first press, so none of it is in the initial bundle.
 */

interface Filing {
  workspaceId: string;
  send: (command: CommandArgs) => Promise<unknown>;
  latest: (workspaceId: string) => Promise<WorkspaceSnapshot>;
  offerToUndo: (change: Undoable) => void;
  data: Pick<WorkspaceSnapshot, 'children' | 'filings' | 'panels' | 'items' | 'stageLists' | 'attachments' | 'whiteboards'>;
  /** Called once a note not yet in any Workspace is merged, which every Inbox draws: their reads are stale. */
  readEveryInboxAgain: () => void;
  /** The row of a rewrite once it has settled (`whenARewriteEnds`); given only where a merge can ask for one, the File… window. */
  rewriteEnded?: (itemId: string, attemptId: string) => Promise<RewriteHistoryEntry | undefined>;
}

/**
 * What the bar says where a merge's ticked rewrite did not run, the reason in `why`: the words stay at the bottom. `merged`
 * is the merge's own line (*Merged into “X”*, or *3 notes merged into “X”*), said at the merge; later, the Item's `label`.
 */
function notRewrittenLine(merged: string, label: string, why: string, asked: 'at the merge' | 'later'): Pick<Undoable, 'what' | 'split'> {
  if (asked === 'at the merge' && why === TOO_LONG_TO_REWRITE) {
    return {
      what: `${merged}: the description was too long to rewrite, so the words were added at the bottom`,
      // Short, as the bar is one line and the Item's name is what gives way to it.
      split: { title: merged.slice(0, -1), rest: '”: too long to rewrite, words at the bottom' },
    };
  }
  // A reason that ends a sentence of its own (an error's message) is not given a second full stop.
  const reason = why.replace(/[.\s]+$/, '');
  const said = asked === 'at the merge' ? `${merged}, not rewritten: ${reason}` : `The description of “${label}” was ${reason}`;
  return { what: `${said}. The words were added at the bottom`, split: { title: said, rest: '; words at the bottom' } };
}

/**
 * Merges `notes` into `target`, which stays itself and is named as `into` so the choice is recorded against it, with
 * one Undo (*Merge into an Item*, issue 2039; "Merge: an Item merged into another…", issue 2090). Both are drawn at once:
 * the notes leave the screen, and Undo draws them back from what the held copy had of them now. Every merge writes the
 * notes' words at its end, drawn at once ("Merge into an Item: the merged words show only on the Details tab…", issue 2159).
 *
 * `rewrite` is the File… window's tickbox, the one way to ask Claude to rewrite the target's description: the rewrite
 * *Rewrite* on the form asks for, of the description with the words, its row named here so this tab can tell how it ended
 * ("Merge into an Item: a ticked rewrite is skipped without a word…", issue 2161). **Whenever it does not run, the bar says
 * so and that the words were added at the bottom**: at once where the answer says it may not be rewritten, and once its row
 * settles where Claude did not rewrite it, unless the merge was undone first. One that lands says nothing more.
 */
export function mergeInto(d: Filing, target: Item, notes: readonly Item[], { rewrite = false, how }: { rewrite?: boolean; how?: FiledHow } = {}): void {
  const noteIds = notes.map((note) => note.id);
  const originalIds = [target.id, ...noteIds];
  // Their words, drawn at the end of its description at once and taken out again by Undo, by the Worker's own rule.
  const blocks = notes.map(mergedBlock);
  const kept = {
    ...keptBeforeMerging(d.data, target.id, noteIds),
    wordsOut: (description: string | null) => blocks.reduce<string | null>((left, block) => withBlockTakenOut(left, block), description),
  };
  const envelope = () => ({ commandId: uuidv7(), issuedAt: new Date().toISOString(), workspaceId: d.workspaceId });
  // An Item in no Workspace yet is drawn in every Inbox, so the others' reads are stale once it is merged.
  const everyInbox = <T,>(answer: Promise<T>): Promise<T> => {
    if (!workspaceIsDecided(target) || notes.some((note) => !workspaceIsDecided(note))) {
      void answer.then(d.readEveryInboxAgain, () => undefined);
    }
    return answer;
  };
  const attemptId = rewrite ? uuidv7() : null;
  const merge = { ...envelope(), itemId: target.id, originalIds, into: target.id, ...(attemptId ? { rewrite: true, attemptId } : {}), ...(how ? { how } : {}) };
  drawWordsAhead(merge.commandId, (description) => withBlocksAdded(description, blocks).description);
  const answer = everyInbox(d.send({ name: 'merge_items', payload: merge }));
  const label = itemLabel(target);
  const what = notes.length === 1 ? `Merged into “${label}”` : `${notes.length} notes merged into “${label}”`;
  let undone = false;
  const undo = () => {
    undone = true;
    const unmerge = { ...envelope(), itemId: target.id, originalIds: noteIds };
    // Drawn back at once from what this tab held of them, ahead of the answer.
    rememberWhatWasMerged(unmerge.commandId, kept);
    return everyInbox(d.send({ name: 'unmerge_items', payload: unmerge }));
  };
  d.offerToUndo({
    what,
    unlessRefused: answer,
    saidAfter: answer.then(
      (said) => {
        const result = said as CommandResult | undefined;
        // Words that would take the description past what it holds reach the Details tab only, and the bar says so.
        // A ticked rewrite it then did not ask for is said as well, why only where it is not the description's size.
        if (result?.descriptionFull) {
          const why = result.notRewritten;
          const rewrite = !why ? '' : why === TOO_LONG_TO_REWRITE || why === MERGED_WORDS_DID_NOT_FIT ? ', and it was not rewritten' : `, and it was not rewritten: ${why}`;
          return { what: `${what}: its description is full, so what did not fit is on the Details tab only${rewrite}` };
        }
        if (result?.notRewritten) return notRewrittenLine(what, label, result.notRewritten, 'at the merge');
        return undefined;
      },
      () => undefined,
    ),
    undo,
  });
  const rewriteEnded = d.rewriteEnded;
  if (attemptId === null || !rewriteEnded) return;
  // A rewrite that settles without writing is said in a bar of its own, as it may come after the merge's bar has gone.
  // A full description whose rewrite was asked all the same is watched too: only `notRewritten` says none was.
  void answer.then(
    async (said) => {
      const result = said as CommandResult | undefined;
      if (!result?.applied || result.notRewritten) return;
      // A read that cannot be loaded (a chunk gone after a deploy) says nothing more.
      const row = await rewriteEnded(target.id, attemptId).catch(() => undefined);
      if (!row || row.status === 'rewritten' || undone) return;
      d.offerToUndo({ ...notRewrittenLine(what, label, row.message ?? 'not rewritten', 'later'), undo });
    },
    // A refused merge says so in its own bar.
    () => undefined,
  );
}

/** Puts `notes` inside `target`, as the window's *Child of an Item* does. */
export function putInside(d: Filing, target: Item, notes: readonly Item[], how?: FiledHow): void {
  addAsChildren(
    {
      workspaceId: d.workspaceId,
      send: d.send,
      latest: d.latest,
      offerToUndo: d.offerToUndo,
      data: d.data,
      where: { panelId: null, heldBy: null, dashboardId: null, selection: false },
    },
    notes,
    target,
    how,
  );
}

/**
 * *Also show on…*'s *Child of an Item*: `items` also become children of `target`, staying wherever else they are, with
 * one Undo that takes them out of it again. One already inside it is left as it is, and Undo leaves it there. Going
 * inside a parent clears an Item's stage, so that is asked first and set again by Undo, as for *Child of an Item*
 * ("One flow per Item", issue 1993). Sent in as many changes as the server takes Items at once, under the one Undo.
 */
export function alsoChildOf(d: Pick<Filing, 'workspaceId' | 'send' | 'offerToUndo' | 'data'>, target: Item, items: readonly Item[]): void {
  const held = new Set(childIdsOf(d.data.children ?? [], target.id));
  const added = items.filter((one) => !held.has(one.id));
  if (added.length === 0) return;
  const envelope = () => ({ commandId: uuidv7(), issuedAt: new Date().toISOString(), workspaceId: d.workspaceId });
  const losses = lossesOf(d.data, added.map((one) => one.id), { kind: 'inside', parent: itemLabel(target) });
  afterAsking(stageLossLine(losses, { kind: 'inside', parent: itemLabel(target) }), () => {
    const sent: Promise<unknown>[] = [];
    for (let at = 0; at < added.length; at += CHILDREN_ADDED_AT_ONCE) {
      const childIds = added.slice(at, at + CHILDREN_ADDED_AT_ONCE).map((one) => one.id);
      sent.push(d.send({ name: 'add_children', payload: { ...envelope(), parentId: target.id, childIds } }));
    }
    d.offerToUndo({
      what:
        added.length === 1
          ? `“${itemLabel(added[0]!)}” is also a child of ${itemLabel(target)}`
          : `${added.length} Items are also children of ${itemLabel(target)}`,
      unlessRefused: Promise.all(sent),
      undo: andTheirStages(
        async () => {
          for (const one of added) await d.send({ name: 'remove_child', payload: { ...envelope(), parentId: target.id, childId: one.id } });
        },
        d.send,
        d.workspaceId,
        losses,
      ),
    });
  });
}

/**
 * Takes each note's top suggestion at once. The ones that name a Panel go to `onPanels`, the list's own filing; a
 * sub-task group is put inside its Item and an extra-info group is one merge of every note into its Item. Each of these
 * is one filing with one Undo; where a run holds more than one, the Undos are offered as one that puts them all back.
 */
export function fileOnTop(
  d: Filing & {
    notes: readonly Item[];
    topOf: (note: Item) => FilingSuggestion | undefined;
    items: ReadonlyMap<string, Item>;
    /** Resolves once the Panel filing has offered its Undo. */
    onPanels: (notes: readonly Item[], offerToUndo: (change: Undoable) => void) => Promise<unknown>;
  },
): Promise<void> | void {
  const onPanels = d.notes.filter((note) => d.topOf(note)?.kind === 'panel');
  const groups = new Map<string, { kind: 'parent' | 'merge'; target: Item; notes: Item[] }>();
  for (const note of d.notes) {
    const top = d.topOf(note);
    if (!top || top.kind === 'panel') continue;
    const target = d.items.get(suggestedTargetId(top));
    if (!target) continue;
    const key = suggestionGroupKey(top);
    const group = groups.get(key);
    if (group) group.notes.push(note);
    else groups.set(key, { kind: top.kind, target, notes: [note] });
  }
  const parts = (onPanels.length > 0 ? 1 : 0) + groups.size;
  if (parts === 0) return;
  const handed = onPanels.length + [...groups.values()].reduce((sum, group) => sum + group.notes.length, 0);
  const without = d.notes.length - handed;

  // One filing offers its own bar, with whatever it can say of itself. More than one offers one Undo for what has been
  // offered so far, again as each part answers: a Panel's filing is fetched after the others and a stage-loss question
  // can hold a sub-task group, so the run is not complete at any one moment.
  const offered: { change: Undoable; notes: number }[] = [];
  const answers: Promise<unknown>[] = [];
  const offerFor = (notes: number) => (change: Undoable) => {
    // Watched here, so a refusal that no bar is built from is not left unhandled, and so the press is held until answered.
    if (change.unlessRefused) answers.push(change.unlessRefused.catch(() => undefined));
    if (parts === 1) return d.offerToUndo(without > 0 && onPanels.length === 0 ? { ...change, what: `${change.what}, ${without} had no suggestion` } : change);
    offered.push({ change, notes });
    if (offered.length === 1) return d.offerToUndo(change);
    const changes = offered.map((one) => one.change);
    const undoable = changes.filter((one) => one.undo);
    const refusals = changes.flatMap((one) => (one.unlessRefused ? [one.unlessRefused] : []));
    const filed = offered.reduce((sum, one) => sum + one.notes, 0);
    d.offerToUndo({
      what: `${filed} notes filed${without > 0 ? `, ${without} had no suggestion` : ''}`,
      // Gone only where every part was refused, as a part refused on its own leaves the rest to put back.
      ...(refusals.length === changes.length ? { unlessRefused: Promise.any(refusals) } : {}),
      ...(undoable.length === changes.length
        ? {
            undo: async () => {
              for (const one of [...undoable].reverse()) await one.undo!();
            },
          }
        : {}),
    });
  };
  const done: Promise<unknown>[] = [];
  if (onPanels.length > 0) done.push(d.onPanels(onPanels, offerFor(onPanels.length)));
  for (const group of groups.values()) {
    // Taking the top suggestion is the suggestion taken, whichever way it names.
    const filing = { ...d, offerToUndo: offerFor(group.notes.length) };
    if (group.kind === 'parent') putInside(filing, group.target, group.notes, 'suggestion');
    else mergeInto(filing, group.target, group.notes, { how: 'suggestion' });
  }
  // Held until every part has offered and been answered, so a press while it is still filing sends nothing more.
  return Promise.all(done).then(() => Promise.all(answers)).then(() => undefined);
}

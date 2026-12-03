import { stillOpen, type Attachment, type ChildRow, type CommandPayload, type Filing, type Item, type WorkspaceSnapshot } from '@cockpit/shared';

/**
 * A Merge into an Item and its Undo drawn ahead ("Merge: an Item merged into another…", issue 2090). The Items merged
 * leave the screen at once and the Item merged into stays where it is, holding their children and files, their words at
 * the end of its description ("Merge into an Item: the merged words show only on the Details tab…", issue 2159); what
 * they add on the Details tab shows once the read lands. Undo draws them back from what this tab held of them when it merged them
 * (`rememberWhatWasMerged`), and after a reload, with nothing kept, waits for the read. A Combine's Merge, which makes
 * a new Item, is drawn by its read alone, as before.
 */

/** What the held copy had of the Items a Merge took, for its Undo to draw them back. */
export interface KeptMerge {
  into: string;
  items: Item[];
  filings: Filing[];
  /** Every row holding them or held by them. */
  children: ChildRow[];
  /** The rows the Merge drew inside the Item merged into, which its Undo takes out. */
  gaveChildren: ChildRow[];
  attachments: Attachment[];
  cards: Card[];
  /** Takes their words back out of the description of the Item merged into, where they still stand as written. */
  wordsOut?: (description: string | null) => string | null;
}

/** A card on a whiteboard, as the held copy carries it. */
type Card = NonNullable<WorkspaceSnapshot['whiteboards']>['cards'][number];

type Held = Pick<WorkspaceSnapshot, 'items' | 'filings' | 'children' | 'attachments' | 'whiteboards'>;

/** What `mergedIds` are in the held copy, before they are merged into `into`. */
export function keptBeforeMerging(held: Held, into: string, mergedIds: readonly string[]): KeptMerge {
  const ids = new Set(mergedIds);
  const rows = held.children ?? [];
  return {
    into,
    items: held.items.filter((item) => ids.has(item.id)),
    filings: held.filings.filter((filing) => ids.has(filing.itemId)),
    children: rows.filter((row) => ids.has(row.parentId) || ids.has(row.childId)),
    gaveChildren: childrenGiven(rows, into, mergedIds),
    attachments: (held.attachments ?? []).filter((file) => ids.has(file.itemId)),
    cards: (held.whiteboards?.cards ?? []).filter((card) => ids.has(card.itemId)),
  };
}

/**
 * The kept copies, by the id of the Undo that draws them back, so its drawing has them once the read has dropped the
 * merged Items from the held copy. Few and small: the oldest goes past twenty.
 */
const keptByTab = new Map<string, KeptMerge>();
export function rememberWhatWasMerged(unmergeCommandId: string, kept: KeptMerge): void {
  keptByTab.set(unmergeCommandId, kept);
  for (const old of [...keptByTab.keys()].slice(0, Math.max(0, keptByTab.size - 20))) keptByTab.delete(old);
}

/**
 * How each Merge sent from this tab writes its words into the description, by the id of the Merge: handed in by the
 * code that sends it (`topFiling.ts`), which holds the rule, so the rule stays out of what every page first loads.
 * After a reload nothing is held, and the read draws them.
 */
const wordsAhead = new Map<string, (description: string | null) => string | null>();
export function drawWordsAhead(mergeCommandId: string, wordsIn: (description: string | null) => string | null): void {
  wordsAhead.set(mergeCommandId, wordsIn);
  for (const old of [...wordsAhead.keys()].slice(0, Math.max(0, wordsAhead.size - 20))) wordsAhead.delete(old);
}

/**
 * The rows a Merge puts inside `into`: each merged Item's children, at the end of its order, bar the Item itself, the
 * others merged and one already inside it, which keeps its own row. The server also leaves out an Item above `into`,
 * which the held copy may not hold, so that one is drawn by the read.
 */
function childrenGiven(rows: readonly ChildRow[], into: string, mergedIds: readonly string[]): ChildRow[] {
  const ids = new Set(mergedIds);
  const inside = new Set(rows.filter((row) => row.parentId === into).map((row) => row.childId));
  let position = Math.max(-1, ...rows.filter((row) => row.parentId === into).map((row) => row.position));
  const given: ChildRow[] = [];
  for (const from of mergedIds) {
    for (const row of rows.filter((one) => one.parentId === from).sort((a, b) => a.position - b.position)) {
      if (row.childId === into || ids.has(row.childId) || inside.has(row.childId)) continue;
      inside.add(row.childId);
      position += 1;
      given.push({ parentId: into, childId: row.childId, position });
    }
  }
  return given;
}

/** A parent's two counts moved by these amounts, never below nothing. */
function counted(items: readonly Item[], parentId: string, count: number, done: number): Item[] {
  return items.map((item) =>
    item.id === parentId
      ? { ...item, childrenCount: Math.max(0, (item.childrenCount ?? 0) + count), childrenDone: Math.max(0, (item.childrenDone ?? 0) + done) }
      : item,
  );
}

/** The Items named merged into the one `into` names: gone, their children and files on it, and its own place unchanged. */
export function mergedAhead(snapshot: WorkspaceSnapshot, merge: CommandPayload<'merge_items'>): WorkspaceSnapshot {
  const { into } = merge;
  if (into === undefined || merge.workspaceId !== snapshot.workspace.id || !snapshot.items.some((item) => item.id === into)) return snapshot;
  const mergedIds = merge.originalIds.filter((id) => id !== into && snapshot.items.some((item) => item.id === id));
  if (mergedIds.length === 0) return snapshot;
  const ids = new Set(mergedIds);
  const rows = snapshot.children ?? [];
  const byId = new Map(snapshot.items.map((item) => [item.id, item]));
  const finished = (id: string) => (byId.get(id) ? !stillOpen(byId.get(id)!) : false);
  const given = childrenGiven(rows, into, mergedIds);
  let items = snapshot.items;
  // Each parent of a merged Item counts it out, as a dismissal does.
  for (const row of rows) if (ids.has(row.childId) && !ids.has(row.parentId)) items = counted(items, row.parentId, -1, finished(row.childId) ? -1 : 0);
  items = counted(items, into, given.length, given.filter((row) => finished(row.childId)).length);
  // Their words at the end of its description, by the rule the Worker writes them with, so a form opened at once shows them.
  const wordsIn = wordsAhead.get(merge.commandId);
  if (wordsIn) items = items.map((item) => (item.id === into ? { ...item, description: wordsIn(item.description) } : item));
  const boards = snapshot.whiteboards;
  return {
    ...snapshot,
    items: items.filter((item) => !ids.has(item.id)),
    filings: snapshot.filings.filter((filing) => !ids.has(filing.itemId)),
    ...(snapshot.children ? { children: [...rows.filter((row) => !ids.has(row.parentId) && !ids.has(row.childId)), ...given] } : {}),
    attachments: snapshot.attachments.map((file) => (ids.has(file.itemId) ? { ...file, itemId: into } : file)),
    ...(boards ? { whiteboards: { ...boards, cards: boards.cards.filter((card) => !ids.has(card.itemId)) } } : {}),
  };
}

/**
 * The Items a Merge took drawn back from the copy kept when it was made, and the Item merged into without what it gave:
 * the children it drew there, their files, and the words they added, in its description too. Nothing where no copy was
 * kept, as after a reload.
 */
export function unmergedAhead(snapshot: WorkspaceSnapshot, unmerge: CommandPayload<'unmerge_items'>): WorkspaceSnapshot {
  const kept = keptByTab.get(unmerge.commandId);
  if (!kept || unmerge.workspaceId !== snapshot.workspace.id) return snapshot;
  const absent = kept.items.filter((item) => !snapshot.items.some((one) => one.id === item.id));
  if (absent.length === 0) return snapshot;
  const ids = new Set(absent.map((item) => item.id));
  const rows = snapshot.children ?? [];
  const has = (row: ChildRow) => rows.some((one) => one.parentId === row.parentId && one.childId === row.childId);
  const given = kept.gaveChildren.filter((row) => has(row) && kept.children.some((one) => ids.has(one.parentId) && one.childId === row.childId));
  const taken = new Set(given.map((row) => row.childId));
  const back = kept.children.filter((row) => !has(row));
  const byId = new Map([...snapshot.items, ...absent].map((item) => [item.id, item]));
  const finished = (id: string) => (byId.get(id) ? !stillOpen(byId.get(id)!) : false);
  let items = [...snapshot.items, ...absent];
  items = counted(items, kept.into, -given.length, -given.filter((row) => finished(row.childId)).length);
  for (const row of back) if (ids.has(row.childId) && !ids.has(row.parentId)) items = counted(items, row.parentId, 1, finished(row.childId) ? 1 : 0);
  // Their words out of its description where they still stand as written, as the Worker takes them out.
  const wordsOut = kept.wordsOut;
  if (wordsOut) items = items.map((item) => (item.id === kept.into ? { ...item, description: wordsOut(item.description) } : item));
  const files = new Map(kept.attachments.filter((file) => ids.has(file.itemId)).map((file) => [file.id, file]));
  const boards = snapshot.whiteboards;
  return {
    ...snapshot,
    items,
    filings: [...snapshot.filings, ...kept.filings.filter((filing) => ids.has(filing.itemId) && !snapshot.filings.some((one) => one.panelId === filing.panelId && one.itemId === filing.itemId))],
    ...(snapshot.children || back.length > 0
      ? { children: [...rows.filter((row) => !(row.parentId === kept.into && taken.has(row.childId))), ...back] }
      : {}),
    attachments: [
      ...snapshot.attachments.filter((file) => !files.has(file.id)),
      ...files.values(),
    ],
    ...(snapshot.additions ? { additions: snapshot.additions.filter((addition) => !(addition.itemId === kept.into && addition.fromItemId != null && ids.has(addition.fromItemId))) } : {}),
    ...(boards
      ? { whiteboards: { ...boards, cards: [...boards.cards, ...kept.cards.filter((card) => ids.has(card.itemId) && !boards.cards.some((one) => one.id === card.id))] } }
      : {}),
  };
}

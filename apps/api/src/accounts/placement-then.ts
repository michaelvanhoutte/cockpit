import { sql } from 'drizzle-orm';
import { panelTakesItems, panelsAnAutomaticFilingKeeps, type CommandName, type CommandPayload, type StoredPanelKind } from '@cockpit/shared';
import type { AccountDb } from './client.js';

/**
 * Where every Item sat on the Panels at a past moment ("Inbox filing
 * suggestions: the scoring command reads where notes sit today, flattering old
 * replays", issue 2127), rebuilt from the command log. Item id to the Panels it
 * sat on, each with the order it landed there in (higher is later), so the
 * latest place of an Item that sat on several is the highest, and the time of
 * the command that put it there, which the filing suggestion's lookup weighs
 * by.
 *
 * **Only the scoring command's replay reads this** (`filingContextFor` with
 * `asOf`): the live suggestion reads the rows. Nothing is written, and the log
 * is never pruned, so any moment can be rebuilt.
 *
 * **Every writer of `panel_items` is either replayed here or leaves placement as
 * it was**, and a test replays the whole log and compares with the rows
 * (`filing-score.test.ts`, "rebuilt up to now"):
 *
 * | Writer | Here |
 * |---|---|
 * | `capture_item` naming Panels | the new Item added to each, first stage list wins |
 * | `move_item_to_panel` | off the Panels named (all where none, or to the Inbox), then on, unless it is a whiteboard, which a card files |
 * | `add_item_to_panel` | on, unless it would put the Item on a second stage list or is a whiteboard |
 * | `remove_item_from_panel` | off |
 * | `merge_items` into a new Item | the new Item on every Panel the originals sat on |
 * | `split_item` placed beside | each new Item on every Panel the original sat on |
 * | `combine_under_new_parent` | the new parent on the Panel named, and off the Panels its children leave |
 * | `put_inside` | off the Panels its children leave |
 * | `bring_back_occurrence` that wrote a copy | the copy on the Panels it is filed on now |
 * | `propose_item_fields` filing on Panels the note named | on, where a clean-up recorded that it filed |
 * | `set_panel_stages` | off the filings it takes off |
 * | `delete_panel` | every Item off that Panel, kept aside for its restore |
 * | `restore_panel` | the Items kept aside back on it, but the filings its log line says it took off |
 * | `restore_dashboard` | off the filings its log line says it took off |
 *
 * **What does not change placement**: `delete_dashboard` and `delete_workspace`
 * tombstone the Dashboard or Workspace and leave the rows (the reads join to a
 * live Dashboard, as the scoring read does); `merge_items` into an existing Item
 * and `unmerge_items`, `unsplit_item` and dismissing or finishing an Item leave
 * every row; `move_panel_to_dashboard` moves the Panel and its rows together.
 * Two things write rows without a command: the setup of a new account and
 * `0130-one-flow-per-item`, a one-time clean-up of filings on a second stage list.
 *
 * **Two things are read as they are now, because the log does not hold them**:
 * each Panel's kind, and the Panels a copy an old recurring item brought back
 * was filed on, read from the copy's own filings: the recurring item's Panels
 * went with its table (`0150-old-recurring-items-dropped`, "Recurring items:
 * the old recurring tables and the Item's link to them are stored but no
 * longer read…", issue 2237). A
 * Panel's stage list is replayed from `set_panel_stages`, since a list changed
 * since would otherwise skip a filing that was made.
 *
 * The clean-up's filing is read from the command, not from `rewrite_history.panels_filed_on`,
 * which holds Panel names as they were then: two Panels may share one. The row is
 * what says the command filed, since a note already filed is left alone.
 */
export type PlacementThen = Map<string, Map<string, { order: number; at: string }>>;

/** The Panels an Item sat on, the one it landed on last first. */
export function panelsItSat(then: PlacementThen, itemId: string): string[] {
  return [...(then.get(itemId) ?? [])].sort((a, b) => b[1].order - a[1].order).map(([panelId]) => panelId);
}

const REPLAYED: CommandName[] = [
  'capture_item',
  'move_item_to_panel',
  'add_item_to_panel',
  'remove_item_from_panel',
  'merge_items',
  'split_item',
  'combine_under_new_parent',
  'put_inside',
  'bring_back_occurrence',
  'propose_item_fields',
  'set_panel_stages',
  'delete_panel',
  'restore_panel',
  'restore_dashboard',
];

interface PanelFacts {
  id: string;
  kind: StoredPanelKind;
  stageListId: string | null;
}

/** Every Panel the log can name, deleted ones too: a past moment may hold an Item on one. Its stage list is none until a save in the log says one. */
function panelFacts(db: AccountDb, tenantId: string): Map<string, PanelFacts> {
  return new Map(
    db
      .all<{ id: string; kind: StoredPanelKind }>(sql`SELECT id, kind FROM panels WHERE tenant_id = ${tenantId}`)
      .map((row) => [row.id, { id: row.id, kind: row.kind, stageListId: null }]),
  );
}

/** The log up to `asOf`, in the order the person's clocks made it, oldest first. */
export function placementAsOf(db: AccountDb, tenantId: string, asOf: string): PlacementThen {
  const panels = panelFacts(db, tenantId);
  const takingItems = (ids: readonly string[]): PanelFacts[] => [...new Set(ids)].flatMap((id) => (panels.get(id) && panelTakesItems(panels.get(id)!) ? [panels.get(id)!] : []));

  // The first moment a clean-up recorded filing a note on Panels: the evidence that a `propose_item_fields` that named Panels filed.
  const cleanedUp = new Map(
    db
      .all<{ item_id: string; first: string }>(
        sql`SELECT item_id, min(attempted_at) AS first FROM rewrite_history
             WHERE tenant_id = ${tenantId} AND panels_filed_on IS NOT NULL AND panels_filed_on <> '[]' GROUP BY item_id`,
      )
      .map((row) => [row.item_id, row.first]),
  );
  // The Panels each copy the alarm of an older release brought back is filed on now, in the order it was filed there:
  // what its recurring item filed it on is no longer stored. Only the copies' filings are read, not the account's.
  const copyPanels = new Map<string, string[]>();
  for (const row of db.all<{ item_id: string; panel_id: string }>(
    sql`SELECT item_id, panel_id FROM panel_items
         WHERE tenant_id = ${tenantId}
           AND item_id IN (SELECT json_extract(payload, '$.itemId') FROM commands WHERE tenant_id = ${tenantId} AND name = 'bring_back_occurrence')
         ORDER BY item_id, created_at, panel_id`,
  )) {
    copyPanels.set(row.item_id, [...(copyPanels.get(row.item_id) ?? []), row.panel_id]);
  }

  const log = db.all<{ command_id: string; name: CommandName; payload: string; issued_at: string }>(
    sql`SELECT command_id, name, payload, issued_at FROM commands
         WHERE tenant_id = ${tenantId} AND issued_at <= ${asOf} AND name IN (${sql.join(REPLAYED.map((name) => sql`${name}`), sql`, `)})
         ORDER BY issued_at, received_at, command_id`,
  );

  const sat: PlacementThen = new Map();
  // What each deleted Panel held when it went, which its restore puts back: the rows stay while it is deleted.
  const keptAside = new Map<string, Map<string, { order: number; at: string }>>();
  const made = new Set<string>();
  let order = 0;
  let at = '';
  const on = (itemId: string): Map<string, { order: number; at: string }> => sat.get(itemId) ?? sat.set(itemId, new Map()).get(itemId)!;
  const isABoard = (panelId: string) => panels.get(panelId)?.kind === 'whiteboard';
  const putOn = (itemId: string, panelId: string) => {
    on(itemId).set(panelId, { order: (order += 1), at });
  };
  const heldBy = (itemIds: readonly string[]): string[] => [...new Set(itemIds.flatMap((id) => [...(sat.get(id)?.keys() ?? [])]))];
  const taking = (itemId: string): PanelFacts[] => [...on(itemId).keys()].flatMap((id) => (panels.get(id) ? [panels.get(id)!] : []));
  const leave = (leaves: readonly { itemId: string; panelId?: string | undefined }[] | undefined) => {
    for (const one of leaves ?? []) if (one.panelId !== undefined) sat.get(one.itemId)?.delete(one.panelId);
  };

  for (const entry of log) {
    at = entry.issued_at;
    const payload = JSON.parse(entry.payload) as Record<string, unknown>;
    // Each command as the log holds it, which is as it was sent.
    switch (entry.name) {
      case 'capture_item': {
        const cmd = payload as CommandPayload<'capture_item'>;
        // A resend finds the Item made already, and files nothing.
        if (made.has(cmd.itemId)) break;
        made.add(cmd.itemId);
        for (const panel of panelsAnAutomaticFilingKeeps(takingItems(cmd.panelIds ?? [])).kept) putOn(cmd.itemId, panel.id);
        break;
      }
      case 'move_item_to_panel': {
        const cmd = payload as CommandPayload<'move_item_to_panel'>;
        const held = on(cmd.itemId);
        const named = cmd.panelId === null ? [] : (cmd.fromPanelIds ?? []);
        // Off every Panel takes its rows on deleted ones too, so their restore finds it gone.
        if (named.length === 0) {
          held.clear();
          for (const aside of keptAside.values()) aside.delete(cmd.itemId);
        }
        // One that has gone is nothing to take it off, and every one named gone takes it off none.
        else for (const from of named) if (panels.has(from)) held.delete(from);
        // A whiteboard is filed on by a card, never a `panel_items` row, which is all this rebuilds (issue 2282).
        if (cmd.panelId !== null && !isABoard(cmd.panelId)) putOn(cmd.itemId, cmd.panelId);
        break;
      }
      case 'add_item_to_panel': {
        const cmd = payload as CommandPayload<'add_item_to_panel'>;
        if (on(cmd.itemId).has(cmd.panelId) || isABoard(cmd.panelId)) break;
        // A source's filing that would put the Item on two stage lists is skipped, and a person's is refused before it is logged.
        const target = panels.get(cmd.panelId);
        if (target && panelsAnAutomaticFilingKeeps([target], taking(cmd.itemId)).kept.length === 0) break;
        putOn(cmd.itemId, cmd.panelId);
        break;
      }
      case 'remove_item_from_panel': {
        const cmd = payload as CommandPayload<'remove_item_from_panel'>;
        sat.get(cmd.itemId)?.delete(cmd.panelId);
        break;
      }
      case 'merge_items': {
        const cmd = payload as CommandPayload<'merge_items'>;
        // Into an Item that stays itself files nothing; a new Item is filed where its originals were.
        if (cmd.into !== undefined || made.has(cmd.itemId)) break;
        made.add(cmd.itemId);
        for (const panel of panelsAnAutomaticFilingKeeps(takingItems(heldBy(cmd.originalIds))).kept) putOn(cmd.itemId, panel.id);
        break;
      }
      case 'split_item': {
        const cmd = payload as CommandPayload<'split_item'>;
        if (cmd.placement !== 'beside') break;
        const kept = panelsAnAutomaticFilingKeeps(takingItems(heldBy([cmd.itemId]))).kept;
        for (const child of cmd.children) {
          if (made.has(child.itemId)) continue;
          made.add(child.itemId);
          for (const panel of kept) putOn(child.itemId, panel.id);
        }
        break;
      }
      case 'combine_under_new_parent': {
        const cmd = payload as CommandPayload<'combine_under_new_parent'>;
        // Sent twice, it applies once.
        if (made.has(cmd.parentId)) break;
        made.add(cmd.parentId);
        for (const panel of cmd.panelId === null ? [] : takingItems([cmd.panelId])) putOn(cmd.parentId, panel.id);
        leave(cmd.leaves);
        break;
      }
      case 'put_inside': {
        leave((payload as CommandPayload<'put_inside'>).leaves);
        break;
      }
      case 'bring_back_occurrence': {
        const cmd = payload as CommandPayload<'bring_back_occurrence'>;
        // A day passed over or stopped is logged under an id of the log's own, and wrote no copy.
        if (entry.command_id !== cmd.commandId || made.has(cmd.itemId)) break;
        made.add(cmd.itemId);
        for (const panel of panelsAnAutomaticFilingKeeps(takingItems(copyPanels.get(cmd.itemId) ?? [])).kept) putOn(cmd.itemId, panel.id);
        break;
      }
      case 'propose_item_fields': {
        const cmd = payload as CommandPayload<'propose_item_fields'>;
        const recorded = cleanedUp.get(cmd.itemId);
        // Filed only where the note was still unfiled, which a clean-up recorded having done.
        if (!cmd.fileOnPanelIds?.length || recorded === undefined || recorded > entry.issued_at || on(cmd.itemId).size > 0) break;
        for (const panel of panelsAnAutomaticFilingKeeps(takingItems(cmd.fileOnPanelIds)).kept) putOn(cmd.itemId, panel.id);
        break;
      }
      case 'set_panel_stages': {
        const cmd = payload as CommandPayload<'set_panel_stages'>;
        const panel = panels.get(cmd.panelId);
        if (panel) panel.stageListId = cmd.stages.use === 'own' ? cmd.stages.listId : cmd.stages.use === 'same' ? (panels.get(cmd.stages.panelId)?.stageListId ?? null) : null;
        for (const filing of cmd.takesOff ?? []) sat.get(filing.itemId)?.delete(filing.panelId);
        break;
      }
      case 'delete_panel': {
        const cmd = payload as CommandPayload<'delete_panel'>;
        const aside = new Map<string, { order: number; at: string }>();
        for (const [itemId, held] of sat) {
          const place = held.get(cmd.panelId);
          if (place) aside.set(itemId, place);
          held.delete(cmd.panelId);
        }
        keptAside.set(cmd.panelId, aside);
        break;
      }
      case 'restore_panel': {
        const cmd = payload as CommandPayload<'restore_panel'> & { takesOff?: { itemId: string; panelId: string }[] };
        const takenOff = new Set((cmd.takesOff ?? []).map((filing) => filing.itemId));
        for (const [itemId, place] of keptAside.get(cmd.panelId) ?? []) if (!takenOff.has(itemId)) on(itemId).set(cmd.panelId, place);
        keptAside.delete(cmd.panelId);
        break;
      }
      case 'restore_dashboard': {
        leave((payload as { takesOff?: { itemId: string; panelId: string }[] }).takesOff);
        break;
      }
      default:
        break;
    }
  }
  return sat;
}

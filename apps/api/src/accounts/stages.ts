import { and, asc, eq, isNull } from 'drizzle-orm';
import { z } from 'zod';
import { endingChoicesOf, endingIsOffered, panelTakesItems, type CommandPayload, type Panel, type StageGroup } from '@cockpit/shared';
import { stageSchema, type Stage, type StageList, type StageSent } from '@cockpit/shared/stages';
import type { AccountDb } from './client.js';
import { commands, panelItems, panels, stageLists } from './schema.js';
import { panelTheChangeIsAbout } from './command-service.js';
import { filingsTheSaveTakesOff, itemsFiledOnPanels, settleOneFlow, type FilingOffTheList } from './one-flow.js';

type InATransaction = Parameters<Parameters<AccountDb['transaction']>[0]>[0];
type Db = AccountDb | InATransaction;
type CommandRow = typeof commands.$inferInsert;

/**
 * A Panel's stages ("Board view: a Panel has no stages of its own", issue
 * 1894): a Workspace's stage lists, each one row holding its stages in order,
 * and the list each Panel points at. Linked Panels point at one list, so an
 * edit from any of them is an edit for all, and deleting a Panel leaves its
 * list to the others.
 */

/** A stage change that cannot hold: a Panel set the same as itself or as one with no stages, a list of another Workspace. A 400. */
export class StagesRefusedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'StagesRefusedError';
  }
}

const storedStagesSchema = z.array(stageSchema);

/**
 * A list's stages as stored, read defensively: a shape this release cannot
 * parse reads as no stages rather than failing the Workspace's read, for the
 * reason `panelFilterFrom` gives.
 */
export function stagesFrom(stored: string): Stage[] {
  return stagesReadable(stored) ?? [];
}

/** A list's stages as stored, or null where this release cannot read them. */
function stagesReadable(stored: string): Stage[] | null {
  try {
    return storedStagesSchema.safeParse(JSON.parse(stored)).data ?? null;
  } catch {
    return null;
  }
}

/** The JSON `stage_lists.stages` and `stage_lists.endings` hold: each one's id and name, and `deleted` only where it is. */
export function stagesAsStored(stages: readonly Stage[]): string {
  return JSON.stringify(stages.map(({ id, name, deleted }) => (deleted ? { id, name, deleted: true } : { id, name })));
}

/**
 * A Workspace's stage lists, oldest first, through `stage_lists_tenant_workspace`:
 * what the Workspace's read carries and a Panel's `stageListId` names. Every
 * list the Workspace has made, those no Panel names any more included, so a
 * stage an Item is in can still be named.
 */
export function listStageLists(db: Db, tenantId: string, workspaceId: string): StageList[] {
  return stageListsOf(db, tenantId, workspaceId)
    .all()
    .map((row) => ({ id: row.id, stages: stagesFrom(row.stages), endings: stagesFrom(row.endings) }));
}

/** A stage's name as a connected app is told it: a deleted stage keeps its name, marked, since its Items still sit in it; null where no list holds it. */
export function stageNameForApp(stageId: string, lists: readonly StageList[]): string | null {
  for (const list of lists) {
    const stage = list.stages.find((one) => one.id === stageId);
    if (stage) return stage.deleted ? `${stage.name} (deleted)` : stage.name;
  }
  return null;
}

/** The query `listStageLists` runs, on its own so a test can read its plan. */
export function stageListsOf(db: Db, tenantId: string, workspaceId: string) {
  return db
    .select({ id: stageLists.id, stages: stageLists.stages, endings: stageLists.endings })
    .from(stageLists)
    .where(and(eq(stageLists.tenantId, tenantId), eq(stageLists.workspaceId, workspaceId)))
    .orderBy(asc(stageLists.createdAt), asc(stageLists.id));
}

/**
 * The list as a save of *Its own stages* leaves it: the stages sent, live and
 * in that order, then every stage the list held that the save left out, kept
 * and marked deleted in the order it had, so an Item in one can still be named.
 */
export function stagesAfterSave(held: readonly Stage[], sent: readonly StageSent[]): Stage[] {
  const kept = new Set(sent.map((stage) => stage.id));
  return [
    ...sent.map(({ id, name }) => ({ id, name, deleted: false })),
    ...held.filter((stage) => !kept.has(stage.id)).map((stage) => ({ ...stage, deleted: true })),
  ];
}

/**
 * Refuses a stage that is not a live stage of a list of the Workspace an Item
 * belongs to ("Board view: an Item's step in a process can't be recorded",
 * issue 1895; "A stage set on an Item is refused unless it belongs to a list
 * of the Item's Workspace", a decision of "Dashboards: a Panel can't show
 * which step each Item is at", issue 1891): another Workspace's, a deleted one or
 * an id no list holds. Matched by id, so a renamed stage keeps its Items.
 */
export function refuseUnlessLiveStage(db: Db, tenantId: string, workspaceId: string, stageId: string): void {
  const live = listStageLists(db, tenantId, workspaceId).some((list) =>
    list.stages.some((stage) => stage.id === stageId && !stage.deleted),
  );
  if (!live) throw new StagesRefusedError('That stage is not one of this workspace’s stages any more');
}

/**
 * Refuses an ending that no Panel the Item is filed on offers ("Endings:
 * closing an Item records nothing about how it ended", issue 1956): another
 * Workspace's, another Panel's, a deleted one, an Item filed on no Panel with
 * endings, or an id no list holds. Decided by the choice the app asks with
 * (`endingChoicesOf`), so the question and the refusal cannot disagree. Matched
 * by id, so a renamed ending keeps its Items.
 */
export function refuseUnlessOfferedEnding(db: Db, tenantId: string, workspaceId: string, itemId: string, endingId: string): void {
  if (!endingIsOffered(endingId, offeredEndingsOf(db, tenantId, workspaceId, itemId))) {
    throw new StagesRefusedError('That ending is not one of this item’s Panels’ endings any more');
  }
}

/** The endings an Item's Panels offer, as its closing asks them (`endingChoicesOf`); none where no Panel it is filed on has any. */
export function offeredEndingsOf(db: Db, tenantId: string, workspaceId: string, itemId: string): StageGroup[] {
  const filedOn = db
    .select({ id: panels.id, name: panels.name, kind: panels.kind, stageListId: panels.stageListId })
    .from(panelItems)
    .innerJoin(panels, and(eq(panels.tenantId, panelItems.tenantId), eq(panels.id, panelItems.panelId)))
    .where(and(eq(panelItems.tenantId, tenantId), eq(panelItems.itemId, itemId), isNull(panels.deletedAt)))
    .all() as Pick<Panel, 'id' | 'name' | 'kind' | 'stageListId'>[];
  return endingChoicesOf(
    itemId,
    filedOn.map((panel) => ({ itemId, panelId: panel.id })),
    filedOn,
    listStageLists(db, tenantId, workspaceId),
  );
}

export function isStageCommand(name: string): name is 'set_panel_stages' {
  return name === 'set_panel_stages';
}

/**
 * `set_panel_stages`, scoped to the Workspace the envelope names as every
 * change is. Every refusal is decided before the transaction opens, so a
 * refused change writes nothing.
 */
export function runStageCommand(db: AccountDb, tenantId: string, payload: CommandPayload<'set_panel_stages'>, commandRow: CommandRow): boolean {
  const cmd = payload;
  const panel = panelTheChangeIsAbout(db, tenantId, cmd.workspaceId, cmd.panelId);
  // Only a Panel of items has Items to put in a stage: a Filter takes none ("One flow per Item", issue 1991), nor does a kind this release cannot draw.
  if (!panelTakesItems(panel)) {
    throw new StagesRefusedError(`${panel.name} has no stages`);
  }
  const named = cmd.takesOff ?? [];
  // Decided before the transaction opens, so a refused change writes nothing ("One flow per Item", issue 1992).
  const taking = (stageListId: string | null): FilingOffTheList[] => (stageListId === panel.stageListId ? [] : filingsTheSaveTakesOff(db, tenantId, panel, stageListId, named));
  const pointAt = (tx: InATransaction, stageListId: string | null, takesOff: readonly FilingOffTheList[]) => {
    // The filings that would leave an Item on two lists, taken off in the same change.
    for (const filing of takesOff) {
      tx.delete(panelItems)
        .where(and(eq(panelItems.tenantId, tenantId), eq(panelItems.panelId, filing.panelId), eq(panelItems.itemId, filing.itemId)))
        .run();
    }
    tx.update(panels)
      .set({ stageListId })
      .where(and(eq(panels.tenantId, tenantId), eq(panels.id, panel.id)))
      .run();
    // An Item whose stage this Panel no longer offers loses it in the same change ("One flow per Item", issue 1991).
    settleOneFlow(tx, tenantId, [...itemsFiledOnPanels(tx, tenantId, [panel.id]), ...takesOff.map((filing) => filing.itemId)]);
  };
  const { stages } = cmd;
  switch (stages.use) {
    case 'none':
      // The list stays, for any other Panel that points at it.
      db.transaction((tx) => {
        pointAt(tx, null, []);
        tx.insert(commands).values(commandRow).run();
      });
      return true;
    case 'same': {
      // Another Workspace's Panel, or a deleted one, is not there to share: a 404.
      const other = panelTheChangeIsAbout(db, tenantId, cmd.workspaceId, stages.panelId);
      if (other.id === panel.id) throw new StagesRefusedError(`${panel.name} can't use the same stages as itself`);
      const listId = other.stageListId ?? null;
      if (listId === null) throw new StagesRefusedError(`${other.name} has no stages to use`);
      const takesOff = taking(listId);
      db.transaction((tx) => {
        pointAt(tx, listId, takesOff);
        tx.insert(commands).values(commandRow).run();
      });
      return true;
    }
    case 'own': {
      const held = db
        .select({ workspaceId: stageLists.workspaceId, stages: stageLists.stages, endings: stageLists.endings })
        .from(stageLists)
        .where(and(eq(stageLists.tenantId, tenantId), eq(stageLists.id, stages.listId)))
        .get();
      if (held && held.workspaceId !== cmd.workspaceId) {
        throw new StagesRefusedError('Those stages belong to another workspace');
      }
      const before = held ? stagesReadable(held.stages) : [];
      // A list stored in a shape this release cannot read is left as it is, rather than written over without its stages' ids.
      if (before === null) throw new StagesRefusedError('Those stages were saved by a newer version of Cockpit, so this one can’t change them');
      const written = stagesAsStored(stagesAfterSave(before, stages.stages));
      // Endings are saved as the steps are, but only when sent: a save without them leaves the column as it is.
      const endingsBefore = held ? stagesReadable(held.endings) : [];
      if (stages.endings !== undefined && endingsBefore === null) {
        throw new StagesRefusedError('Those endings were saved by a newer version of Cockpit, so this one can’t change them');
      }
      const endingsWritten = stages.endings === undefined ? undefined : stagesAsStored(stagesAfterSave(endingsBefore ?? [], stages.endings));
      const takesOff = taking(stages.listId);
      db.transaction((tx) => {
        // The whole list, over whatever is there: the later save stands, as a Panel's sort does.
        if (held) {
          tx.update(stageLists)
            .set({ stages: written, ...(endingsWritten === undefined ? {} : { endings: endingsWritten }), updatedAt: cmd.issuedAt })
            .where(and(eq(stageLists.tenantId, tenantId), eq(stageLists.id, stages.listId)))
            .run();
        } else {
          tx.insert(stageLists)
            .values({ id: stages.listId, tenantId, workspaceId: cmd.workspaceId, stages: written, endings: endingsWritten ?? '[]', createdAt: cmd.issuedAt, updatedAt: cmd.issuedAt })
            .run();
        }
        pointAt(tx, stages.listId, takesOff);
        tx.insert(commands).values(commandRow).run();
      });
      return true;
    }
  }
}

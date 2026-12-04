import type { Item, ReportClaudeRunCommand, SetDoneCommand, SetStartedCommand, StageGroup } from '@cockpit/shared';
import { applySetDone, applySetStarted } from './items.js';

/**
 * What a report from Claude does to the Item it was sent on ("Send to Claude: a
 * finished or dropped task never reaches the Item", issue 2142). Pure, so every
 * rule is proved without a store; the command service writes what this returns,
 * in the same transaction as the Run.
 *
 * | Report | The Item |
 * |---|---|
 * | *On it* | In progress, from To do only: one already In progress or Done stays as it is |
 * | *Needs you*, *Ready* | unchanged |
 * | *Done* | Done, unless it already is |
 * | *Dropped* | back to To do from In progress; with `not_doing`, closed with the ending named, or plain Done where its Panels have none or the Item is inside another |
 *
 * **Never a move the person's own change has passed.** A Done set by hand stays
 * Done whatever Claude says next, and a dismissed Item is not touched.
 */

/** The part of a report the Item follows. */
type ReportOf = Pick<ReportClaudeRunCommand, 'commandId' | 'issuedAt' | 'workspaceId' | 'stage' | 'outcome'>;

/**
 * When a report counts as made: its own time, or the Item's last change where a
 * device clock ahead of the Worker's put that later, which would otherwise make
 * the report stale and end the Run without moving the Item.
 */
export function reportedAt(item: Pick<Item, 'updatedAt'>, issuedAt: string): string {
  return issuedAt < item.updatedAt ? item.updatedAt : issuedAt;
}

/** The Item as the report leaves it, or null where it is to stay as it is. */
export function itemFollowingReport(item: Item, report: ReportOf, endingId: string | null): Item | null {
  if (item.deletedAt !== null) return null;
  const envelope = { commandId: report.commandId, issuedAt: reportedAt(item, report.issuedAt), workspaceId: report.workspaceId, itemId: item.id };
  const finish = (): Item | null =>
    item.completedAt !== null ? null : applySetDone(item, { ...envelope, done: true, ...(endingId ? { endingId } : {}) } satisfies SetDoneCommand);
  switch (report.stage) {
    case 'on_it':
      return item.completedAt === null && item.startedAt === null
        ? applySetStarted(item, { ...envelope, started: true } satisfies SetStartedCommand)
        : null;
    case 'done':
      return finish();
    case 'dropped':
      if (report.outcome === 'not_doing') return finish();
      return item.completedAt === null && item.startedAt !== null
        ? applySetStarted(item, { ...envelope, started: false } satisfies SetStartedCommand)
        : null;
    default:
      return null;
  }
}

/** Whether a report ends the Run it was made on. */
export function reportEndsTheRun(stage: ReportOf['stage']): boolean {
  return stage === 'done' || stage === 'dropped';
}

/**
 * The ending a *Dropped, not doing* closes the Item with, found by the name
 * Claude sent among the kinds of Done the Item's Panels offer: null where they
 * offer none (plain Done), refused where they offer some and the name is
 * missing or is none of them, in words that name the kinds so Claude can send
 * again with one.
 */
export function endingForNotDoing(
  offered: readonly StageGroup[],
  named: string | undefined,
): { ok: true; endingId: string | null } | { ok: false; refusal: string } {
  const endings = offered.flatMap((group) => group.stages);
  if (endings.length === 0) return { ok: true, endingId: null };
  const wanted = named?.trim().toLowerCase();
  const found = wanted ? endings.find((ending) => ending.name.trim().toLowerCase() === wanted) : undefined;
  if (found) return { ok: true, endingId: found.id };
  const names = [...new Set(endings.map((ending) => `"${ending.name}"`))].join(', ');
  return {
    ok: false,
    refusal: `This item's Panels close it as one of ${names}. Report again with ending set to the one nearest what the user said.`,
  };
}

import type { Removal, Restoral } from '@cockpit/shared';

/**
 * How `edit_panels` and `edit_dashboards` tell a delete and a restore ("MCP structure tools: a Panel or Dashboard deleted
 * over MCP can't be put back…", issue 2317), from what the account's store answered for the command: what went with it,
 * the id to restore it by, and what a restore put back and left as the person changed it since. Pure, and proved at L1
 * (tests/unit/mcp/removals.test.ts).
 */

const quoted = (name: string) => JSON.stringify(name);

/** "a", "b" and "c", and n more where the store named fewer than it counted. */
function listed(names: readonly string[], count: number): string {
  const said = names.map(quoted);
  const more = count - names.length;
  if (more > 0) said.push(`${more} more`);
  if (said.length <= 1) return said.join('');
  return `${said.slice(0, -1).join(', ')} and ${said[said.length - 1]}`;
}

const items = (n: number) => (n === 1 ? '1 Item' : `${n} Items`);
const stages = (n: number) => (n === 1 ? '1 stage' : `${n} stages`);

/** What a delete took, after the sentence that says what was deleted, and how to restore it. */
export function tellRemoval(removal: Removal | undefined, restore: { kind: 'restore_panel' | 'restore_dashboard'; field: 'panel' | 'dashboard'; id: string }): string {
  const parts: string[] = [];
  if (removal?.panels.length) parts.push(`Its Panels went with it: ${listed(removal.panels, removal.panels.length)}.`);
  if (removal) {
    parts.push(removal.toInboxCount === 0 ? 'No Item went back to the Inbox.' : `${items(removal.toInboxCount)} went back to the Inbox: ${listed(removal.toInbox, removal.toInboxCount)}.`);
    if (removal.stagesClearedCount > 0) {
      const named = removal.stagesCleared.map((one) => `${quoted(one.item)} was in ${quoted(one.stage)}`);
      const more = removal.stagesClearedCount - removal.stagesCleared.length;
      parts.push(`It cleared ${stages(removal.stagesClearedCount)}: ${named.join('; ')}${more > 0 ? `; and ${more} more` : ''}.`);
    }
  }
  parts.push(`Restore it with ${restore.kind}, ${restore.field} ${restore.id}, which puts all of that back as it was, unless it was changed since.`);
  return parts.join(' ');
}

const PLACE_SAID = {
  row: 'back in its row, where it sat',
  own_row: 'in a row of its own where its row was, since that row has gone or is full',
  foot: 'at the foot of the Dashboard',
} as const;

/** What a restore did, as a whole sentence or several. */
export function tellRestoral(kind: 'Panel' | 'Dashboard', id: string, restoral: Restoral | undefined): string {
  if (!restoral) return `Restored the ${kind} ${id}.`;
  const parts: string[] = [];
  if (kind === 'Panel') {
    parts.push(`Restored the Panel ${quoted(restoral.name)} (id ${id}) to the Dashboard ${quoted(restoral.where)}${restoral.place ? `, ${PLACE_SAID[restoral.place]}` : ', among its Panels in the order they were made, as nobody has arranged that Dashboard'}.`);
    if (restoral.noRecord) parts.push('It was deleted before Cockpit kept a record of where a Panel sat and of the stages its delete cleared, so it is at the foot with no stages put back.');
  } else {
    parts.push(`Restored the Dashboard ${quoted(restoral.name)} (id ${id}) to the Workspace ${quoted(restoral.where)}, in its place among its tabs, with its Panels and their Layout.`);
  }
  if (restoral.renamedFrom !== undefined) {
    parts.push(`${quoted(restoral.renamedFrom)} was taken there since, so it is now called ${quoted(restoral.name)}${kind === 'Panel' ? ', as the app renames a moved Panel' : ''}.`);
  }
  if (restoral.stagesBackCount > 0) {
    const named = restoral.stagesBack.map((one) => `${quoted(one.item)} in ${quoted(one.stage)}`);
    const more = restoral.stagesBackCount - restoral.stagesBack.length;
    parts.push(`It put back ${stages(restoral.stagesBackCount)}: ${named.join('; ')}${more > 0 ? `; and ${more} more` : ''}.`);
  }
  if (restoral.stagesLeftCount > 0) {
    parts.push(`${listed(restoral.stagesLeft, restoral.stagesLeftCount)} ${restoral.stagesLeftCount === 1 ? 'was' : 'were'} changed since the delete (given another stage, closed, dismissed, put back to To do, put inside another Item or filed on a Panel of other stages, or its stage taken out of its list), so ${restoral.stagesLeftCount === 1 ? 'its stage was' : 'their stages were'} not put back.`);
  }
  for (const off of restoral.offRestored) {
    parts.push(`${quoted(off.item)} stayed on ${quoted(off.on)}, which follows other stages, and came off ${quoted(off.panel)}.`);
  }
  const moreOff = restoral.offRestoredCount - restoral.offRestored.length;
  if (moreOff > 0) parts.push(`${moreOff} more ${moreOff === 1 ? 'Item' : 'Items'} stayed on a Panel that follows other stages and came off the restored ${kind === 'Panel' ? 'Panel' : 'Panels'}.`);
  return parts.join(' ');
}

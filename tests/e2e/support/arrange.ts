import { randomUUID } from 'node:crypto';

import { expect, type Page } from '@playwright/test';
import type { PanelKind } from '@cockpit/shared';

/**
 * Arrangement for the F3 walks: the state a walk needs, put there through the
 * commands API as the person the page is signed in as, so that the walk spends
 * its time on the behaviour its title names rather than on reaching it.
 *
 * **These send what the browser itself sends**, to the same routes, and
 * `page.request` carries the page's cookies, so the rows belong to the
 * workspace the page is on and to nobody else. Each command is sent once, with
 * an id of its own: whether a repeat is applied twice is the API's concern,
 * held at its own level.
 *
 * **Arrange, then open the page.** A page opened afterwards reads the rows; one
 * already open learns of them only through the live-updates stream, which is
 * that area's own concern - so a walk reloads after arranging.
 *
 * **Not for Capture's own walks**, which capture through the UI because that is
 * what they prove (`scripts/lib/e2e-conventions.mjs`).
 */

/** A panel given to a dashboard, and the items it holds, top to bottom. */
export type ArrangedPanel = { id: string; name: string; itemIds: string[] };

/** A dashboard given to the workspace, with the panels it was given. */
export type ArrangedDashboard = { id: string; name: string; panels: ArrangedPanel[] };

/** A panel to give: its name, or its name and what it holds. */
export type PanelToGive = string | { name: string; kind: PanelKind };

/** The workspace the page is on, read off its address (`/w/<workspace>/...`). */
function workspaceOf(page: Page): string {
  const found = new URL(page.url()).pathname.match(/^\/w\/([^/]+)/);
  if (!found) throw new Error(`arrange from a page that is in a workspace, not at ${page.url()}`);
  return found[1]!;
}

/** One command, sent once with a fresh id, failing the walk by name if the API refuses it. */
export async function arrange(page: Page, command: string, data: Record<string, unknown>): Promise<void> {
  const sent = await page.request.post(`/v1/commands/${command}`, {
    data: { commandId: randomUUID(), issuedAt: new Date().toISOString(), workspaceId: workspaceOf(page), ...data },
  });
  expect(sent.ok(), `${command} from outside failed: ${sent.status()} ${await sent.text()}`).toBe(true);
}

/**
 * The workspaces this walk made, by the page that made each one, for the `page`
 * fixture (tests/e2e/support/app.ts) to delete once the walk ends, passed or
 * failed. Every walk after it on the stack would otherwise draw them too: in
 * the strip, and as a choice under Capture's Where, where enough of them push
 * the note's own line below the screen.
 */
const madeThisWalk = new Map<Page, Set<string>>();

/** Notes that `page` made the workspace `name`, so it is put back when the walk ends. */
export function recordWorkspace(page: Page, name: string): void {
  const names = madeThisWalk.get(page) ?? new Set<string>();
  madeThisWalk.set(page, names.add(name));
}

/**
 * Deletes every workspace this walk recorded, through the commands API as the
 * person each page is signed in as, and forgets them. One already gone (the
 * walk deleted it) or not in the list the page can read (it was made in an
 * account the page has since signed away from) is skipped, as is a page
 * already closed; a delete the API refuses fails the walk.
 */
export async function putBackWorkspaces(): Promise<void> {
  const made = [...madeThisWalk];
  madeThisWalk.clear();
  for (const [page, names] of made) {
    if (page.isClosed()) continue;
    // A stack that has gone away is the live-stack fixture's to report, not this one's.
    const listed = await page.request.get('/v1/workspaces').catch(() => null);
    if (!listed?.ok()) continue;
    const { workspaces } = (await listed.json()) as { workspaces: { id: string; name: string }[] };
    for (const workspace of workspaces.filter((one) => names.has(one.name))) {
      // Sent here rather than through `arrange`, which takes its workspace from the page's address, and a walk can end outside one (Capture's page).
      const issuedAt = new Date().toISOString(); // clock-ok: a command's own stamp, which the server reads as sent
      const sent = await page.request.post('/v1/commands/delete_workspace', { data: { commandId: randomUUID(), issuedAt, workspaceId: workspace.id } });
      expect(sent.ok(), `putting back ${workspace.name} failed: ${sent.status()} ${await sent.text()}`).toBe(true);
    }
  }
}

/** A minimal, valid 1x1 PNG - small enough to embed, real enough to decode. */
const A_PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64');

/** A picture attached to the Item and set as its thumbnail, with this tiny PNG as both the file and its small copy; the attachment's id. */
export async function giveAThumbnail(page: Page, itemId: string): Promise<string> {
  const workspaceId = workspaceOf(page);
  const attachmentId = randomUUID();
  const headers = (extra: Record<string, string>) => ({
    'content-type': 'image/png',
    'x-command-id': randomUUID(),
    'x-issued-at': new Date().toISOString(), // clock-ok: the stamp a command carries, as arrange's own
    'x-workspace-id': workspaceId,
    ...extra,
  });
  const attached = await page.request.post(`/v1/items/${itemId}/attachments`, {
    headers: headers({ 'x-attachment-id': attachmentId, 'x-filename': 'anna.png' }),
    data: A_PNG,
  });
  expect(attached.ok(), `attaching from outside failed: ${attached.status()} ${await attached.text()}`).toBe(true);
  const picked = await page.request.post(`/v1/items/${itemId}/attachments/${attachmentId}/thumbnail`, { headers: headers({}), data: A_PNG });
  expect(picked.ok(), `the thumbnail from outside failed: ${picked.status()} ${await picked.text()}`).toBe(true);
  return attachmentId;
}

/** A workspace given to the account: the id the commands name it by, and its name. */
export type ArrangedWorkspace = { id: string; name: string };

/**
 * A workspace of this name, after the ones the account has, with the dashboard
 * and panel every workspace arrives with. The page stays where it was: reload,
 * then `switchTo` it.
 */
export async function giveAWorkspace(page: Page, name: string): Promise<ArrangedWorkspace> {
  const workspace: ArrangedWorkspace = { id: randomUUID(), name };
  await arrange(page, 'create_workspace', { workspaceId: workspace.id, panelId: randomUUID(), name });
  recordWorkspace(page, name);
  return workspace;
}

/**
 * Items captured into the workspace the page is on - or the one given - one
 * after the other so the Inbox shows them in the order given. Returns their ids.
 */
export async function giveToTheInbox(
  page: Page,
  titles: string[],
  workspace?: ArrangedWorkspace,
): Promise<string[]> {
  const ids: string[] = [];
  for (const message of titles) {
    const itemId = randomUUID();
    await arrange(page, 'capture_item', { itemId, message, ...(workspace && { workspaceId: workspace.id }) });
    ids.push(itemId);
  }
  return ids;
}

/**
 * A dashboard of this name with a panel for each name given, in that order -
 * after the one every dashboard arrives with, as one made from the bar has.
 */
export async function giveADashboard(page: Page, name: string, panelNames: string[] = []): Promise<ArrangedDashboard> {
  const { dashboard } = await addDashboard(page, name);
  for (const panelName of panelNames) await giveAPanel(page, dashboard, panelName);
  return dashboard;
}

/**
 * A dashboard of this name holding only the panels given, **with the one it
 * arrives with taken back off** - for a walk whose expectations are about the
 * panels it puts there itself, where a `Panel 1` at their head would be in the
 * way of every one. That a dashboard arrives with a panel at all is walked in
 * dashboards.test.ts.
 */
export async function giveAnEmptyDashboard(
  page: Page,
  name: string,
  panels: PanelToGive[] = [],
): Promise<ArrangedDashboard> {
  const { dashboard, arrivedWith } = await addDashboard(page, name);
  await arrange(page, 'delete_panel', { panelId: arrivedWith });
  for (const panel of panels) {
    if (typeof panel === 'string') await giveAPanel(page, dashboard, panel);
    else await giveAPanel(page, dashboard, panel.name, panel.kind);
  }
  return dashboard;
}

/** One more panel on a dashboard, of the kind given (items unless said), after the ones it has. */
export async function giveAPanel(
  page: Page,
  dashboard: ArrangedDashboard,
  name: string,
  kind: PanelKind = 'items',
): Promise<ArrangedPanel> {
  const panel: ArrangedPanel = { id: randomUUID(), name, itemIds: [] };
  await arrange(page, 'add_panel', { dashboardId: dashboard.id, panelId: panel.id, name, kind });
  dashboard.panels.push(panel);
  return panel;
}

async function addDashboard(
  page: Page,
  name: string,
): Promise<{ dashboard: ArrangedDashboard; arrivedWith: string }> {
  const dashboard: ArrangedDashboard = { id: randomUUID(), name, panels: [] };
  const arrivedWith = randomUUID();
  await arrange(page, 'add_dashboard', { dashboardId: dashboard.id, panelId: arrivedWith, name });
  return { dashboard, arrivedWith };
}

/**
 * Items captured and filed onto a panel, below any it already holds, in the
 * order given. The panel remembers its order, because each filing names the
 * whole order of the panel it lands on.
 */
export async function giveToAPanel(page: Page, panel: ArrangedPanel, titles: string[]): Promise<void> {
  for (const itemId of await giveToTheInbox(page, titles)) {
    panel.itemIds.push(itemId);
    await arrange(page, 'add_item_to_panel', { itemId, panelId: panel.id, order: [...panel.itemIds] });
  }
}

/**
 * A dashboard's arrangement, as the panels on each line: each row's panels
 * share it equally (twelfths) unless `shares` says otherwise, and a row is as
 * tall as its contents unless `height` gives one. Saved the way the browser
 * saves one, so a page opened afterwards draws exactly these rows.
 */
export async function giveAnArrangement(
  page: Page,
  dashboard: ArrangedDashboard,
  rows: { panels: ArrangedPanel[]; shares?: number[]; height?: number }[],
): Promise<void> {
  await arrange(page, 'save_layout', {
    dashboardId: dashboard.id,
    layoutId: randomUUID(),
    carriesSections: true,
    rows: rows.map(({ panels, shares, height }) => ({
      height: height ?? null,
      cells: panels.map((panel, at) => ({ panelId: panel.id, span: shares?.[at] ?? 12 / panels.length })),
    })),
  });
}

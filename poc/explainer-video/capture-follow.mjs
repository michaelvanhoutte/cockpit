// Drives the running app (pnpm dev) through a followed email's wait, for Clip4, and saves each
// screen as the app drew it into src/snapshot/follow.json:
//   - the sign-off row on Data migration before it follows anything;
//   - Follow an email… open on it, listing the email sent to Hanne;
//   - the row following that email: Gmail · You wrote, Waiting since;
//   - the row once Hanne's reply was read: Gmail · Hanne Claes replied, the wait ended.
// The guest connects no mailbox, so this runs as the seeded Michael against the stub that stands
// in for Gmail locally (scripts/lib/stub-issuer.mjs): the email is sent and Hanne's reply added in
// that stub mailbox, and Cockpit reads both through its real Gmail connection. A Workspace laid
// out as the demo's Halcyon Health is made for it and deleted at the end.
// Run with this worktree's pnpm dev running: node poc/explainer-video/capture-follow.mjs
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isLinkedWorktree, portsFor } from '../../scripts/lib/ports.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const require = createRequire(join(here, '..', '..', 'package.json'));
const { chromium } = require('@playwright/test');

const root = join(here, '..', '..');
const ports = portsFor(root, { linked: isLinkedWorktree(root), env: process.env });
const origin = `http://localhost:${ports.devWeb}`;
const issuer = `http://127.0.0.1:${ports.devIssuer}`;
const MAILBOX = 'michael@example.com';
const HANNE = 'Hanne Claes <hanne.claes@halcyon.example>';
const SUBJECT = 'Sign-off on the patient ID mapping';
const ASKED = 'Hi Hanne, could you sign off the mapping of the legacy patient identifiers before the dry run? It is in the shared folder. Thanks';
const ANSWER = 'Signed off. Two small notes in the attached file; neither blocks the migration. Hanne';
const WAITING = 'Sign-off from the data protection officer on the mapping';
// Halcyon Health's theme and Platform migration's Panels, as the guest demo seeds them.
const THEME = { color: '#c06a45', bar: '#9a5537', ground: '#e2e2df', header: '#2d2e35' };
const PANELS = [
  ['Infrastructure & cloud', ['Write the Terraform module for the new network', 'Set up the private link to the on-premise network']],
  ['Data migration', ['Map the legacy patient identifiers onto the new schema', WAITING, "Dry-run the bulk export against last month's snapshot", 'Row counts differ by 412 between the two systems']],
  ['API & service cutover', ['Feature flag for routing traffic to the new service', 'Contract tests against the new booking API', 'Rollback plan for the first cutover window']],
  ['Rollout & communications', ['Cutover runbook, hour by hour', 'Tell the clinics two weeks before the switch']],
];

const out = join(here, 'src', 'snapshot');
const shots = join(here, 'out', 'capture');
mkdirSync(shots, { recursive: true });

const browser = await chromium.launch();
const desk = await browser.newContext({ viewport: { width: 1600, height: 1000 }, colorScheme: 'light' });
const d = await desk.newPage();
await d.goto(`${origin}/signin`);
await d.getByRole('link', { name: 'Continue with Google' }).click();
await d.getByRole('link', { name: MAILBOX, exact: true }).click();
await d.waitForURL(/\/(w|capture)/);

const ws = randomUUID();
async function command(name, data) {
  const sent = await d.request.post(`${origin}/v1/commands/${name}`, {
    data: { commandId: randomUUID(), issuedAt: new Date().toISOString(), workspaceId: ws, ...data },
  });
  if (!sent.ok()) throw new Error(`${name} failed: ${sent.status()} ${await sent.text()}`);
}
async function stub(what, query) {
  const answer = await fetch(`${issuer}/gmail-stub/${what}?${new URLSearchParams({ email: MAILBOX, ...query })}`, { method: 'POST' });
  if (!answer.ok) throw new Error(`gmail-stub/${what} answered ${answer.status} ${await answer.text()}`);
  return answer.json();
}
const askedOfGmail = async () => (await fetch(`${issuer}/gmail-stub/asked?email=${encodeURIComponent(MAILBOX)}`)).json();

let made = false;
try {
  // ------------------------------------------------------------ the Workspace, laid out as the demo's
  const firstPanel = randomUUID();
  await command('create_workspace', { panelId: firstPanel, name: 'Halcyon Health' });
  made = true;
  await command('set_workspace_theme', THEME);
  const snapshot = async () => (await d.request.get(`${origin}/v1/workspaces/${ws}/snapshot`)).json();
  const arrivedDashboard = (await snapshot()).dashboards[0].id;
  const dashboard = randomUUID();
  const arrivedPanel = randomUUID();
  await command('add_dashboard', { dashboardId: dashboard, panelId: arrivedPanel, name: 'Platform migration' });
  await command('delete_panel', { panelId: arrivedPanel });
  await command('delete_dashboard', { dashboardId: arrivedDashboard });
  const ids = {};
  const panelIds = [];
  for (const [name, titles] of PANELS) {
    const panelId = randomUUID();
    panelIds.push(panelId);
    await command('add_panel', { dashboardId: dashboard, panelId, name, kind: 'items' });
    const order = [];
    for (const title of titles) {
      const itemId = randomUUID();
      ids[title] = itemId;
      order.push(itemId);
      await command('capture_item', { itemId, message: title });
      await command('add_item_to_panel', { itemId, panelId, order: [...order] });
    }
  }
  await command('save_layout', {
    dashboardId: dashboard,
    layoutId: randomUUID(),
    carriesSections: true,
    rows: [
      { height: null, cells: panelIds.slice(0, 2).map((panelId) => ({ panelId, span: 6 })) },
      { height: null, cells: panelIds.slice(2).map((panelId) => ({ panelId, span: 6 })) },
    ],
  });

  // ------------------------------------------------------------ Gmail, connected by star to the stub mailbox
  const before = (await askedOfGmail()).length;
  await d.goto(`${origin}/v1/workspaces/${ws}/connections/gmail/connect?choice=star`);
  await d.getByRole('link', { name: MAILBOX, exact: true }).click();
  for (let i = 0; i < 60 && !(await askedOfGmail()).slice(before).includes('profile'); i++) await d.waitForTimeout(500);
  const { thread } = await stub('send', { subject: SUBJECT, to: HANNE, text: ASKED });

  const PROJECT = `${origin}/w/${ws}/d/${dashboard}`;
  await d.goto(PROJECT);
  const rowOf = (title) => d.locator(`main section li[data-item-id="${ids[title]}"]`);
  await rowOf(WAITING).waitFor();
  // Wait for Claude's tidying to settle on every row, so no title changes between screens.
  for (let i = 0; i < 90; i++) {
    const items = (await snapshot()).items.filter((one) => Object.values(ids).includes(one.id));
    if (items.every((one) => one.textsProposedAt || one.textsSettledAt)) break;
    await d.waitForTimeout(1000);
  }
  await d.reload();
  await rowOf(WAITING).waitFor();

  const screens = {};
  async function saveScreen(name) {
    // Nothing under the pointer, and no Undo note at the foot of the screen.
    await d.mouse.move(2, 998);
    await d.getByText('Undo', { exact: true }).waitFor({ state: 'detached', timeout: 15_000 }).catch(() => undefined);
    await d.waitForTimeout(1200);
    screens[name] = await d.evaluate(() => {
      const r = document.querySelector('div.flex.h-dvh');
      const box = (el) => {
        const b = el.getBoundingClientRect();
        return { x: Math.round(b.x), y: Math.round(b.y), w: Math.round(b.width), h: Math.round(b.height) };
      };
      const rows = Object.fromEntries([...document.querySelectorAll('li[data-item-id]')].map((li) => [li.dataset.itemId, box(li)]));
      return { header: r.querySelector('header').outerHTML, tabs: r.children[2].outerHTML, main: r.querySelector('main').outerHTML, rows };
    });
    await d.screenshot({ path: join(shots, `follow-${name}.png`) });
  }
  await saveScreen('before');

  // ------------------------------------------------------------ Follow an email… on the sign-off row
  await rowOf(WAITING).hover();
  await rowOf(WAITING).getByRole('button', { name: 'Item actions' }).click();
  // The submenu opens on the keyboard, so the pointer's path across it cannot close it again.
  await d.getByRole('menuitem', { name: /^Email/ }).focus();
  await d.keyboard.press('ArrowRight');
  await d.getByRole('menuitem', { name: 'Follow an email…' }).focus();
  await d.keyboard.press('Enter');
  const region = d.getByRole('region', { name: 'Follow an email' });
  const entry = region.locator('[data-email]').filter({ hasText: SUBJECT }).first();
  await entry.waitFor();
  await d.mouse.move(2, 998);
  await d.waitForTimeout(1000);
  const picker = await region.evaluate((reg, subject) => {
    const box = reg.closest('[role="dialog"]') ?? reg;
    const r = box.getBoundingClientRect();
    const pick = [...box.querySelectorAll('[data-email]')].find((el) => el.textContent.includes(subject)).getBoundingClientRect();
    return { html: box.outerHTML, x: r.x, y: r.y, w: r.width, h: r.height, pick: { x: pick.x - r.x, y: pick.y - r.y, w: pick.width, h: pick.height } };
  }, SUBJECT);
  await d.screenshot({ path: join(shots, 'follow-picker.png') });
  await entry.click();
  await rowOf(WAITING).getByText(/^Waiting since/).waitFor();
  await saveScreen('waiting');

  // ------------------------------------------------------------ Hanne answers, and the next check reads it
  await stub('reply', { thread, from: HANNE, text: ANSWER });
  const sources = await (await d.request.get(`${origin}/v1/workspaces/${ws}/connections`)).json();
  const gmail = sources.sourceAccounts.find((one) => one.connectorId === 'gmail');
  for (let i = 0; i < 60; i++) {
    const checkedBefore = (await askedOfGmail()).length;
    const pressed = await (await d.request.post(`${origin}/v1/workspaces/${ws}/connections/${gmail.id}/check-now`)).json();
    if (pressed.status !== 'running') {
      for (let j = 0; j < 40 && !(await askedOfGmail()).slice(checkedBefore).some((call) => call.startsWith('history')); j++) await d.waitForTimeout(500);
      break;
    }
    await d.waitForTimeout(1000);
  }
  await rowOf(WAITING).getByText(/replied/).waitFor({ timeout: 60_000 });
  await rowOf(WAITING).getByText(/^Waiting since/).waitFor({ state: 'detached' });
  await saveScreen('replied');

  writeFileSync(
    join(out, 'follow.json'),
    JSON.stringify({ subject: SUBJECT, asked: ASKED, answer: ANSWER, wait: { id: ids[WAITING], title: WAITING }, picker, screens }, null, 1),
  );
  console.log('wrote', join(out, 'follow.json'));
} finally {
  if (made) await command('delete_workspace', {}).catch((error) => console.error('could not delete the Workspace', error));
  await browser.close();
}

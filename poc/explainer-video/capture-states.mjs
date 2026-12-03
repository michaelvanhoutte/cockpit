// Drives the running app (pnpm dev, guest, with a model key so notes are read) through the
// states the clips show and saves each as the app drew it, into src/snapshot/states.json:
//   - the Car view on a phone: ready, listening, captured;
//   - the Inbox once Claude has read a spoken note; a second note on the same thing flagged
//     Duplicate?, its form's keep-which question, the first kept, and it filed;
//   - the project's board before and after a card moves from Building to In review;
//   - the Inbox sorted into groups by where Claude would file each note, and one group filed with File all.
// Only the microphone, the screen lock and the transcriber are stood in for, since a headless
// browser has no voice: the transcriber answers with the words the clip says. Each part starts
// from the demo as seeded and the run ends by putting it back (`pnpm guest:reset --env local`,
// this worktree's own local database only), so no part's changes reach another's screens.
// Run with this worktree's pnpm dev running: node poc/explainer-video/capture-states.mjs
import { execSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isLinkedWorktree, portsFor } from '../../scripts/lib/ports.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const require = createRequire(join(here, '..', '..', 'package.json'));
const { chromium } = require('@playwright/test');

// This worktree's own dev server, so the capture reads the same database `reset()` resets.
const root = join(here, '..', '..');
const { devWeb } = portsFor(root, { linked: isLinkedWorktree(root), env: process.env });
const origin = `http://localhost:${devWeb}`;
const WS = 'guest-ws-halcyon-health';
/** The project's dashboard, where every desk screen is saved. */
const PROJECT = `/w/${WS}/d/guest-db-halcyon-health-platform-migration`;
const SAID = [
  'so since the cutover the Ghent clinic, logins are slow again, uh, I should ask Els for the, the logs, before Friday',
  // Said again in nearly the same words: the local stand-in finds a duplicate by shared words,
  // where a deployment's model finds it by meaning.
  'ask Els for the logs on the Ghent clinic slow logins since the cutover',
];
const out = join(here, 'src', 'snapshot');
const shots = join(here, 'out', 'capture');
mkdirSync(shots, { recursive: true });

/** Puts the local guest account back to the demo as seeded. Local only: it reads the local operator token. */
const token = readFileSync(join(root, 'apps', 'api', '.dev.vars'), 'utf8').match(/^BACKUP_TOKEN=["']?([^"'\r\n]+)/m)?.[1];
if (!token) throw new Error('No BACKUP_TOKEN in apps/api/.dev.vars, so the local demo cannot be reset');
function reset() {
  execSync('pnpm guest:reset --env local', { cwd: root, env: { ...process.env, COCKPIT_BACKUP_TOKEN: token }, stdio: 'ignore' });
}
reset();

const browser = await chromium.launch({ args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'] });

// ---------------------------------------------------------------- helpers, run in a signed-in page

async function signIn(page) {
  await page.goto(`${origin}/v1/sign-in/guest`);
  await page.waitForURL(/\/(w|capture)/);
}
const items = (page) => page.evaluate(async (ws) => (await (await fetch(`/v1/workspaces/${ws}/snapshot`)).json()).items, WS);
/** Waits for the note with these words to have been read by Claude, and returns it. */
async function readNote(page, words, { timeout = 300_000, until = (i) => i.textsProposedAt || i.textsSettledAt } = {}) {
  const end = Date.now() + timeout;
  let note;
  while (Date.now() < end) {
    note = (await items(page)).find((i) => i.capturedMessage === words);
    if (note && until(note)) return note;
    await page.waitForTimeout(1500);
  }
  const seen = note && { textsProposedAt: note.textsProposedAt, textsSettledAt: note.textsSettledAt, filingSuggestions: note.filingSuggestions?.length };
  throw new Error(`The note "${words}" was not read within ${timeout / 1000}s (${JSON.stringify(seen)}): is the model key in apps/api/.dev.vars?`);
}

// ---------------------------------------------------------------- the phone: speak each note

const phone = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, colorScheme: 'light', permissions: ['microphone'], isMobile: true, hasTouch: true });
// A phone keeps its screen on while the Car view is open; a headless browser cannot, and says so.
await phone.addInitScript(() => {
  Object.defineProperty(navigator, 'wakeLock', {
    value: { request: async () => ({ released: false, release: async () => undefined, addEventListener() {}, removeEventListener() {} }) },
  });
});
const p = await phone.newPage();
await signIn(p);
// Captured into Halcyon Health, the Workspace last opened.
await p.goto(`${origin}/w/${WS}`);
await p.waitForTimeout(1500);

// The desk, open throughout, saving the whole screen (its tab strip and main) at each step.
const desk = await browser.newContext({ viewport: { width: 1600, height: 1000 }, colorScheme: 'light' });
const d = await desk.newPage();
await signIn(d);
await d.goto(`${origin}${PROJECT}`);
await d.waitForSelector('aside.well-inbox [data-item-id]');
const screens = {};
/** The whole screen as it stands, with where each row and Panel list sits on it. */
async function saveScreen(name) {
  // Nothing under the pointer, and no note at the foot of the screen (an Undo after a dismissal).
  await d.mouse.move(2, 998);
  await d.getByText('Undo', { exact: true }).waitFor({ state: 'detached', timeout: 15_000 }).catch(() => undefined);
  await d.waitForTimeout(1200);
  // Until the rows stop moving: the Inbox regroups, animated, as a note's suggestions arrive.
  const where = () => d.evaluate(() => JSON.stringify([...document.querySelectorAll('li[data-item-id]')].map((li) => [li.dataset.itemId, Math.round(li.getBoundingClientRect().y)])));
  for (let last = await where(), i = 0; i < 20; i++) {
    await d.waitForTimeout(700);
    const now = await where();
    if (now === last) break;
    last = now;
  }
  screens[name] = await d.evaluate(() => {
    const root = document.querySelector('div.flex.h-dvh');
    const box = (el) => {
      const r = el.getBoundingClientRect();
      return { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) };
    };
    const rows = Object.fromEntries([...document.querySelectorAll('li[data-item-id]')].map((li) => [li.dataset.itemId, box(li)]));
    const lists = Object.fromEntries([...document.querySelectorAll('main section[aria-label]')].map((s) => [s.getAttribute('aria-label'), box(s.querySelector('ul') ?? s)]));
    lists.Inbox = box(document.querySelector('aside.well-inbox'));
    // Whiteboard cards, by the Item title each shows.
    const cards = Object.fromEntries([...document.querySelectorAll('[data-card]')].map((c) => [c.dataset.card, box(c)]));
    return { tabs: root.children[2].outerHTML, main: root.querySelector('main').outerHTML, url: location.pathname, rows, lists, cards };
  });
  await d.screenshot({ path: join(shots, `${name}.png`) });
}
const rowOf = (id) => d.locator(`aside.well-inbox li[data-item-id="${id}"]`);

const car = {};
const html = (page) => page.evaluate(() => document.querySelector('#root').innerHTML);
for (const [n, words] of SAID.entries()) {
  await p.unroute('**/v1/transcriptions');
  await p.route('**/v1/transcriptions', (route) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ text: words }) }));
  await p.goto(`${origin}/capture/car`);
  await p.getByRole('button', { name: 'Speak a note' }).waitFor();
  await p.waitForTimeout(800);
  if (n === 0) car.idle = await html(p);
  await p.getByRole('button', { name: 'Speak a note' }).click();
  await p.waitForTimeout(2300);
  if (n === 0) car.listening = await html(p);
  await p.screenshot({ path: join(shots, `car-${n}-listening.png`) });
  await p.getByRole('button', { name: 'Capture' }).click();
  await p.getByRole('button', { name: 'Captured' }).waitFor();
  if (n === 0) car.captured = await html(p);
  await p.screenshot({ path: join(shots, `car-${n}-captured.png`) });
  // 1 and 2: each note as it lands in the Inbox, read; the second flagged against the first.
  const note = await readNote(p, words, { until: (i) => (i.textsProposedAt || i.textsSettledAt) && i.filingSuggestions?.length });
  await rowOf(note.id).waitFor();
  // The row shows the words as said until the reading reaches the screen.
  await d.waitForFunction(
    ([id, said]) => {
      const li = document.querySelector(`aside.well-inbox li[data-item-id="${id}"]`);
      return li && !li.textContent.includes(said.slice(0, 18));
    },
    [note.id, words],
    { timeout: 60_000 },
  );
  if (n === 1) {
    await rowOf(note.id).getByText('Duplicate?').waitFor({ timeout: 90_000 }).catch(() => {
      throw new Error('The second note was not flagged Duplicate? within 90s; the clip needs it flagged.');
    });
  }
  await saveScreen(n === 0 ? 'landed' : 'flagged');
}
const first = await readNote(p, SAID[0]);
const second = await readNote(p, SAID[1]);
console.log('read as:', first.title, '|', second.title);

// 3: the second note's form, opened from its row, asks which to keep; the first is kept.
await rowOf(second.id).getByRole('button', { name: 'Item actions' }).click();
await d.getByRole('menuitem', { name: 'Open' }).click();
const dialog = d.getByRole('dialog');
await dialog.getByText('Possible duplicate · keep which one?').waitFor();
await d.waitForTimeout(1000);
const form = await dialog.evaluate((box) => {
  const r = box.getBoundingClientRect();
  const q = [...box.querySelectorAll('p')].find((el) => el.textContent.includes('keep which one?')).parentElement.getBoundingClientRect();
  const keep = box.querySelector('[role="group"][aria-label="The other note"] button').getBoundingClientRect();
  return { html: box.outerHTML, x: r.x, y: r.y, w: r.width, h: r.height, question: { x: q.x - r.x, y: q.y - r.y, w: q.width, h: q.height }, keep: { x: keep.x - r.x + keep.width / 2, y: keep.y - r.y + keep.height / 2 } };
});
await d.screenshot({ path: join(shots, 'form.png') });
await dialog.getByRole('group', { name: 'The other note' }).getByRole('button', { name: 'Keep this one' }).click();
await rowOf(second.id).waitFor({ state: 'detached' });
if (await dialog.count()) await d.keyboard.press('Escape');
await saveScreen('kept');

// 4: File… on the kept note, Claude's ranked suggestions first; the top one taken with Enter,
// then the dashboard it went to.
const kept = rowOf(first.id);
const menuButton = kept.getByRole('button', { name: 'Item actions' });
await kept.hover();
const fileButton = await menuButton.boundingBox();
await menuButton.click();
await d.getByRole('menuitem', { name: 'File…' }).click();
const filing = d.getByRole('dialog');
await filing.getByText('Suggested', { exact: true }).waitFor();
await d.mouse.move(2, 998);
await d.waitForTimeout(1000);
const fileWindow = await filing.evaluate((box) => {
  const r = box.getBoundingClientRect();
  const label = [...box.querySelectorAll('*')].find((el) => el.childElementCount === 0 && el.textContent.trim() === 'Suggested');
  // The top suggestion: the first thing after the Suggested label that names where it goes.
  const top = [...box.querySelectorAll('*')].find(
    (el) => label.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING && el.childElementCount > 0 && /^(On |Sub-task|Child of|Extra info|Merge into)/.test(el.textContent.trim()) && el.getBoundingClientRect().width > r.width * 0.6,
  );
  const t = (top ?? label).getBoundingClientRect();
  return { html: box.outerHTML, x: r.x, y: r.y, w: r.width, h: r.height, top: { x: t.x - r.x, y: t.y - r.y, w: t.width, h: t.height }, topText: top?.textContent.trim() ?? null };
});
await d.screenshot({ path: join(shots, 'file-window.png') });
const proposalText = fileWindow.topText;
await d.keyboard.press('Enter');
await kept.waitFor({ state: 'detached' });
await saveScreen('filedInbox');
const dashboards = await d.locator('a[href*="/d/"]').evaluateAll((as) => [...new Set(as.map((a) => a.getAttribute('href')))]);
let filedOn = null;
for (const href of dashboards) {
  await d.goto(origin + href);
  await d.waitForSelector('aside.well-inbox [data-item-id]');
  if (await d.locator(`main section li[data-item-id="${first.id}"]`).count()) {
    filedOn = href;
    break;
  }
}
if (!filedOn) throw new Error('The filed note was not found on any dashboard');
const panel = await d.locator(`main section:has(li[data-item-id="${first.id}"])`).first().getAttribute('aria-label');
await saveScreen('filed');
console.log('proposal', proposalText, '→ filed on', filedOn, panel);

// ---------------------------------------------------------------- the board: a card moves on

const BOARD = "This week's priorities";
const MOVED = 'Map the legacy patient identifiers onto the new schema';
reset();
await d.goto(`${origin}${PROJECT}`);
await d.waitForSelector('aside.well-inbox [data-item-id]');
await saveScreen('board');
const boardSection = d.locator(`section[aria-label="${BOARD}"]`);
const card = boardSection.locator('li[data-item-id]').filter({ hasText: MOVED.slice(0, 12) }).first();
const movedId = await card.getAttribute('data-item-id');
const from = await card.boundingBox();
// Dropped under the column's last card, or into the column itself where it holds none.
const inReview = boardSection.locator('section[aria-label="In review"]');
const lastCard = (await inReview.locator('li[data-item-id]').count()) ? await inReview.locator('li[data-item-id]').last().boundingBox() : null;
const column = await inReview.boundingBox();
if (!from || !column) throw new Error(`${BOARD} has no "${MOVED}" card in Building, or no In review column`);
const grip = { x: from.x + 60, y: from.y + 20 };
const drop = lastCard ? { x: lastCard.x + 60, y: lastCard.y + lastCard.height + 30 } : { x: column.x + 60, y: column.y + 80 };
await d.mouse.move(grip.x, grip.y);
await d.mouse.down();
for (let i = 1; i <= 20; i++) await d.mouse.move(grip.x + ((drop.x - grip.x) * i) / 20, grip.y + ((drop.y - grip.y) * i) / 20, { steps: 2 });
await d.mouse.up();
await boardSection.locator(`section[aria-label="In review"] li[data-item-id="${movedId}"]`).waitFor();
await saveScreen('boardMoved');

// ---------------------------------------------------------------- the Inbox: sorted by where each note goes, a group filed

// Two more notes Claude puts on Data migration, so the Inbox holds two groups: these two, and the
// seeded Sara and Els messages Claude puts on Rollout & communications.
const SORTED = ['ask Tom why the bulk export skips the archived patients', 'check the row count script against the archive table before the dry run'];
const GROUP = 'Data migration';
reset();
await d.goto(`${origin}${PROJECT}`);
// The Inbox dragged wider, as anyone can, so each group's header shows the whole place it names.
await d.evaluate(() => localStorage.setItem('cockpit.inbox-width', '440'));
await d.reload();
await d.waitForSelector('aside.well-inbox [data-item-id]');
for (const message of SORTED) {
  await d.evaluate(
    async ([ws, message]) =>
      fetch('/v1/commands/capture_item', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ commandId: crypto.randomUUID(), issuedAt: new Date().toISOString(), workspaceId: ws, itemId: crypto.randomUUID(), message }),
      }),
    [WS, message],
  );
}
const sortedNotes = [];
for (const words of SORTED) sortedNotes.push(await readNote(d, words, { until: (i) => (i.textsProposedAt || i.textsSettledAt) && i.filingSuggestions?.length }));
const panelNames = Object.fromEntries((await d.evaluate(async (ws) => (await (await fetch(`/v1/workspaces/${ws}/snapshot`)).json()).panels, WS)).map((p) => [p.id, p.name]));
for (const note of sortedNotes) {
  const top = note.filingSuggestions[0];
  if (top.kind !== 'panel' || panelNames[top.panelId] !== GROUP) throw new Error(`"${note.title}" was suggested for ${panelNames[top.panelId] ?? top.kind}, not ${GROUP}: run it again`);
}
await d.reload();
const groupButton = d.locator(`aside.well-inbox button[title="File all 2 as On ${GROUP}"]`);
await groupButton.waitFor();
await saveScreen('sorted');
// Where each group's header and File all sit, by the place it names.
const groups = await d.evaluate(() => {
  const box = (el) => {
    const r = el.getBoundingClientRect();
    return { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) };
  };
  return Object.fromEntries(
    [...document.querySelectorAll('aside.well-inbox button[title^="File all"]')].map((b) => [b.title.replace(/^File all \d+ as On /, ''), { header: box(b.closest('[role="heading"], h2, h3, h4, div')), fileAll: box(b) }]),
  );
});
await groupButton.click();
for (const note of sortedNotes) await rowOf(note.id).waitFor({ state: 'detached' });
// The app scrolls the Dashboard toward where they went; the saved screen is drawn unscrolled, so put it back.
await d.evaluate(() => document.querySelectorAll('main, main *').forEach((el) => el.scrollTop > 0 && (el.scrollTop = 0)));
await saveScreen('groupFiled');
const inboxFiling = { group: GROUP, notes: sortedNotes.map((n) => ({ id: n.id, title: n.title })), groups };
writeFileSync(
  join(out, 'states.json'),
  JSON.stringify(
    {
      said: SAID,
      car,
      screens,
      form,
      panel,
      fileButton,
      fileWindow,
      first: { id: first.id, title: first.title },
      second: { id: second.id, title: second.title },
      board: { name: BOARD, moved: { id: movedId, title: MOVED } },
      filing: inboxFiling,
    },
    null,
    1,
  ),
);
reset();
await browser.close();
console.log('wrote', join(out, 'states.json'));

const { chromium } = require('playwright');
const W = 'http://localhost:5498';
const dir = __dirname;
(async () => {
  const b = await chromium.launch();
  const ctx = await b.newContext({ viewport: { width: 1440, height: 860 }, deviceScaleFactor: 2 });
  const p = await ctx.newPage();
  const shot = async (n) => { await p.waitForTimeout(900); await p.screenshot({ path: `${dir}/${n}.png` }); console.log('shot', n); };
  await p.goto(W + '/signin');
  await p.getByRole('link', { name: 'Continue with Google' }).click();
  await p.getByPlaceholder('somebody@example.com').fill(`anna${Date.now()}@example.com`);
  await p.getByPlaceholder('Their name at Google').fill('Anna');
  await p.getByRole('button', { name: 'Continue' }).click();
  await p.getByRole('dialog', { name: 'Welcome to Cockpit' }).waitFor();
  await shot('1-welcome');
  await p.getByRole('button', { name: 'Show me' }).click();
  await shot('2-capture');
  await p.locator('[data-shortcut-tip="capture"]').click();
  await p.locator('textarea[aria-label="What is on your mind?"]').fill('Call the plumber about the dripping tap');
  await shot('2b-typing');
  await p.getByRole('button', { name: 'Capture', exact: true }).click();
  await p.getByText('It landed in your Inbox').waitFor();
  await shot('3a-landed-window-open');
  await p.keyboard.press('Escape');
  await shot('3-landed');
  await p.getByRole('button', { name: '+ Panel' }).click();
  await p.getByPlaceholder('One-on-ones, Waiting on…').fill('House');
  await p.keyboard.press('Enter');
  await p.getByText('2 · File it').waitFor();
  await shot('4-file');
  const row = p.locator('.well-inbox li[data-item-row]').filter({ hasText: 'plumber' }).first();
  const target = p.locator('[data-panel-cell]').filter({ hasText: 'House' }).first();
  const a = await row.boundingBox(); const t = await target.boundingBox();
  await p.mouse.move(a.x + 60, a.y + a.height / 2); await p.mouse.down();
  for (let i = 1; i <= 15; i++) { await p.mouse.move(a.x + 60 + (t.x + 80 - a.x - 60) * i / 15, a.y + a.height / 2 + (t.y + 80 - a.y - a.height / 2) * i / 15); await p.waitForTimeout(30); }
  await p.mouse.up();
  await p.waitForTimeout(800);
  const menu = p.getByRole('menuitem').first();
  if (await menu.isVisible().catch(() => false)) { await shot('4b-dropmenu'); await menu.click(); }
  await p.getByText('3 · Finish it').waitFor({ timeout: 8000 });
  await shot('5-finish');
  await b.close();
})().catch((e) => { console.error(e.message); process.exit(1); });


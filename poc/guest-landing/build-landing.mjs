// POC B: storyline whiteboard + board with stages on Halcyon › Platform migration. Throwaway.
import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';

const state = JSON.parse(readFileSync(new URL('./state.json', import.meta.url)));
const cookie = state.cookies.map((c) => `${c.name}=${c.value}`).join('; ');
const ws = 'guest-ws-halcyon-health';
const db = 'guest-db-halcyon-health-platform-migration';
const I = (n) => `0b000000-0000-7000-8000-0000000000${String(n).padStart(2, '0')}`;
const P = (n) => `0a000000-0000-7000-8000-0000000000${String(n).padStart(2, '0')}`;

async function cmd(name, body) {
  const res = await fetch(`http://localhost:5173/v1/commands/${name}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie },
    body: JSON.stringify({ commandId: randomUUID(), issuedAt: new Date().toISOString(), workspaceId: ws, ...body }),
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`${name} ${res.status} ${text}`);
  console.log(name, text.slice(0, 80));
}

const wb = randomUUID();
await cmd('add_panel', { dashboardId: db, panelId: wb, name: 'Cutover storyline', kind: 'whiteboard' });

// Layout: storyline across the top, priorities as a board, then the workstream lists.
await cmd('save_layout', {
  dashboardId: db,
  layoutId: '0d000000-0000-7000-8000-000000000004',
  carriesSections: true,
  rows: [
    { height: null, cells: [{ panelId: wb, span: 12 }] },
    { height: null, cells: [{ panelId: P(11), span: 12 }] },
    { height: null, cells: [{ panelId: P(12), span: 3 }, { panelId: P(13), span: 3 }, { panelId: P(14), span: 3 }, { panelId: P(16), span: 3 }] },
    { height: null, cells: [{ panelId: P(15), span: 12 }] },
  ],
});

// Boxes, left to right.
const boxes = [
  ['Prepare', 'sky', [33, 35]],
  ['Move the data', 'teal', [37, 38, 41]],
  ['Switch traffic', 'amber', [43, 46]],
  ['Go live', 'green', [52, 53]],
];
let x = 0;
for (const [label, colour, items] of boxes) {
  const boxId = randomUUID();
  await cmd('draw_box', { boxId, panelId: wb, parentBoxId: null, label, colour, x, y: 0, w: 300, h: 60 + items.length * 90 });
  let y = 44;
  for (const n of items) {
    await cmd('place_card', { cardId: randomUUID(), panelId: wb, itemId: I(n), boxId, x: 20, y });
    y += 90;
  }
  x += 360;
}
const leads = `${ws}:leads-to`;
for (const [a, b] of [[33, 35], [35, 38], [37, 38], [38, 41], [41, 43], [43, 46], [46, 52], [52, 53]]) {
  await cmd('link_items', { linkId: randomUUID(), fromItemId: I(a), toItemId: I(b), kindId: leads });
}

// The runbook holds its parts.
await cmd('put_inside', {
  parentId: I(52),
  childIds: [I(54), I(56)],
  order: [I(54), I(56)],
  leaves: [{ itemId: I(54), panelId: P(16) }, { itemId: I(56), panelId: P(16) }],
});

// Priorities as a board with stages.
const list = randomUUID();
const build = randomUUID();
const review = randomUUID();
await cmd('set_panel_stages', { panelId: P(11), stages: { use: 'own', listId: list, stages: [{ id: build, name: 'Building' }, { id: review, name: 'In review' }] } });
await cmd('set_panel_settings', { panelId: P(11), view: 'board' });

// Waiting on the DPO, one thing finished.
await cmd('wait_for_reply', { itemId: I(40), days: 3, timeZone: 'Europe/Brussels' });
await cmd('set_done', { itemId: I(47), done: true });

// Clip 6, "An Inbox sorted by where each note goes", 20 seconds. Both Cockpit screens are the app's
// own (capture-states.mjs): the Inbox grouped by Claude's top suggestion for each note, and the
// screen after File all on the Data migration group.
//  0.0  Close on the Inbox: the Data migration group and its two notes.   "Claude reads every note and picks its place."
//  5.0  The Rollout & communications group: notes for one place together. "Notes for the same place sit together."
//  8.6  File all on Data migration: both rows leave, and land on its Panel. "One click files the group."
// 14.2  The whole screen.                                                 "Your Inbox, already sorted."
import { AbsoluteFill, useCurrentFrame } from 'remotion';
import { Pointer } from '../clip3/apps';
import { Backdrop } from '../clip3/Backdrop';
import { Headline } from '../clip3/Headline';
import { FPS, inOut, k, keys, mix, out } from '../clip3/motion';
import { CockpitView } from '../kit/parts';
import { restyle, ringOver, stateHtml, states } from '../kit/screen';

export const CLIP6_SECONDS = 20;

const filing = states.filing;
const [noteA, noteB] = filing.notes.map((n) => n.id);
const ours = filing.groups[filing.group as keyof typeof filing.groups];
const theirs = filing.groups['Rollout & communications'];
const panel = states.screens.groupFiled.lists[filing.group as keyof typeof states.screens.groupFiled.lists] as { x: number; y: number; w: number; h: number };

type Shot = { x: number; y: number; s: number };
const on = (sx: number, sy: number, s: number, cx: number, cy: number): Shot => ({ x: cx - sx * s, y: cy - sy * s, s });
// The Inbox, its groups to the right of the headline.
const INBOX = on(0, 280, 2, 960, 560);
// Cockpit through a window on the right while it is close on the Panel, so the headline sits on the backdrop.
const FULL = { x: 0, y: 0, w: 1920, h: 1080 };
// Sized to the Panel, which runs to the foot of the screen.
// The Panel's heading sits about 50px above its list.
const TOP = panel.y - 52;
const PANEL_FRAME = { x: 860, y: 260, w: 930, h: Math.round((1000 - TOP) * 1.5) + 12 };
// The Data migration Panel, its top rows where the two notes land.
const PANEL = on(panel.x - 8, TOP, 1.5, PANEL_FRAME.x + 6, PANEL_FRAME.y + 6);
const WIDE = { x: 220, y: 228, s: 0.92 };
const shots: [number, Shot][] = [
  [0, INBOX],
  [9.9, INBOX],
  [11.0, PANEL],
  [13.8, PANEL],
  [14.8, WIDE],
];
const cam = (t: number): Shot => ({
  x: keys(t, shots.map(([tt, c]) => [tt, c.x] as [number, number])),
  y: keys(t, shots.map(([tt, c]) => [tt, c.y] as [number, number])),
  s: keys(t, shots.map(([tt, c]) => [tt, c.s] as [number, number])),
});
const toFrame = (c: Shot, sx: number, sy: number) => ({ x: c.x + sx * c.s, y: c.y + sy * c.s });
const press = (t: number, when: number) => (t > when && t < when + 0.24 ? Math.sin(((t - when) / 0.24) * Math.PI) : 0);

export function Clip6() {
  const t = useCurrentFrame() / FPS;
  const c = cam(t);

  // ---- the Inbox, sorted: our group ringed and its rows lit, then the other group ringed
  const ringOurs = k(t, 1.3, 1.7, out) * (1 - k(t, 4.6, 5.0)) + k(t, 8.4, 8.8, out) * (1 - k(t, 9.6, 9.9));
  const litRows = k(t, 2.0, 2.4) * (1 - k(t, 4.6, 5.0));
  const ringTheirs = k(t, 5.4, 5.8, out) * (1 - k(t, 7.8, 8.2));
  // File all: both rows fold out of the Inbox, and the screen after takes over.
  const fold = 1 - k(t, 9.7, 10.2, inOut);
  const filedIn = k(t, 10.1, 10.6, inOut);
  const litFiled = k(t, 11.0, 11.3) * (1 - k(t, 14.0, 15.0, inOut));

  const sorted = stateHtml(
    'sorted',
    (m) => restyle(restyle(m, noteA, { lit: litRows, grow: fold, height: 53 }), noteB, { lit: litRows, grow: fold, height: 53 }),
    ringOver(ours.header, ringOurs) + ringOver(theirs.header, ringTheirs),
  );
  const framed = k(t, 10.0, 11.0, inOut) * (1 - k(t, 13.8, 14.8, inOut));
  const frame = framed > 0 ? { x: mix(FULL.x, PANEL_FRAME.x, framed), y: mix(FULL.y, PANEL_FRAME.y, framed), w: mix(FULL.w, PANEL_FRAME.w, framed), h: mix(FULL.h, PANEL_FRAME.h, framed) } : undefined;
  const filed = stateHtml('groupFiled', (m) => restyle(restyle(m, noteA, { lit: litFiled }), noteB, { lit: litFiled }));

  // ---- the pointer: File all on our group
  const fileAll = toFrame(INBOX, ours.fileAll.x + ours.fileAll.w / 2, ours.fileAll.y + ours.fileAll.h / 2);
  const ptr = { x: keys(t, [[8.0, 1900], [9.0, fileAll.x], [9.6, fileAll.x], [10.3, fileAll.x + 260]]), y: keys(t, [[8.0, 980], [9.0, fileAll.y], [9.6, fileAll.y], [10.3, fileAll.y + 200]]) };
  const ptrOn = k(t, 7.9, 8.2) * (1 - k(t, 9.9, 10.3));

  return (
    <AbsoluteFill style={{ overflow: 'hidden' }}>
      <Backdrop t={t} />
      {filedIn < 1 && <CockpitView html={sorted} x={c.x} y={c.y} s={c.s} opacity={k(t, 0, 0.4)} frame={frame} />}
      {filedIn > 0 && <CockpitView html={filed} x={c.x} y={c.y} s={c.s} opacity={filedIn} frame={frame} />}
      {ptrOn > 0 && <Pointer x={ptr.x} y={ptr.y} press={press(t, 9.45)} opacity={ptrOn} />}

      <Headline t={t} eyebrow="With Cockpit" text="Claude reads every note|*and picks its place.*" enter={0.5} exit={4.7} x={120} y={370} width={820} size={64} />
      <Headline t={t} eyebrow="With Cockpit" text="Notes for the same place|*sit together.*" enter={5.1} exit={8.4} x={120} y={370} width={820} size={64} />
      <Headline t={t} eyebrow="With Cockpit" text="One click|*files the group.*" enter={10.4} exit={13.9} x={120} y={370} width={640} size={80} />
      <Headline t={t} text="Your Inbox, *already sorted.*" enter={15.0} x={220} y={92} size={62} width={1600} />
    </AbsoluteFill>
  );
}

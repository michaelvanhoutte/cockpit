// Clip 2 of 5, "Said twice, kept once, and Claude says where it goes", 20 seconds. Each Cockpit
// screen is the app's own at that step (capture-states.mjs): the note landed, the second one
// flagged, the form's question, the first kept with its suggestion on the row, File… with Claude's
// ranked suggestions, and the note filed by the top one.
//  0.0  Close on the Inbox: the same thing said again lands as Duplicate?  "Said it twice? Cockpit notices."
//  2.4  Its form asks which to keep; the first is kept and the copy goes.  "Said twice, kept once."
//  6.2  The kept row's menu opens File…: Claude's suggestions, best first. "Claude suggests where it goes."
// 11.2  Enter takes the top one: the row leaves the Inbox for the project. "One key files it on its project."
// 15.6  Rest on the project.                                               "Notes from anywhere, grouped by project."
import { AbsoluteFill, useCurrentFrame } from 'remotion';
import { Pointer } from '../clip3/apps';
import { Backdrop } from '../clip3/Backdrop';
import { Headline } from '../clip3/Headline';
import { FPS, inOut, k, keys, mix, out } from '../clip3/motion';
import { CockpitView } from '../kit/parts';
import { fileOver, formOver, restyle, rowBox, stateHtml, states } from '../kit/screen';

export const CLIP2_SECONDS = 20;

const first = states.first.id;
const second = states.second.id;
const copy = rowBox('flagged', second);
const form = states.form;
const file = states.fileWindow;
// The kept row's ⋮ button, where File… is opened from.
const menuAt = { x: states.fileButton.x + states.fileButton.width / 2, y: states.fileButton.y + states.fileButton.height / 2 };

// The camera, as the screen point that sits at a place in the frame, and a scale.
type Shot = { x: number; y: number; s: number };
const on = (sx: number, sy: number, s: number, cx: number, cy: number): Shot => ({ x: cx - sx * s, y: cy - sy * s, s });
const INBOX = on(0, 270, 2, 992, 540);
const FORM = on(form.x + form.question.x + form.question.w / 2, form.y + form.question.y + form.question.h / 2, 1.3, 1060, 560);
// The File… window's Suggested part, beside the headline on the left.
const FILE = on(file.x + file.w / 2, file.y + file.top.y + 90, 1.4, 1320, 500);
// Cockpit through a window on the right while File… is open, so the headline sits on the backdrop.
const FULL = { x: 0, y: 0, w: 1920, h: 1080 };
const FILE_FRAME = { x: 790, y: 110, w: 1070, h: 860 };
const WIDE = { x: 220, y: 228, s: 0.92 };
const shots: [number, Shot][] = [
  [0, INBOX],
  [2.7, INBOX],
  [3.5, FORM],
  [5.0, FORM],
  [5.8, INBOX],
  [7.8, INBOX],
  [8.6, FILE],
  [11.4, FILE],
  [12.4, WIDE],
];
const cam = (t: number): Shot => ({
  x: keys(t, shots.map(([tt, c]) => [tt, c.x] as [number, number])),
  y: keys(t, shots.map(([tt, c]) => [tt, c.y] as [number, number])),
  s: keys(t, shots.map(([tt, c]) => [tt, c.s] as [number, number])),
});
const toFrame = (c: Shot, sx: number, sy: number) => ({ x: c.x + sx * c.s, y: c.y + sy * c.s });

const press = (t: number, when: number) => (t > when && t < when + 0.24 ? Math.sin(((t - when) / 0.24) * Math.PI) : 0);

export function Clip2() {
  const t = useCurrentFrame() / FPS;
  const c = cam(t);

  // ---- which saved screen shows, and how each fades into the next
  const flagged = k(t, 0.7, 1.1, inOut);
  const formShown = k(t, 3.0, 3.4, out) * (1 - k(t, 5.0, 5.35, inOut));
  const keptIn = k(t, 5.0, 5.4, inOut);
  const fileShown = k(t, 7.9, 8.3, out) * (1 - k(t, 11.4, 11.7, inOut));
  // Enter takes the top suggestion: a ring pulses round it.
  const topRing = k(t, 10.6, 10.9, out) * (1 - k(t, 11.3, 11.6));
  const filedIn = k(t, 11.6, 11.9, inOut);
  const lands = k(t, 11.8, 12.2, out);
  const litCopy = k(t, 0.9, 1.1) * (1 - k(t, 2.4, 2.8));
  const litKept = k(t, 6.0, 6.3) * (1 - k(t, 8.0, 8.3));
  const litFiled = k(t, 12.0, 12.2) * (1 - k(t, 15.2, 16.2, inOut));

  const landedHtml = stateHtml('landed');
  const flaggedHtml = stateHtml('flagged', (m) => restyle(m, second, { lit: litCopy }), formOver(formShown));
  const framed = k(t, 7.8, 8.6, inOut) * (1 - k(t, 11.4, 12.2, inOut));
  const frame = framed > 0 ? { x: mix(FULL.x, FILE_FRAME.x, framed), y: mix(FULL.y, FILE_FRAME.y, framed), w: mix(FULL.w, FILE_FRAME.w, framed), h: mix(FULL.h, FILE_FRAME.h, framed) } : undefined;
  const keptHtml = stateHtml('kept', (m) => restyle(m, first, { lit: litKept, height: 90 }), fileOver(fileShown, topRing));
  const filedHtml = stateHtml('filed', (m) => restyle(m, first, { lit: litFiled, grow: lands, height: 76 }));

  // ---- the pointer: the copy's menu, Keep this one on the first note, then the kept row's menu
  const menu = { x: copy.x + copy.w - 20, y: copy.y + copy.h / 2 };
  const keep = { x: form.x + form.keep.x, y: form.y + form.keep.y };
  const pm = toFrame(INBOX, menu.x, menu.y);
  const pk = toFrame(FORM, keep.x, keep.y);
  const pf = toFrame(INBOX, menuAt.x, menuAt.y);
  const ptr = {
    x: keys(t, [[1.4, 1500], [2.2, pm.x], [2.6, pm.x], [4.3, pk.x], [4.75, pk.x], [6.9, pf.x], [7.6, pf.x], [8.4, pf.x + 300]]),
    y: keys(t, [[1.4, 980], [2.2, pm.y], [2.6, pm.y], [4.3, pk.y], [4.75, pk.y], [6.9, pf.y], [7.6, pf.y], [8.4, pf.y + 200]]),
  };
  const ptrOn = k(t, 1.3, 1.7) * (1 - k(t, 8.0, 8.4));
  const clicks = Math.max(press(t, 2.45), press(t, 4.6), press(t, 7.5));

  return (
    <AbsoluteFill style={{ overflow: 'hidden' }}>
      <Backdrop t={t} />
      {t < 1.2 && <CockpitView html={landedHtml} x={c.x} y={c.y} s={c.s} opacity={k(t, 0, 0.4)} />}
      {flagged > 0 && keptIn < 1 && <CockpitView html={flaggedHtml} x={c.x} y={c.y} s={c.s} opacity={flagged} />}
      {keptIn > 0 && filedIn < 1 && <CockpitView html={keptHtml} x={c.x} y={c.y} s={c.s} opacity={keptIn} frame={frame} />}
      {filedIn > 0 && <CockpitView html={filedHtml} x={c.x} y={c.y} s={c.s} opacity={filedIn} />}

      {ptrOn > 0 && <Pointer x={ptr.x} y={ptr.y} press={clicks} opacity={ptrOn} />}

      <Headline t={t} eyebrow="With Cockpit" text="Said it twice?|*Cockpit notices.*" enter={0.5} exit={2.6} x={120} y={370} width={820} size={88} />
      <Headline t={t} eyebrow="With Cockpit" text="Said twice,|*kept once.*" enter={5.7} exit={7.8} x={120} y={370} width={820} size={88} />
      <Headline t={t} eyebrow="With Cockpit" text="Claude suggests|*where it goes.*" enter={8.6} exit={11.3} x={120} y={370} width={620} size={80} />
      <Headline t={t} text="One key files it *on its project.*" enter={12.1} exit={15.4} x={220} y={92} size={62} width={1600} />
      <Headline t={t} text="Notes from anywhere, *grouped by project.*" enter={15.8} x={220} y={92} size={62} width={1600} />
    </AbsoluteFill>
  );
}

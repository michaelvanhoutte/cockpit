// Clip 2, "Said twice, kept once", 11 seconds. Each Cockpit screen is the app's own at that step
// (capture-states.mjs): the note landed, the second one flagged, the form's question, and the first
// kept. Filing is a clip of its own (Clip6).
//  0.0  Close on the Inbox: the same thing said again lands as Duplicate?  "Said it twice? Cockpit notices."
//  2.4  Its form asks which to keep; the first is kept and the copy goes.  "Said twice, kept once."
//  5.8  Rest on the Inbox, the kept note lit.
import { AbsoluteFill, useCurrentFrame } from 'remotion';
import { Pointer } from '../clip3/apps';
import { Backdrop } from '../clip3/Backdrop';
import { Headline } from '../clip3/Headline';
import { FPS, inOut, k, keys, out } from '../clip3/motion';
import { CockpitView } from '../kit/parts';
import { formOver, restyle, rowBox, stateHtml, states } from '../kit/screen';

export const CLIP2_SECONDS = 11;

const first = states.first.id;
const second = states.second.id;
const copy = rowBox('flagged', second);
const form = states.form;

// The camera, as the screen point that sits at a place in the frame, and a scale.
type Shot = { x: number; y: number; s: number };
const on = (sx: number, sy: number, s: number, cx: number, cy: number): Shot => ({ x: cx - sx * s, y: cy - sy * s, s });
const INBOX = on(0, 270, 2, 992, 540);
const FORM = on(form.x + form.question.x + form.question.w / 2, form.y + form.question.y + form.question.h / 2, 1.3, 1060, 560);
const shots: [number, Shot][] = [
  [0, INBOX],
  [2.7, INBOX],
  [3.5, FORM],
  [5.0, FORM],
  [5.8, INBOX],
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
  const litCopy = k(t, 0.9, 1.1) * (1 - k(t, 2.4, 2.8));
  const litKept = k(t, 6.0, 6.3) * (1 - k(t, 9.8, 10.6, inOut));

  const landedHtml = stateHtml('landed');
  const flaggedHtml = stateHtml('flagged', (m) => restyle(m, second, { lit: litCopy }), formOver(formShown));
  const keptHtml = stateHtml('kept', (m) => restyle(m, first, { lit: litKept }));

  // ---- the pointer: the copy's menu, then Keep this one on the first note
  const menu = { x: copy.x + copy.w - 20, y: copy.y + copy.h / 2 };
  const keep = { x: form.x + form.keep.x, y: form.y + form.keep.y };
  const pm = toFrame(INBOX, menu.x, menu.y);
  const pk = toFrame(FORM, keep.x, keep.y);
  const ptr = {
    x: keys(t, [[1.4, 1500], [2.2, pm.x], [2.6, pm.x], [4.3, pk.x], [4.75, pk.x], [5.6, pk.x + 300]]),
    y: keys(t, [[1.4, 980], [2.2, pm.y], [2.6, pm.y], [4.3, pk.y], [4.75, pk.y], [5.6, pk.y + 200]]),
  };
  const ptrOn = k(t, 1.3, 1.7) * (1 - k(t, 5.0, 5.4));
  const clicks = Math.max(press(t, 2.45), press(t, 4.6));

  return (
    <AbsoluteFill style={{ overflow: 'hidden' }}>
      <Backdrop t={t} />
      {t < 1.2 && <CockpitView html={landedHtml} x={c.x} y={c.y} s={c.s} opacity={k(t, 0, 0.4)} />}
      {flagged > 0 && keptIn < 1 && <CockpitView html={flaggedHtml} x={c.x} y={c.y} s={c.s} opacity={flagged} />}
      {keptIn > 0 && <CockpitView html={keptHtml} x={c.x} y={c.y} s={c.s} opacity={keptIn} />}

      {ptrOn > 0 && <Pointer x={ptr.x} y={ptr.y} press={clicks} opacity={ptrOn} />}

      <Headline t={t} eyebrow="With Cockpit" text="Said it twice?|*Cockpit notices.*" enter={0.5} exit={2.6} x={120} y={370} width={820} size={88} />
      <Headline t={t} eyebrow="With Cockpit" text="Said twice,|*kept once.*" enter={5.7} x={120} y={370} width={820} size={88} />
    </AbsoluteFill>
  );
}

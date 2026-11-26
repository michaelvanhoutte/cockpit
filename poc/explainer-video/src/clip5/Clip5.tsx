// Clip 5 of 5, "One project, every view", 20 seconds. Both Cockpit screens are the app's own
// (capture-states.mjs): the Platform migration dashboard as seeded, and the same dashboard after
// a card was dragged from Building to In review, with the whiteboard's card following it.
//  0.0  Pan along the whiteboard: Prepare, Move the data, Switch traffic, Go live.  "See how the project fits together."
//  5.8  The board: a card is dragged from Building to In review.                   "Drag it to its next stage."
// 11.6  Back up to the whiteboard: the same card now says In review.               "The whiteboard keeps up."
// 15.2  Open out to the whole dashboard.                                           "A board, a list or a whiteboard: one project."
import { AbsoluteFill, useCurrentFrame } from 'remotion';
import { Pointer } from '../clip3/apps';
import { Backdrop } from '../clip3/Backdrop';
import { Headline } from '../clip3/Headline';
import { FPS, inOut, k, keys, mix, out } from '../clip3/motion';
import { appShadow, CockpitView } from '../kit/parts';
import { cardBox, floatingRowsHtml, restyle, ringOver, rowBox, rowIn, SCREEN_H, SCREEN_W, SNAPS, stateHtml, states } from '../kit/screen';

export const CLIP5_SECONDS = 20;

const moved = states.board.moved;
const fromBox = rowBox('board', moved.id);
const toBox = rowBox('boardMoved', moved.id);
const card = cardBox('boardMoved', moved.title);

// The camera: a screen point placed at the centre of the window on the right, and a scale.
type Shot = { x: number; y: number; s: number };
const CENTRE = { x: 860 + 1060 / 2, y: 560 };
const on = (sx: number, sy: number, s: number): Shot => ({ x: CENTRE.x - sx * s, y: CENTRE.y - sy * s, s });
const WIDE = { x: 220, y: 228, s: 0.92 };
const shots: [number, Shot][] = [
  [0, on(600, 268, 1.4)],
  [5.0, on(1300, 268, 1.4)],
  [5.8, on(950, 560, 1.4)],
  [10.8, on(950, 560, 1.4)],
  [11.6, on(card.x + card.w / 2, card.y + card.h / 2, 2.2)],
  [15.2, on(card.x + card.w / 2, card.y + card.h / 2, 2.2)],
  [16.8, WIDE],
];
const cam = (t: number): Shot => ({
  x: keys(t, shots.map(([tt, c]) => [tt, c.x] as [number, number])),
  y: keys(t, shots.map(([tt, c]) => [tt, c.y] as [number, number])),
  s: keys(t, shots.map(([tt, c]) => [tt, c.s] as [number, number])),
});
const toFrame = (c: Shot, sx: number, sy: number) => ({ x: c.x + sx * c.s, y: c.y + sy * c.s });
const press = (t: number, when: number) => (t > when && t < when + 0.24 ? Math.sin(((t - when) / 0.24) * Math.PI) : 0);

export function Clip5() {
  const t = useCurrentFrame() / FPS;
  const c = cam(t);
  const open = k(t, 15.2, 16.8, inOut);
  const rise = k(t, 0.1, 1.3, out);
  const frame = {
    x: mix(860, WIDE.x, open),
    y: mix(120, WIDE.y, open) + (1 - rise) * 520,
    w: mix(1100, SCREEN_W * WIDE.s, open),
    h: mix(1000, SCREEN_H * WIDE.s, open),
  };

  // ---- the drag: picked up at 6.6, carried, put down at 8.4
  const lifted = k(t, 6.6, 6.9, out);
  const carry = k(t, 6.9, 8.4, inOut);
  const dropped = t >= 8.4;
  const lands = k(t, 8.4, 8.7, out);
  const litMoved = k(t, 8.45, 8.65) * (1 - k(t, 10.6, 11.4, inOut));
  const ring = k(t, 11.9, 12.3, out) * (1 - k(t, 15.0, 15.6, inOut));

  const before = stateHtml('board', (m) => (t > 6.6 ? restyle(m, moved.id, { fade: 1 - lifted * 0.7 }) : m));
  const after = stateHtml('boardMoved', (m) => restyle(m, moved.id, { lit: litMoved, grow: Math.max(lands, 0.001), height: 80 }), ringOver(card, ring));

  const a = toFrame(c, fromBox.x, fromBox.y);
  const b = toFrame(c, toBox.x, toBox.y);
  const fly = { x: mix(a.x, b.x, carry), y: mix(a.y, b.y, carry) - Math.sin(carry * Math.PI) * 40 - lifted * 8 };
  const grip = { x: 60, y: 22 };
  const ptrStart = toFrame(cam(6.0), fromBox.x + grip.x, fromBox.y + grip.y + 200);
  const ptr = t < 6.6
    ? { x: keys(t, [[5.9, ptrStart.x], [6.5, a.x + grip.x * c.s]]), y: keys(t, [[5.9, ptrStart.y], [6.5, a.y + grip.y * c.s]]) }
    : t < 8.5
      ? { x: fly.x + grip.x * c.s, y: fly.y + grip.y * c.s }
      : { x: keys(t, [[8.5, b.x + grip.x * c.s], [9.4, b.x + grip.x * c.s + 220]]), y: keys(t, [[8.5, b.y + grip.y * c.s], [9.4, b.y + grip.y * c.s + 180]]) };
  const ptrOn = k(t, 5.8, 6.1) * (1 - k(t, 9.1, 9.5));

  return (
    <AbsoluteFill style={{ overflow: 'hidden' }}>
      <Backdrop t={t} />
      {!dropped && <CockpitView html={before} x={c.x} y={c.y} s={c.s} rise={rise} opacity={k(t, 0, 0.5)} frame={frame} />}
      {dropped && <CockpitView html={after} x={c.x} y={c.y} s={c.s} frame={frame} />}

      {/* the card in the hand */}
      {t > 6.6 && !dropped && (
        <div
          style={{
            position: 'absolute',
            left: fly.x,
            top: fly.y,
            transformOrigin: '0 0',
            transform: `scale(${c.s}) rotate(${-2 * lifted}deg)`,
            boxShadow: appShadow,
            borderRadius: 8,
            overflow: 'hidden',
            zIndex: 30,
          }}
          dangerouslySetInnerHTML={{ __html: floatingRowsHtml(SNAPS.project, [rowIn('board', moved.id)], fromBox.w) }}
        />
      )}
      {ptrOn > 0 && <Pointer x={ptr.x} y={ptr.y} press={Math.max(press(t, 6.55), press(t, 8.35))} opacity={ptrOn} />}

      <Headline t={t} eyebrow="With Cockpit" text="See how the project|*fits together.*" enter={0.5} exit={5.2} x={120} y={370} width={740} size={72} />
      <Headline t={t} eyebrow="With Cockpit" text="Drag it to|*its next stage.*" enter={6.0} exit={10.8} x={120} y={370} width={700} size={80} />
      <Headline t={t} eyebrow="With Cockpit" text="The whiteboard|*keeps up.*" enter={11.9} exit={15.0} x={120} y={370} width={700} size={80} />
      <Headline t={t} text="A board, a list or a whiteboard: *one project.*" enter={17.0} x={220} y={92} size={62} width={1600} />
    </AbsoluteFill>
  );
}

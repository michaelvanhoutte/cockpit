// Clip 3 of 5, "One list across every app", 20 seconds.
//  0.0  Gmail: Els's mail starred.             "Starred in Gmail."
//  3.6  Whip across to Teams: Sara's saved.    "Saved in Teams."
//  7.6  Pull back, the windows close up.       "Every app keeps its own list."
//  9.4  The two marked messages lift out; the apps fall away.
// 10.1  Cockpit rises in, close on the Inbox; the two land as the rows the app shows for them.
//                                              "All of it lands in one Inbox."
// 15.8  Pull back to the whole screen.         "Everything you still have to handle, in one list."
// The demo has no Outlook item, so Outlook is not in this clip; adding one is a change to the demo data.
import { AbsoluteFill, useCurrentFrame } from 'remotion';
import { CHAT_MSG, GMAIL, GmailWindow, gmailRow, gmailStarAt, Pointer, SAVE_BTN, TeamsWindow, WIN_W } from './apps';
import { Backdrop } from './Backdrop';
import { CockpitView } from '../kit/parts';
import { restyle, rowBox, stateHtml } from '../kit/screen';
import { Headline } from './Headline';
import { away, FPS, inOut, k, keys, mix, out, speed } from './motion';

export const CLIP3_SECONDS = 20;

/** The Inbox rows the two messages are in the demo: Els's mail and Sara's chat. */
const ELS = '0b000000-0000-7000-8000-000000000023';
const SARA = '0b000000-0000-7000-8000-000000000022';
const ARRIVING = [ELS, SARA];
/** The seeded screen, saved by capture-states.mjs before anything changed. */
const BASE = 'board' as const;

// ---------------------------------------------------------------- the two windows in a row
// Gmail at x 0, Teams to its right. The gap closes as the camera pulls back.
const gap = (t: number) => keys(t, [[7.6, 700], [8.8, 140]]);
const winX = (j: number, t: number) => j * (WIN_W + gap(t));

// ---------------------------------------------------------------- the camera
// While on one app, its window's top-left corner is pinned at (580, 240) in the frame, so the
// headline has the space to its left.
const A = { x: 960, y: 600 };
const on = (left: number, s: number) => ({ x: left + (A.x - 580) / s, y: (A.y - 240) / s, s });
const shots: [number, { x: number; y: number; s: number }][] = [
  // Held still on each app: a slow creep makes text and lines shimmer as they snap to pixels.
  [0, on(0, 1)],
  [3.6, on(0, 1)],
  [4.2, on(WIN_W + 700, 1)],
  [7.6, on(WIN_W + 700, 1)],
  [8.8, { x: WIN_W + 70, y: 400, s: 0.6 }],
];
const camX = shots.map(([t, c]) => [t, c.x] as [number, number]);
const camY = shots.map(([t, c]) => [t, c.y] as [number, number]);
const camS = shots.map(([t, c]) => [t, c.s] as [number, number]);
const cam = (t: number) => ({ x: keys(t, camX), y: keys(t, camY), s: keys(t, camS) });
const toComp = (t: number, px: number, py: number) => {
  const c = cam(t);
  return { x: A.x + (px - c.x) * c.s, y: A.y + (py - c.y) * c.s };
};

// ---------------------------------------------------------------- Cockpit's place
const close = { x: 992, y: -60, s: 2 };
const wide = { x: 220, y: 228, s: 0.92 };
const scr = (t: number) => {
  const p = k(t, 15.8, 17.3, inOut);
  return {
    x: mix(close.x, wide.x, p),
    y: mix(close.y, wide.y, p),
    s: mix(close.s, wide.s, p),
  };
};
const rowRect = (t: number, id: string) => {
  const c = scr(t);
  const r = rowBox(BASE, id);
  return { x: c.x + r.x * c.s, y: c.y + r.y * c.s, w: r.w * c.s, h: r.h * c.s };
};

// ---------------------------------------------------------------- the two messages
const at = (j: number, r: { x: number; y: number; w: number; h: number }) => (t: number) => ({ ...r, x: r.x + winX(j, t) });
const CARDS = [
  { src: 'Gmail', who: 'Els Maes', text: GMAIL[1].subject, from: at(0, gmailRow(1)), dot: '#ea4335', row: ELS },
  { src: 'Teams', who: 'Sara Okafor', text: 'Can we move Thursday’s sync to Friday?', from: at(1, CHAT_MSG), dot: '#6264a7', row: SARA },
];
const CARD_W = 560;
const CARD_H = 104;
const LIFT = 9.4;
const flyStart = (i: number) => 10.4 + i * 0.25;
const flyEnd = (i: number) => 11.5 + i * 0.25;

function path(t: number, pts: [number, number, number][]) {
  return {
    x: keys(t, pts.map(([tt, x]) => [tt, x] as [number, number])),
    y: keys(t, pts.map(([tt, , y]) => [tt, y] as [number, number])),
  };
}
const press = (t: number, when: number) => (t > when && t < when + 0.24 ? Math.sin(((t - when) / 0.24) * Math.PI) : 0);
const showing = (t: number, a: number, b: number) => k(t, a, a + 0.3) * (1 - k(t, b - 0.3, b));

export function Clip3() {
  const t = useCurrentFrame() / FPS;

  // ---- the apps
  const c = cam(t);
  const vx = speed(t, camX) * c.s;
  // Blur the whip between apps; the pull-back stays sharp enough to read the windows.
  const blur = Math.min(44, vx / 150) * (t < 7.6 ? 1 : 0.15);
  const fall = k(t, 9.6, 10.7, away);
  const appsOn = t < 10.8;
  const xG = winX(0, t);
  const xT = winX(1, t);

  // Gmail: star Els's mail.
  const gs = gmailStarAt(1);
  const stars = { 1: k(t, 1.62, 2.0) };
  const gHover = t > 1.1 && t < 2.5 ? 1 : -1;
  const gPtr = path(t, [
    [0.5, 980, 700],
    [1.5, gs.x + 7, gs.y + 9],
    [1.8, gs.x + 7, gs.y + 9],
    [2.9, gs.x + 300, gs.y + 240],
  ]);

  // Teams: save Sara's message.
  const chatHover = k(t, 5.0, 5.3);
  const saved = k(t, 5.95, 6.3);
  const msgX = CHAT_MSG.x;
  const tPtr = path(t, [
    [4.4, msgX + 200, 730],
    [5.1, msgX + 380, CHAT_MSG.y + 50],
    [5.4, msgX + 380, CHAT_MSG.y + 50],
    [5.85, msgX + SAVE_BTN.x + 10, CHAT_MSG.y + SAVE_BTN.y + 12],
  ]);

  // ---- Cockpit: the seeded screen, with the two rows folded out until each lands
  const enter = k(t, 10.0, 11.3, out);
  const s = scr(t);
  const html = stateHtml(BASE, (main) =>
    ARRIVING.reduce((m, id, i) => {
      const grown = k(t, flyEnd(i) - 0.2, flyEnd(i) + 0.15, out);
      const lit = k(t, flyEnd(i) - 0.1, flyEnd(i) + 0.1) * (1 - k(t, 14.4, 15.4, inOut));
      return restyle(m, id, { grow: Math.max(grown, 0.0001), lit, height: 76 });
    }, main),
  );

  const appScale = c.s * (1 - 0.18 * fall);

  return (
    <AbsoluteFill style={{ overflow: 'hidden' }}>
      <Backdrop t={t} />
      <svg width="0" height="0" style={{ position: 'absolute' }}>
        <filter id="whip" x="-10%" y="0" width="120%" height="100%">
          <feGaussianBlur stdDeviation={`${blur.toFixed(2)} 0`} />
        </filter>
      </svg>

      {appsOn && (
        <div
          style={{
            position: 'absolute',
            inset: 0,
            opacity: 1 - fall,
            filter: `${blur > 0.3 ? 'url(#whip)' : ''} ${fall > 0 ? `blur(${fall * 12}px)` : ''}`.trim() || undefined,
          }}
        >
          <div
            style={{
              position: 'absolute',
              left: 0,
              top: 0,
              transformOrigin: '0 0',
              transform: `translate(${Math.round(A.x - c.x * appScale)}px, ${Math.round(A.y - c.y * appScale + fall * 60)}px) scale(${appScale})`,
            }}
          >
            <GmailWindow stars={stars} hoverRow={gHover} style={{ left: xG, top: 0 }} />
            <TeamsWindow hover={chatHover} saved={saved} style={{ left: xT, top: 0 }} />
            {t > 0.5 && t < 3.0 && <Pointer x={xG + gPtr.x} y={gPtr.y} press={press(t, 1.58)} opacity={showing(t, 0.5, 3.0)} />}
            {t > 4.4 && t < 7.4 && <Pointer x={xT + tPtr.x} y={tPtr.y} press={press(t, 5.9)} opacity={showing(t, 4.4, 7.4)} />}
          </div>
        </div>
      )}

      {t > 9.9 && <CockpitView html={html} x={s.x} y={s.y} s={s.s} rise={enter} opacity={k(t, 9.9, 10.5)} />}

      {/* the marked messages, lifted out of their apps and carried to the Inbox */}
      {t > LIFT &&
        CARDS.map((card, i) => {
          const from = card.from(LIFT);
          const a = toComp(LIFT, from.x + from.w / 2, from.y + from.h / 2);
          const s0 = (from.w * cam(LIFT).s) / CARD_W;
          const lift = k(t, LIFT, LIFT + 0.7, out);
          const hover = { x: a.x, y: a.y - 30 * lift };
          const r = rowRect(t, card.row);
          const b = { x: r.x + r.w / 2, y: r.y + r.h / 2 };
          const sEnd = r.w / CARD_W;
          const p = k(t, flyStart(i), flyEnd(i), inOut);
          const x = mix(hover.x, b.x, p);
          const y = mix(hover.y, b.y, p) - Math.sin(p * Math.PI) * 90;
          const sc = mix(mix(s0, 1, lift * 0.6), sEnd, p);
          const fade = 1 - k(t, flyEnd(i) - 0.02, flyEnd(i) + 0.12, inOut);
          if (fade <= 0) return null;
          const shadow = 0.18 + 0.22 * lift * (1 - p * 0.6);
          return (
            <div
              key={i}
              style={{
                position: 'absolute',
                left: x - CARD_W / 2,
                top: y - CARD_H / 2,
                width: CARD_W,
                height: CARD_H,
                transform: `scale(${sc}) rotate(${Math.sin(p * Math.PI) * (i === 0 ? -2.5 : 2.5)}deg)`,
                opacity: Math.min(1, lift * 3) * fade,
                background: '#ffffff',
                borderRadius: 12,
                boxShadow: `0 0 0 1px rgba(22,24,29,0.07), 0 ${10 + 30 * shadow}px ${30 + 60 * shadow}px -10px rgba(22,24,29,${shadow + 0.05})`,
                padding: '18px 22px',
                boxSizing: 'border-box',
                zIndex: 30,
                fontFamily: "'Inter Variable', system-ui, sans-serif",
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 15, color: '#555b68', fontWeight: 600 }}>
                <span style={{ width: 9, height: 9, borderRadius: 5, background: card.dot }} />
                {card.src} · {card.who}
              </div>
              <div style={{ fontSize: 22, fontWeight: 620, color: '#16181d', marginTop: 8, letterSpacing: '-0.015em', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                {card.text}
              </div>
            </div>
          );
        })}

      <Headline t={t} eyebrow="Without Cockpit" text="Starred|in *Gmail.*" enter={0.3} exit={3.3} x={120} y={370} width={460} />
      <Headline t={t} eyebrow="Without Cockpit" text="Saved|in *Teams.*" enter={4.2} exit={7.4} x={120} y={370} width={460} />
      <Headline t={t} text="Every app keeps its *own list.*" enter={8.1} exit={9.9} x={120} y={150} />
      <Headline t={t} eyebrow="With Cockpit" text="All of it lands|in *one Inbox.*" enter={11.2} exit={15.6} x={120} y={370} width={820} size={88} />
      <Headline t={t} text="Everything you still have to handle, *in one list.*" enter={16.4} x={220} y={92} size={62} width={1600} />
    </AbsoluteFill>
  );
}

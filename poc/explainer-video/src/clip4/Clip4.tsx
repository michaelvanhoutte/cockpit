// Clip 4 of 5, "A mail you wait on, kept track of", 20 seconds. Every Cockpit screen is the app's own
// (capture-follow.mjs): the sign-off row, Follow an email… listing the email sent to Hanne, the row
// following it and waiting, and the row once her reply was read through the Gmail connection.
//  0.0  Cockpit, on Data migration: the sign-off row.                       "Asked Hanne by mail?"
//  2.4  Follow an email…: the email to Hanne is picked.                    "Tell Cockpit which email."
//  6.0  The row follows it: Gmail · You wrote, Waiting.                    "It waits for her answer."
//  9.4  Gmail: her reply comes in on the conversation.                     "Hanne answers in Gmail."
// 13.6  Cockpit again: Hanne replied, the wait has ended, due tomorrow.    "Back on your list, by itself."
import { AbsoluteFill, useCurrentFrame } from 'remotion';
import { GmailThreadWindow, Pointer, type MailMessage } from '../clip3/apps';
import { Backdrop } from '../clip3/Backdrop';
import { Headline } from '../clip3/Headline';
import { away, FPS, inOut, k, keys, out } from '../clip3/motion';
import { CockpitView } from '../kit/parts';
import { follow, followHtml, followRowBox, pickerOver, restyle } from '../kit/screen';

export const CLIP4_SECONDS = 20;

const row = follow.wait.id;
const at = followRowBox('waiting', row);
const picker = follow.picker;

const MESSAGES: MailMessage[] = [
  { from: 'Me', ini: 'M', bg: '#7b1fa2', address: 'michael@example.com', to: 'Hanne', time: '09:12', body: 'Hi Hanne,\nCould you sign off the mapping of the legacy patient identifiers before the dry run? It is in the shared folder.\nThanks' },
  { from: 'Hanne Claes', ini: 'HC', bg: '#0f766e', address: 'hanne.claes@halcyon.example', to: 'me', time: '10:41 (now)', body: 'Signed off. Two small notes in the attached file; neither blocks the migration.\nHanne' },
];

// Cockpit through a window on the right, the headline on the backdrop to its left.
const FRAME = { x: 860, y: 150, w: 1200, h: 760 };
type Shot = { x: number; y: number; s: number };
const on = (sx: number, sy: number, s: number, cx: number, cy: number): Shot => ({ x: cx - sx * s, y: cy - sy * s, s });
// Close on the sign-off row, the whole row in the window: its left edge just inside the frame's.
const NEAR = on(at.x, at.y + 30, 1.55, FRAME.x + 50, 560);
// Close on Follow an email…, the email to Hanne at the top of its list.
const PICK = on(picker.x + picker.w / 2, picker.y + picker.pick.y + 40, 1.5, 1440, 430);
const shots: [number, Shot][] = [
  [0, NEAR],
  [2.4, NEAR],
  [3.2, PICK],
  [5.4, PICK],
  [6.1, NEAR],
];
const cam = (t: number): Shot => ({
  x: keys(t, shots.map(([tt, c]) => [tt, c.x] as [number, number])),
  y: keys(t, shots.map(([tt, c]) => [tt, c.y] as [number, number])),
  s: keys(t, shots.map(([tt, c]) => [tt, c.s] as [number, number])),
});
const toFrame = (c: Shot, sx: number, sy: number) => ({ x: c.x + sx * c.s, y: c.y + sy * c.s });
const press = (t: number, when: number) => (t > when && t < when + 0.24 ? Math.sin(((t - when) / 0.24) * Math.PI) : 0);

export function Clip4() {
  const t = useCurrentFrame() / FPS;
  const c = cam(t);

  const riseA = k(t, 0.1, 1.3, out);
  const pickShown = k(t, 2.5, 2.9, out) * (1 - k(t, 5.6, 5.9, inOut));
  const pickRing = k(t, 4.4, 4.7, out);
  const waitingIn = k(t, 5.6, 6.0, inOut);
  const awayA = k(t, 9.1, 9.9, away);
  const riseB = k(t, 13.4, 14.5, out);
  const frame = (rise: number) => ({ ...FRAME, y: FRAME.y + (1 - rise) * 520 });

  const litBefore = k(t, 1.2, 1.5) * (1 - k(t, 2.3, 2.6));
  const litWaiting = k(t, 6.4, 6.7) * (1 - k(t, 8.8, 9.2));
  const litReplied = k(t, 14.6, 14.9);
  const before = followHtml('before', (m) => restyle(m, row, { lit: litBefore }), pickerOver(pickShown, pickRing));
  const waiting = followHtml('waiting', (m) => restyle(m, row, { lit: litWaiting }));
  const replied = followHtml('replied', (m) => restyle(m, row, { lit: litReplied }));

  // The pointer picks the email to Hanne.
  const pick = toFrame(PICK, picker.x + picker.pick.x + picker.pick.w * 0.35, picker.y + picker.pick.y + picker.pick.h / 2);
  const ptr = { x: keys(t, [[3.2, 1900], [4.2, pick.x], [4.9, pick.x], [5.6, pick.x + 200]]), y: keys(t, [[3.2, 900], [4.2, pick.y], [4.9, pick.y], [5.6, pick.y + 160]]) };
  const ptrOn = k(t, 3.1, 3.4) * (1 - k(t, 5.2, 5.6));

  // Gmail, between the two.
  const gIn = k(t, 9.6, 10.5, out);
  const gOut = k(t, 13.0, 13.8, away);

  return (
    <AbsoluteFill style={{ overflow: 'hidden' }}>
      <Backdrop t={t} />

      {t < 6.1 && <CockpitView html={before} x={c.x} y={c.y} s={c.s} rise={riseA} opacity={k(t, 0, 0.5) * (1 - waitingIn)} frame={frame(riseA)} />}
      {waitingIn > 0 && t < 10 && <CockpitView html={waiting} x={c.x} y={c.y + awayA * 60} s={c.s} opacity={waitingIn * (1 - awayA)} frame={frame(1)} />}
      {ptrOn > 0 && <Pointer x={ptr.x} y={ptr.y} press={press(t, 4.55)} opacity={ptrOn} />}

      {t > 9.5 && t < 13.9 && (
        <div
          style={{
            position: 'absolute',
            left: 640,
            top: 240 + (1 - gIn) * 400 + gOut * 60,
            transformOrigin: '50% 100%',
            transform: `scale(${1 - 0.15 * gOut})`,
            opacity: gIn * (1 - gOut),
            filter: gOut > 0 ? `blur(${gOut * 12}px)` : undefined,
          }}
        >
          <GmailThreadWindow subject={follow.subject} messages={MESSAGES} arrived={k(t, 11.0, 11.6, out)} style={{ left: 0, top: 0 }} />
        </div>
      )}

      {t > 13.3 && <CockpitView html={replied} x={NEAR.x} y={NEAR.y} s={NEAR.s} rise={riseB} opacity={k(t, 13.3, 13.9)} frame={frame(riseB)} />}

      <Headline t={t} eyebrow="With Cockpit" text="Asked Hanne|*by mail?*" enter={0.7} exit={2.5} x={120} y={370} width={700} size={84} />
      <Headline t={t} eyebrow="With Cockpit" text="Tell Cockpit|*which email.*" enter={3.0} exit={5.7} x={120} y={370} width={700} size={84} />
      <Headline t={t} eyebrow="With Cockpit" text="It waits|*for her answer.*" enter={6.4} exit={9.0} x={120} y={370} width={700} size={84} />
      <Headline t={t} text="Hanne|answers|*in Gmail.*" enter={10.2} exit={12.9} x={120} y={360} width={480} size={70} />
      <Headline t={t} eyebrow="With Cockpit" text="Back on your list,|*by itself.*" enter={14.6} x={120} y={370} width={700} size={76} />
    </AbsoluteFill>
  );
}

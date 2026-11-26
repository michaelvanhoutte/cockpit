// Clip 4 of 5, "Status without syncing", 20 seconds. Both Cockpit screens are the app's own
// (capture-states.mjs): the demo's row waiting on Hanne, and the same row once its wait ended.
//  0.0  Cockpit, on Data migration: the sign-off row is waiting on Hanne.  "Waiting on Hanne? Cockpit keeps track."
//  4.6  Gmail: her reply comes in on the conversation.                     "Hanne answers in Gmail."
//  9.6  Cockpit again: the wait has ended, and the row is due back to you. "The wait ends by itself."
// 15.0  Open out to the whole screen.                                      "Status that keeps itself up to date."
// What is not shown: the row's "Gmail · Hanne replied" line, which only a followed conversation
// writes, and the demo has none; the screen after is the wait ended with Stop waiting.
import { AbsoluteFill, useCurrentFrame } from 'remotion';
import { GmailThreadWindow, type MailMessage } from '../clip3/apps';
import { Backdrop } from '../clip3/Backdrop';
import { Headline } from '../clip3/Headline';
import { away, FPS, inOut, k, mix, out } from '../clip3/motion';
import { CockpitView } from '../kit/parts';
import { restyle, rowBox, SCREEN_H, SCREEN_W, stateHtml, states } from '../kit/screen';

export const CLIP4_SECONDS = 20;

const row = states.wait.id;
const at = rowBox('waiting', row);

const SUBJECT = 'Sign-off on the patient ID mapping';
const MESSAGES: MailMessage[] = [
  {
    from: 'Me',
    ini: 'M',
    bg: '#7b1fa2',
    address: 'me@halcyon.example',
    to: 'Hanne',
    time: 'Mon 24 Nov',
    body: 'Hi Hanne,\nCould you sign off the mapping of the legacy patient identifiers before the dry run? It is in the shared folder.\nThanks',
  },
  {
    from: 'Hanne Claes',
    ini: 'HC',
    bg: '#0f766e',
    address: 'hanne.claes@halcyon.example',
    to: 'me',
    time: '10:41 (now)',
    body: 'Signed off. Two small notes in the attached file; neither blocks the migration.\nHanne',
  },
];

// Cockpit's place: Data migration's Panel at (1250, 560) in the frame, shown through a window on the
// right that opens to the whole screen at the end.
const S = 1.7;
const focus = { x: at.x + at.w / 2, y: at.y + 40 };
const near = { x: 1250 - focus.x * S, y: 560 - focus.y * S, s: S };
const wide = { x: 220, y: 228, s: 0.92 };

export function Clip4() {
  const t = useCurrentFrame() / FPS;

  const open = k(t, 15.0, 16.6, inOut);
  const cam = { x: mix(near.x, wide.x, open), y: mix(near.y, wide.y, open), s: mix(near.s, wide.s, open) };
  const riseA = k(t, 0.1, 1.3, out);
  const awayA = k(t, 4.3, 5.1, away);
  const riseB = k(t, 9.6, 10.7, out);
  const frame = (rise: number) => ({
    x: mix(860, wide.x, open),
    y: mix(150, wide.y, open) + (1 - rise) * 520,
    w: mix(1200, SCREEN_W * wide.s, open),
    h: mix(760, SCREEN_H * wide.s, open),
  });

  const litA = k(t, 1.2, 1.5) * (1 - k(t, 4.0, 4.4));
  const litB = k(t, 10.8, 11.1) * (1 - k(t, 14.6, 15.6, inOut));
  const waiting = stateHtml('waiting', (m) => restyle(m, row, { lit: litA }));
  const ended = stateHtml('waitEnded', (m) => restyle(m, row, { lit: litB }));

  // Gmail, between the two.
  const gIn = k(t, 4.8, 5.7, out);
  const gOut = k(t, 9.1, 9.9, away);

  return (
    <AbsoluteFill style={{ overflow: 'hidden' }}>
      <Backdrop t={t} />

      {t < 5.2 && <CockpitView html={waiting} x={cam.x} y={cam.y + awayA * 60} s={cam.s} rise={riseA} opacity={k(t, 0, 0.5) * (1 - awayA)} frame={frame(riseA)} />}

      {t > 4.7 && t < 10 && (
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
          <GmailThreadWindow subject={SUBJECT} messages={MESSAGES} arrived={k(t, 6.5, 7.1, out)} style={{ left: 0, top: 0 }} />
        </div>
      )}

      {t > 9.5 && <CockpitView html={ended} x={cam.x} y={cam.y} s={cam.s} rise={riseB} opacity={k(t, 9.5, 10.1)} frame={frame(riseB)} />}

      <Headline t={t} eyebrow="With Cockpit" text="Waiting on Hanne?|*Cockpit keeps track.*" enter={0.7} exit={4.3} x={120} y={370} width={740} size={76} />
      <Headline t={t} text="Hanne|answers|*in Gmail.*" enter={5.4} exit={9.0} x={120} y={360} width={480} size={70} />
      <Headline t={t} eyebrow="With Cockpit" text="The wait ends|*by itself.*" enter={10.8} exit={14.6} x={120} y={370} width={700} size={80} />
      <Headline t={t} text="Status that *keeps itself up to date.*" enter={16.6} x={220} y={92} size={62} width={1600} />
    </AbsoluteFill>
  );
}

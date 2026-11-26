// Clip 1 of 5 (the full cut plays it first), "Never lose a thought", 20 seconds. Every Cockpit screen here is the app's own,
// saved by capture-states.mjs: the Car view on a phone, and the Inbox once Claude has read the note.
//  0.0  Spoken words while driving, then they drift off.   "A thought on the road slips away."
//  5.0  The phone in the Car view: tap, speak, tap: Captured. "Speak it while you drive."
// 10.2  The words come off the phone; the filler drops out; what is left becomes the task Claude made of it.
// 11.6  Cockpit rises in, close on the Inbox; the task lands. "Kept, and tidied into a task."
// 16.6  Pull back to the whole screen.                      "Every thought kept, ready to act on."
import { AbsoluteFill, useCurrentFrame } from 'remotion';
import { Backdrop } from '../clip3/Backdrop';
import { DISPLAY, Headline, OCHRE_TEXT } from '../clip3/Headline';
import { away, FPS, inOut, k, mix, out } from '../clip3/motion';
import { CockpitView, DEVICE_MIC, RealPhone, Tap } from '../kit/parts';
import { restyle, rowBox, stateHtml, states } from '../kit/screen';

export const CLIP1_SECONDS = 20;

const note = states.first;
const landedAt = rowBox('landed', note.id);
// The Inbox as seeded (saved before the board moved), then as the app drew it once the note was read.
const before = stateHtml('board');

// The words as said, and which of them carry the task: the filler drops out.
const FILLER = /^(so|uh,?|i|should|are|again,?|the,|the…)$/i;
const SAID: [string, boolean][] = states.said[0].split(' ').map((w) => [w, !FILLER.test(w)]);

// Cockpit's place: close on the Inbox, then the whole screen.
const close = { x: 992, y: 120, s: 2 };
const wide = { x: 220, y: 228, s: 0.92 };
const scr = (t: number) => {
  const p = k(t, 16.6, 18.1, inOut);
  return {
    x: mix(close.x, wide.x, p),
    y: mix(close.y - (landedAt.y - 105) * close.s * 0.5, wide.y, p),
    s: mix(close.s, wide.s, p),
  };
};
const PHONE_SCALE = 0.92;

const press = (t: number, when: number) => (t > when && t < when + 0.24 ? Math.sin(((t - when) / 0.24) * Math.PI) : 0);

/** The words, each rising in as said; `drop` folds the ones the task does not keep. */
function Words({ t, from, size, color, drop = 0, leave }: { t: number; from: number; size: number; color: string; drop?: number; leave?: number }) {
  return (
    <div style={{ fontFamily: DISPLAY, fontStyle: 'italic', fontSize: size, lineHeight: 1.25, color, fontWeight: 400 }}>
      {SAID.map(([w, keep], i) => {
        const pin = k(t, from + i * 0.11, from + i * 0.11 + 0.5, out);
        const gone = leave === undefined ? 0 : k(t, leave + i * 0.04, leave + i * 0.04 + 0.9, away);
        const fold = keep ? 0 : drop;
        const shut = k(fold, 0.3, 1, inOut);
        return (
          <span
            key={i}
            style={{
              display: 'inline-block',
              whiteSpace: 'nowrap',
              overflow: 'hidden',
              verticalAlign: 'bottom',
              maxWidth: `${(1 - shut) * 8}em`,
              marginRight: `${0.26 * (1 - shut)}em`,
              opacity: pin * (1 - gone) * (1 - k(fold, 0.1, 0.45)),
              transform: `translateY(${(1 - pin) * 18 - gone * 50}px)`,
              filter: gone > 0 ? `blur(${gone * 10}px)` : undefined,
            }}
          >
            {w}
          </span>
        );
      })}
    </div>
  );
}

export function Clip1() {
  const t = useCurrentFrame() / FPS;

  // ---- the phone
  const phoneIn = k(t, 5.0, 6.0, out);
  const phoneOut = k(t, 10.0, 10.8, away);
  const phone = { x: 740 - phoneOut * 260, y: 120 + (1 - phoneIn) * 600 + phoneOut * 40 };
  const phase = t < 6.3 ? 'idle' : t < 9.0 ? 'listening' : 'captured';
  const mic = { x: phone.x + DEVICE_MIC.x * PHONE_SCALE, y: phone.y + DEVICE_MIC.y * PHONE_SCALE };
  const tapOn = k(t, 5.7, 6.0) * (1 - k(t, 9.2, 9.5));

  // ---- the words said into it, then tidied
  const move = k(t, 10.1, 11.0, inOut);
  const drop = k(t, 10.9, 12.0, (x) => x);
  const wordsOut = k(t, 12.05, 12.35, inOut);
  const toCard = k(t, 12.25, 12.6, out);

  // ---- Cockpit: the Inbox as it was, then as the app drew it with the note read
  const rise = k(t, 11.6, 12.9, out);
  const s = scr(t);
  const landed = k(t, 13.6, 13.9, inOut);
  const lit = k(t, 13.65, 13.85) * (1 - k(t, 15.6, 16.6, inOut));
  const after = stateHtml('landed', (main) => restyle(main, note.id, { lit }));

  // The card the tidied words become, flown to the row's place.
  const flyP = k(t, 12.7, 13.75, inOut);
  const row = { x: s.x + landedAt.x * s.s, y: s.y + landedAt.y * s.s, w: landedAt.w * s.s, h: landedAt.h * s.s };
  const CARD_W = 760;
  const from = { x: 150 + CARD_W / 2, y: 500 };
  const to = { x: row.x + row.w / 2, y: row.y + row.h / 2 };
  const cardScale = mix(1, row.w / CARD_W, flyP);
  const cardFade = 1 - k(t, 13.72, 13.86, inOut);

  return (
    <AbsoluteFill style={{ overflow: 'hidden' }}>
      <Backdrop t={t} />

      {/* the thought, said and lost */}
      {t < 5.2 && (
        <div style={{ position: 'absolute', left: 760, top: 360, width: 1040 }}>
          <div style={{ fontFamily: "'Inter Variable', sans-serif", fontSize: 18, fontWeight: 600, color: OCHRE_TEXT, marginBottom: 18, opacity: k(t, 0.5, 0.9) * (1 - k(t, 3.8, 4.4)) }}>
            Said at the wheel
          </div>
          <Words t={t} from={0.6} size={50} color="#3a3f4b" leave={3.4} />
        </div>
      )}

      {/* the phone */}
      {t > 4.9 && t < 11 && (
        <div style={{ position: 'absolute', left: phone.x, top: phone.y, opacity: phoneIn * (1 - phoneOut), transformOrigin: '0 0', transform: `scale(${PHONE_SCALE})` }}>
          <RealPhone phase={phase} seconds={Math.max(1, t - 6.3)} t={t} />
        </div>
      )}
      {t > 5.6 && t < 9.6 && <Tap x={mic.x + 30} y={mic.y + 40} press={Math.max(press(t, 6.1), press(t, 8.85))} opacity={tapOn} />}

      {/* what was said into it: beside the phone, then tidied */}
      {t > 6.4 && wordsOut < 1 && (
        <div style={{ position: 'absolute', left: mix(1240, 150, move), top: mix(400, 420, move), width: mix(600, 820, move), opacity: 1 - wordsOut }}>
          <div style={{ fontFamily: "'Inter Variable', sans-serif", fontSize: 18, fontWeight: 600, color: OCHRE_TEXT, marginBottom: 14, opacity: k(t, 6.4, 6.8) * (1 - k(t, 10.2, 10.6)) }}>
            You say
          </div>
          <Words t={t} from={6.5} size={mix(38, 50, move)} color="#3a3f4b" drop={drop} />
        </div>
      )}

      {t > 11.5 && (
        <>
          <CockpitView html={before} x={s.x} y={s.y} s={s.s} rise={rise} opacity={k(t, 11.5, 12.1) * (1 - landed)} />
          {landed > 0 && <CockpitView html={after} x={s.x} y={s.y} s={s.s} opacity={landed} />}
        </>
      )}

      {/* the task, as Claude titled it */}
      {toCard > 0 && cardFade > 0 && (
        <div
          style={{
            position: 'absolute',
            left: mix(from.x, to.x, flyP) - CARD_W / 2,
            top: mix(from.y, to.y, flyP) - Math.sin(flyP * Math.PI) * 80 - 65,
            width: CARD_W,
            height: 130,
            transform: `scale(${cardScale * mix(1.06, 1, toCard)})`,
            opacity: toCard * cardFade,
            background: '#ffffff',
            borderRadius: 12,
            boxShadow: `0 0 0 1px rgba(22,24,29,0.07), 0 30px 60px -16px rgba(22,24,29,${0.3 - 0.15 * flyP})`,
            padding: '20px 24px',
            boxSizing: 'border-box',
            fontFamily: "'Inter Variable', sans-serif",
            zIndex: 30,
          }}
        >
          <div style={{ fontSize: 15, fontWeight: 600, color: '#555b68', display: 'flex', alignItems: 'center', gap: 8 }}>
            <span style={{ width: 9, height: 9, borderRadius: 5, background: '#c06a45' }} />
            Due tomorrow · → Platform migration
          </div>
          <div style={{ fontSize: 30, fontWeight: 620, color: '#16181d', marginTop: 12, letterSpacing: '-0.015em', whiteSpace: 'nowrap' }}>{note.title}</div>
        </div>
      )}

      <Headline t={t} eyebrow="Without Cockpit" text="A thought on the road|*slips away.*" enter={0.3} exit={4.6} x={120} y={370} width={560} />
      <Headline t={t} eyebrow="With Cockpit" text="Speak it|*while you drive.*" enter={5.3} exit={9.9} x={120} y={370} width={560} />
      <Headline t={t} eyebrow="With Cockpit" text="Kept, and tidied|*into a task.*" enter={13.3} exit={16.4} x={120} y={370} width={820} size={88} />
      <Headline t={t} text="Every thought kept, *ready to act on.*" enter={17.0} x={220} y={92} size={62} width={1600} />
    </AbsoluteFill>
  );
}

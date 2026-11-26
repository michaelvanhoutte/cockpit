import type { CSSProperties, ReactNode } from 'react';
import { AbsoluteFill, Easing, interpolate } from 'remotion';
import { clamp01, enter, useT, type Dir } from './style';

// Cockpit's palette, from docs/design-system.md. Halcyon Health wears the Teal theme, Personal the Violet.
export const C = {
  ground: '#e2e2df',
  well: '#f3f3f2',
  inkStrong: '#16181d',
  ink: '#3a3f4b',
  inkSoft: '#555b68',
  inkFaint: '#5a5f6d',
  teal: '#3f8f78',
  tealBar: '#327260',
  tealDeep: '#316f5d',
  tealTint: 'rgba(63,143,120,0.14)',
  violet: '#6f62b5',
  due: '#b58a2f',
  dueSoft: '#f6ead0',
  dueInk: '#6b5017',
  waiting: '#3a72c8',
  waitingTint: '#e3edfa',
  waitingInk: '#28518f',
  shadow: '0 14px 44px rgba(22,24,29,0.16), 0 2px 6px rgba(22,24,29,0.08)',
};

export const FONT = "'Inter Variable', Inter, system-ui, sans-serif";
export const HAND = "'Caveat', 'Comic Sans MS', cursive";

/* ---------- Scene shell: brings a scene in over the last one, and creeps the camera in. ---------- */

export function Scene({ dur, children, bg = C.ground, zoomFrom, zoomTo }: {
  dur: number;
  children: ReactNode;
  bg?: string;
  zoomFrom?: number;
  zoomTo?: number;
}) {
  const { frame, fps, s } = useT();
  const T = s.id === 'kinetic' ? 14 : 16;
  const t = clamp01(frame / T);
  const eased = Easing.out(Easing.cubic)(t);
  let outer: CSSProperties = {};
  if (s.transition === 'fade') outer = { opacity: eased };
  if (s.transition === 'push') outer = { transform: `translateX(${(1 - eased) * 100}%)` };
  if (s.transition === 'wipe') outer = { clipPath: `circle(${eased * 120}% at 50% 50%)` };
  const zf = zoomFrom ?? 1;
  const zt = zoomTo ?? 1 + s.drift;
  const z = interpolate(frame, [0, dur * fps], [zf, zt], {
    extrapolateRight: 'clamp',
    easing: Easing.inOut(Easing.quad),
  });
  return (
    <AbsoluteFill style={{ background: bg, fontFamily: FONT, ...outer }}>
      <AbsoluteFill style={{ transform: `scale(${z})`, transformOrigin: '50% 45%' }}>{children}</AbsoluteFill>
    </AbsoluteFill>
  );
}

/* ---------- Placing things ---------- */

export function At({ x, y, w, children, style }: { x: number; y: number; w?: number; children: ReactNode; style?: CSSProperties }) {
  return <div style={{ position: 'absolute', left: x, top: y, width: w, ...style }}>{children}</div>;
}

/** An element that enters at `at` seconds and, if `out` is given, leaves then. */
export function Enter({ at, x, y, w, dir = 'up', out, outDir, children, style }: {
  at: number;
  x: number;
  y: number;
  w?: number;
  dir?: Dir;
  out?: number;
  outDir?: 'up' | 'fade' | 'left';
  children: ReactNode;
  style?: CSSProperties;
}) {
  const { s, p, lin } = useT();
  const e = enter(s, p(at), dir);
  let leave: CSSProperties = {};
  if (out !== undefined) {
    const o = lin(out, 0.6);
    const dy = outDir === 'up' ? -60 * o : 0;
    const dx = outDir === 'left' ? -80 * o : 0;
    leave = { opacity: (e.opacity as number) * (1 - o), transform: `${e.transform ?? ''} translate(${dx}px, ${dy}px)` };
  }
  return (
    <div style={{ position: 'absolute', left: x, top: y, width: w, ...e, ...leave, ...style }}>{children}</div>
  );
}

/* ---------- Captions ---------- */

export function Caption({ text, at, until }: { text: string; at: number; until?: number }) {
  const { s, p, lin, frame, fps } = useT();
  const gone = until !== undefined ? lin(until, 0.4) : 0;
  if (gone >= 1) return null;
  const base: CSSProperties = {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 70,
    textAlign: 'center',
    fontSize: 50,
    color: C.inkStrong,
    letterSpacing: '-0.01em',
    opacity: 1 - gone,
  };
  if (s.caption === 'words') {
    const words = text.split(' ');
    return (
      <div style={{ ...base, fontWeight: 650 }}>
        {words.map((w, i) => {
          const q = p(at + i * 0.07);
          return (
            <span
              key={i}
              style={{
                display: 'inline-block',
                marginRight: '0.28em',
                opacity: clamp01(q * 2),
                transform: `translateY(${(1 - q) * 30}px) scale(${0.8 + 0.2 * q})`,
              }}
            >
              {w}
            </span>
          );
        })}
      </div>
    );
  }
  const q = p(at);
  if (s.caption === 'underline') {
    const u = lin(at + 0.4, 0.7);
    const width = Math.min(1500, text.length * 25);
    return (
      <div style={{ ...base, opacity: q * (1 - gone) }}>
        <div style={{ fontWeight: 500 }}>{text}</div>
        <svg width={width} height={22} style={{ display: 'block', margin: '2px auto 0' }}>
          <path
            d={`M 6 12 C ${width * 0.25} 4, ${width * 0.55} 20, ${width - 6} 9`}
            fill="none"
            stroke={C.teal}
            strokeWidth={5}
            strokeLinecap="round"
            pathLength={1}
            strokeDasharray={1}
            strokeDashoffset={1 - u}
          />
        </svg>
      </div>
    );
  }
  void frame;
  void fps;
  return (
    <div style={{ ...base, fontWeight: 500, opacity: q * (1 - gone), transform: `translateY(${(1 - q) * 18}px)` }}>
      {text}
    </div>
  );
}

/* ---------- Pointer ---------- */

export type Key = { at: number; x: number; y: number; click?: boolean };

export function Pointer({ keys, hideAt }: { keys: Key[]; hideAt?: number }) {
  const { p, lin, frame, fps } = useT();
  let x = keys[0].x;
  let y = keys[0].y;
  for (let i = 1; i < keys.length; i++) {
    const q = p(keys[i].at - 0.7, 0.7);
    x += (keys[i].x - x) * q;
    y += (keys[i].y - y) * q;
  }
  const show = lin(keys[0].at - 0.4, 0.3) * (hideAt !== undefined ? 1 - lin(hideAt, 0.3) : 1);
  const clicks = keys.filter((k) => k.click);
  return (
    <>
      {clicks.map((k, i) => {
        const r = interpolate(frame, [k.at * fps, (k.at + 0.45) * fps], [0, 1], {
          extrapolateLeft: 'clamp',
          extrapolateRight: 'clamp',
        });
        if (r <= 0 || r >= 1) return null;
        return (
          <div
            key={i}
            style={{
              position: 'absolute',
              left: k.x - 40 * r,
              top: k.y - 40 * r,
              width: 80 * r,
              height: 80 * r,
              borderRadius: '50%',
              border: `4px solid ${C.teal}`,
              opacity: 1 - r,
            }}
          />
        );
      })}
      <svg
        width={44}
        height={52}
        viewBox="0 0 22 26"
        style={{ position: 'absolute', left: x - 4, top: y - 2, opacity: show, filter: 'drop-shadow(0 3px 4px rgba(0,0,0,.25))' }}
      >
        <path d="M2 2 L2 21 L7 16.5 L10.5 24 L13.5 22.7 L10.2 15.4 L17 15.2 Z" fill="#fff" stroke={C.inkStrong} strokeWidth={1.6} strokeLinejoin="round" />
      </svg>
    </>
  );
}

/* ---------- Cockpit UI, faked ---------- */

export function Logo({ size = 30, tint = C.teal, light = '#f3f3f2' }: { size?: number; tint?: string; light?: string }) {
  const g = size * 0.12;
  const q = (size - g) / 2;
  const sq = (x: number, y: number, c: string) => (
    <rect x={x} y={y} width={q} height={q} rx={q * 0.28} fill={c} />
  );
  return (
    <svg width={size} height={size}>
      {sq(0, 0, light)}
      {sq(q + g, 0, light)}
      {sq(0, q + g, light)}
      {sq(q + g, q + g, tint)}
    </svg>
  );
}

export function TopBar({ active = 'Halcyon Health', dash }: { active?: string; dash?: string }) {
  const tabs = [
    { name: 'Halcyon Health', dot: C.teal },
    { name: 'Personal', dot: C.violet },
  ];
  return (
    <div style={{ position: 'absolute', left: 0, right: 0, top: 0 }}>
      <div
        style={{
          height: 74,
          background: 'linear-gradient(#2d2e35, #16181d)',
          display: 'flex',
          alignItems: 'center',
          gap: 18,
          padding: '0 36px',
          color: '#f3f3f2',
          fontSize: 26,
        }}
      >
        <Logo />
        <span style={{ fontWeight: 600, marginRight: 30 }}>Cockpit</span>
        {tabs.map((t) => (
          <span
            key={t.name}
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 10,
              padding: '10px 22px',
              borderRadius: '10px 10px 0 0',
              marginTop: 18,
              height: 38,
              background: t.name === active ? C.tealBar : 'transparent',
              opacity: t.name === active ? 1 : 0.7,
            }}
          >
            <span style={{ width: 12, height: 12, borderRadius: 6, background: t.dot }} />
            {t.name}
          </span>
        ))}
      </div>
      {dash && (
        <div style={{ height: 52, background: C.tealBar, display: 'flex', alignItems: 'flex-end', padding: '0 36px' }}>
          <span
            style={{
              background: C.ground,
              color: C.tealDeep,
              fontSize: 22,
              fontWeight: 600,
              padding: '10px 22px',
              borderRadius: '10px 10px 0 0',
            }}
          >
            {dash}
          </span>
        </div>
      )}
    </div>
  );
}

export function Well({ title, count, children, w, tone = C.tealDeep }: {
  title: string;
  count?: number;
  children: ReactNode;
  w?: number;
  tone?: string;
}) {
  return (
    <div style={{ width: w, background: C.well, borderRadius: 10, boxShadow: C.shadow, overflow: 'hidden' }}>
      <div
        style={{
          fontSize: 22,
          letterSpacing: '0.09em',
          textTransform: 'uppercase',
          color: tone,
          fontWeight: 650,
          padding: '16px 22px 12px',
          display: 'flex',
          justifyContent: 'space-between',
        }}
      >
        <span>{title}</span>
        {count !== undefined && <span style={{ color: C.inkFaint }}>{count}</span>}
      </div>
      {children}
    </div>
  );
}

export function Src({ name }: { name: string }) {
  const colour: Record<string, string> = { Gmail: '#b5483b', Teams: '#5b5fc7', Slack: '#7a4a7e', Note: C.inkSoft };
  return (
    <span
      style={{
        fontSize: 20,
        fontWeight: 600,
        color: colour[name] ?? C.inkSoft,
        border: `1.5px solid ${colour[name] ?? C.inkSoft}55`,
        borderRadius: 6,
        padding: '2px 8px',
        minWidth: 64,
        textAlign: 'center',
      }}
    >
      {name}
    </span>
  );
}

export function Row({ src, title, meta, right, flash = 0, last }: {
  src?: string;
  title: string;
  meta?: ReactNode;
  right?: ReactNode;
  flash?: number;
  last?: boolean;
}) {
  return (
    <div
      style={{
        display: 'flex',
        alignItems: 'center',
        gap: 16,
        padding: '20px 26px',
        borderTop: '1px solid rgba(22,24,29,0.08)',
        background: `rgba(63,143,120,${0.22 * flash})`,
        borderBottomLeftRadius: last ? 10 : 0,
      }}
    >
      {src && <Src name={src} />}
      <div style={{ flex: 1, minWidth: 0 }}>
        <div style={{ fontSize: 30, color: C.inkStrong, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{title}</div>
        {meta && <div style={{ fontSize: 22, color: C.inkFaint, marginTop: 4 }}>{meta}</div>}
      </div>
      {right}
    </div>
  );
}

export function Pill({ tone, children }: { tone: 'due' | 'waiting' | 'panel' | 'dup'; children: ReactNode }) {
  const t = {
    due: { bg: C.dueSoft, fg: C.dueInk, bd: C.due },
    waiting: { bg: C.waitingTint, fg: C.waitingInk, bd: C.waiting },
    panel: { bg: C.tealTint, fg: C.tealDeep, bd: C.teal },
    dup: { bg: '#fbe8ee', fg: '#8a3049', bd: '#a83f5c' },
  }[tone];
  return (
    <span
      style={{
        fontSize: 22,
        fontWeight: 600,
        background: t.bg,
        color: t.fg,
        border: `1.5px solid ${t.bd}`,
        borderRadius: 999,
        padding: '4px 14px',
        whiteSpace: 'nowrap',
      }}
    >
      {children}
    </span>
  );
}

export function Card({ title, children, w = 640, raw }: { title: string; children?: ReactNode; w?: number; raw?: boolean }) {
  return (
    <div style={{ width: w, background: '#fff', borderRadius: 12, boxShadow: C.shadow, padding: '26px 30px' }}>
      <div
        style={{
          fontSize: raw ? 34 : 42,
          fontWeight: raw ? 400 : 600,
          fontStyle: raw ? 'italic' : 'normal',
          color: raw ? C.inkSoft : C.inkStrong,
          lineHeight: 1.3,
        }}
      >
        {title}
      </div>
      {children && <div style={{ display: 'flex', gap: 12, marginTop: 18, alignItems: 'center', flexWrap: 'wrap' }}>{children}</div>}
    </div>
  );
}

export function Button({ children, primary, glow = 0 }: { children: ReactNode; primary?: boolean; glow?: number }) {
  return (
    <span
      style={{
        display: 'inline-block',
        fontSize: 30,
        fontWeight: 600,
        padding: '20px 40px',
        borderRadius: 12,
        background: primary ? C.teal : '#fff',
        color: C.inkStrong,
        border: primary ? 'none' : `2px solid ${C.inkSoft}55`,
        boxShadow: `${C.shadow}, 0 0 0 ${8 * glow}px rgba(63,143,120,${0.25 * glow})`,
      }}
    >
      {children}
    </span>
  );
}

/** The phone in the Car view: one big round button and a status line, dark for driving. */
export function PhoneCar({ status, timer, pulse, done }: { status: string; timer: string; pulse: number; done: number }) {
  return (
    <div
      style={{
        width: 400,
        height: 800,
        borderRadius: 56,
        background: '#0d0e11',
        padding: 16,
        boxShadow: '0 30px 60px rgba(22,24,29,.35)',
      }}
    >
      <div
        style={{
          width: '100%',
          height: '100%',
          borderRadius: 42,
          background: '#16181d',
          color: '#f3f3f2',
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'center',
          padding: '60px 0',
          boxSizing: 'border-box',
          gap: 40,
        }}
      >
        <div style={{ fontSize: 20, opacity: 0.6, letterSpacing: '0.1em' }}>CAR</div>
        <div style={{ fontSize: 30, fontWeight: 600 }}>{status}</div>
        <div style={{ fontSize: 22, opacity: 0.7 }}>{timer}</div>
        <div style={{ position: 'relative', width: 230, height: 230, marginTop: 40 }}>
          <div
            style={{
              position: 'absolute',
              inset: -30 * pulse,
              borderRadius: '50%',
              border: `3px solid rgba(63,143,120,${0.6 * (1 - pulse)})`,
            }}
          />
          <div
            style={{
              position: 'absolute',
              inset: 0,
              borderRadius: '50%',
              background: done > 0 ? C.teal : '#c0563f',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              fontSize: 80,
            }}
          >
            {done > 0 ? (
              <svg width="96" height="96" viewBox="0 0 24 24">
                <path d="M5 12.5 L10 17 L19 7" fill="none" stroke="#16181d" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round" pathLength={1} strokeDasharray={1} strokeDashoffset={1 - done} />
              </svg>
            ) : (
              <div style={{ width: 70, height: 70, borderRadius: 14, background: '#f3f3f2' }} />
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

/* ---------- Whiteboard and board ---------- */

const SW = {
  slate: { bg: '#e7eaf0', fg: '#3d4a5c', bd: '#7d8aa0' },
  teal: { bg: '#e0f0ec', fg: '#2f6b5e', bd: '#5fa593' },
  green: { bg: '#e6f0dc', fg: '#3f6a2a', bd: '#82ad66' },
  amber: { bg: '#f6ecd6', fg: '#7a5a1c', bd: '#c9a35a' },
};

const BOXES: { name: string; sw: keyof typeof SW; cards: string[] }[] = [
  { name: 'Prepare', sw: 'slate', cards: ['Freeze schema', 'Rollback plan'] },
  { name: 'Move the data', sw: 'teal', cards: ['Data check', 'Copy archive'] },
  { name: 'Switch traffic', sw: 'green', cards: ['Cutover window'] },
  { name: 'Go live', sw: 'amber', cards: ['Sign-off', 'Tell users'] },
];

export function Whiteboard({ w = 1680, reveal }: { w?: number; reveal: (i: number) => number }) {
  const bw = (w - 3 * 90 - 60) / 4;
  return (
    <div style={{ position: 'relative', width: w, height: 330, background: '#fbfbfa', borderRadius: 12, boxShadow: C.shadow }}>
      <div style={{ position: 'absolute', left: 28, top: 16, fontSize: 19, letterSpacing: '0.09em', fontWeight: 650, color: C.tealDeep }}>
        CUTOVER STORYLINE
      </div>
      {BOXES.map((b, i) => {
        const q = reveal(i);
        const sw = SW[b.sw];
        const x = 30 + i * (bw + 90);
        return (
          <div key={b.name}>
            <div
              style={{
                position: 'absolute',
                left: x,
                top: 60,
                width: bw,
                height: 240,
                background: sw.bg,
                border: `2px solid ${sw.bd}`,
                borderRadius: 10,
                opacity: q,
                transform: `scale(${0.94 + 0.06 * q})`,
              }}
            >
              <div style={{ fontSize: 22, fontWeight: 650, color: sw.fg, padding: '12px 16px' }}>{b.name}</div>
              {b.cards.map((c) => (
                <div
                  key={c}
                  style={{
                    margin: '8px 16px',
                    background: '#fff',
                    borderRadius: 8,
                    padding: '10px 14px',
                    fontSize: 20,
                    color: C.inkStrong,
                    boxShadow: '0 1px 3px rgba(22,24,29,.12)',
                  }}
                >
                  {c}
                </div>
              ))}
            </div>
            {i < 3 && (
              <svg
                style={{ position: 'absolute', left: x + bw + 6, top: 160, overflow: 'visible' }}
                width={78}
                height={40}
              >
                <path
                  d="M 2 20 L 70 20 M 58 10 L 70 20 L 58 30"
                  fill="none"
                  stroke={C.inkSoft}
                  strokeWidth={3}
                  strokeLinecap="round"
                  pathLength={1}
                  strokeDasharray={1}
                  strokeDashoffset={1 - reveal(i + 0.5)}
                />
                <text x={36} y={50} textAnchor="middle" fontSize={15} fill={C.inkFaint} opacity={reveal(i + 0.5)}>
                  Leads to
                </text>
              </svg>
            )}
          </div>
        );
      })}
    </div>
  );
}

export function Board({ w = 1680, reveal }: { w?: number; reveal: (i: number) => number }) {
  const cols = [
    { name: 'Building', cards: ['Call Jan about the rollback plan', 'Data check for the move'] },
    { name: 'In review', cards: ['Confirm the cutover window', 'Go-live sign-off list'] },
  ];
  return (
    <div style={{ width: w }}>
      <div style={{ fontSize: 19, letterSpacing: '0.09em', fontWeight: 650, color: C.tealDeep, margin: '0 0 12px 6px' }}>
        THIS WEEK'S PRIORITIES
      </div>
      <div style={{ display: 'flex', gap: 24 }}>
        {cols.map((c, ci) => (
          <div key={c.name} style={{ flex: 1, background: C.well, borderRadius: 10, boxShadow: C.shadow, padding: '14px 18px 18px' }}>
            <div style={{ fontSize: 20, fontWeight: 650, color: C.inkSoft, marginBottom: 10 }}>{c.name}</div>
            {c.cards.map((card, i) => {
              const q = reveal(ci * 2 + i);
              return (
                <div
                  key={card}
                  style={{
                    background: '#fff',
                    borderRadius: 8,
                    padding: '14px 18px',
                    fontSize: 22,
                    color: C.inkStrong,
                    marginTop: 10,
                    boxShadow: '0 1px 3px rgba(22,24,29,.12)',
                    opacity: q,
                    transform: `translateY(${(1 - q) * 20}px)`,
                  }}
                >
                  {card}
                </div>
              );
            })}
          </div>
        ))}
      </div>
    </div>
  );
}

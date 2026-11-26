// What the clips share: one of Cockpit's screens as the app drew it, the Car view as the app drew
// it on a phone, Cockpit's mark, and a finger's tap. Nothing of Cockpit is drawn here by hand:
// every screen is markup the capture scripts saved from the running app.
import { useLayoutEffect, useRef } from 'react';
import { IFrame, staticFile } from 'remotion';
import { SCREEN_H, SCREEN_W, states } from './screen';

export const appShadow =
  '0 0 0 1px rgba(22,24,29,0.08), 0 2px 4px rgba(22,24,29,0.04), 0 24px 60px -16px rgba(22,24,29,0.22), 0 70px 130px -40px rgba(22,24,29,0.2)';

export type Frame = { x: number; y: number; w: number; h: number };

/**
 * One of Cockpit's screens, from its HTML, placed at (x, y) and scaled by s. With `frame`, only
 * that rectangle of the picture shows, as a window with its own shadow: a tight cut of the screen
 * that leaves the rest of the picture for the headline.
 */
export function CockpitView({ html, x, y, s, rise = 1, opacity = 1, frame }: { html: string; x: number; y: number; s: number; rise?: number; opacity?: number; frame?: Frame }) {
  // Whole pixels, and flat once it has risen: a screen placed at fractions of a pixel, or kept as a
  // 3D layer, has its text and hairlines snap a little differently every frame, which reads as a shimmer.
  const rising = rise < 1;
  const px = Math.round(x);
  const py = Math.round(y + (1 - rise) * 520);
  const f = frame && { x: Math.round(frame.x), y: Math.round(frame.y), w: Math.round(frame.w), h: Math.round(frame.h) };
  const view = (
    <div
      style={{
        position: 'absolute',
        inset: 0,
        perspective: rising ? 2200 : undefined,
        perspectiveOrigin: '70% 40%',
        clipPath: f ? `inset(${f.y}px ${1920 - f.x - f.w}px ${1080 - f.y - f.h}px ${f.x}px round 12px)` : undefined,
      }}
    >
      <div
        style={{
          position: 'absolute',
          left: 0,
          top: 0,
          width: SCREEN_W,
          height: SCREEN_H,
          transformOrigin: '0 0',
          transform: rising ? `translate(${px}px, ${py}px) scale(${s}) rotateX(${(1 - rise) * 24}deg)` : `translate(${px}px, ${py}px) scale(${s})`,
          opacity,
          borderRadius: 10,
          overflow: 'hidden',
          boxShadow: appShadow,
        }}
      >
        <div style={{ width: SCREEN_W, height: SCREEN_H, pointerEvents: 'none', fontFamily: 'var(--font-sans)' }} dangerouslySetInnerHTML={{ __html: html }} />
      </div>
    </div>
  );
  if (!f) return view;
  return (
    <>
      <div style={{ position: 'absolute', left: f.x, top: f.y, width: f.w, height: f.h, borderRadius: 12, boxShadow: appShadow, opacity: opacity * rise }} />
      {view}
    </>
  );
}


/** Cockpit's mark: four rounded squares, the fourth in the Workspace's tint. */
export function Logo({ size = 24, tint = '#c06a45', ink = '#e4e5ea' }: { size?: number; tint?: string; ink?: string }) {
  return (
    <svg viewBox="0 0 32 32" width={size} height={size}>
      <rect x="3" y="3" width="12" height="12" rx="2.5" fill={ink} />
      <rect x="17" y="3" width="12" height="12" rx="2.5" fill={ink} />
      <rect x="3" y="17" width="12" height="12" rx="2.5" fill={ink} />
      <rect x="17" y="17" width="12" height="12" rx="2.5" fill={tint} />
    </svg>
  );
}

// ---------------------------------------------------------------- the real Car view on a phone

/** The page's size on the phone, and the status bar above it. */
export const PAGE_W = 390;
export const PAGE_H = 844;
const STATUS_H = 47;
const BEZEL = 14;
export const DEVICE_W = PAGE_W + BEZEL * 2;
export const DEVICE_H = PAGE_H + STATUS_H + BEZEL * 2;
/** The Car view's button centre on the device, measured off the capture. */
export const DEVICE_MIC = { x: BEZEL + 195, y: BEZEL + STATUS_H + 499 };

/**
 * The Car view as the app drew it on a phone (capture-states.mjs): ready, listening or captured.
 * The listening clock and the ring around the button are driven per frame here, since a
 * CSS animation would not keep time with the render.
 */
export function RealPhone({ phase, seconds, t }: { phase: 'idle' | 'listening' | 'captured'; seconds: number; t: number }) {
  let html = states.car[phase];
  if (phase === 'listening') {
    const ring = (t * 1.1) % 1;
    html = html
      .replace(/Listening · 0:\d\d/, `Listening · 0:${String(Math.floor(seconds)).padStart(2, '0')}`)
      .replace(/class="([^"]*)motion-safe:animate-ping([^"]*)"/, `style="transform:scale(${(1 + ring * 0.6).toFixed(3)});opacity:${(1 - ring).toFixed(3)}" class="$1$2"`);
  }
  return (
    <div style={{ width: DEVICE_W, height: DEVICE_H, borderRadius: 64, background: '#16181d', padding: BEZEL, boxSizing: 'border-box', boxShadow: appShadow }}>
      <div style={{ width: PAGE_W, height: PAGE_H + STATUS_H, borderRadius: 50, overflow: 'hidden', background: '#2d2e35', position: 'relative' }}>
        <div style={{ height: STATUS_H, display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '0 34px', color: '#fff', fontFamily: "'Inter Variable', sans-serif", fontSize: 15, fontWeight: 600 }}>
          <span>9:41</span>
          <span style={{ width: 112, height: 30, borderRadius: 16, background: '#000' }} />
          <span>5G ▮</span>
        </div>
        <PhonePage html={html} />
      </div>
    </div>
  );
}

/**
 * The page in a frame of its own, 390 wide: the app's layout reads the width of the window it is
 * in, so in the 1920-wide render it would lay out as on a desk. The frame loads the app's
 * stylesheet once; each render frame writes the page's markup into it.
 */
function PhonePage({ html }: { html: string }) {
  const ref = useRef<HTMLIFrameElement>(null);
  const current = useRef(html);
  current.current = html;
  // The markup last written into the frame's page: the browser serialises it back differently,
  // so the page's own innerHTML cannot say whether it changed.
  const written = useRef<{ body: HTMLElement | null; html: string }>({ body: null, html: '' });
  const write = () => {
    const body = ref.current?.contentDocument?.body ?? null;
    if (!body || (written.current.body === body && written.current.html === current.current)) return;
    body.innerHTML = current.current;
    written.current = { body, html: current.current };
  };
  useLayoutEffect(write);
  const doc = `<!doctype html><html><head><style>@font-face{font-family:'Inter Variable';src:url('${staticFile('inter.woff2')}') format('woff2');font-weight:100 900}html,body{margin:0}</style><link rel="stylesheet" href="${staticFile('app.css')}"></head><body></body></html>`;
  return <IFrame ref={ref} srcDoc={doc} onLoad={write} style={{ width: PAGE_W, height: PAGE_H, border: 0, display: 'block' }} />;
}


/** A fingertip's tap on a touch screen: a soft disc that presses in and rings out. */
export function Tap({ x, y, press, opacity = 1 }: { x: number; y: number; press: number; opacity?: number }) {
  return (
    <div style={{ position: 'absolute', left: x - 30, top: y - 30, width: 60, height: 60, opacity, zIndex: 50 }}>
      <div style={{ position: 'absolute', inset: 0, borderRadius: '50%', background: 'rgba(22,24,29,0.18)', border: '2px solid rgba(255,255,255,0.9)', transform: `scale(${1 - 0.18 * press})`, boxShadow: '0 4px 14px rgba(22,24,29,0.25)' }} />
      <div style={{ position: 'absolute', inset: -14, borderRadius: '50%', border: '2px solid rgba(22,24,29,0.3)', opacity: press, transform: `scale(${0.6 + press * 0.6})` }} />
    </div>
  );
}

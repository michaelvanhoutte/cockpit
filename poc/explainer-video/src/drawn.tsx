import type { CSSProperties, ReactNode } from 'react';
import { C, FONT, HAND } from './kit';
import { useT } from './style';

// The world of the problem: loose line drawings. Dashed outlines that fade in (calm, kinetic),
// or hand-drawn lines that draw themselves (sketch).

export function Defs() {
  return (
    <svg width={0} height={0} style={{ position: 'absolute' }}>
      <defs>
        <filter id="rough" x="-5%" y="-5%" width="110%" height="110%">
          <feTurbulence type="fractalNoise" baseFrequency="0.018" numOctaves={2} seed={4} />
          <feDisplacementMap in="SourceGraphic" scale={5} />
        </filter>
      </defs>
    </svg>
  );
}

/** Paths drawn in one SVG laid over the whole frame. `at` is when drawing starts, `dur` how long it takes. */
export function Drawing({ paths, at, dur = 1.2, stroke = C.inkSoft, width = 3.5, out }: {
  paths: string[];
  at: number;
  dur?: number;
  stroke?: string;
  width?: number;
  out?: number;
}) {
  const { s, p, lin } = useT();
  const gone = out !== undefined ? lin(out, 0.5) : 0;
  if (s.drawn === 'dashed') {
    const q = p(at, dur);
    return (
      <svg width={1920} height={1080} style={{ position: 'absolute', inset: 0, opacity: q * (1 - gone) }}>
        {paths.map((d, i) => (
          <path key={i} d={d} fill="none" stroke={stroke} strokeWidth={width - 0.5} strokeDasharray="14 10" strokeLinecap="round" />
        ))}
      </svg>
    );
  }
  return (
    <svg width={1920} height={1080} style={{ position: 'absolute', inset: 0, opacity: 1 - gone }}>
      <g filter="url(#rough)">
        {paths.map((d, i) => {
          const q = lin(at + (i * dur) / Math.max(paths.length, 1) / 2, dur);
          return (
            <g key={i}>
              <path d={d} fill="none" stroke={stroke} strokeWidth={width} strokeLinecap="round" strokeLinejoin="round" pathLength={1} strokeDasharray={1} strokeDashoffset={1 - q} />
              <path
                d={d}
                fill="none"
                stroke={stroke}
                strokeOpacity={0.35}
                strokeWidth={width * 0.6}
                strokeLinecap="round"
                transform="translate(2.5 -2)"
                pathLength={1}
                strokeDasharray={1}
                strokeDashoffset={1 - lin(at + 0.15 + (i * dur) / Math.max(paths.length, 1) / 2, dur)}
              />
            </g>
          );
        })}
      </g>
    </svg>
  );
}

export const rect = (x: number, y: number, w: number, h: number, r = 14) =>
  `M ${x + r} ${y} L ${x + w - r} ${y} Q ${x + w} ${y} ${x + w} ${y + r} L ${x + w} ${y + h - r} Q ${x + w} ${y + h} ${x + w - r} ${y + h} L ${x + r} ${y + h} Q ${x} ${y + h} ${x} ${y + h - r} L ${x} ${y + r} Q ${x} ${y} ${x + r} ${y}`;

export const ellipse = (cx: number, cy: number, rx: number, ry: number) =>
  `M ${cx - rx} ${cy} a ${rx} ${ry} 0 1 0 ${rx * 2} 0 a ${rx} ${ry} 0 1 0 ${-rx * 2} 0`;

export const line = (x1: number, y1: number, x2: number, y2: number) => `M ${x1} ${y1} L ${x2} ${y2}`;

/** Words in the drawn world: Inter in dashed styles, handwriting in sketch. */
export function Scribble({ x, y, at, children, size = 32, out, style }: {
  x: number;
  y: number;
  at: number;
  children: ReactNode;
  size?: number;
  out?: number;
  style?: CSSProperties;
}) {
  const { s, p, lin } = useT();
  const q = p(at, 0.6);
  const o = out !== undefined ? lin(out, 0.8) : 0;
  const hand = s.drawn === 'sketch';
  return (
    <div
      style={{
        position: 'absolute',
        left: x,
        top: y,
        fontFamily: hand ? HAND : FONT,
        fontSize: hand ? size * 1.3 : size,
        fontWeight: hand ? 600 : 400,
        color: C.inkSoft,
        whiteSpace: 'nowrap',
        opacity: q * (1 - o),
        transform: `translateY(${-90 * o}px)`,
        ...style,
      }}
    >
      {children}
    </div>
  );
}

/** A plain app window in the drawn world: a frame, a title, and lines standing for messages. */
export function DrawnWindow({ x, y, w, h, title, lines, at, out }: {
  x: number;
  y: number;
  w: number;
  h: number;
  title: string;
  lines: number;
  at: number;
  out?: number;
}) {
  const paths = [rect(x, y, w, h), line(x, y + 64, x + w, y + 64)];
  for (let i = 0; i < lines; i++) {
    const ly = y + 110 + i * 62;
    paths.push(line(x + 32, ly, x + w - 32 - ((i * 53) % 120), ly));
  }
  return (
    <>
      <Drawing paths={paths} at={at} dur={1.1} out={out} />
      <Scribble x={x + 28} y={y + 14} at={at + 0.3} size={28} out={out}>
        {title}
      </Scribble>
    </>
  );
}

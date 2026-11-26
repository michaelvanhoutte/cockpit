import { createContext, useContext, type CSSProperties } from 'react';
import { Easing, interpolate, spring, useCurrentFrame, useVideoConfig } from 'remotion';

export type StyleId = 'calm' | 'kinetic' | 'sketch';

export type StyleDef = {
  id: StyleId;
  name: string;
  blurb: string;
  /** How a problem's drawing appears: a dashed outline that fades in, or a line that draws itself. */
  drawn: 'dashed' | 'sketch';
  caption: 'fade' | 'words' | 'underline';
  /** How the next scene arrives over the last one. */
  transition: 'fade' | 'push' | 'wipe';
  /** How far the camera creeps in over a scene, as a scale. */
  drift: number;
};

export const STYLES: StyleDef[] = [
  {
    id: 'calm',
    name: 'A · Calm',
    blurb:
      'Slow eased moves, soft rises and cross-fades, a camera that creeps in. Problems are dashed outlines that fade in. Captions fade up.',
    drawn: 'dashed',
    caption: 'fade',
    transition: 'fade',
    drift: 0.05,
  },
  {
    id: 'kinetic',
    name: 'B · Kinetic',
    blurb:
      'Springy moves with a small overshoot, scenes pushed in from the right, captions popping in word by word. Same dashed problems, faster feel.',
    drawn: 'dashed',
    caption: 'words',
    transition: 'push',
    drift: 0,
  },
  {
    id: 'sketch',
    name: 'C · Sketch',
    blurb:
      'Problems are hand-drawn lines that draw themselves, with handwritten labels. Scenes open in a circle wipe; captions get a drawn underline.',
    drawn: 'sketch',
    caption: 'underline',
    transition: 'wipe',
    drift: 0.02,
  },
];

export const StyleCtx = createContext<StyleDef>(STYLES[0]);
export const useStyle = () => useContext(StyleCtx);

export const clamp01 = (v: number) => Math.max(0, Math.min(1, v));

/** Progress 0..1 of a move starting at `start` seconds (scene time), in this style's timing. */
export function prog(s: StyleDef, frame: number, fps: number, start: number, dur = 1): number {
  const f = frame - start * fps;
  if (f <= 0) return 0;
  if (s.id === 'kinetic') {
    return spring({ frame: f, fps, config: { damping: 11, stiffness: 170, mass: 0.8 } });
  }
  const d = (s.id === 'calm' ? 0.9 : 0.7) * dur * fps;
  return interpolate(f, [0, d], [0, 1], {
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
    easing: s.id === 'calm' ? Easing.bezier(0.45, 0, 0.2, 1) : Easing.out(Easing.cubic),
  });
}

/** Linear-ish progress for things that should not bounce (typing, fades out), in any style. */
export function lin(frame: number, fps: number, start: number, dur: number): number {
  return interpolate(frame, [start * fps, (start + dur) * fps], [0, 1], {
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
    easing: Easing.inOut(Easing.quad),
  });
}

export function useT() {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const s = useStyle();
  return {
    frame,
    fps,
    s,
    sec: frame / fps,
    p: (start: number, dur = 1) => prog(s, frame, fps, start, dur),
    lin: (start: number, dur: number) => lin(frame, fps, start, dur),
  };
}

export type Dir = 'up' | 'left' | 'right' | 'down' | 'none';

/** How an element looks part-way into its entrance, per style. */
export function enter(s: StyleDef, p: number, dir: Dir = 'up'): CSSProperties {
  const v =
    dir === 'up' ? [0, 1] : dir === 'down' ? [0, -1] : dir === 'left' ? [-1, 0] : dir === 'right' ? [1, 0] : [0, 0];
  if (s.id === 'kinetic') {
    return {
      opacity: clamp01(p * 2.5),
      transform: `translate(${v[0] * 140 * (1 - p)}px, ${v[1] * 70 * (1 - p)}px) scale(${0.88 + 0.12 * p})`,
    };
  }
  if (s.id === 'calm') {
    return { opacity: p, transform: `translate(${v[0] * 40 * (1 - p)}px, ${v[1] * 30 * (1 - p)}px)` };
  }
  return { opacity: p, transform: `scale(${0.96 + 0.04 * p})` };
}

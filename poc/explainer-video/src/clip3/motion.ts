import { Easing } from 'remotion';

export const FPS = 60;
export const W = 1920;
export const H = 1080;

/** Expo out: fast start, long soft landing. The default for anything arriving. */
export const out = Easing.bezier(0.16, 1, 0.3, 1);
/** Symmetric, for camera moves between two rests. */
export const inOut = Easing.bezier(0.65, 0, 0.35, 1);
/** Accelerates away, for anything leaving. */
export const away = Easing.bezier(0.7, 0, 0.84, 0);

/** 0 → 1 between seconds a and b, eased; clamped either side. */
export function k(t: number, a: number, b: number, ease: (x: number) => number = out): number {
  if (t <= a) return 0;
  if (t >= b) return 1;
  return ease((t - a) / (b - a));
}

export const mix = (a: number, b: number, p: number) => a + (b - a) * p;

/** A move through several keyed rests: [time, value] pairs, eased between each. */
export function keys(t: number, frames: [number, number][], ease: (x: number) => number = inOut): number {
  if (t <= frames[0][0]) return frames[0][1];
  for (let i = 1; i < frames.length; i++) {
    const [t1, v1] = frames[i];
    const [t0, v0] = frames[i - 1];
    if (t <= t1) return mix(v0, v1, k(t, t0, t1, ease));
  }
  return frames[frames.length - 1][1];
}

/** Speed of a keyed move at t, in units per second, for motion blur. */
export function speed(t: number, frames: [number, number][], ease?: (x: number) => number): number {
  const d = 1 / FPS;
  return Math.abs(keys(t + d, frames, ease) - keys(t - d, frames, ease)) / (2 * d);
}

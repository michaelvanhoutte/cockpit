import { AbsoluteFill, Sequence } from 'remotion';
import { Defs } from './drawn';
import { C, FONT } from './kit';
import {
  S10TheyReply, S11Close, S1Thought, S2Car, S3Tidy, S4Merge, S5Workspaces, S6Apps, S7Inbox, S8Board, S9Reply,
} from './scenes';
import { STYLES, StyleCtx, type StyleId } from './style';

export const FPS = 30;
/** Frames a scene stays under the next one while that one comes in. */
const OVERLAP = 16;

export const SCENES = [
  { act: 'Act 1 · Never lose a thought', name: 'The thought', dur: 8, C: S1Thought },
  { act: '', name: 'Say it in the car', dur: 10, C: S2Car },
  { act: '', name: 'Tidied and filed', dur: 10, C: S3Tidy },
  { act: '', name: 'Duplicates merge', dur: 10, C: S4Merge },
  { act: '', name: 'Work and home', dur: 7, C: S5Workspaces },
  { act: 'Act 2 · One list across every app', name: 'Every app its own list', dur: 13, C: S6Apps },
  { act: '', name: 'One Inbox', dur: 16, C: S7Inbox },
  { act: 'Act 3 · Status without syncing', name: 'The project', dur: 9, C: S8Board },
  { act: '', name: 'Reply in your mail app', dur: 10, C: S9Reply },
  { act: '', name: 'Their answer arrives', dur: 10, C: S10TheyReply },
  { act: 'Close', name: 'Try the demo', dur: 9, C: S11Close },
].reduce<{ act: string; name: string; dur: number; C: (p: { dur: number }) => JSX.Element; start: number }[]>(
  (acc, s) => {
    const prev = acc[acc.length - 1];
    acc.push({ ...s, start: prev ? prev.start + prev.dur : 0 });
    return acc;
  },
  [],
);

export const TOTAL_SECONDS = SCENES.reduce((n, s) => n + s.dur, 0);

export function Story({ styleId }: { styleId: StyleId }) {
  const s = STYLES.find((x) => x.id === styleId) ?? STYLES[0];
  return (
    <StyleCtx.Provider value={s}>
      <AbsoluteFill style={{ background: C.ground, fontFamily: FONT }}>
        <Defs />
        {SCENES.map((sc, i) => (
          <Sequence
            key={sc.name}
            from={sc.start * FPS}
            durationInFrames={sc.dur * FPS + (i < SCENES.length - 1 ? OVERLAP : 0)}
            name={sc.name}
          >
            <sc.C dur={sc.dur} />
          </Sequence>
        ))}
      </AbsoluteFill>
    </StyleCtx.Provider>
  );
}

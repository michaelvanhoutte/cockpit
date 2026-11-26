import { AbsoluteFill } from 'remotion';

/**
 * Conselit's ground, as conselit.be draws it: white, settling into the site's light band
 * (#f4f4f2) towards the bottom, with a faint warmth from the ochre accent in one corner.
 */
export function Backdrop({ t }: { t: number }) {
  const drift = Math.sin(t * 0.25) * 60;
  return (
    <AbsoluteFill
      style={{
        background: [
          `radial-gradient(1200px 800px at ${1650 + drift}px -120px, rgba(208,138,53,0.10) 0%, transparent 70%)`,
          'linear-gradient(180deg, #ffffff 0%, #fbfbfa 45%, #f4f4f2 100%)',
        ].join(','),
      }}
    />
  );
}

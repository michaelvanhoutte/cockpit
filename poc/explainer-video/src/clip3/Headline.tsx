import '@fontsource-variable/source-serif-4/wght.css';
import '@fontsource-variable/source-serif-4/wght-italic.css';
import { away, k, out } from './motion';

// Conselit's type, as conselit.be sets it: Source Serif 4 at 500 for headings, Inter for the rest.
export const DISPLAY = "'Source Serif 4 Variable', Georgia, serif";
const SANS = "'Inter Variable', system-ui, sans-serif";
/** Conselit's ochre where it is text (the site's eyebrow), and as a fill (its buttons). */
export const OCHRE_TEXT = '#9a5b14';
export const OCHRE = '#d08a35';

/**
 * One line of large type. Each word rises out of a mask, a few hundredths of a second after
 * the one before it, and leaves upward the same way. A "|" breaks the line; words between
 * asterisks are set in an italic serif in the accent colour.
 */
export function Headline({
  t,
  text,
  enter,
  exit = Infinity,
  x,
  y,
  size = 84,
  width = 1600,
  color = '#16181d',
  accent = OCHRE_TEXT,
  eyebrow,
}: {
  t: number;
  text: string;
  enter: number;
  exit?: number;
  x: number;
  y: number;
  size?: number;
  width?: number;
  color?: string;
  accent?: string;
  /** A small label above the line, in Inter and ochre, as conselit.be sets one above a heading. */
  eyebrow?: string;
}) {
  if (t < enter - 0.01 || t > exit + 1) return null;
  let on = false;
  const words = text
    .replaceAll('|', ' | ')
    .split(' ')
    .filter(Boolean)
    .map((raw) => {
      const starts = raw.startsWith('*');
      if (starts) on = true;
      const w = { text: raw.replaceAll('*', ''), accent: on };
      if (raw.endsWith('*')) on = false;
      return w;
    });
  return (
    <div
      style={{
        position: 'absolute',
        left: x,
        top: y,
        width,
        fontFamily: DISPLAY,
        fontSize: size,
        fontWeight: 500,
        letterSpacing: '-0.012em',
        lineHeight: 1.08,
        color,
        zIndex: 40,
      }}
    >
      {eyebrow && (
        <div
          style={{
            fontFamily: SANS,
            fontSize: Math.round(size * 0.27),
            fontWeight: 600,
            letterSpacing: 0,
            color: OCHRE_TEXT,
            marginBottom: size * 0.22,
            opacity: k(t, enter - 0.1, enter + 0.4) * (1 - k(t, exit, exit + 0.3)),
            transform: `translateY(${(1 - k(t, enter - 0.1, enter + 0.6, out)) * 14}px)`,
          }}
        >
          {eyebrow}
        </div>
      )}
      {words.map((w, i) => {
        if (w.text === '|') return <br key={i} />;
        const pin = k(t, enter + i * 0.05, enter + i * 0.05 + 0.8, out);
        const pout = k(t, exit + i * 0.03, exit + i * 0.03 + 0.42, away);
        const dy = (1 - pin) * 105 - pout * 105;
        const style = w.accent
          ? { fontStyle: 'italic', color: accent }
          : {};
        return (
          <span
            key={i}
            style={{
              display: 'inline-block',
              overflow: 'hidden',
              verticalAlign: 'bottom',
              paddingBottom: '0.14em',
              marginBottom: '-0.14em',
              paddingRight: w.accent ? '0.06em' : 0,
              marginRight: words[i + 1] && words[i + 1].text !== '|' ? '0.22em' : 0,
            }}
          >
            <span style={{ display: 'inline-block', transform: `translateY(${dy}%)`, ...style }}>{w.text}</span>
          </span>
        );
      })}
    </div>
  );
}

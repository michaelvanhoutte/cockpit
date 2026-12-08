/**
 * A small picture of what each kind of Panel looks like once it is filled,
 * drawn in the Add Panel window beside the kind's name and example ("Getting started: the Add Panel window's one-line descriptions do not show what each kind of Panel is for…",
 * issue 2191).
 *
 * **Drawn from the design system's names, never a colour of its own** (`One
 * token set`): fills and strokes are Tailwind classes over `styles.css`'s
 * tokens, so the same drawing is right in the light and the dark appearance
 * without a second set.
 *
 * **Each picture is a simplified Panel, not a screenshot.** The Panel frame,
 * the Item rows, the Section band and the whiteboard's boxes are the marks
 * the board itself draws, so what is chosen here is recognised when it
 * arrives. Decoration to the reader's eye, so it is hidden from a screen
 * reader: the name and the example beside it say everything.
 */
export type PictureKind = 'items' | 'filter' | 'whiteboard' | 'section';

/** A Panel's outer box, shared by the three pictures that are one. */
const FRAME = 'fill-surface stroke-shade/30';
const ROW = 'fill-shade/15';
const HEADING = 'fill-accent-deep';

function Rows({ x, y, count, wide = 62 }: { x: number; y: number; count: number; wide?: number }) {
  return (
    <>
      {Array.from({ length: count }, (_, row) => (
        <g key={row}>
          <circle cx={x + 3} cy={y + row * 10 + 3} r={2.5} className="fill-accent" />
          <rect x={x + 10} y={y + row * 10} width={wide - row * 9} height={6} rx={3} className={ROW} />
        </g>
      ))}
    </>
  );
}

export function PanelKindPicture({ kind, className }: { kind: PictureKind; className?: string }) {
  return (
    <svg viewBox="0 0 96 64" data-picture={kind} aria-hidden="true" focusable="false" className={className}>
      {kind === 'items' && (
        <>
          <rect x="4" y="4" width="88" height="56" rx="4" className={FRAME} strokeDasharray="2 2" />
          <rect x="12" y="11" width="34" height="5" rx="2.5" className={HEADING} />
          <Rows x={12} y={24} count={3} />
        </>
      )}

      {kind === 'filter' && (
        <>
          <rect x="4" y="4" width="88" height="56" rx="4" className={FRAME} strokeDasharray="2 2" />
          <rect x="12" y="10" width="34" height="5" rx="2.5" className={HEADING} />
          <rect x="50" y="8" width="30" height="9" rx="4.5" className="fill-accent-tint stroke-accent" />
          <rect x="56" y="11.5" width="18" height="2" rx="1" className="fill-accent-deep" />
          <Rows x={12} y={24} count={3} wide={44} />
          {/* Where each row came from, which is what a Filter shows that a Panel of Items does not. */}
          {[0, 1, 2].map((row) => (
            <rect key={row} x="72" y={24 + row * 10} width="12" height="6" rx="3" className="fill-accent-tint stroke-accent" />
          ))}
        </>
      )}

      {kind === 'whiteboard' && (
        <>
          <rect x="4" y="4" width="88" height="56" rx="4" className={FRAME} />
          <rect x="11" y="12" width="26" height="16" rx="3" className="fill-cat-teal-tint stroke-cat-teal" />
          <rect x="59" y="12" width="26" height="16" rx="3" className="fill-cat-amber-tint stroke-cat-amber" />
          <rect x="35" y="38" width="26" height="14" rx="3" className="fill-cat-violet-tint stroke-cat-violet" />
          <path d="M37 20 H59 M24 28 V45 H35 M72 28 V45 H61" fill="none" className="stroke-ink-soft" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
        </>
      )}

      {kind === 'section' && (
        <>
          <rect x="4" y="6" width="88" height="14" rx="2" className="fill-accent-tint stroke-accent" />
          <rect x="4" y="18" width="88" height="3" className="fill-accent-deep" />
          <rect x="12" y="11" width="30" height="4" rx="2" className={HEADING} />
          <rect x="4" y="28" width="42" height="30" rx="4" className={FRAME} strokeDasharray="2 2" />
          <rect x="50" y="28" width="42" height="30" rx="4" className={FRAME} strokeDasharray="2 2" />
          <Rows x={10} y={36} count={2} wide={22} />
          <Rows x={56} y={36} count={2} wide={22} />
        </>
      )}
    </svg>
  );
}

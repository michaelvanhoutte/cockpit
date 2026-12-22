import type { SourceLine } from '../itemLinks';

const ARROW = (
  <svg aria-hidden="true" width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
    <path d="M7 17L17 7M8 7h9v9" />
  </svg>
);

/** Filled, unlike the outlined fields below it; the text is mostly the theme's own ink, so it reads in light and dark alike. */
const LINK =
  'inline-flex h-[34px] flex-none items-center gap-1.5 rounded-md bg-accent/25 px-3 text-sm font-medium text-[color-mix(in_srgb,var(--color-accent)_25%,var(--color-ink-strong))] hover:bg-accent/35';

/** Where an Item came from and every way back to it (`itemLinks`), a line for each source. */
export function SourceLines({ lines }: { lines: readonly SourceLine[] }) {
  if (lines.length === 0) return null;
  return (
    <div data-source-lines="" className="mt-2 flex shrink-0 flex-col gap-1.5">
      {lines.map((line, at) => (
        <div key={at} data-source-line="" className="flex min-w-0 flex-wrap items-center gap-2">
          {/* The name gives way before a button moves to a line of its own, and is cut with an ellipsis. */}
          {line.name !== null && <span className="mr-0.5 min-w-0 max-w-max flex-[1_1_6rem] truncate text-[13px] text-ink-soft">{line.name}</span>}
          {line.links.map((link) => (
            <a key={link.href} href={link.href} target="_blank" rel="noopener noreferrer" className={LINK}>
              {link.words}
              {ARROW}
            </a>
          ))}
        </div>
      ))}
    </div>
  );
}

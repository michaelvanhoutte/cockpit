import * as Dialog from '@radix-ui/react-dialog';
import { Suspense, useEffect, useRef, useState, type MouseEvent } from 'react';
import {
  LazyRichDescription,
  NewerVersionIfStale,
  WhateverTheEditorDoes,
} from '../description/lazyEditor';
import { safeHref } from '../description/safeHref';

/**
 * The description on the Item's form: a formatted editor over Markdown, with
 * the Markdown itself one button away.
 *
 * **This component is the async boundary the budget requires.** The editor's
 * own file is 115KB compressed and the Markdown core it shares with a panel's
 * renderer another 21KB, against a 201KB gate the entry already spends 200KB of
 * (architecture, "Performance budgets"), so it is fetched only once a form is
 * open and never on the cold-open path. Everything here - the states, the
 * toggle, the fallback - exists because that fetch can be slow, and can fail.
 *
 * **The Markdown is what is stored, and the source view is what is stored.**
 * Not what the editor would re-print: the two differ until something is typed,
 * because parsing and re-printing normalises (`- ` becomes `* `, a table gets
 * padded). Showing the re-printed text would mean opening a form, touching
 * nothing, and finding the description had changed.
 */

/** Which of the two views is being shown, and why. */
type View = 'formatted' | 'source';

export interface DescriptionBoxProps {
  value: string;
  onChange: (markdown: string) => void;
  /** False while a save is in flight, when neither view may take a keystroke. */
  editable: boolean;
  /**
   * Changed by the caller to say the editor's value was replaced wholesale
   * rather than typed - a reading chosen for it, not a keystroke into it
   * ("Offer the other readings when a captured note says two things", issue
   * 297) - and folded into the same rebuild `generation` already does for the
   * Source-toggle case below, so the caller need not remount this component
   * itself. Remounting `DescriptionBox` from outside would also throw away
   * `view` and `failed`, which have nothing to do with which text is showing.
   */
  resetKey?: string | number;
  /** Where an image put into the formatted view is uploaded (`RichDescription`). */
  uploadImage?: (file: File) => { src: string; uploaded: Promise<void> };
  /**
   * On a phone's page for an Item: no heading, and *Source* in the toolbar's
   * own row, which scrolls sideways, rather than in a line of its own.
   */
  onAPage?: boolean;
  /**
   * Drawn to be read: the formatted text with no toolbar, box or Source, and
   * nothing in it editable. A tap on a link opens it in a new tab; a tap
   * anywhere else is `onReadingTap`, the way into editing.
   */
  reading?: boolean;
  onReadingTap?: () => void;
  /** Puts the cursor in the editor as soon as it is built. */
  focusWhenReady?: boolean;
  /** Offers *New section* on the toolbar, and where it goes (`RichDescription`). */
  newSection?: { place: 'top' | 'bottom'; heading: () => string } | undefined;
  /**
   * What the expanded view draws above the text, which is also what offers
   * *Expand* at all: the Item's title and status, as a form at a desk shows
   * them. A phone is never offered it.
   */
  expandable?: { title: string; status: string } | undefined;
  /** A narrow form (docked): the Sections outline is a menu above the text, as on a phone, not a column beside it. */
  compact?: boolean;
}

export function DescriptionBox({
  value,
  onChange,
  editable,
  resetKey,
  uploadImage,
  onAPage = false,
  reading = false,
  onReadingTap,
  focusWhenReady = false,
  newSection,
  expandable,
  compact = false,
}: DescriptionBoxProps) {
  const [view, setView] = useState<View>('formatted');
  const [failed, setFailed] = useState(false);
  /**
   * Bumped on the way back from the source view, and whenever the caller's
   * own `resetKey` changes - both are "the value underneath was replaced
   * wholesale", which is what rebuilds the editor. Milkdown owns its document
   * once it is made - feeding a new value into the same editor would fight
   * whoever is typing.
   */
  const [generation, setGeneration] = useState(0);
  /**
   * Skips the bump `resetKey` would otherwise cause on the very first render,
   * where there is nothing to reset - `resetKey` starting non-`undefined` is
   * the caller's own initial value, not a change.
   */
  const seenResetKey = useRef(resetKey);
  useEffect(() => {
    if (resetKey === seenResetKey.current) return;
    seenResetKey.current = resetKey;
    setGeneration((was) => was + 1);
  }, [resetKey]);

  /**
   * The description drawn as the whole window (issue 1960). The form's own
   * editor is taken down meanwhile and rebuilt from the text on the way back,
   * which is `onChange`'s latest word, so what was typed there is the form's
   * own unsaved edit.
   */
  const [expanded, setExpanded] = useState(false);
  const canExpand = !!expandable && !onAPage && !reading;
  const goBack = () => {
    setExpanded(false);
    setGeneration((was) => was + 1);
  };
  // A window narrowed to a phone, or a form docked, takes the full-window view down for good.
  useEffect(() => {
    if (expanded && !canExpand) setExpanded(false);
  }, [expanded, canExpand]);
  const isExpanded = expanded && canExpand && view === 'formatted' && !failed;

  const showing: View = failed && !reading ? 'source' : view;

  /** A tap in the read view: a link opens in a new tab, anything else is the way into editing. */
  const tapped = (event: MouseEvent<HTMLDivElement>) => {
    const target = event.target as HTMLElement;
    // The note about formatting has its own button, which is not a tap on the text.
    if (target.closest('[role=alert]')) return;
    // So has the Sections menu, which only moves around the text.
    if (target.closest('[data-outline]')) return;
    const link = target.closest('a[href]');
    event.preventDefault();
    event.stopPropagation();
    if (!link) return onReadingTap?.();
    const href = safeHref(link.getAttribute('href') ?? '');
    if (href) window.open(href, '_blank', 'noopener');
  };
  /** The text as it was stored, for the read view until the formatted version arrives, or if it never does. */
  const plain = <p className="whitespace-pre-wrap break-words text-sm text-ink">{value}</p>;

  const toggle = failed || reading ? null : (
    <button
      type="button"
      onClick={() => {
        if (view === 'source') setGeneration((was) => was + 1);
        setView(view === 'formatted' ? 'source' : 'formatted');
      }}
      className="shrink-0 rounded px-2 py-0.5 text-xs font-medium text-ink-soft hover:bg-accent-tint hover:text-accent-deep"
    >
      {view === 'formatted' ? 'Source' : 'Formatted'}
    </button>
  );
  /** Where the toolbar is not drawn - the source view, and the editor still on its way - *Source* has a row of its own. */
  const rowOfItsOwn = onAPage && toggle && (
    <div className="flex shrink-0 justify-end">{toggle}</div>
  );

  return (
    <div
      className={reading ? 'flex min-h-0 flex-1 flex-col text-sm text-ink' : 'flex min-h-0 flex-1 flex-col'}
      {...(reading ? { onClickCapture: tapped } : {})}
    >
      {reading ? null : onAPage ? (
        showing === 'source' && rowOfItsOwn
      ) : (
        <div className="flex shrink-0 items-center justify-between gap-2">
          <span className="text-xs font-semibold uppercase tracking-wide text-ink-faint">
            Description
          </span>
          {toggle}
        </div>
      )}

      {reading && failed ? (
        plain
      ) : isExpanded ? (
        <>
          <p className="mt-1 text-xs font-normal normal-case tracking-normal text-ink-faint">
            The description is open in the full window.
          </p>
          <Dialog.Root open onOpenChange={(open) => !open && goBack()}>
            <Dialog.Portal>
              <Dialog.Content
                aria-describedby={undefined}
                className="fixed inset-0 z-floating flex flex-col bg-surface"
              >
                <Dialog.Title className="sr-only">Notebook</Dialog.Title>
                <WhateverTheEditorDoes onFailure={() => setFailed(true)}>
                  <Suspense fallback={<Arriving value={value} />}>
                    <LazyRichDescription
                      initial={value}
                      onChange={onChange}
                      editable={editable}
                      uploadImage={uploadImage}
                      focusWhenReady
                      newSection={newSection}
                      outline="column"
                      expandedAs={{ ...expandable!, onBack: goBack }}
                      fill
                    />
                  </Suspense>
                </WhateverTheEditorDoes>
              </Dialog.Content>
            </Dialog.Portal>
          </Dialog.Root>
        </>
      ) : showing === 'source' ? (
        <textarea
          aria-label="Description"
          disabled={!editable}
          value={value}
          onChange={(event) => onChange(event.target.value)}
          // Fills whatever height the form has rather than a fixed row
          // count, the description's own resize handle having been folded
          // into the dialog's own once the two shared a box ("Give the
          // item's form more room, and put clutter out of the way", issue
          // 480).
          className="mt-1 min-h-0 flex-1 resize-none rounded-md border border-shade/10 bg-field px-3 py-2 font-mono text-sm font-normal normal-case tracking-normal text-ink outline-none focus:border-accent focus:ring-2 focus:ring-accent-soft/40"
        />
      ) : (
        // `RichDescription`'s own `fill` skips its usual border/background/
        // focus ring, on the assumption a caller asking for it already sits
        // inside a box of its own - not true here, which left the
        // formatted view boxless while the Source `textarea` right beside it
        // (above) kept its (found in review). Supplied here instead, so
        // `Arriving` below drops the matching border/background it used to
        // carry on its own rather than drawing two.
        <div
          className={
            reading
              ? 'flex min-h-0 flex-1 flex-col'
              : 'mt-1 flex min-h-0 flex-1 flex-col rounded-md border border-shade/10 bg-field focus-within:border-accent focus-within:ring-2 focus-within:ring-accent-soft/40'
          }
        >
          <WhateverTheEditorDoes onFailure={() => setFailed(true)}>
            <Suspense
              fallback={
                reading ? (
                  plain
                ) : (
                  <>
                    {rowOfItsOwn}
                    <Arriving value={value} />
                  </>
                )
              }
            >
              <LazyRichDescription
                key={generation}
                initial={value}
                onChange={onChange}
                editable={editable && !reading}
                uploadImage={uploadImage}
                endOfToolbar={onAPage ? toggle : undefined}
                focusWhenReady={focusWhenReady}
                newSection={newSection}
                outline={onAPage || compact ? 'menu' : 'column'}
                onExpand={canExpand ? () => setExpanded(true) : undefined}
                reading={reading}
                fill
              />
            </Suspense>
          </WhateverTheEditorDoes>
        </div>
      )}

      {failed && (
        <p role="alert" className="mt-1 shrink-0 text-xs font-normal normal-case tracking-normal text-over-ink">
          Formatting could not be loaded.{' '}
          {reading
            ? 'The description is shown as Markdown.'
            : 'The description is still here, as Markdown, and still saves.'}{' '}
          {/* Offered rather than taken, which is the difference between this and
              the gate around the whole window (components/Updating.tsx). That
              one reloads unasked because carrying on is actively wrong - it
              cannot read what the server says. Here carrying on works: the box
              below takes text and saves it, so reloading unasked would trade a
              description somebody is part-way through for a formatting bar. */}
          <NewerVersionIfStale />
        </p>
      )}
    </div>
  );
}

/**
 * The description while its editor is on the way: readable, and not yet
 * editable. Read-only rather than a working box, so the cursor is never taken
 * out of someone's hands by the editor arriving under it.
 */
function Arriving({ value }: { value: string }) {
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {/* Borderless: the formatted view's own box (above) now supplies it,
          which this sits inside of as the `Suspense` fallback - a border
          here too drew two. */}
      <textarea
        readOnly
        aria-label="Description"
        value={value}
        className="min-h-0 flex-1 resize-none rounded-md bg-shade/5 px-3 py-2 font-mono text-sm font-normal normal-case tracking-normal text-ink-soft outline-none"
      />
      {/* A status rather than a paragraph: it is a live region, so a screen
          reader is told the editor arrived rather than having to go and look. */}
      <p
        role="status"
        className="shrink-0 pt-1 text-xs font-normal normal-case tracking-normal text-ink-faint"
      >
        Formatting is on its way…
      </p>
    </div>
  );
}

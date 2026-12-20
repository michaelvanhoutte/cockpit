import { createContext, useContext, useEffect } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import { takesFiles } from '../attachmentQueue';

/**
 * Set where a window is drawn as a section of Settings (`SettingsModal.tsx`)
 * rather than as a dialog of its own: it keeps its content, takes the section's
 * name as its heading, and has no way out of its own - the modal around it is
 * the way out. `hold` is how a section with a change in flight stops that modal
 * closing, as `canClose` stops its own dialog.
 */
export const InSettings = createContext<{ heading: string; hold: (held: boolean) => void; goTo: (section: string) => void } | null>(null);

/**
 * The window a list of named things is managed in: the dashboards of a
 * workspace, and the workspaces of the account.
 *
 * **Over what you were doing, rather than instead of it.** Managing any of
 * these is a detour, so the screen behind stays where it was and closing puts
 * you back with nothing to reload ("Rename and delete a dashboard from a
 * dashboard settings page", issue 90, which is where the shape came from).
 *
 * **The workspaces moved in here from a page of their own**, and
 * the page is why this component exists. A page has to be reached without a
 * workspace, and the app shell has no state for that: the header lost the
 * workspace's colour, its Capture… control and the selected tab, so leaving a
 * workspace turned the chrome into something that read as a different app. The
 * shell is now only ever drawn inside a workspace, which is the one state it
 * has, and the account-level lists are drawn over it.
 *
 * Each used to write this dialog out on its own. What a window holds
 * differs; what a window *is* does not.
 */
export function ManageWindow({
  title,
  open,
  onClose,
  canClose = true,
  onEscapeKeyDown,
  returnFocusTo,
  ref,
  wide = false,
  tall = false,
  roomy = false,
  children,
}: {
  /** What is being managed, which is the whole of what this window is. */
  title: string;
  open: boolean;
  onClose: () => void;
  /**
   * False while a change is in flight, which is what stops Escape and a press
   * outside closing it: the refusal that might come back would have nowhere
   * left to appear.
   */
  canClose?: boolean;
  /**
   * Escape, where the window has something of its own open inside it that
   * should take the key first - a name being typed into a row. Radix listens
   * for the key on the document, above anything a field could stop, so the
   * window is where this is decided.
   */
  onEscapeKeyDown?: (event: KeyboardEvent) => void;
  /** The control it was opened from, which gets the focus back. */
  returnFocusTo?: HTMLElement | null | undefined;
  /**
   * The window itself, for a list that has to put the focus back on it - a
   * deleted row takes the menu the question was asked from with it, and the
   * focus would otherwise fall to the page behind.
   */
  ref?: React.Ref<HTMLDivElement>;
  /** Room for a list whose rows carry several facts - the users, with an address and a role each. */
  wide?: boolean;
  /**
   * As tall as the screen allows at a desk, rather than the 40rem a list
   * window stops at: Capture's form is about that tall on its own, so a row it
   * adds, such as a chosen Panel's chip, put a scroll bar on it.
   */
  tall?: boolean;
  /**
   * Ten rem wider than the 32rem a list window is, for Capture: its strip of flags,
   * due date, Aa, mic and the EN/NL tag stays one row at a desk, with the time recorded beside the mic ("Dictation: Whisper writes spoken Dutch or English as gibberish in another language", issue 2076).
   */
  roomy?: boolean;
  children: React.ReactNode;
}) {
  const inSettings = useContext(InSettings);
  const hold = inSettings?.hold;
  useEffect(() => {
    if (!hold) return;
    hold(!canClose);
    return () => hold(false);
  }, [hold, canClose]);
  if (inSettings) {
    return open ? (
      <section ref={ref} tabIndex={-1} className="flex min-h-0 flex-1 flex-col outline-none">
        <h3 className="text-base font-semibold">{inSettings.heading}</h3>
        {children}
      </section>
    ) : null;
  }
  return (
    <Dialog.Root open={open} onOpenChange={(nowOpen) => !nowOpen && canClose && onClose()}>
      <Dialog.Portal>
        {/* A file let go outside whatever this window holds is kept from the
            browser, which would otherwise navigate away to open it - the
            same guard the Item form's own overlay carries. */}
        <Dialog.Overlay
          className="fixed inset-0 z-floating bg-scrim/30"
          onDragOver={(event) => {
            if (takesFiles(event)) event.preventDefault();
          }}
          onDrop={(event) => {
            if (takesFiles(event)) event.preventDefault();
          }}
        />
        <Dialog.Content
          data-sheet=""
          ref={ref}
          // The title is the whole of what this is, so there is no separate
          // description to point at. Radix asks for the attribute to be
          // undefined rather than absent when a dialog genuinely has none.
          aria-describedby={undefined}
          {...(onEscapeKeyDown ? { onEscapeKeyDown } : {})}
          onCloseAutoFocus={(event) => {
            if (!returnFocusTo) return;
            event.preventDefault();
            returnFocusTo.focus();
          }}
          // Near the top on a phone rather than centred on it: renaming opens
          // the keyboard over the bottom half of the screen, and a dialog
          // centred on a 667px screen has its buttons behind it. The list
          // scrolls inside the window rather than growing past the screen,
          // because an account may hold plenty of workspaces. On a phone it can
          // reach both ends of the screen, so both the 16px it starts at and
          // the height it may grow to are measured inside the screen's own
          // edges (styles.css, `--edge-top`).
          className={`fixed z-floating left-1/2 top-[calc(1rem_+_var(--edge-top))] flex max-h-[calc(100dvh_-_2rem_-_var(--edge-top)_-_var(--edge-bottom))] -translate-x-1/2 flex-col rounded-lg border border-shade/10 bg-surface p-5 shadow-lg md:top-1/2 md:-translate-y-1/2 ${wide ? 'w-[min(48rem,calc(100vw-2rem))] md:max-h-[min(52rem,calc(100dvh-4rem))]' : `${roomy ? 'w-[min(42rem,calc(100vw-2rem))]' : 'w-[min(32rem,calc(100vw-2rem))]'} ${tall ? 'md:max-h-[calc(100dvh-4rem)]' : 'md:max-h-[min(40rem,calc(100dvh-8rem))]'}`}`}
        >
          <Dialog.Title className="text-base font-semibold">{title}</Dialog.Title>
          {children}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

/** The way out, in the same place in all three windows. */
export function CloseWindow({ disabled, label = 'Done' }: { disabled?: boolean; label?: string }) {
  if (useContext(InSettings)) return null;
  return (
    <div data-sheet-actions="" className="flex justify-end pt-4">
      <Dialog.Close
        disabled={disabled}
        className="shrink-0 rounded-md border border-shade/10 px-3 py-1.5 text-sm text-ink-soft hover:bg-accent-tint hover:text-accent-deep disabled:opacity-50"
      >
        {label}
      </Dialog.Close>
    </div>
  );
}

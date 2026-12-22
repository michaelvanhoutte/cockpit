import { useEffect, useRef, useState, type ReactNode } from 'react';
import {
  Editor,
  commandsCtx,
  defaultValueCtx,
  editorViewCtx,
  editorViewOptionsCtx,
  rootCtx,
  serializerCtx,
} from '@milkdown/core';
import {
  linkSchema,
  toggleEmphasisCommand,
  toggleLinkCommand,
  toggleStrongCommand,
  updateLinkCommand,
  wrapInBulletListCommand,
  wrapInOrderedListCommand,
} from '@milkdown/preset-commonmark';
import { history } from '@milkdown/plugin-history';
import { $prose, callCommand } from '@milkdown/utils';
import { keymap } from '@milkdown/prose/keymap';
import { Plugin, PluginKey } from '@milkdown/prose/state';
import type { EditorView } from '@milkdown/prose/view';
import { insertNewSection, type NewSectionPlace } from './newSection';
import { currentSection, outlineOf, type OutlineEntry } from './outline';
import { SHOWN, imagesFromTheDevice, putImages, type UploadImage } from './images';
import { safeHref } from './safeHref';
import { openLinks } from './openLinks';
import { descriptionSyntax } from './syntax';
import { DESCRIPTION_TEXT_CLASS } from './textClass';
import './description.css';

/** Where a request for a link's address is parked while it is being typed. */
interface Asking {
  href: string;
  refused: boolean;
}

/**
 * The five things the toolbar makes, and the key each answers to.
 *
 * Milkdown binds bold and italic to the same two, and binds the lists to
 * `Mod-Alt-7` and `Mod-Alt-8`, which nothing else does; link it does not bind
 * at all. The three that differ are re-bound below to what every other editor
 * uses, so the shortcut a person already knows is the one that works.
 */
const KEY_FOR = {
  bold: 'Mod-b',
  italic: 'Mod-i',
  link: 'Mod-k',
  'bullet list': 'Mod-Shift-8',
  'numbered list': 'Mod-Shift-7',
} as const;

type Formatting = keyof typeof KEY_FOR;

const COMMAND_FOR = {
  bold: toggleStrongCommand,
  italic: toggleEmphasisCommand,
  'bullet list': wrapInBulletListCommand,
  'numbered list': wrapInOrderedListCommand,
} as const;

/**
 * Whether the main button or a finger is down anywhere, noted before anything it lands on can move the focus. A right-click is
 * left out: its menu can take the release, so the press would never end.
 */
let pointerHeld = false;
if (typeof document !== 'undefined') {
  document.addEventListener('pointerdown', (event) => (pointerHeld = event.button === 0), true);
  for (const end of ['pointerup', 'pointercancel']) document.addEventListener(end, () => (pointerHeld = false), true);
}

export interface RichDescriptionProps {
  /** The Markdown to start from. Read once: after that the document is the editor's. */
  initial: string;
  onChange: (markdown: string) => void;
  editable: boolean;
  /**
   * What this editor is called, for the box and the toolbar beside it, so a
   * screen reader says which box the cursor is in.
   */
  label?: string;
  /**
   * Whether the toolbar is drawn at all. A description's is always there, being
   * on a form somebody opened to edit.
   */
  toolbar?: boolean;
  /**
   * Whether to fill what it is in rather than sit in a box of its own: the
   * caller draws the box, as the Item's form and the capture note do, and a
   * second border inside it reads as an editor stuck to the top of it.
   */
  fill?: boolean;
  /**
   * Where an image put into the text goes, which is what offers images at all:
   * the button, and a paste or drop of an image file. An Item's description
   * passes one; a capture note has no Item yet to attach to, and leaves pasted
   * and dropped files to the editor, which does nothing with them.
   */
  uploadImage?: UploadImage | undefined;
  /**
   * What ends the toolbar's row, and that the row scrolls sideways rather than
   * wrapping: a phone's page for an Item holds the whole toolbar, with *Source*
   * at its end, in one row.
   */
  endOfToolbar?: ReactNode;
  /** Puts the cursor in the text as soon as the editor is built, for a tap that asked to write there. */
  focusWhenReady?: boolean;
  /**
   * What offers *New section* ("Description notebook: today's notes need a
   * heading typed by hand", issue 1959): where the heading goes, and the words
   * it carries, asked for when the button is pressed so a form left open past
   * midnight dates it by the day it is pressed.
   */
  newSection?: { place: NewSectionPlace; heading: () => string } | undefined;
  /** A plain tap on a link opens it, where there is no key to hold: a phone's page for an Item. */
  tapOpensLinks?: boolean;
  /**
   * Lists the description's headings once there are two ("Description
   * notebook: a long description has no room to write and no way to jump
   * between sections", issue 1960): `column` beside the text, `menu` above it.
   */
  outline?: 'column' | 'menu' | undefined;
  /** Offers *Expand* at the end of the toolbar, which the caller answers by drawing `expandedAs` in the window. */
  onExpand?: (() => void) | undefined;
  /**
   * Drawn as the whole window rather than in a form: the Item's title and
   * status ahead of the toolbar, *Back to form* at its end, and the text a
   * centred column with the outline beside it.
   */
  expandedAs?: { title: string; status: string; onBack: () => void } | undefined;
}

/**
 * The formatted view of a description: Milkdown over ProseMirror over remark,
 * chosen on measured chunk size and measured round-trip fidelity
 * (docs/rich-text-options.md, "What the spike found").
 *
 * **This module is the lazy chunk.** It is the largest thing this app fetches -
 * 115KB compressed, against a 201KB budget the entry already spends most of -
 * so nothing on the cold-open path may import it. One thing may, and only
 * through `React.lazy`: `DescriptionBox`, for an item's description.
 *
 * What it may contain is `descriptionSyntax`, which is wider than this toolbar
 * on purpose - see that module.
 */
export default function RichDescription({
  initial,
  onChange,
  editable,
  label = 'Description',
  toolbar = true,
  fill = false,
  uploadImage,
  endOfToolbar,
  focusWhenReady = false,
  newSection,
  tapOpensLinks = false,
  outline,
  onExpand,
  expandedAs,
}: RichDescriptionProps) {
  const host = useRef<HTMLDivElement>(null);
  const editor = useRef<Editor | null>(null);
  const imageInput = useRef<HTMLInputElement>(null);
  /** What went wrong putting images in, said under the toolbar until the next attempt. */
  const [imageTrouble, setImageTrouble] = useState('');
  // The toolbar is drawn before the editor is built, and every one of its
  // buttons runs a command against that editor. Without this they are live
  // controls that quietly do nothing for as long as the build takes.
  const [ready, setReady] = useState(false);
  const [asking, setAsking] = useState<Asking | null>(null);
  /** The headings the outline lists, kept as the document changes. */
  const [headings, setHeadings] = useState<OutlineEntry[]>([]);
  /** Which of them is in view, and the one a click chose while the page is still moving to it. */
  const [current, setCurrent] = useState(0);
  const chosen = useRef<number | null>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const [writing, setWriting] = useState(false);
  const unsettle = useRef(() => {});
  useEffect(() => () => unsettle.current(), []);
  /** Shows or hides the row, once a press under way has ended: the row coming or going moves what is under it. The last word counts. */
  const settleWriting = (next: boolean) => {
    unsettle.current();
    const held = pointerHeld;
    if (next && !held) {
      setWriting(true);
      return;
    }
    let timer: ReturnType<typeof setTimeout> | undefined;
    const ends = ['pointerup', 'pointercancel'] as const;
    const ended = () => {
      for (const end of ends) document.removeEventListener(end, ended, true);
      // After the click the press makes.
      timer = setTimeout(() => setWriting(next));
    };
    unsettle.current = () => {
      clearTimeout(timer);
      for (const end of ends) document.removeEventListener(end, ended, true);
    };
    if (held) for (const end of ends) document.addEventListener(end, ended, true);
    else ended();
  };
  const headingsRead = useRef((_doc: Parameters<typeof outlineOf>[0]) => {});
  headingsRead.current = (doc) => {
    const next = outlineOf(doc);
    setHeadings((was) =>
      was.length === next.length && was.every((e, i) => e.text === next[i]!.text && e.level === next[i]!.level && e.depth === next[i]!.depth && e.pos === next[i]!.pos)
        ? was
        : next,
    );
  };

  /**
   * The current handlers, reached from an editor that is built once. Rebuilding
   * it to pick up a new render's closures would throw away the document in it.
   */
  const tapOpens = useRef(tapOpensLinks);
  tapOpens.current = tapOpensLinks;
  const changed = useRef(onChange);
  changed.current = onChange;
  const askForAnAddress = useRef(() => {});
  askForAnAddress.current = () =>
    setAsking({ href: hrefUnderTheCursor(editor.current) ?? '', refused: false });
  /** False once the editor is taken down, so an upload ending after it draws nothing anywhere. */
  const alive = useRef(true);
  const putIn = useRef<((view: EditorView, files: File[], at?: number) => void) | null>(null);
  putIn.current = uploadImage
    ? (view, files, at) =>
        void putImages(view, files, at, uploadImage, setImageTrouble, () => !alive.current)
    : null;

  useEffect(() => {
    let live = true;
    alive.current = true;
    const root = host.current;
    if (!root) return;

    void Editor.make()
      .config((ctx) => {
        ctx.set(rootCtx, root);
        ctx.set(defaultValueCtx, initial);
        ctx.update(editorViewOptionsCtx, (was) => ({
          ...was,
          attributes: {
            'aria-label': label,
            role: 'textbox',
            'aria-multiline': 'true',
            class: DESCRIPTION_TEXT_CLASS,
          },
        }));
      })
      .use(descriptionSyntax)
      .use(history)
      // Every change, as it happens, and not on a timer.
      //
      // `@milkdown/plugin-listener` is the obvious way to do this and is
      // **wrong here**: it debounces by 200ms and cancels what is pending when
      // the editor is destroyed, so pressing bold and then Source - or bold and
      // then Save - inside that window loses the formatting silently. The
      // browser walk found it, twice.
      //
      // The cost is one serialisation per keystroke rather than one per pause.
      // A description is capped at 60,000 characters, where that is a few
      // milliseconds; if it ever reads as lag, the answer is to read the
      // editor when Save and the source view ask rather than to put the timer
      // back.
      .use(
        $prose(
          (ctx) =>
            new Plugin({
              key: new PluginKey('cockpit-description-changed'),
              // Seeded with the document the editor opened on, so what is
              // reported is what somebody did and never the tidying the parse
              // itself performs. Reporting that would mean opening a form,
              // touching nothing, pressing Save, and rewriting the description.
              view: (view) => {
                let last = view.state.doc;
                headingsRead.current(last);
                return {
                  update: (updated) => {
                    if (last.eq(updated.state.doc)) return;
                    last = updated.state.doc;
                    headingsRead.current(last);
                    changed.current(ctx.get(serializerCtx)(updated.state.doc));
                  },
                };
              },
            }),
        ),
      )
      .use(
        $prose((ctx) =>
          keymap({
            'Mod-k': () => {
              askForAnAddress.current();
              return true;
            },
            'Mod-Shift-8': () => ctx.get(commandsCtx).call(wrapInBulletListCommand.key),
            'Mod-Shift-7': () => ctx.get(commandsCtx).call(wrapInOrderedListCommand.key),
          }),
        ),
      )
      .use($prose(() => imagesFromTheDevice))
      // Ctrl+click and middle-click open a link in a new tab; see openLinks.
      .use($prose(() => openLinks({ modifier: modifierName, tapOpens: () => tapOpens.current })))
      // A file pasted or dropped into the text, where this editor takes images
      // at all. A clipboard holding the file beside the HTML a browser copied
      // with it gets the file and not the HTML: the HTML's `<img>` points at
      // somewhere else's copy.
      .use(
        $prose(
          () =>
            new Plugin({
              key: new PluginKey('cockpit-description-files'),
              props: {
                handlePaste: (view, event) => {
                  const files = Array.from(event.clipboardData?.files ?? []);
                  if (!putIn.current || files.length === 0) return false;
                  putIn.current(view, files);
                  return true;
                },
                handleDrop: (view, event, _slice, moved) => {
                  const files = Array.from(event.dataTransfer?.files ?? []);
                  if (!putIn.current || moved || files.length === 0) return false;
                  let at: number | undefined;
                  try {
                    at = view.posAtCoords({ left: event.clientX, top: event.clientY })?.pos;
                  } catch {
                    // Nowhere to measure from - jsdom has no layout - so the
                    // cursor it is.
                  }
                  putIn.current(view, files, at);
                  return true;
                },
              },
            }),
        ),
      )
      .create()
      .then((made) => {
        if (!live) {
          void made.destroy();
          return;
        }
        editor.current = made;
        setReady(true);
      });

    return () => {
      live = false;
      alive.current = false;
      void editor.current?.destroy();
      editor.current = null;
    };
    // Built once. `initial` is a starting value and `onChange` is reached
    // through a ref, so neither may rebuild the editor; a new starting value
    // arrives as a new `key` from DescriptionBox instead.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /**
   * Closed while a save is in flight, for the reason the other boxes are: what
   * is sent is worked out before the round trip, so anything typed during it
   * would be lost when the form closes.
   *
   * **`ready` is a dependency because the editor is built asynchronously.**
   * Without it this runs once against a `null` editor and never again, so an
   * editor built while a save was already in flight - press Save from the
   * source view, then Formatted - came up writable, which is the case the rule
   * above exists for.
   */
  useEffect(() => {
    editor.current?.action((ctx) => ctx.get(editorViewCtx).setProps({ editable: () => editable }));
    // And the address being typed is given up rather than hidden. Kept, it
    // comes back when the save fails - half-written, and taking the cursor off
    // the message saying the save failed, which is the one thing on the form
    // worth reading at that moment.
    if (!editable) setAsking(null);
  }, [editable, ready]);

  useEffect(() => {
    if (ready && focusWhenReady) focusTheEditor(editor.current);
    // Asked for when the editor is made, not each time the caller re-renders.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready]);

  /**
   * Escape gives up the address being typed, and nothing else.
   *
   * **On `window`, in the capture phase, which is the only place this works.**
   * The form is a Radix dialog, and Radix listens for Escape on the *document*
   * in the capture phase - so it runs before anything inside the dialog sees
   * the key, and neither `preventDefault` nor `stopPropagation` from the input
   * reaches it. The capture phase starts at the window, one step earlier.
   * Without this, Escape out of a link's address closes the form and throws the
   * whole description away; the browser walk went red for exactly that.
   */
  useEffect(() => {
    if (!asking) return;
    const giveUpTheAddress = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.stopPropagation();
      setAsking(null);
      focusTheEditor(editor.current);
    };
    window.addEventListener('keydown', giveUpTheAddress, true);
    return () => window.removeEventListener('keydown', giveUpTheAddress, true);
  }, [asking]);

  const shown = outline && headings.length >= 2 ? headings : null;

  /** The heading in view, worked out from where each is drawn whenever anything scrolls. */
  useEffect(() => {
    if (!shown || !ready) return;
    const measure = () => {
      editor.current?.action((ctx) => {
        const view = ctx.get(editorViewCtx);
        const scroller = scrollerOf(host.current);
        const line = (scroller === document.scrollingElement ? 0 : scroller.getBoundingClientRect().top) + READING_LINE_PX;
        const tops = shown.map(({ pos }) => {
          const drawn = view.nodeDOM(pos);
          return drawn instanceof HTMLElement ? drawn.getBoundingClientRect().top : Infinity;
        });
        setCurrent(currentSection(tops, line));
      });
    };
    const onScroll = (event: Event) => {
      // Only the page or an ancestor of the text moves what is in view.
      const from = event.target;
      if (from !== document && !(from instanceof Node && host.current && from.contains(host.current))) return;
      if (chosen.current === null) measure();
    };
    // Whoever scrolls by hand takes the page back from the heading a click chose.
    const takeBack = () => {
      chosen.current = null;
    };
    measure();
    window.addEventListener('scroll', onScroll, true);
    for (const type of ['wheel', 'touchmove', 'keydown', 'pointerdown']) {
      window.addEventListener(type, takeBack, { capture: true, passive: true });
    }
    return () => {
      window.removeEventListener('scroll', onScroll, true);
      for (const type of ['wheel', 'touchmove', 'keydown', 'pointerdown']) {
        window.removeEventListener(type, takeBack, true);
      }
    };
  }, [shown, ready]);

  const goTo = (index: number) => {
    const entry = shown?.[index];
    if (!entry) return;
    editor.current?.action((ctx) => {
      const drawn = ctx.get(editorViewCtx).nodeDOM(entry.pos);
      if (drawn instanceof HTMLElement) drawn.scrollIntoView({ block: 'start' });
    });
    chosen.current = index;
    setCurrent(index);
    setMenuOpen(false);
  };

  const apply = (command: Formatting) => {
    if (command === 'link') {
      askForAnAddress.current();
      return;
    }
    editor.current?.action(callCommand(COMMAND_FOR[command].key));
    focusTheEditor(editor.current);
  };

  const makeTheLink = () => {
    if (!asking) return;
    const href = safeHref(asking.href);
    if (!href) {
      setAsking({ ...asking, refused: true });
      return;
    }
    setAsking(null);
    // A link already there is *updated*, not toggled. `toggleLinkCommand` is
    // ProseMirror's `toggleMark`, which decides add-or-remove from whether the
    // range carries the mark at all and never looks at the address - so on a
    // selection that is already a link it removes the link and drops the new
    // address on the floor.
    const already = hrefUnderTheCursor(editor.current) !== null;
    editor.current?.action(
      callCommand(already ? updateLinkCommand.key : toggleLinkCommand.key, { href }),
    );
    focusTheEditor(editor.current);
  };

  return (
    <div
      // Whether the caret, or one of the toolbar's own controls, has the focus: what a phone's page draws the toolbar by (styles.css).
      data-writing={writing ? '' : undefined}
      onFocus={(event) => {
        // The Sections menu is no writing: the row coming for it would move it from under the press.
        if ((event.target as Element).closest('[data-outline]')) return;
        settleWriting(true);
      }}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) settleWriting(false);
      }}
      className={
        fill
          ? 'flex min-h-0 flex-1 flex-col'
          : 'mt-1 rounded-md border border-shade/10 bg-field focus-within:border-accent focus-within:ring-2 focus-within:ring-accent-soft/40'
      }
    >
      {toolbar && (
        <div
          role="toolbar"
          // Unqualified, and it can be: a description's form is modal, and a
          // panel's toolbar is drawn only while somebody is writing in that
          // panel - so there is never a second one on the screen to tell it
          // apart from.
          aria-label="Formatting"
          // On a phone's page the row is there only while writing (styles.css), so a press must not take the caret out of
          // the text: the row would be gone before the press counted.
          onMouseDown={endOfToolbar ? (event) => event.preventDefault() : undefined}
          className={`flex gap-1 border-b border-shade/10 ${
            expandedAs ? 'bg-shade/5 px-6 py-2.5' : 'px-2 py-1.5'
          } ${endOfToolbar ? 'items-center overflow-x-auto whitespace-nowrap' : 'flex-wrap items-center'}`}
        >
          {expandedAs && (
            <>
              <span className="min-w-0 max-w-[24ch] truncate text-[15px] font-semibold normal-case tracking-normal text-ink">
                {expandedAs.title}
              </span>
              <span className="shrink-0 rounded-full bg-accent-tint px-2 py-0.5 text-xs font-normal normal-case tracking-normal text-accent-deep">
                {expandedAs.status}
              </span>
              <span aria-hidden="true" className="mx-1.5 h-[18px] w-px shrink-0 bg-shade/15" />
            </>
          )}
          {(Object.keys(KEY_FOR) as Formatting[]).map((command) => (
            <button
              key={command}
              type="button"
              disabled={!editable || !ready}
              title={`${command} (${KEY_FOR[command].replace('Mod', modifierName())})`}
              onClick={() => apply(command)}
              className="rounded px-2 py-0.5 text-xs font-medium normal-case tracking-normal text-ink-soft hover:bg-accent-tint hover:text-accent-deep disabled:opacity-50"
            >
              {command}
            </button>
          ))}
          {uploadImage && (
            <>
              <button
                type="button"
                disabled={!editable || !ready}
                title="image"
                onClick={() => imageInput.current?.click()}
                className="rounded px-2 py-0.5 text-xs font-medium normal-case tracking-normal text-ink-soft hover:bg-accent-tint hover:text-accent-deep disabled:opacity-50"
              >
                image
              </button>
              <input
                ref={imageInput}
                type="file"
                multiple
                accept={SHOWN.join(',')}
                aria-label="Image to put in the description"
                className="hidden"
                onChange={(event) => {
                  const files = Array.from(event.target.files ?? []);
                  event.target.value = '';
                  editor.current?.action((ctx) => {
                    if (files.length > 0) putIn.current?.(ctx.get(editorViewCtx), files);
                  });
                }}
              />
            </>
          )}
          {newSection && (
            <>
              <span aria-hidden="true" className="flex-1" />
              <button
                type="button"
                disabled={!editable || !ready}
                onClick={() => {
                  editor.current?.action((ctx) =>
                    insertNewSection(ctx.get(editorViewCtx), newSection.place, newSection.heading()),
                  );
                }}
                className="shrink-0 rounded-md bg-accent px-2.5 py-0.5 text-xs font-semibold normal-case tracking-normal text-on-accent hover:bg-accent-hover disabled:opacity-50"
              >
                + New section
              </button>
              {!expandedAs && (
                <span className="shrink-0 text-xs font-normal normal-case tracking-normal text-ink-faint">
                  at the {newSection.place}
                </span>
              )}
            </>
          )}
          {onExpand && !expandedAs && (
            <>
              {!newSection && <span aria-hidden="true" className="flex-1" />}
              <button
                type="button"
                disabled={!ready}
                aria-label="Expand description"
                title="Expand description"
                onClick={onExpand}
                className="shrink-0 rounded border border-shade/20 px-1.5 py-0.5 text-ink-soft hover:bg-accent-tint hover:text-accent-deep disabled:opacity-50"
              >
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
                  <path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5" />
                </svg>
              </button>
            </>
          )}
          {expandedAs && (
            <>
              {!newSection && <span aria-hidden="true" className="flex-1" />}
              <button
                type="button"
                onClick={expandedAs.onBack}
                className="ml-1 flex shrink-0 items-center gap-1.5 rounded-md border border-shade/20 bg-field px-3 py-1 text-[13px] font-normal normal-case tracking-normal text-ink-soft hover:bg-accent-tint hover:text-accent-deep"
              >
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
                  <path d="M9 4v5H4M15 4v5h5M9 20v-5H4M15 20v-5h5" />
                </svg>
                Back to form
                <span aria-hidden="true" className="text-ink-faint">· Esc</span>
              </button>
            </>
          )}
          {endOfToolbar}
        </div>
      )}

      {imageTrouble && (
        <p
          role="alert"
          className="border-b border-shade/10 px-2.5 py-1.5 text-xs font-normal normal-case tracking-normal text-over-ink"
        >
          {imageTrouble}
        </p>
      )}

      {asking && editable && (
        <div className="flex flex-wrap items-center gap-2 border-b border-shade/10 px-2 py-1.5">
          <input
            autoFocus
            aria-label="Address"
            value={asking.href}
            onChange={(event) => setAsking({ href: event.target.value, refused: false })}
            onKeyDown={(event) => {
              if (event.key === 'Enter') {
                event.preventDefault();
                makeTheLink();
              }
            }}
            placeholder="https://"
            className="min-w-0 flex-1 rounded border border-shade/10 px-2 py-1 text-sm font-normal normal-case tracking-normal text-ink outline-none focus:border-accent"
          />
          <button
            type="button"
            onClick={makeTheLink}
            className="rounded px-2 py-0.5 text-xs font-medium normal-case tracking-normal text-ink-soft hover:bg-accent-tint hover:text-accent-deep"
          >
            Add link
          </button>
          {asking.refused && (
            <p
              role="alert"
              className="w-full text-xs font-normal normal-case tracking-normal text-over-ink"
            >
              A link can only go to a web address or an email address.
            </p>
          )}
        </div>
      )}

      {shown && outline === 'menu' && (
        <div
          data-outline
          // Keeps the caret, and so the toolbar, where they are while the menu is used (a phone's page).
          onMouseDown={endOfToolbar ? (event) => event.preventDefault() : undefined}
          className="relative shrink-0 border-b border-shade/10 px-2 py-1"
        >
          <button
            type="button"
            aria-expanded={menuOpen}
            onClick={() => setMenuOpen(!menuOpen)}
            className="rounded px-2 py-0.5 text-xs font-medium normal-case tracking-normal text-ink-soft hover:bg-accent-tint hover:text-accent-deep"
          >
            Sections {menuOpen ? '▴' : '▾'}
          </button>
          {menuOpen && (
            <ul className="mt-1 flex max-h-48 flex-col gap-0.5 overflow-y-auto pb-1">
              {shown.map((entry, index) => (
                <li key={entry.pos}>
                  <OutlineLink entry={entry} current={index === current} onGo={() => goTo(index)} />
                </li>
              ))}
            </ul>
          )}
        </div>
      )}

      <div className="flex min-h-0 flex-1">
        {expandedAs ? (
          <div className="flex min-w-0 flex-1 justify-center overflow-y-auto">
            <div ref={host} className="w-[760px] max-w-full px-4 py-9 text-base leading-relaxed" />
          </div>
        ) : (
          <div
            ref={host}
            data-description-text=""
            className={
              fill
                ? 'min-h-0 min-w-0 flex-1 overflow-y-auto px-4 py-3'
                : 'max-h-96 min-w-0 flex-1 overflow-y-auto px-3 py-2'
            }
          />
        )}
        {shown && outline === 'column' && (
          <nav
            aria-label="Outline"
            className={`flex shrink-0 flex-col gap-1 overflow-y-auto border-l border-shade/10 bg-shade/5 px-4 ${
              expandedAs ? 'w-60 py-9' : 'w-56 py-5'
            }`}
          >
            <div className="mb-1.5 text-[11px] font-semibold uppercase tracking-[0.08em] text-ink-soft">Sections</div>
            {shown.map((entry, index) => (
              <OutlineLink key={entry.pos} entry={entry} current={index === current} onGo={() => goTo(index)} />
            ))}
          </nav>
        )}
      </div>
    </div>
  );
}

/** One line of the outline: its heading, indented by level, bold and tinted while it is the one in view. */
function OutlineLink({ entry, current, onGo }: { entry: OutlineEntry; current: boolean; onGo: () => void }) {
  return (
    <button
      type="button"
      aria-current={current ? 'location' : undefined}
      onClick={onGo}
      style={{ paddingLeft: entry.depth > 0 ? `${0.5 + entry.depth * 0.75}rem` : undefined }}
      className={`rounded px-2 py-[5px] text-left font-normal normal-case tracking-normal hover:bg-accent-tint ${
        entry.depth > 0 ? 'text-xs' : 'text-[13px]'
      } ${current ? 'bg-accent-tint font-semibold text-accent-deep' : 'text-ink-soft'}`}
    >
      {entry.text}
    </button>
  );
}

/** How far down the scroller's top a heading may have gone and still count as the one being read. */
const READING_LINE_PX = 24;

/** The nearest ancestor that scrolls, or the page itself: where the text is read against. */
function scrollerOf(from: HTMLElement | null): Element {
  for (let at = from; at; at = at.parentElement) {
    const { overflowY } = getComputedStyle(at);
    if (overflowY === 'auto' || overflowY === 'scroll') return at;
  }
  return document.scrollingElement ?? document.documentElement;
}

/** What the platform calls the modifier, so a tooltip names the key that works. */
function modifierName(): string {
  const platform = typeof navigator === 'undefined' ? '' : navigator.userAgent;
  return /Mac|iPhone|iPad/.test(platform) ? 'Cmd' : 'Ctrl';
}

function focusTheEditor(made: Editor | null) {
  made?.action((ctx) => ctx.get(editorViewCtx).focus());
}

/** The address already on the selection, so editing a link starts from it. */
function hrefUnderTheCursor(made: Editor | null): string | null {
  let found: string | null = null;
  made?.action((ctx) => {
    const view = ctx.get(editorViewCtx);
    const { from, to } = view.state.selection;
    // A cursor covers nothing, so look one position past it - but never past
    // the end of the document, which `nodesBetween` refuses outright.
    const until = Math.min(from === to ? to + 1 : to, view.state.doc.content.size);
    view.state.doc.nodesBetween(from, until, (node) => {
      const mark = node.marks.find(({ type }) => type === linkSchema.type(ctx));
      if (mark) found = String(mark.attrs.href ?? '');
    });
  });
  return found;
}

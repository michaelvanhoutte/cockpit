import { Plugin, PluginKey, type EditorState } from '@milkdown/prose/state';
import { Decoration, DecorationSet } from '@milkdown/prose/view';
import { safeHref } from './safeHref';

/** On the text while the key that opens a link is held, and on each link that would open: description.css draws the pointer from the two. */
const KEY_HELD = 'data-opens-links';
const OPENS = 'opens-on-click';

/**
 * Opening a link from inside the formatted editor: Ctrl+click (Cmd+click on a
 * Mac) or a middle-click opens it in a new tab, and a plain click only places
 * the cursor, so a link's words stay editable.
 *
 * It is a plugin and not a handler on the form so that every place the editor
 * is drawn gets it, and it works while the text is closed to typing, because it
 * listens to the page's events and not to the editor's commands.
 *
 * **The tooltip is a `title` drawn onto the link by a decoration**, so it is
 * never in the document and never in the stored Markdown. Only an address the
 * link check lets through gets one, since the others open nothing.
 *
 * **While the key is held, a link that would open shows the pointer a link has
 * everywhere else**, so the gesture can be found without waiting for the
 * tooltip. The key is read off the window, since it is pressed with the mouse
 * already resting on the link and the cursor often in no text at all.
 */
export function openLinks(options: {
  /** The platform's name for the modifier, so the tooltip names the key that works. */
  modifier: () => string;
  /** True in the read view, which opens links on a tap itself and shows no tooltip. */
  reading: () => boolean;
  /** Replaceable so a test can see what was asked for. */
  open?: (href: string) => void;
}): Plugin {
  const open =
    options.open ?? ((href: string) => void window.open(href, '_blank', 'noopener'));

  /** The address of the link under an event, if it may be opened. */
  const openable = (event: Event): string | null => {
    const target = event.target;
    if (!(target instanceof Element)) return null;
    const link = target.closest('a[href]');
    return link ? safeHref(link.getAttribute('href') ?? '') : null;
  };
  // The platform's own key and no other: Ctrl+click on a Mac asks for the
  // context menu, and the tooltip names one key.
  // Never with Alt: AltGr, which types @ and € on many keyboards, reports as
  // Ctrl and Alt together on Windows.
  const holdsTheKey = (event: MouseEvent | KeyboardEvent) =>
    options.modifier() === 'Cmd' ? event.metaKey : event.ctrlKey && !event.altKey;
  const asksToOpen = (event: MouseEvent) => event.button === 0 && holdsTheKey(event);

  return new Plugin({
    key: new PluginKey('cockpit-description-open-links'),
    view: (view) => {
      const show = (held: boolean) =>
        view.dom.toggleAttribute(KEY_HELD, held && !options.reading());
      const onKey = (event: KeyboardEvent) => show(holdsTheKey(event));
      // The key let go in another window never says so here.
      const onBlur = () => show(false);
      // And one pressed in another window is first seen as the mouse comes back.
      const onMove = (event: MouseEvent) => show(holdsTheKey(event));
      window.addEventListener('keydown', onKey);
      window.addEventListener('keyup', onKey);
      window.addEventListener('blur', onBlur);
      view.dom.addEventListener('mousemove', onMove);
      return {
        destroy: () => {
          window.removeEventListener('keydown', onKey);
          window.removeEventListener('keyup', onKey);
          window.removeEventListener('blur', onBlur);
          view.dom.removeEventListener('mousemove', onMove);
        },
      };
    },
    props: {
      decorations(state: EditorState) {
        if (options.reading()) return null;
        const found: Decoration[] = [];
        const type = state.schema.marks['link'];
        if (!type) return null;
        state.doc.descendants((node, pos) => {
          const mark = type.isInSet(node.marks);
          if (!node.isText || !mark) return;
          const href = safeHref(String(mark.attrs.href ?? ''));
          if (!href) return;
          found.push(
            Decoration.inline(pos, pos + node.nodeSize, {
              title: `${href}\n${options.modifier()}+click to open`,
              class: OPENS,
            }),
          );
        });
        return found.length ? DecorationSet.create(state.doc, found) : null;
      },
      handleDOMEvents: {
        mousedown: (_view, event) => {
          if (options.reading()) return false;
          const middle = event.button === 1;
          if (!middle && !asksToOpen(event)) return false;
          if (!openable(event)) return false;
          // Held back from the browser so the cursor stays where it was, and so
          // a middle press does not start Windows' autoscroll.
          event.preventDefault();
          return true;
        },
        click: (view, event) => {
          if (options.reading()) return false;
          if (!asksToOpen(event)) {
            // Text closed to typing is an ordinary page to the browser, which
            // would follow a plain click on a link and load it over Cockpit.
            const onALink = event.target instanceof Element && event.target.closest('a[href]');
            if (!view.editable && onALink) event.preventDefault();
            return false;
          }
          const href = openable(event);
          if (!href) return false;
          event.preventDefault();
          open(href);
          return true;
        },
        // A middle-click arrives here and not as a click.
        auxclick: (_view, event) => {
          if (options.reading() || event.button !== 1) return false;
          const href = openable(event);
          if (!href) return false;
          // Chromium would open it itself, and the new tab would then be two.
          event.preventDefault();
          open(href);
          return true;
        },
      },
    },
  });
}

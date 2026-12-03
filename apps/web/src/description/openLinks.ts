import { Plugin, PluginKey, type EditorState } from '@milkdown/prose/state';
import { Decoration, DecorationSet } from '@milkdown/prose/view';
import { safeHref } from './safeHref';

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
  const asksToOpen = (event: MouseEvent) =>
    event.button === 0 && (options.modifier() === 'Cmd' ? event.metaKey : event.ctrlKey);

  return new Plugin({
    key: new PluginKey('cockpit-description-open-links'),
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

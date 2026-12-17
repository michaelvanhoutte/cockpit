import { Fragment, memo, useMemo, type ReactNode } from 'react';
import { fromMarkdown } from 'mdast-util-from-markdown';
import { gfmFromMarkdown } from 'mdast-util-gfm';
import { gfm } from 'micromark-extension-gfm';
import type { Definition, Nodes, PhrasingContent, Root } from 'mdast';
import { safeHref } from '../description/safeHref';

/**
 * Claude's words, drawn from their Markdown. **Drawn from the parsed tree and
 * never as HTML**, and nothing in it is fetched: words an Item carried in could
 * otherwise make the browser send what Claude read to somebody's address
 * ("Assistant: Claude's own app can't see where you are in Cockpit: ask from a
 * chat beside the Dashboard and get an answer about your Items", issue 2406).
 * So a picture is its address, and a link says where it goes.
 */
export const Words = memo(function Words({ text }: { text: string }) {
  const tree = useMemo(() => fromMarkdown(text, { extensions: [gfm()], mdastExtensions: [gfmFromMarkdown()] }), [text]);
  // Turned round, so the first of two under one name is the one kept, as Markdown has it: a quoted Item cannot change where Claude's own link goes.
  const addresses = new Map(definitionsIn(tree).toReversed().map((node) => [node.identifier, node.url]));
  return <div className="space-y-2 wrap-anywhere">{drawn(tree.children, addresses)}</div>;
});

type Addresses = ReadonlyMap<string, string>;

/** Where the links and pictures written by reference go: said anywhere in the text, inside a quote or a list too. */
const definitionsIn = (node: Nodes): Definition[] =>
  node.type === 'definition' ? [node] : 'children' in node ? node.children.flatMap((child) => definitionsIn(child)) : [];

const drawn = (nodes: readonly Nodes[], addresses: Addresses): ReactNode =>
  nodes.map((node, at) => <Fragment key={at}>{one(node, addresses)}</Fragment>);

function one(node: Nodes, addresses: Addresses): ReactNode {
  const inside = () => drawn((node as Root).children, addresses);
  switch (node.type) {
    case 'text':
      return node.value;
    case 'paragraph':
      return <p>{inside()}</p>;
    case 'heading':
      return <p className="pt-1 font-semibold text-ink-strong">{inside()}</p>;
    case 'strong':
      return <strong className="font-semibold text-ink-strong">{inside()}</strong>;
    case 'emphasis':
      return <em>{inside()}</em>;
    case 'delete':
      return <del>{inside()}</del>;
    case 'break':
      return <br />;
    case 'inlineCode':
      return <code className="rounded bg-shade/5 px-1 py-0.5 font-mono text-[0.9em]">{node.value}</code>;
    case 'code':
      return <pre className="overflow-x-auto rounded-lg bg-shade/5 p-2 font-mono text-xs">{node.value}</pre>;
    case 'blockquote':
      return <blockquote className="space-y-2 border-l-2 border-shade/20 pl-3 text-ink-soft">{inside()}</blockquote>;
    case 'thematicBreak':
      return <hr className="border-shade/10" />;
    case 'list':
      return node.ordered ? (
        <ol start={node.start ?? 1} className="list-decimal space-y-1 pl-5">
          {inside()}
        </ol>
      ) : (
        <ul className="list-disc space-y-1 pl-5">{inside()}</ul>
      );
    case 'listItem':
      return (
        <li>
          {node.checked !== null && node.checked !== undefined && (node.checked ? '☑ ' : '☐ ')}
          {node.children.map((child, at) => (
            <Fragment key={at}>{child.type === 'paragraph' && !node.spread ? drawn(child.children, addresses) : one(child, addresses)}</Fragment>
          ))}
        </li>
      );
    case 'table':
      return (
        <div className="overflow-x-auto">
          <table className="text-left text-xs">
            <tbody>
              {node.children.map((row, at) => (
                <tr key={at} className="border-b border-shade/10 align-top">
                  {row.children.map((cell, column) => {
                    const Cell = at === 0 ? 'th' : 'td';
                    return (
                      <Cell key={column} className="py-1 pr-3">
                        {drawn(cell.children, addresses)}
                      </Cell>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      );
    case 'link':
      return (
        <Away address={node.url} addresses={addresses}>
          {node.children}
        </Away>
      );
    case 'linkReference':
      return (
        <Away address={addresses.get(node.identifier) ?? ''} addresses={addresses}>
          {node.children}
        </Away>
      );
    case 'image':
      return <NotLoaded address={node.url} alt={node.alt} />;
    case 'imageReference':
      return <NotLoaded address={addresses.get(node.identifier) ?? ''} alt={node.alt} />;
    case 'html':
      return node.value;
    case 'footnoteReference':
      return `[${node.identifier}]`;
    case 'footnoteDefinition':
      return (
        <div className="text-xs text-ink-faint">
          [{node.identifier}] {inside()}
        </div>
      );
    default:
      return null;
  }
}

/** A link, with where it goes beside words that say something else. One whose address is not a web or mail address is its words and no link. */
function Away({ address, addresses, children }: { address: string; addresses: Addresses; children: PhrasingContent[] }) {
  const href = safeHref(address);
  // Nothing inside a link is a link, and a picture inside one is its address as anywhere.
  const words = drawn(children, addresses);
  const says = children.map((child) => ('value' in child ? child.value : '')).join('');
  const shown = says === address || `mailto:${says}` === address || `http://${says}` === address ? null : <span className="text-ink-faint"> ({address})</span>;
  if (!href || !address) {
    return (
      <>
        {words}
        {address && shown}
      </>
    );
  }
  return (
    <>
      <a href={href} target="_blank" rel="noopener noreferrer" className="text-accent-deep underline">
        {words}
      </a>
      {shown}
    </>
  );
}

function NotLoaded({ address, alt }: { address: string; alt?: string | null | undefined }) {
  return (
    <span className="text-ink-faint">
      [Picture not loaded{alt ? `, ${alt}` : ''}: {address}]
    </span>
  );
}

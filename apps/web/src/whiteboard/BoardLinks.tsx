import { createContext, useContext } from 'react';
import { BaseEdge, ConnectionMode, EdgeLabelRenderer, Handle, MarkerType, Position, getStraightPath, useInternalNode, useStore, useStoreApi, type Edge, type EdgeProps, type InternalNode } from '@xyflow/react';
import type { BoardLine, HeldEnd } from '@cockpit/shared/board';
import type { LinkEnd } from '@cockpit/shared/board-commands';
import { DASHES, lineInk, type DrawnLink, type End, type Rect } from './links';
import { endsDrawn, linkEndsDrawn, type HeldFrame, type LineEnd, type LinkEndDrawn, type LinkFrame, type LinkSides } from './heldEnds';
import { handleIdOf, type Anchor, type Point } from './snapping';

/**
 * How a whiteboard draws a link and a free line ("Brainstorming: the
 * whiteboard can't show how Items connect", issue 1831), from the POC's: a
 * link is a straight line between its two Items, from the dot each end is held
 * to on this board or the side facing the other ("Whiteboard lines: a link
 * ignores the dots it was drawn between…", issue 2067), in its kind's style and
 * colour, under the cards, with its own label or, on hover, with its menu open or with *Show labels*, its kind's name as plain text. A free line is
 * a grey dashed line between two points of the board, its label at its middle.
 */

export type LinkEdgeData = { drawn: DrawnLink; hovered: boolean; selected: boolean; showLabels: boolean; held?: LinkSides | null | undefined };

/** What a selected line is drawn in, as a selected card's border is. */
export const SELECTED_INK = 'var(--color-accent)';
export type LinkEdge = Edge<LinkEdgeData, 'link'>;

/**
 * A dot on each side of a card, a box, or an Item inside an unfolded card
 * ("Whiteboard lines: ends don't snap to dots…", issue 2065), shown on hover:
 * drag one to another to link two Items or to draw a free line, and a line's
 * end let go near one snaps onto it. `prefix` names an Item's dots
 * (`in:<itemId>:`) apart from its card's. A board only to look at keeps them,
 * unseen and not to be dragged, since the board draws a link only between dots.
 */
export function Dots({ readOnly, prefix = '' }: { readOnly: boolean; prefix?: string }) {
  return (
    <>
      {([Position.Top, Position.Right, Position.Bottom, Position.Left] as const).map((side) => (
        <Handle
          key={side}
          id={`${prefix}${side}`}
          type="source"
          position={side}
          isConnectable={!readOnly}
          className={readOnly ? 'board-dot board-dot-unseen' : 'board-dot'}
          aria-label={prefix ? `Link from the ${side} side of an Item inside` : `Link from the ${side} side`}
        />
      ))}
    </>
  );
}

/** The frame of an Item drawn inside its parent's unfolded card, measured from the page where the board scales it; null where it is not drawn. */
function childFrameOf(node: InternalNode, cardId: string, inside: string, zoom: number, within: ParentNode | null): Rect | null {
  if (typeof document === 'undefined') return null;
  const nodeEl = (within ?? document).querySelector<HTMLElement>(`.react-flow__node[data-id="${CSS.escape(cardId)}"]`);
  const childEl = nodeEl?.querySelector<HTMLElement>(`[data-nested-item="${CSS.escape(inside)}"]`);
  if (!nodeEl || !childEl) return null;
  const { x, y } = node.internals.positionAbsolute;
  const outer = nodeEl.getBoundingClientRect();
  const inner = childEl.getBoundingClientRect();
  return { x: x + (inner.left - outer.left) / zoom, y: y + (inner.top - outer.top) / zoom, w: inner.width / zoom, h: inner.height / zoom };
}

/** A card or box is being dragged when it, or a box it sits in, is. */
function isMoving(nodeOf: (id: string) => InternalNode | undefined, nodeId: string): boolean {
  for (let node = nodeOf(nodeId); node; node = node.parentId ? nodeOf(node.parentId) : undefined) if (node.dragging) return true;
  return false;
}

/**
 * What the board measures of the card, box or Item a free line's end is held to
 * (issue 2066): null where it is not on the board, hidden in a collapsed box, or
 * not measured again yet after the board was read, so the end is drawn at its stored point; an Item not drawn inside its card,
 * folded since, is that card's own dot.
 */
export function heldFrameOf(nodeOf: (id: string) => InternalNode | undefined, held: HeldEnd, zoom: number, within: ParentNode | null = null): HeldFrame | null {
  const node = nodeOf(held.on);
  if (!node || node.hidden) return null;
  const { width, height } = node.measured;
  if (width === undefined || height === undefined) return null;
  const { x, y } = node.internals.positionAbsolute;
  const own = { x, y, w: width, h: height };
  const child = held.inside === null ? null : childFrameOf(node, held.on, held.inside, zoom, within);
  return { rect: child ?? own, inside: child ? held.inside : null, moving: isMoving(nodeOf, held.on) };
}

/**
 * The dots the selected free lines' ends are held to, lit while they are selected: by a rule
 * naming each, since a class added to a dot is overwritten whenever the board renders it again.
 */
function LitDots({ dots }: { dots: readonly Anchor[] }) {
  if (dots.length === 0 || typeof CSS === 'undefined') return null;
  const named = dots.map((dot) => `[data-whiteboard] .react-flow__node[data-id="${CSS.escape(dot.nodeId)}"] .react-flow__handle[data-handleid="${CSS.escape(handleIdOf(dot.inside, dot.side))}"]`);
  return <style>{`${named.join(',\n')} { opacity: 1; background: var(--color-accent); }`}</style>;
}

/** The free lines with each held end where it is drawn, on its dot (issue 2066): what a selection rectangle, a menu or a fit reads. */
export function freeLinesAsDrawn(lines: readonly BoardLine[], nodeOf: (id: string) => InternalNode | undefined, zoom: number, within: ParentNode | null): BoardLine[] {
  return lines.map((line) => {
    if (!line.start && !line.end) return line;
    const ends = endsDrawn(line, (held) => heldFrameOf(nodeOf, held, zoom, within));
    return { ...line, x1: ends.start.x, y1: ends.start.y, x2: ends.end.x, y2: ends.end.y };
  });
}

/** A grip on each end of the one link selected, which a drag moves to another dot of its Item or to another Item (issue 2067). */
export interface LinkGrips {
  linkId: string;
  /** The end being dragged, whose grip is not drawn while the line being moved is. */
  dragging: LinkEnd | null;
  onDown: (drawn: DrawnLink, end: LinkEnd, ends: { from: LinkEndDrawn; to: LinkEndDrawn }, event: React.PointerEvent<HTMLDivElement>) => void;
  onMove: (event: React.PointerEvent<HTMLDivElement>) => void;
  onUp: (event: React.PointerEvent<HTMLDivElement>) => void;
  onCancel: () => void;
}

/** The selected link's grips, given to the board's link the board draws (none on a board only to look at). */
export const LinkGripsContext = createContext<LinkGrips | null>(null);

/** One end of a link as the board measures it: its card's frame or its Item's inside an unfolded card, and whether it is being dragged. */
function linkFrameOf(node: InternalNode, end: End, zoom: number, nodeOf: (id: string) => InternalNode | undefined, within: ParentNode | null): LinkFrame & { inside: string | null } {
  const { x, y } = node.internals.positionAbsolute;
  const card = { x, y, w: node.measured.width ?? 0, h: node.measured.height ?? 0 };
  const child = end.inside !== null ? childFrameOf(node, end.cardId, end.inside, zoom, within) : null;
  return { rect: child ?? card, inside: child ? end.inside : null, moving: isMoving(nodeOf, node.id) };
}

export function LinkEdgeView({ id, source, target, data, markerEnd }: EdgeProps<LinkEdge>) {
  const from = useInternalNode(source);
  const to = useInternalNode(target);
  const zoom = useStore((state) => state.transform[2]);
  // Measured inside this board, so a card the page shows on another board too is never the one measured.
  const { nodeLookup, domNode } = useStoreApi().getState();
  const grips = useContext(LinkGripsContext);
  if (!from || !to || !data) return null;
  const { drawn } = data;
  const nodeOf = (one: string) => nodeLookup.get(one) as InternalNode | undefined;
  const fromFrame = linkFrameOf(from, drawn.from, zoom, nodeOf, domNode);
  const toFrame = linkFrameOf(to, drawn.to, zoom, nodeOf, domNode);
  // Each end on the dot it is held to on this board, or facing the other (issue 2067).
  const ends = linkEndsDrawn(fromFrame, toFrame, data.held);
  const gripped = grips && grips.linkId === drawn.link.id ? grips : null;
  const lit: Anchor[] = data.selected
    ? [
        { nodeId: source, inside: fromFrame.inside, side: ends.from.side },
        { nodeId: target, inside: toFrame.inside, side: ends.to.side },
      ]
    : [];
  const [path, labelX, labelY] = getStraightPath({ sourceX: ends.from.x, sourceY: ends.from.y, targetX: ends.to.x, targetY: ends.to.y });
  const { kind } = drawn;
  const ink = data.selected ? SELECTED_INK : lineInk(kind);
  const width = data.hovered || data.selected ? 2.75 : 1.75;
  const label = drawn.link.label ?? (data.showLabels || data.hovered ? kind.name : null);
  return (
    <>
      {kind.style === 'double' ? (
        <>
          <BaseEdge id={id} path={path} {...(markerEnd ? { markerEnd } : {})} style={{ stroke: ink, strokeWidth: width + 4 }} interactionWidth={18} />
          <path d={path} fill="none" stroke="var(--color-surface)" strokeWidth={width} pointerEvents="none" />
        </>
      ) : (
        <BaseEdge
          id={id}
          path={path}
          {...(markerEnd ? { markerEnd } : {})}
          interactionWidth={18}
          style={{
            stroke: ink,
            strokeWidth: width,
            strokeLinecap: kind.style === 'dotted' ? 'round' : 'butt',
            ...(DASHES[kind.style] ? { strokeDasharray: DASHES[kind.style] } : {}),
          }}
        />
      )}
      {label !== null && (
        <EdgeLabelRenderer>
          {/* Plain text on the board's own ground: no chip, no shadow. */}
          <div
            className="nodrag nopan pointer-events-none absolute px-1 text-[11px] font-medium"
            style={{ transform: `translate(-50%, -50%) translate(${labelX}px, ${labelY}px)`, color: ink, background: 'var(--color-surface)' }}
            data-link-label={label}
          >
            {label}
          </div>
        </EdgeLabelRenderer>
      )}
      {(lit.length > 0 || gripped) && (
        <EdgeLabelRenderer>
          <LitDots dots={lit} />
          {gripped &&
            (['from', 'to'] as const).map((end) => (
              <div
                key={end}
                data-link-grip={end}
                className="nodrag nopan absolute rounded-full"
                style={{
                  transform: `translate(-50%, -50%) translate(${ends[end].x}px, ${ends[end].y}px)`,
                  left: 0,
                  top: 0,
                  width: 14 / zoom,
                  height: 14 / zoom,
                  zIndex: 1000,
                  background: 'var(--color-surface)',
                  border: `${2 / zoom}px solid var(--color-accent)`,
                  cursor: 'move',
                  pointerEvents: 'all',
                  touchAction: 'none',
                  opacity: gripped.dragging === end ? 0 : 1,
                }}
                onPointerDown={(event) => gripped.onDown(drawn, end, ends, event)}
                onPointerMove={gripped.onMove}
                onPointerUp={gripped.onUp}
                onPointerCancel={gripped.onCancel}
              />
            ))}
        </EdgeLabelRenderer>
      )}
    </>
  );
}

export const edgeTypes = { link: LinkEdgeView };

/**
 * Every dot is a source, so a link joins two cards only in Loose mode: the opened board and the Dashboard's still
 * picture both draw with it, and a picture without it draws no link ("Guest demo: a board card can show no title, and a whiteboard's still picture draws no links", issue 1970).
 */
export const LINK_CONNECTION_MODE = ConnectionMode.Loose;

/** One drawn link as the board's flow takes it: an arrowhead for a kind that has one, in the board's units so it is one size whatever the stroke. */
export function linkEdgeOf(drawn: DrawnLink, state: { hovered: boolean; selected: boolean; showLabels: boolean; held?: LinkSides | null | undefined }): LinkEdge {
  return {
    id: drawn.link.id,
    selected: state.selected,
    source: drawn.from.cardId,
    target: drawn.to.cardId,
    type: 'link',
    ...(drawn.kind.arrow ? { markerEnd: { type: MarkerType.ArrowClosed, color: state.selected ? SELECTED_INK : lineInk(drawn.kind), width: 28, height: 28, markerUnits: 'userSpaceOnUse' } } : {}),
    data: { drawn, ...state },
  };
}

/**
 * A board's free lines, in the board's own units: a click selects one as a click on a card does (Shift, Ctrl or Cmd
 * toggles), and its menu opens on a right-click, a long press (the browser's context menu) or the menu key.
 */
export function FreeLines({
  lines,
  selected,
  readOnly,
  onSelect,
  onMenu,
}: {
  lines: readonly BoardLine[];
  selected: ReadonlySet<string>;
  readOnly: boolean;
  onSelect: (line: BoardLine, additive: boolean) => void;
  onMenu: (line: BoardLine, at: { x: number; y: number }) => void;
}) {
  const click = (line: BoardLine) => (event: React.MouseEvent) => onSelect(line, event.shiftKey || event.ctrlKey || event.metaKey);
  const menu = (line: BoardLine) => (event: React.MouseEvent) => {
    event.preventDefault();
    onMenu(line, { x: event.clientX, y: event.clientY });
  };
  // Under the cards and boxes, which the board draws before what it portals: a press on a card where a line crosses it is the card's.
  return (
    <div className="absolute" style={{ left: 0, top: 0, zIndex: -1 }}>
      <svg className="pointer-events-none absolute overflow-visible" style={{ left: 0, top: 0, width: 1, height: 1 }} aria-hidden="true">
        {lines.map((line) => (
          <g key={line.id} data-free-line={line.label || line.id} {...(selected.has(line.id) ? { 'data-selected': '' } : {})}>
            <line
              x1={line.x1}
              y1={line.y1}
              x2={line.x2}
              y2={line.y2}
              stroke={selected.has(line.id) ? SELECTED_INK : 'var(--color-ink-soft)'}
              strokeWidth={selected.has(line.id) ? 3 : 2}
              strokeDasharray="10 6"
            />
            <line
              x1={line.x1}
              y1={line.y1}
              x2={line.x2}
              y2={line.y2}
              stroke="transparent"
              strokeWidth={14}
              tabIndex={readOnly ? -1 : 0}
              style={{ pointerEvents: readOnly ? 'none' : 'stroke', cursor: 'pointer', outline: 'none' }}
              onClick={click(line)}
              onContextMenu={menu(line)}
              onKeyDown={(event) => {
                if (event.key === 'Enter' || event.key === ' ') {
                  event.preventDefault();
                  onSelect(line, event.shiftKey || event.ctrlKey || event.metaKey);
                }
              }}
            />
          </g>
        ))}
      </svg>
      {lines.map((line) =>
        line.label ? (
          <div
            key={line.id}
            className="absolute whitespace-nowrap px-1 text-xs font-semibold tracking-wide text-ink-soft"
            style={{
              left: (line.x1 + line.x2) / 2,
              top: (line.y1 + line.y2) / 2,
              transform: 'translate(-50%, -50%)',
              pointerEvents: readOnly ? 'none' : 'all',
              background: 'var(--color-surface)',
              cursor: 'pointer',
              ...(selected.has(line.id) ? { color: SELECTED_INK } : {}),
            }}
            onClick={click(line)}
            onContextMenu={menu(line)}
            data-line-label={line.label}
          >
            {line.label}
          </div>
        ) : null,
      )}
    </div>
  );
}

/** A grip on each end of the one free line selected, which a drag moves (issue 2066). */
export interface Grips {
  lineId: string;
  /** The end being dragged, whose grip is not drawn while the line being moved is. */
  dragging: LineEnd | null;
  onDown: (line: BoardLine, end: LineEnd, ends: { start: Point; end: Point }, event: React.PointerEvent<HTMLDivElement>) => void;
  onMove: (event: React.PointerEvent<HTMLDivElement>) => void;
  onUp: (event: React.PointerEvent<HTMLDivElement>) => void;
  onCancel: () => void;
}

/**
 * A board's free lines with each held end on its dot ("Whiteboard lines: a free
 * line drawn to a card's dot is left behind when the card moves…", issue 2066),
 * drawn again whenever a card or box moves. A selected one lights the dots its
 * ends are held to, and `grips` puts a grip on each end of one.
 */
export function HeldFreeLines({ grips = null, ...props }: Parameters<typeof FreeLines>[0] & { grips?: Grips | null }) {
  // Drawn again as anything on the board moves, a card being dragged included,
  useStore((state) => state.nodes);
  // and as what an end is held to is measured again, which a picture's nodes never hear of.
  const heldOn = [...new Set(props.lines.flatMap((line) => [line.start?.on, line.end?.on]).filter((on): on is string => !!on))];
  useStore((state) =>
    heldOn
      .map((on) => {
        const node = state.nodeLookup.get(on);
        return node ? `${node.measured.width}x${node.measured.height}@${node.internals.positionAbsolute.x},${node.internals.positionAbsolute.y}` : '';
      })
      .join(';'),
  );
  const zoom = useStore((state) => state.transform[2]);
  const store = useStoreApi();
  const { nodeLookup, domNode } = store.getState();
  const nodeOf = (id: string) => nodeLookup.get(id) as InternalNode | undefined;
  const lit: Anchor[] = [];
  const placed = props.lines.map((line) => {
    const ends = endsDrawn(line, (held) => heldFrameOf(nodeOf, held, zoom, domNode));
    if (props.selected.has(line.id)) for (const end of [ends.start, ends.end]) if (end.dot) lit.push(end.dot);
    return { line: { ...line, x1: ends.start.x, y1: ends.start.y, x2: ends.end.x, y2: ends.end.y }, ends };
  });
  const gripped = grips ? placed.find((one) => one.line.id === grips.lineId) : undefined;
  return (
    <>
      <LitDots dots={lit} />
      <FreeLines {...props} lines={placed.map((one) => one.line)} />
      {grips &&
        gripped &&
        (['start', 'end'] as const).map((end) => (
          <div
            key={end}
            data-line-grip={end}
            className="nodrag nopan absolute rounded-full"
            style={{
              left: gripped.ends[end].x,
              top: gripped.ends[end].y,
              width: 14 / zoom,
              height: 14 / zoom,
              transform: 'translate(-50%, -50%)',
              zIndex: 1000,
              background: 'var(--color-surface)',
              border: `${2 / zoom}px solid var(--color-accent)`,
              cursor: 'move',
              pointerEvents: 'all',
              touchAction: 'none',
              opacity: grips.dragging === end ? 0 : 1,
            }}
            onPointerDown={(event) => grips.onDown(gripped.line, end, { start: gripped.ends.start, end: gripped.ends.end }, event)}
            onPointerMove={grips.onMove}
            onPointerUp={grips.onUp}
            onPointerCancel={grips.onCancel}
          />
        ))}
    </>
  );
}

/** A free line's end being moved by its grip: from the end that stays to where the moved one would land, in the board's units. */
export function LineEndBeingMoved({ fixed, at }: { fixed: Point; at: Point }) {
  return (
    <svg className="pointer-events-none absolute overflow-visible" style={{ left: 0, top: 0, width: 1, height: 1, zIndex: 999 }} aria-hidden="true">
      <line x1={fixed.x} y1={fixed.y} x2={at.x} y2={at.y} stroke="var(--color-accent)" strokeWidth={2} strokeDasharray="6 4" />
      <circle cx={at.x} cy={at.y} r={6} fill="var(--color-accent)" />
    </svg>
  );
}

/** A line, a link's or a free one's, being drawn: from where the press began to the pointer, in the board's frame on screen. */
export function LineBeingDrawn({ x0, y0, x1, y1 }: { x0: number; y0: number; x1: number; y1: number }) {
  return <line x1={x0} y1={y0} x2={x1} y2={y1} stroke="var(--color-ink-soft)" strokeWidth={2} strokeDasharray="10 6" />;
}

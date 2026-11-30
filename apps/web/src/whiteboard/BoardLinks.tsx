import { BaseEdge, ConnectionMode, EdgeLabelRenderer, Handle, MarkerType, Position, getStraightPath, useInternalNode, useStore, type Edge, type EdgeProps, type InternalNode } from '@xyflow/react';
import type { BoardLine } from '@cockpit/shared/board';
import { DASHES, lineInk, nearestSides, type DrawnLink, type End, type Rect } from './links';

/**
 * How a whiteboard draws a link and a free line ("Brainstorming: the
 * whiteboard can't show how Items connect", issue 1831), from the POC's: a
 * link is a straight line between the nearest sides of its two cards, in its
 * kind's style and colour, under the cards, with its own label or, on hover,
 * with its menu open or with *Show labels*, its kind's name as plain text. A free line is
 * a grey dashed line between two points of the board, its label at its middle.
 */

export type LinkEdgeData = { drawn: DrawnLink; hovered: boolean; selected: boolean; showLabels: boolean };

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

/** Where one end is on the board: its card, or the Item inside its parent's unfolded card, measured from the page where the board scales it. */
function frameOf(node: InternalNode, end: End, zoom: number): Rect {
  const { x, y } = node.internals.positionAbsolute;
  const card = { x, y, w: node.measured.width ?? 0, h: node.measured.height ?? 0 };
  if (end.inside === null || typeof document === 'undefined') return card;
  const nodeEl = document.querySelector<HTMLElement>(`.react-flow__node[data-id="${CSS.escape(end.cardId)}"]`);
  const childEl = nodeEl?.querySelector<HTMLElement>(`[data-nested-item="${CSS.escape(end.inside)}"]`);
  if (!nodeEl || !childEl) return card;
  const outer = nodeEl.getBoundingClientRect();
  const inner = childEl.getBoundingClientRect();
  return { x: x + (inner.left - outer.left) / zoom, y: y + (inner.top - outer.top) / zoom, w: inner.width / zoom, h: inner.height / zoom };
}

export function LinkEdgeView({ id, source, target, data, markerEnd }: EdgeProps<LinkEdge>) {
  const from = useInternalNode(source);
  const to = useInternalNode(target);
  const zoom = useStore((state) => state.transform[2]);
  if (!from || !to || !data) return null;
  const { drawn } = data;
  const ends = nearestSides(frameOf(from, drawn.from, zoom), frameOf(to, drawn.to, zoom));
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
export function linkEdgeOf(drawn: DrawnLink, state: { hovered: boolean; selected: boolean; showLabels: boolean }): LinkEdge {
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

/** A line, a link's or a free one's, being drawn: from where the press began to the pointer, in the board's frame on screen. */
export function LineBeingDrawn({ x0, y0, x1, y1 }: { x0: number; y0: number; x1: number; y1: number }) {
  return <line x1={x0} y1={y0} x2={x1} y2={y1} stroke="var(--color-ink-soft)" strokeWidth={2} strokeDasharray="10 6" />;
}

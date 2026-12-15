import '@xyflow/react/dist/style.css';
import './board.css';
import {
  Background,
  BackgroundVariant,
  NodeResizer,
  ReactFlow,
  ReactFlowProvider,
  SelectionMode,
  ViewportPortal,
  applyNodeChanges,
  useNodesInitialized,
  useReactFlow,
  useStore,
  useStoreApi,
  useViewport,
  type FinalConnectionState,
  type Node,
  type NodeChange,
  type NodeProps,
} from '@xyflow/react';
import { type CSSProperties, Suspense, createContext, lazy, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { cardWidthFor, childIdsOf, itemFromASource, itemLabel, itemStatusLabel, itemsLeftInTheInboxByTakingOff, panelTakesItems, stillOpen, uuidv7, type ChildRow, type Item } from '@cockpit/shared';
import { SWATCHES, type BoardBox, type BoardCard as PlacedCard, type BoardLine, type LineKind, type Swatch } from '@cockpit/shared/board';
import { useLatestSnapshot, useSendCommand, whyNotDone, type CommandArgs } from '../api/queries';
import { useSnapshot } from '../api/useSnapshot';
import { cardWanted, useCardWanted } from '../boardFocus';
import { firstDrawnOf, focusWhenDrawn, lastPickedItem } from '../focusLastPicked';
import { addAsChildren } from '../components/addAsChildren';
import { DropMenu, Floating, entryClass } from '../components/DropMenu';
import { addGreyedFor, lossesOf, stageLossLine } from '../stageLoss';
import { DeleteQuestion } from '../components/DeleteQuestion';
import { ItemList } from '../components/ItemList';
import { ITEM_BEING_DRAGGED, placeAmongHeld, whereItWouldLand } from '../dropAt';
import { keysOf, whatLettingGoDoes } from '../dragKeys';
import { forgetWhatLettingGoDoes, sayWhatLettingGoDoes } from '../dragKeyLabel';
import { filedOrderOnPanel, orderWithItemAt } from '../filing';
import { browserStore } from '../lastVisited';
import { forgetBoardView, readBoardView, writeBoardView } from '../boardView';
import { FIT_BOARD_IN_PANEL } from './pictureOpens';
import { useOpenItem } from '../itemForm';
import { itemInTheAir, panelLiftedFrom, parentLiftedFrom, selectionCarried } from '../itemInTheAir';
import { dashboardOfScope, dashboardScope, pickedNow, selectionNow, updateSelection, useSelection } from '../selection';
import { useUndo } from '../undo';
import { BoardCard } from './BoardCard';
import { DELETE_AT_MOST, deleteKeyActs, howManyNamed, removalOfSelection, sendRemoval, tooManySaid, whatRemovalTakes } from './boardDelete';
import { rememberWhatWasRemoved } from './boardDrawn';
import { NO_LINES, afterClickingALine, afterSelectingOnTheBoard, linesCount, linesInside, stillDrawn, withLines, type LineRef, type LinesSelected } from './boardSelection';
import { Dots, HeldFreeLines, LINK_CONNECTION_MODE, LinkGripsContext, freeLinesAsDrawn, LineBeingDrawn, LineEndBeingMoved, edgeTypes, heldFrameOf, linkEdgeOf, type Grips, type LinkEdge, type LinkGrips } from './BoardLinks';
import { endMoved, endsKeptAfterDrag, heldEndOf, holdEndsChanges, linkEndMoved, linkSidesKeptAfterDrag, type LineEnd } from './heldEnds';
import type { LinkEnd } from '@cockpit/shared/board-commands';
import { KindPicker, KindSample, type KindFields } from './LineKinds';
import { DASHES, kindsOrFixed, lineInk, linksDrawn } from './links';
import { SNAP_REACH, anchorOf, nearestDot, pointSent, whatTheDragMakes, type Dot, type Point } from './snapping';
import { BoardToolbar, type Tool } from './BoardToolbar';
import { cardSizeOf, switchCardSize } from './cardSize';
import { cardUnder, clickRenames, dropAnswers, f2Renames, offeredWithItsCard, pickedOnTheBoard, renameStillWanted } from './gestures';
import { BOX_HEAD, CARD_H, GRID, MIN_BOX, boardOf, boxAt, boxUnder, boxesWithin, droppedAt, hiddenByCollapse, originOf, pictureBounds, relativeTo, type Board } from './layout';
import { ROW_CARD_H, slideGroup, smallestBox, withoutHoldStill, type Frame, type Size } from './boxFit';
import { planTheDrop, undoTheDrop, type LetGo } from './dropPlan';
import { fileCardOnAPanel, fileOnABoard, isFiledElsewhere, whatARowLeaves, type Dropped, type FilingAnswer } from './filingOnABoard';
import './boardDrawn';

/** The question a drop asks where it leaves something (`whatLettingGoDoes`), as a Panel's does. */
const MoveOrAddQuestion = lazy(() => import('../components/MoveOrAddQuestion'));

/**
 * A whiteboard ("Brainstorming: give every Dashboard a whiteboard of its own",
 * issue 1829), which is a Panel of its own kind, opened to draw ("Whiteboard
 * Panels: the whiteboard is a pane every Dashboard carries…", issue 1917):
 * cards placed from its Dashboard's Panels and boxes drawn on it, each its own
 * row in the Workspace's read, drawn with `@xyflow/react` in a chunk of its
 * own. It starts empty and is never an Item. Every change is a command drawn
 * the moment it is made (`boardDrawn.ts`). On the Dashboard it is drawn as the
 * working board in its Panel at a desk (`inPanel`) and as a still picture
 * (`BoardPicture`, below) elsewhere.
 *
 * Gestures: a click selects, Shift-, Ctrl- or Cmd-click toggles and a left-drag
 * on empty space (or Shift-drag) draws a selection rectangle; a double-click on
 * the same card with no key held opens its Item. A right-drag, a middle-drag or
 * a Space-drag pans, and so does a trackpad scroll on the opened board;
 * Ctrl/Cmd+scroll zooms. In its Panel the plain wheel scrolls the Dashboard. On a
 * phone the board is to look at: it opens at a readable zoom and a tap opens the
 * Item.
 *
 * "Brainstorming: cards on the whiteboard can't be nested, combined or moved
 * between boxes" (issue 1830): **a card dropped on a card** - a row from the
 * Panels or another card - offers *Child of* (the Item joins it as a child
 * and shows in its unfolded card) or *Merge into*; a card dropped anywhere
 * else moves between boxes and open space and files nothing; *Remove from this
 * panel* is in a card's menu; and a selected card's title or a box's name
 * renames in place from a click on it or F2.
 *
 * "Brainstorming: the whiteboard can't show how Items connect" (issue 1831):
 * **a card shows a dot on each side on hover**, and a dot dragged to another
 * card links their Items with the kind the toolbar's picker holds. Every link
 * between two Items drawn here is drawn, under the cards; a click on one
 * changes its kind or label or removes it. **Draw line** draws a free line,
 * which belongs to this board alone.
 */

type CardData = { itemId: string };
type BoxData = { box: BoardBox };
type CardNode = Node<CardData, 'card'>;
type BoxNode = Node<BoxData, 'box'>;
type FlowNode = CardNode | BoxNode;
/** A dot as the page has it: where it is on screen, and its element. */
type PageDot = Dot & { el: HTMLElement };

const PHONE_ZOOM = 0.8;
const NO_BOXES: ReadonlySet<string> = new Set();
const DOUBLE_MS = 350;
const NARROW = 700;
/** How far, in screen pixels, a link's grip has to travel before letting it go moves its end. */
const GRIP_CLICK_SLOP = 4;

interface Ctx {
  readOnly: boolean;
  /** How wide every card on this board is drawn, from its Panel's card size (issue 2302). */
  cardWidth: number;
  items: ReadonlyMap<string, Item>;
  childrenOf: (itemId: string) => Item[];
  attachmentIdsOf: (itemId: string) => readonly string[];
  sourceNames: Record<string, string> | undefined;
  /** What an Item's status is called, its stage or its ending, or null (`itemStatusLabel`, issue 2135). */
  statusNameOf: (item: Item) => string | null;
  now: number;
  unfolded: ReadonlySet<string>;
  flashId: string | null;
  /** The card a dragged card or row would be dropped on, ringed. */
  dropTargetId: string | null;
  /** The boxes a card, box or row being dragged would be let go in, outlined (“Whiteboard: a card dropped over a box's edge…”, issue 2295). */
  dropBoxIds: ReadonlySet<string>;
  /** The smallest a box may be drawn, from what it holds (“Whiteboard: a card dropped over a box's edge…”, issue 2295). */
  smallestOf: (box: BoardBox) => Size;
  renamingId: string | null;
  /** A press on a title: whether its card or box was selected before the press, which is what a second click renames. */
  titlePressed: (event: React.PointerEvent, wasSelected: boolean) => void;
  /** A click on a title that was selected: renames it, a card's a moment later unless it turns out to be a double-click that opens it. */
  titleClicked: (id: string, kind: 'card' | 'box', event: React.MouseEvent) => void;
  renameCard: (item: Item, title: string | null) => void;
  toggleUnfolded: (itemId: string) => void;
  cardMenu: (cardId: string, at: { x: number; y: number }) => void;
  boxMenu: (boxId: string, at: { x: number; y: number }) => void;
  openItem: (itemId: string) => void;
  toggleCollapsed: (box: BoardBox) => void;
  zoomTo: (nodeId: string) => void;
  startRenaming: (boxId: string) => void;
  rename: (box: BoardBox, label: string | null) => void;
  resized: (box: BoardBox, frame: { x: number; y: number; width: number; height: number }) => void;
}
const BoardContext = createContext<Ctx | null>(null);
const useBoard = () => useContext(BoardContext)!;

const ink = (colour: Swatch) => `var(--color-cat-${colour})`;
const tint = (colour: Swatch) => `var(--color-cat-${colour}-tint)`;

function CardView({ id, data, selected }: NodeProps<CardNode>) {
  const ctx = useBoard();
  const item = ctx.items.get(data.itemId);
  if (!item) return null;
  return (
    <div
      data-card-id={id}
      className={`rounded-md ${ctx.flashId === id ? 'ring-4 ring-accent animate-pulse' : ctx.dropTargetId === id ? 'ring-4 ring-accent/60' : ''}`}
    >
      <Dots readOnly={ctx.readOnly} />
      <BoardCard
        item={item}
        width={ctx.cardWidth}
        picked={Boolean(selected)}
        sourceNames={ctx.sourceNames}
        statusName={ctx.statusNameOf(item)}
        now={ctx.now}
        children={ctx.childrenOf(item.id)}
        attachmentIdsOf={ctx.attachmentIdsOf}
        childDots={(childId) => <Dots readOnly={ctx.readOnly} prefix={`in:${childId}:`} />}
        unfolded={ctx.unfolded.has(item.id)}
        onUnfold={() => ctx.toggleUnfolded(item.id)}
        {...(ctx.readOnly ? {} : { onMenu: (at: { x: number; y: number }) => ctx.cardMenu(id, at) })}
        onOpenChild={ctx.openItem}
        {...(ctx.readOnly
          ? {}
          : {
              titleProps: {
                onPointerDownCapture: (event: React.PointerEvent) => ctx.titlePressed(event, Boolean(selected)),
                onClick: (event: React.MouseEvent) => ctx.titleClicked(id, 'card', event),
              },
            })}
        renaming={
          ctx.renamingId === id ? <BoxName initial={item.title} placeholder="Title" onDone={(title) => ctx.renameCard(item, title)} /> : null
        }
      />
    </div>
  );
}

/** A box's name typed in its header: as it is drawn, or renamed. Enter or leaving it keeps it, Escape does not. */
function BoxName({ initial, placeholder, onDone }: { initial: string; placeholder: string; onDone: (label: string | null) => void }) {
  const [text, setText] = useState(initial);
  const done = useRef(false);
  const finish = (keep: boolean) => {
    if (done.current) return;
    done.current = true;
    onDone(keep ? text.trim() : null);
  };
  return (
    <input
      autoFocus
      value={text}
      placeholder={placeholder}
      aria-label={placeholder}
      onChange={(event) => setText(event.target.value)}
      onKeyDown={(event) => {
        event.stopPropagation();
        if (event.key === 'Enter') finish(true);
        if (event.key === 'Escape') finish(false);
      }}
      onBlur={() => finish(true)}
      onPointerDown={(event) => event.stopPropagation()}
      className="nodrag nopan min-w-0 flex-1 rounded border border-accent bg-field px-1 text-sm font-semibold outline-none"
    />
  );
}

function BoxView({ id, data, selected }: NodeProps<BoxNode>) {
  const ctx = useBoard();
  const { box } = data;
  const colour = box.colour;
  const name = box.label || 'Box';
  return (
    <div
      data-box={name}
      data-collapsed={box.collapsed ? 'yes' : 'no'}
      {...(ctx.dropBoxIds.has(id) ? { 'data-drop-into': '' } : {})}
      className={`group/box h-full w-full rounded-lg border-2 ${selected ? 'border-accent' : 'border-accent/35'} ${box.collapsed ? 'shadow-panel' : ''} ${ctx.flashId === id ? 'ring-4 ring-accent' : ''}`}
      style={{
        background: colour ? `color-mix(in srgb, ${tint(colour)} 70%, transparent)` : 'color-mix(in srgb, var(--color-accent-tint) 30%, transparent)',
        ...(colour ? { borderColor: ink(colour) } : {}),
      }}
    >
      <Dots readOnly={ctx.readOnly} />
      {!ctx.readOnly && !box.collapsed && (
        <NodeResizer
          isVisible={selected}
          minWidth={ctx.smallestOf(box).w}
          minHeight={ctx.smallestOf(box).h}
          lineClassName="box-resize-band"
          handleClassName="box-resize-corner"
          autoScale={false}
          onResizeEnd={(_, frame) => ctx.resized(box, frame)}
        />
      )}
      <div className="flex h-[40px] items-center gap-1.5 px-2">
        <button
          type="button"
          aria-label={box.collapsed ? `Expand ${name}` : `Collapse ${name}`}
          aria-expanded={!box.collapsed}
          disabled={ctx.readOnly}
          onClick={(event) => {
            event.stopPropagation();
            ctx.toggleCollapsed(box);
          }}
          className="nodrag nopan flex size-5 shrink-0 items-center justify-center rounded text-xs text-ink-soft hover:bg-accent-tint"
        >
          {box.collapsed ? '▸' : '▾'}
        </button>
        {ctx.renamingId === box.id ? (
          <BoxName initial={box.label} placeholder="Name this box" onDone={(label) => ctx.rename(box, label)} />
        ) : (
          <span
            onPointerDownCapture={(event) => !ctx.readOnly && ctx.titlePressed(event, Boolean(selected))}
            onClick={(event) => !ctx.readOnly && ctx.titleClicked(id, 'box', event)}
            onDoubleClick={(event) => {
              if (ctx.readOnly || event.shiftKey || event.metaKey || event.ctrlKey) return;
              event.stopPropagation();
              ctx.startRenaming(box.id);
            }}
            className="min-w-0 flex-1 truncate text-xs font-semibold tracking-[0.12em] uppercase"
            style={{ color: colour ? ink(colour) : 'var(--color-accent-deep)' }}
          >
            {name}
          </span>
        )}
        {!box.collapsed && (
          <button
            type="button"
            title="Zoom to this box"
            aria-label={`Zoom to ${name}`}
            onClick={(event) => {
              event.stopPropagation();
              ctx.zoomTo(id);
            }}
            className="nodrag nopan flex size-5 shrink-0 items-center justify-center rounded text-ink-soft opacity-0 group-hover/box:opacity-100 hover:bg-accent-tint hover:text-accent-deep"
          >
            <svg viewBox="0 0 16 16" className="size-3.5" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true">
              <circle cx="7" cy="7" r="4.5" />
              <path d="M10.5 10.5 14 14M5 7h4M7 5v4" />
            </svg>
          </button>
        )}
        {!ctx.readOnly && (
          <button
            type="button"
            aria-label={`Actions for ${name}`}
            onClick={(event) => {
              event.stopPropagation();
              ctx.boxMenu(box.id, { x: event.clientX, y: event.clientY });
            }}
            className="nodrag nopan flex size-5 shrink-0 items-center justify-center rounded text-ink-soft opacity-0 group-hover/box:opacity-100 focus-visible:opacity-100 hover:bg-accent-tint"
          >
            ⋮
          </button>
        )}
      </div>
    </div>
  );
}

const nodeTypes = { card: CardView, box: BoxView };

/**
 * What was let go on a card (the POC's *Dropped on an Item* menu): *Child of* it,
 * which makes it the parent of the Item, or *Merge into* it, which adds the Item's
 * words to it. Child of is not offered where it would put the Item inside itself or
 * something it holds, or where it is already inside. The menu is the one a row let go
 * on a row asks (`DropMenu`), with what going inside clears said under *Child of*.
 */
function DropQuestion({
  ask,
  board,
  items,
  children,
  held,
  onAnswer,
}: {
  ask: DropAsk;
  board: Board;
  items: ReadonlyMap<string, Item>;
  children: readonly ChildRow[];
  held: Parameters<typeof lossesOf>[0];
  onAnswer: (answer: 'inside' | 'merge' | null) => void;
}) {
  const target = board.cards.find((card) => card.id === ask.targetCardId);
  const parent = target && items.get(target.itemId);
  if (!parent) return null;
  const name = itemLabel(parent);
  const dropped = items.get(ask.itemId);
  const answers = dropAnswers(ask.itemId, parent.id, children, itemFromASource(dropped ? [dropped, parent] : [parent]) === undefined);
  const stageLine = answers.includes('inside') ? stageLossLine(lossesOf(held, [ask.itemId], { kind: 'inside', parent: name }), { kind: 'inside', parent: name }) : null;
  return <DropMenu at={ask.at} name={name} answers={answers} stageLine={stageLine} onAnswer={onAnswer} />;
}

/**
 * A label typed for a link or a free line: kept on Enter, on leaving it, or
 * when its menu closes, if changed; Escape leaves it as it was. Enter and
 * Escape close the menu.
 */
function LabelField({ initial, label, onDone, onEnd }: { initial: string; label: string; onDone: (label: string) => void; onEnd: () => void }) {
  const [text, setText] = useState(initial);
  // What is typed, and what was last sent or found there: each keep sends the text only where it differs.
  const kept = useRef<{ text: string; sent: string; escaped: boolean }>({ text: initial, sent: initial, escaped: false });
  kept.current.text = text;
  const keep = () => {
    const typed = kept.current.text.trim();
    if (kept.current.escaped || typed === kept.current.sent) return;
    kept.current.sent = typed;
    onDone(typed);
  };
  useEffect(() => {
    // Mounted again in development's double run: nothing has been let go.
    kept.current.escaped = false;
    // Closed by a press elsewhere, which takes the field away before it can lose the focus.
    return keep;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return (
    <input
      autoFocus
      value={text}
      maxLength={200}
      placeholder="Label (optional)"
      aria-label={label}
      onChange={(event) => setText(event.target.value)}
      onKeyDown={(event) => {
        event.stopPropagation();
        if (event.key === 'Enter') keep();
        if (event.key === 'Escape') kept.current.escaped = true;
        if (event.key === 'Enter' || event.key === 'Escape') onEnd();
      }}
      onBlur={keep}
      className="w-full rounded-md border border-shade/10 bg-field px-2 py-1 text-sm outline-none focus:border-accent"
    />
  );
}

/** A label typed and not yet kept is kept before what it labels is removed: leaving the field keeps it, and some browsers' buttons take no focus. */
function keepTyped() {
  if (document.activeElement instanceof HTMLInputElement) document.activeElement.blur();
}

/** A link right-clicked (the POC's was clicked): its kind, its own label, and *Remove link*. */
function LinkMenu({
  at,
  link,
  kinds,
  onKind,
  onLabel,
  onRemove,
  onClose,
}: {
  at: { x: number; y: number };
  link: { id: string; kindId: string; label: string | null } | undefined;
  kinds: readonly LineKind[];
  onKind: (linkId: string, kindId: string) => void;
  onLabel: (linkId: string, label: string) => void;
  onRemove: (linkId: string) => void;
  onClose: () => void;
}) {
  if (!link) return null;
  return (
    <Floating at={{ x: at.x + 6, y: at.y + 6 }} label="Link" onClose={onClose}>
      <div className="w-56 p-1">
        <p className="px-1 pb-1 text-xs font-semibold tracking-[0.12em] text-accent-deep uppercase">Kind</p>
        {kinds.map((one) => (
          <button
            key={one.id}
            type="button"
            role="menuitemradio"
            aria-checked={one.id === link.kindId}
            onClick={() => {
              if (one.id !== link.kindId) onKind(link.id, one.id);
              onClose();
            }}
            className={`flex w-full items-center gap-2 rounded px-2 py-1 text-left text-sm hover:bg-accent-tint ${one.id === link.kindId ? 'font-medium text-accent-deep' : 'text-ink'}`}
          >
            <KindSample kind={one} />
            {one.name}
          </button>
        ))}
        <div className="mt-2">
          <LabelField initial={link.label ?? ''} label="Label of this link" onDone={(label) => onLabel(link.id, label)} onEnd={onClose} />
        </div>
        <button type="button" role="menuitem" onClick={() => (keepTyped(), onRemove(link.id))} className="mt-1 w-full rounded px-2 py-1 text-left text-sm text-over-ink hover:bg-accent-tint">
          Remove link
        </button>
      </div>
    </Floating>
  );
}

/** A free line right-clicked, or just drawn: its label, and *Remove line*. */
function LineMenu({
  at,
  line,
  onLabel,
  onRemove,
  onClose,
}: {
  at: { x: number; y: number };
  line: BoardLine | undefined;
  onLabel: (lineId: string, label: string) => void;
  onRemove: (line: BoardLine) => void;
  onClose: () => void;
}) {
  if (!line) return null;
  return (
    <Floating at={{ x: at.x + 6, y: at.y + 6 }} label="Line" onClose={onClose}>
      <div className="w-56 p-1">
        <LabelField initial={line.label} label="Label this line" onDone={(label) => onLabel(line.id, label)} onEnd={onClose} />
        <button type="button" role="menuitem" onClick={() => (keepTyped(), onRemove(line))} className="mt-1 w-full rounded px-2 py-1 text-left text-sm text-over-ink hover:bg-accent-tint">
          Remove line
        </button>
      </div>
    </Floating>
  );
}

/** Snap to grid, remembered per board on this device. */
function useGrid(panelId: string): [boolean, () => void] {
  const key = `cockpit-board-grid:${panelId}`;
  const [grid, setGrid] = useState(() => {
    try {
      return localStorage.getItem(key) !== 'off';
    } catch {
      return true;
    }
  });
  const toggle = () =>
    setGrid((was) => {
      try {
        localStorage.setItem(key, was ? 'off' : 'on');
      } catch {
        // A private window: kept for this visit only.
      }
      return !was;
    });
  return [grid, toggle];
}

type Pending = { x: number; y: number; w: number; h: number; parentBoxId: string | null };
/**
 * What was let go over a card: where to ask, the card it is on, the Item let go, its own card on this board
 * (`fromCardId`, null where it has none), and, for a lone row from the Panels, the Panel and parent it was lifted from.
 */
type DropAsk = {
  at: { x: number; y: number };
  targetCardId: string;
  itemId: string;
  fromCardId: string | null;
  lifted: { panelId: string | null; parentId: string | null } | null;
};

interface BoardProps {
  workspaceId: string;
  /** The Dashboard the whiteboard Panel is on: whose Panels the rows come from, and what they are picked in. */
  dashboardId: string;
  /** The whiteboard Panel itself, whose cards, boxes and free lines are drawn. */
  panelId: string;
  readOnly: boolean;
  /** Where the tools are drawn, in the bar above the opened board; on the board itself where absent. */
  toolsIn?: HTMLElement | null;
  /** Drawn inside its whiteboard Panel on the Dashboard: no drawing tools, the plain wheel scrolls the Dashboard and Ctrl+wheel zooms. */
  inPanel?: boolean;
}

function BoardInner({ workspaceId, dashboardId, panelId, readOnly, toolsIn = null, inPanel = false }: BoardProps) {
  const { data } = useSnapshot(workspaceId);
  /** How wide every card on this board is drawn, from its Panel's card size (issue 2302). */
  const thisPanel = data?.panels.find((one) => one.id === panelId);
  const cardWidth = cardWidthFor(thisPanel?.cardSize);
  const openItem = useOpenItem();
  const send = useSendCommand();
  const latest = useLatestSnapshot();
  const offerToUndo = useUndo();
  const flow = useReactFlow<FlowNode, LinkEdge>();
  const flowStore = useStoreApi();
  const initialised = useNodesInitialized();
  const { zoom } = useViewport();
  const [tool, setTool] = useState<Tool>('select');
  const [grid, toggleGrid] = useGrid(panelId);
  const [full, setFull] = useState(false);
  // Full screen covers the bar the tools are drawn in, so they come back onto the board.
  const toolsHere = full ? null : toolsIn;
  const [width, setWidth] = useState(1000);
  const [nodes, setNodes] = useState<FlowNode[]>([]);
  const [unfolded, setUnfolded] = useState<ReadonlySet<string>>(new Set());
  const [flashId, setFlashId] = useState<string | null>(null);
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [drawing, setDrawing] = useState<{ x0: number; y0: number; x1: number; y1: number } | null>(null);
  // Links and free lines ("Brainstorming: the whiteboard can't show how Items connect", issue 1831): the kind the next link is drawn as, whether every link names its kind, the link under the pointer, and a link's or line's menu.
  const [kindId, setKindId] = useState<string | null>(null);
  const [showLabels, setShowLabels] = useState(false);
  const [hoveredLink, setHoveredLink] = useState<string | null>(null);
  const [linkMenu, setLinkMenu] = useState<{ linkId: string; at: { x: number; y: number } } | null>(null);
  const [lineMenu, setLineMenu] = useState<{ lineId: string; at: { x: number; y: number } } | null>(null);
  /** Whether Escape has something to leave: full screen, a tool other than Select, a box or line being drawn, or a link or line menu. Read by the key listener, which is not re-made as these change. */
  const escapable = useRef(false);
  /** Whether Escape has something other than selected lines to leave: then it leaves that, and the lines stay selected. */
  const escapeLeavesOthers = useRef(false);
  /** The arrows and free lines selected, beside the cards and boxes the board's flow selects: a line is no Item, so it is never part of the pick. */
  const [linesSelected, setLinesSelected] = useState<LinesSelected>(NO_LINES);
  const [pending, setPending] = useState<Pending | null>(null);
  const [line, setLine] = useState<string | null>(null);
  const [boxMenu, setBoxMenu] = useState<{ boxId: string; at: { x: number; y: number } } | null>(null);
  const [cardMenu, setCardMenu] = useState<{ itemId: string; at: { x: number; y: number }; n: number } | null>(null);
  const [deleting, setDeleting] = useState<BoardBox | null>(null);
  /** The card a card or row being dragged is over, and what was let go over a card, waiting for *Child of* or *Merge into*. */
  const [dropTargetId, setDropTargetId] = useState<string | null>(null);
  const [dropAsk, setDropAsk] = useState<DropAsk | null>(null);
  /** The boxes what is being dragged would land in, outlined (“Whiteboard: a card dropped over a box's edge…”, issue 2295), by id, joined so a drag over the same ones draws nothing again. */
  const [dropBoxKey, setDropBoxKey] = useState('');
  const dropBoxIds = useMemo<ReadonlySet<string>>(() => (dropBoxKey ? new Set(dropBoxKey.split(',')) : NO_BOXES), [dropBoxKey]);
  /** What was let go on the board that leaves somewhere else, waiting for *Move* or *Add* (issue 2282), and a card let go on another Panel. */
  const [filingAsk, setFilingAsk] = useState<{ dropped: Dropped[]; leaves: string | undefined } | null>(null);
  const [cardAsk, setCardAsk] = useState<{ cardId: string; itemId: string; target: { panelId: string; name: string; order: string[] }; addBlocked: string | null } | null>(null);
  /** Counted up to draw every node again from the read, where a card was dragged and nothing is sent. */
  const [redrawn, setRedrawn] = useState(0);
  const wrapper = useRef<HTMLDivElement>(null);
  const renameLater = useRef<number | null>(null);
  const nodesNow = useRef<FlowNode[]>([]);
  const pressedAt = useRef<{ x: number; y: number; wasSelected: boolean } | null>(null);
  const cameraPlaced = useRef(false);
  const lastClick = useRef<{ id: string; at: number } | null>(null);
  const narrow = width < NARROW;
  // clock-ok: the due pills on cards are read against now, as a row's are.
  const now = Date.now();

  useEffect(() => {
    const el = wrapper.current;
    if (!el || typeof ResizeObserver !== 'function') return;
    const watch = new ResizeObserver((entries) => setWidth(entries[0]?.contentRect.width ?? 1000));
    watch.observe(el);
    return () => watch.disconnect();
  }, []);

  const board = useMemo(() => boardOf(data, panelId), [data, panelId]);
  const items = useMemo(() => new Map((data?.items ?? []).map((item) => [item.id, item])), [data?.items]);
  const childrenOf = useCallback(
    (itemId: string) => childIdsOf(data?.children ?? [], itemId).flatMap((id) => (items.has(id) ? [items.get(id)!] : [])),
    [data?.children, items],
  );
  const attachmentIdsByItem = useMemo(() => {
    const owned = new Map<string, string[]>();
    for (const attachment of data?.attachments ?? []) owned.set(attachment.itemId, [...(owned.get(attachment.itemId) ?? []), attachment.id]);
    return owned;
  }, [data?.attachments]);
  const attachmentIdsOf = useCallback((itemId: string) => attachmentIdsByItem.get(itemId) ?? [], [attachmentIdsByItem]);
  const cardOf = useCallback((id: string) => board.cards.find((card) => card.id === id), [board.cards]);
  const kinds = useMemo(() => kindsOrFixed(workspaceId, data?.whiteboards?.lineKinds), [workspaceId, data?.whiteboards?.lineKinds]);
  const kind = kinds.find((one) => one.id === kindId) ?? kinds[0]!;
  const allLinks = data?.whiteboards?.links;
  const boxOf = useCallback((id: string) => board.boxes.find((box) => box.id === id), [board.boxes]);

  const envelope = () => ({ commandId: uuidv7(), issuedAt: new Date().toISOString(), workspaceId });
  const run = (change: CommandArgs, notDone: string) =>
    send(change).catch((failure: unknown) => offerToUndo({ what: `${notDone} ${whyNotDone(failure)}` }));

  // Nodes: boxes first, parents before what they hold, then cards; positions as the read has them.
  useEffect(() => {
    setNodes((was) => {
      const selected = new Set(was.filter((node) => node.selected).map((node) => node.id));
      const drawnBefore = new Set(was.map((node) => node.id));
      // A card new to the board (one just placed from a picked row) is selected where its Item is picked, as the pick says.
      const pickedHere = pickedNow(dashboardScope(dashboardId));
      const boxes = board.boxes.map(
        (box): BoxNode => ({
          id: box.id,
          type: 'box',
          position: { x: box.x, y: box.y },
          ...(box.parentBoxId ? { parentId: box.parentBoxId } : {}),
          width: box.w,
          height: box.collapsed ? BOX_HEAD : box.h,
          hidden: hiddenByCollapse(board.boxes, box.parentBoxId),
          // Under the lines, which stay under the cards: a line across a box shows over its fill.
          zIndex: -1,
          selected: selected.has(box.id),
          data: { box },
        }),
      );
      const cards = board.cards
        .filter((card) => items.has(card.itemId))
        .map(
          (card): CardNode => ({
            id: card.id,
            type: 'card',
            position: { x: card.x, y: card.y },
            ...(card.boxId ? { parentId: card.boxId } : {}),
            hidden: hiddenByCollapse(board.boxes, card.boxId),
            selected: selected.has(card.id) || (!drawnBefore.has(card.id) && pickedHere.has(card.itemId)),
            data: { itemId: card.itemId },
          }),
        );
      return [...boxes, ...cards];
    });
  }, [board, items, redrawn, dashboardId]);

  // ---- Links: every one with both Items drawn here, as a card or inside an unfolded card ----
  const linksOnBoard = useMemo(
    () => linksDrawn(allLinks ?? [], kinds, board, items, (itemId) => (unfolded.has(itemId) ? childIdsOf(data?.children ?? [], itemId) : [])),
    [allLinks, kinds, board, unfolded, data?.children, items],
  );

  // ---- Lines selected: the arrows this board draws and its free lines, as far as they are still drawn ----
  const linesNow = useMemo(
    () => stillDrawn(linesSelected, new Set(linksOnBoard.map((drawn) => drawn.link.id)), new Set(board.lines.map((one) => one.id))),
    [linesSelected, linksOnBoard, board.lines],
  );
  const edges = useMemo(
    () =>
      linksOnBoard.map((drawn) =>
        // A link whose menu is open is drawn as one under the pointer is.
        linkEdgeOf(drawn, {
          hovered: hoveredLink === drawn.link.id || linkMenu?.linkId === drawn.link.id,
          selected: linesNow.links.has(drawn.link.id),
          showLabels,
          // The sides it is held to on this board ("Whiteboard lines: a link ignores the dots it was drawn between…", issue 2067).
          held: board.linkSides.get(drawn.link.id) ?? null,
        }),
      ),
    [linksOnBoard, hoveredLink, linkMenu?.linkId, linesNow, showLabels, board.linkSides],
  );

  // ---- Selection: the Dashboard's, shown on its cards and written by selecting them ----
  const selectedCards = nodes.filter((node) => node.selected && node.type === 'card') as CardNode[];
  const selectedItemIds = selectedCards.map((node) => node.data.itemId).join(',');
  const scope = dashboardScope(dashboardId);
  const { picked } = useSelection(scope);
  // Escape also lets lines go; it is claimed for them only when nothing else selected is left for the next Escape to reach.
  // A selected free line's end being dragged by its grip ("Whiteboard lines: a free line drawn to a card's dot is left behind when the card moves…", issue 2066).
  const [regrip, setRegrip] = useState<{ lineId: string; end: LineEnd; fixed: Point; at: Point } | null>(null);
  // A selected link's end being dragged by its grip ("Whiteboard lines: a link ignores the dots it was drawn between…", issue 2067).
  const [linkRegrip, setLinkRegrip] = useState<{ linkId: string; end: LinkEnd; down: Point; fixed: Point; at: Point } | null>(null);
  const somethingElseToLeave = full || tool !== 'select' || drawing !== null || regrip !== null || linkRegrip !== null || linkMenu !== null || lineMenu !== null;
  escapeLeavesOthers.current = somethingElseToLeave;
  escapable.current = somethingElseToLeave || (linesCount(linesNow) > 0 && picked.size === 0 && !nodes.some((node) => node.selected));
  // Cards selected here pick their Items for the whole Dashboard, so their rows in the column are picked and the pick
  // stays once the board is closed; the pick is read afresh, and left alone where the cards selected are the ones it selected.
  useEffect(() => {
    if (readOnly || !initialised) return;
    const drawn = new Set(board.cards.filter((card) => items.has(card.itemId)).map((card) => card.itemId));
    updateSelection(scope, (was) => afterSelectingOnTheBoard(was, selectedItemIds ? selectedItemIds.split(',') : [], drawn));
    // Only a change of what is selected writes the pick, never the board's own redraws, nor a node being measured again
    // as one is added.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedItemIds]);
  // What the pick holds is what the board selects: its cards are selected, and are let go of when the pick ends.
  useEffect(() => {
    const cards = board.cards.filter((card) => picked.has(card.itemId));
    const ids = new Set(cards.map((card) => card.id));
    // Selected on the board already, as a pick made by selecting them is: the person is looking at them, so nothing moves.
    const selectedHere = cards.length > 0 && cards.every((card) => nodesNow.current.find((node) => node.id === card.id)?.selected);
    setNodes((was) => was.map((node) => (node.type !== 'card' || node.selected === ids.has(node.id) ? node : { ...node, selected: ids.has(node.id) })));
    if (cards.length === 0 || selectedHere) return;
    // Cards selected by a row picked beside the board are the selection now: the lines let go, as for a card clicked.
    setLinesSelected(NO_LINES);
    // Brought into view only where it is off screen.
    const last = flow.getInternalNode(cards[cards.length - 1]!.id);
    const area = wrapper.current?.getBoundingClientRect();
    if (!last || !area) return;
    const { x, y } = last.internals.positionAbsolute;
    const w = last.measured.width ?? cardWidth;
    const h = last.measured.height ?? CARD_H;
    const topLeft = flow.flowToScreenPosition({ x, y });
    const bottomRight = flow.flowToScreenPosition({ x: x + w, y: y + h });
    if (topLeft.x >= area.left && topLeft.y >= area.top && bottomRight.x <= area.right && bottomRight.y <= area.bottom) return;
    void flow.setCenter(x + w / 2, y + h / 2, { zoom: Math.max(zoom, 0.6), duration: 400 });
    // Only a change of what the rows hold moves the board, never the board's own redraws.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [picked]);

  // ---- The camera ----
  useEffect(() => {
    if (!initialised || cameraPlaced.current || nodes.length === 0) return;
    cameraPlaced.current = true;
    const kept = inPanel ? readBoardView(browserStore(), panelId) : null;
    if (kept) void flow.setViewport(kept);
    else if (readOnly) {
      const tops = nodes.filter((node) => !node.parentId);
      void flow.setViewport({
        x: 16 - Math.min(...tops.map((node) => node.position.x)) * PHONE_ZOOM,
        y: 64 - Math.min(...tops.map((node) => node.position.y)) * PHONE_ZOOM,
        zoom: PHONE_ZOOM,
      });
    } else void flow.fitView({ padding: 0.1, maxZoom: 1 });
  }, [initialised, nodes, readOnly, flow, inPanel, panelId]);
  // Once the board is drawn on opening, keyboard focus on the last picked Item's card: not on later picks in the column,
  // which would take the focus from the row just clicked. A phone's board is only looked at.
  const focusedOnOpening = useRef(false);
  const stopFocusing = useRef<(() => void) | null>(null);
  useEffect(() => () => stopFocusing.current?.(), []);
  useEffect(() => {
    // Once per opening: the board is measured again whenever a node is added, which must not take focus back.
    if (readOnly || inPanel || !initialised || focusedOnOpening.current) return;
    focusedOnOpening.current = true;
    stopFocusing.current = focusWhenDrawn(() => {
      const id = lastPickedItem(selectionNow(scope));
      const cards = new Set(board.cards.filter((card) => card.itemId === id).map((card) => card.id));
      return firstDrawnOf([...(wrapper.current?.querySelectorAll<HTMLElement>('.react-flow__node-card') ?? [])].filter((node) => cards.has(node.dataset.id ?? '')));
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialised]);
  const fitAll = useCallback(() => void flow.fitView({ duration: 400, padding: 0.1, maxZoom: 1.5 }), [flow]);
  // The Panel's *Fit in window* button shows the whole board again, as on the first visit.
  useEffect(() => {
    if (!inPanel) return;
    const onFit = (event: Event) => {
      if ((event as CustomEvent<string>).detail !== panelId) return;
      // Fitted, the board is not one that was left somewhere: it fits the whole board again on the next visit.
      forgetBoardView(browserStore(), panelId);
      void flow.fitView({ duration: 400, padding: 0.1, maxZoom: 1 });
    };
    window.addEventListener(FIT_BOARD_IN_PANEL, onFit);
    return () => window.removeEventListener(FIT_BOARD_IN_PANEL, onFit);
  }, [inPanel, panelId, flow]);
  const zoomTo = useCallback((nodeId: string) => void flow.fitView({ nodes: [{ id: nodeId }], duration: 500, padding: 0.12 }), [flow]);
  const flash = useCallback(
    (nodeId: string) => {
      setFlashId(nodeId);
      window.setTimeout(() => setFlashId(null), 1400);
      void flow.fitView({ nodes: [{ id: nodeId }], duration: 450, maxZoom: Math.max(zoom, 1), padding: 0.4 });
    },
    [flow, zoom],
  );

  // A card asked to be shown (Relations' *On whiteboards*): selected, brought into view and flashed.
  const wantedNow = useCardWanted();
  useEffect(() => {
    if (!initialised) return;
    const cardId = cardWanted(panelId);
    if (!cardId || !cardOf(cardId)) return;
    setNodes((was) => was.map((node) => ({ ...node, selected: node.id === cardId })));
    window.setTimeout(() => flash(cardId), 50);
  }, [initialised, wantedNow, panelId, cardOf, flash]);

  // ---- Changes ----
  const toggleCollapsed = useCallback(
    (box: BoardBox) => run({ name: 'set_box_collapsed', payload: { ...envelope(), boxId: box.id, collapsed: !box.collapsed } }, 'The box was not changed.'),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [workspaceId],
  );
  const rename = (box: BoardBox, label: string | null) => {
    setRenamingId(null);
    if (label === null || label === box.label) return;
    void run({ name: 'rename_box', payload: { ...envelope(), boxId: box.id, label } }, 'The box was not renamed.');
  };
  const resized = (box: BoardBox, frame: { x: number; y: number; width: number; height: number }) => {
    const [x, y, w, h] = [Math.round(frame.x), Math.round(frame.y), Math.round(frame.width), Math.round(frame.height)];
    // A press on the resize band that never moved ends with the same frame, and is no resize.
    if (x === box.x && y === box.y && w === box.w && h === box.h) return;
    void run({ name: 'resize_box', payload: { ...envelope(), boxId: box.id, x, y, w, h } }, 'The box was not resized.');
  };
  const setColour = (box: BoardBox, colour: Swatch | null) =>
    void run({ name: 'set_box_colour', payload: { ...envelope(), boxId: box.id, colour } }, 'The colour was not changed.');
  const deleteBox = (box: BoardBox) => {
    setDeleting(null);
    // The Items whose last card the box held are in the Inbox then, which the bar says as a card's removal does.
    const inside = whatRemovalTakes({ cards: board.cards, boxes: board.boxes, links: [], lines: [] }, panelId, { cardIds: [], boxIds: [box.id], linkIds: [], lineIds: [] }).cards;
    const left = data ? itemsLeftInTheInboxByTakingOff(data, inside.map((card) => card.id)).map(itemLabel) : [];
    const answer = send({ name: 'delete_box', payload: { ...envelope(), boxId: box.id } });
    answer.catch(() => {});
    offerToUndo({
      what: `“${box.label || 'Box'}” deleted${left.length === 1 ? `, “${left[0]}” back in the Inbox` : left.length > 1 ? `, ${left.length} items back in the Inbox` : ''}`,
      unlessRefused: answer,
      undo: () => send({ name: 'restore_box', payload: { ...envelope(), boxId: box.id } }),
    });
  };

  // ---- Links, their kinds, and free lines ----
  /**
   * A dot dragged from a card, a box or an Item inside an unfolded card, and let go: an end within reach of a dot lands
   * on it. Two Items (a card, or an Item inside an unfolded card) are linked, as a drag to a card's body has always done;
   * a box at either end, or an end let go in open space, draws a free line ("Whiteboard lines: ends don't snap to dots…", issue 2065).
   */
  const onConnectEnd = (event: MouseEvent | TouchEvent, state: FinalConnectionState) => {
    const pointer = pointerOf(event);
    const from = anchorOf(state.fromHandle);
    if (readOnly || !from || !pointer) return;
    const dots = dotsOnBoard();
    const onDot = nearestDot(dots, pointer);
    const itemOf = (anchor: { nodeId: string; inside: string | null }) => anchor.inside ?? cardOf(anchor.nodeId)?.itemId ?? null;
    const under = typeof document === 'undefined' ? null : document.elementFromPoint(pointer.x, pointer.y);
    // An Item inside the card the drag began from is what that card holds, and no board draws a link to it.
    const overOwnFrame = under?.closest('.react-flow__node')?.getAttribute('data-id') === from.nodeId;
    const nested = overOwnFrame ? null : (under?.closest('[data-nested-item]')?.getAttribute('data-nested-item') ?? null);
    const toNode = state.toNode && state.toNode.id !== from.nodeId ? cardOf(state.toNode.id) : undefined;
    const onCard = cardAt(flow.screenToFlowPosition(pointer), new Set([from.nodeId])) ?? toNode;
    const made = whatTheDragMakes({ from, to: onDot?.anchor ?? null, bodyItemId: nested ?? onCard?.itemId ?? null, overOwnFrame, itemOf });
    if (made.make === 'nothing') return;
    if (made.make === 'link') {
      // Held on this board to the dot it was drawn from, and to the one it was let go on, if any (issue 2067).
      void run(
        {
          name: 'link_items',
          payload: { ...envelope(), linkId: uuidv7(), fromItemId: made.fromItemId, toItemId: made.toItemId, kindId: kind.id, panelId, fromSide: from.side, toSide: onDot?.anchor.side ?? null },
        },
        'The link was not made.',
      );
      return;
    }
    const start = dots.find((dot) => dot.anchor.nodeId === from.nodeId && dot.anchor.inside === from.inside && dot.anchor.side === from.side);
    if (!start) return;
    const a = pointSent(flowOfDot(start), flowOfDot(start), null);
    const b = pointSent(onDot ? flowOfDot(onDot) : null, flow.screenToFlowPosition(pointer, { snapToGrid: false }), grid ? GRID : null);
    // A line under 12 board units long draws nothing, as Draw line's.
    if (Math.hypot(b.x - a.x, b.y - a.y) < 12) return;
    const lineId = uuidv7();
    // Each end that landed on a dot is held to it (issue 2066).
    void run(
      {
        name: 'draw_line',
        payload: { ...envelope(), lineId, panelId, x1: a.x, y1: a.y, x2: b.x, y2: b.y, label: '', start: heldEndOf(from), end: onDot ? heldEndOf(onDot.anchor) : null },
      },
      'The line was not drawn.',
    );
    setLineMenu({ lineId, at: pointer });
  };
  const removeLink = (linkId: string) => {
    setLinkMenu(null);
    // Gone from under the pointer, which will not be heard leaving it.
    setHoveredLink(null);
    const answer = send({ name: 'unlink_items', payload: { ...envelope(), linkId } });
    answer.catch(() => {});
    offerToUndo({ what: 'Link removed', unlessRefused: answer, undo: () => send({ name: 'restore_link', payload: { ...envelope(), linkId } }) });
  };
  const addKind = (made: KindFields) => {
    const id = uuidv7();
    setKindId(id);
    void run({ name: 'add_line_kind', payload: { ...envelope(), kindId: id, ...made } }, 'The line kind was not added.');
  };
  const editKind = (was: LineKind, to: KindFields) => void run({ name: 'edit_line_kind', payload: { ...envelope(), kindId: was.id, ...to } }, 'The line kind was not changed.');
  const deleteKind = (gone: LineKind) => {
    if (kindId === gone.id) setKindId(null);
    const answer = send({ name: 'delete_line_kind', payload: { ...envelope(), kindId: gone.id } });
    answer.catch(() => {});
    offerToUndo({
      what: `“${gone.name}” deleted; its links are Related now`,
      unlessRefused: answer,
      undo: () => send({ name: 'restore_line_kind', payload: { ...envelope(), kindId: gone.id } }),
    });
  };
  const removeLine = (line: BoardLine) => {
    setLineMenu(null);
    const answer = send({ name: 'delete_line', payload: { ...envelope(), lineId: line.id } });
    answer.catch(() => {});
    offerToUndo({ what: 'Line removed', unlessRefused: answer, undo: () => send({ name: 'restore_line', payload: { ...envelope(), lineId: line.id } }) });
  };

  // ---- Delete: everything selected on this board goes at once, as one change with one Undo ----
  /** What the board has selected, as the ids one *remove from board* names. */
  const selectionToRemove = () =>
    removalOfSelection(
      board,
      { nodeIds: nodesNow.current.filter((node) => node.selected && !node.hidden).map((node) => node.id), linkIds: linesNow.links, lineIds: linesNow.lines },
      new Set(linksOnBoard.map((drawn) => drawn.link.id)),
    );
  const deleteSelection = (removal = selectionToRemove()) => {
    const named = howManyNamed(removal);
    if (readOnly || named === 0) return;
    // Over the bound nothing is sent and nothing moves: the bar says to select fewer.
    if (named > DELETE_AT_MOST) {
      offerToUndo({ what: tooManySaid(named) });
      return;
    }
    setLinkMenu(null);
    setLineMenu(null);
    setHoveredLink(null);
    sendRemoval(
      { send, offerToUndo, setLine, why: whyNotDone, remember: rememberWhatWasRemoved, envelope },
      { cards: board.cards, boxes: board.boxes, links: allLinks ?? [], lines: board.lines },
      panelId,
      removal,
      // The Items whose last card this takes off are in the Inbox then, which the bar says.
      data ? itemsLeftInTheInboxByTakingOff(data, whatRemovalTakes({ cards: board.cards, boxes: board.boxes, links: allLinks ?? [], lines: board.lines }, panelId, removal).cards.map((card) => card.id)).map(itemLabel) : [],
    );
  };
  /** Delete or Backspace with the keyboard on this board; true when it removed the selection. */
  const deleteKeyPressed = (event: KeyboardEvent): boolean => {
    const removal = selectionToRemove();
    const typing = event.target instanceof HTMLElement && (/INPUT|TEXTAREA/.test(event.target.tagName) || event.target.isContentEditable);
    const acts = deleteKeyActs({
      key: event.key,
      modified: event.ctrlKey || event.metaKey || event.altKey || event.shiftKey,
      repeat: event.repeat,
      defaultPrevented: event.defaultPrevented,
      typing,
      windowOpen: document.querySelector('[role="dialog"], [role="alertdialog"], [role="menu"]') !== null,
      focusOnBoard: wrapper.current?.contains(document.activeElement) ?? false,
      readOnly,
      named: howManyNamed(removal),
    });
    if (acts) deleteSelection(removal);
    return acts;
  };
  const deleteKeyNow = useRef(deleteKeyPressed);
  deleteKeyNow.current = deleteKeyPressed;

  // ---- Lines selected as cards are; their menu opens on right-click, a long press or the menu key ----
  /** A click on an arrow or free line: it alone, or toggled with Shift, Ctrl or Cmd held. */
  const selectLine = (ref: LineRef, additive: boolean) => {
    setLinkMenu(null);
    setLineMenu(null);
    setLinesSelected((was) => afterClickingALine(was, ref, additive));
    if (!additive) setNodes((was) => (was.some((node) => node.selected) ? was.map((node) => (node.selected ? { ...node, selected: false } : node)) : was));
  };
  const openLineMenu = (ref: LineRef, at: { x: number; y: number }) => {
    const selectedAlready = (ref.kind === 'link' ? linesNow.links : linesNow.lines).has(ref.id);
    if (!selectedAlready) selectLine(ref, false);
    if (ref.kind === 'link') setLinkMenu({ linkId: ref.id, at });
    else setLineMenu({ lineId: ref.id, at });
  };
  /** The free lines where they are drawn, each held end on its dot (issue 2066). */
  const linesAsDrawn = () => freeLinesAsDrawn(board.lines, (id) => flow.getInternalNode(id), flow.getZoom(), wrapper.current);
  /** The menu key (or Shift+F10) on the board's one selected line opens its menu at the middle of it; true when it did. */
  const openMenuOfSelectedLine = (): boolean => {
    if (readOnly || !(wrapper.current?.contains(document.activeElement) ?? false)) return false;
    if (nodesNow.current.some((node) => node.selected) || linesCount(linesNow) !== 1) return false;
    const link = [...linesNow.links][0];
    if (link !== undefined) {
      const path = wrapper.current!.querySelector<SVGPathElement>(`.react-flow__edge[data-id="${CSS.escape(link)}"] .react-flow__edge-path`)?.getBoundingClientRect();
      if (!path) return false;
      openLineMenu({ kind: 'link', id: link }, { x: path.left + path.width / 2, y: path.top + path.height / 2 });
      return true;
    }
    const line = linesAsDrawn().find((one) => linesNow.lines.has(one.id));
    if (!line) return false;
    openLineMenu({ kind: 'line', id: line.id }, flow.flowToScreenPosition({ x: (line.x1 + line.x2) / 2, y: (line.y1 + line.y2) / 2 }));
    return true;
  };
  const menuOfSelectedLine = useRef(openMenuOfSelectedLine);
  menuOfSelectedLine.current = openMenuOfSelectedLine;

  // The rectangle dragged on the board takes in the lines it touches, as it does the cards: arrows by the path drawn, free lines by their ends.
  const selectionRect = useStore((state) => (state.userSelectionActive ? state.userSelectionRect : null));
  useEffect(() => {
    const dom = flowStore.getState().domNode?.getBoundingClientRect();
    if (!selectionRect || readOnly || !dom) return;
    const left = dom.left + selectionRect.x;
    const top = dom.top + selectionRect.y;
    const segments: Parameters<typeof linesInside>[1][number][] = [];
    for (const edge of edges) {
      const path = wrapper.current?.querySelector<SVGPathElement>(`.react-flow__edge[data-id="${CSS.escape(edge.id)}"] .react-flow__edge-path`);
      const matrix = path?.getScreenCTM();
      if (!path || !matrix) continue;
      const [from, to] = [path.getPointAtLength(0), path.getPointAtLength(path.getTotalLength())];
      const a = new DOMPoint(from.x, from.y).matrixTransform(matrix);
      const b = new DOMPoint(to.x, to.y).matrixTransform(matrix);
      segments.push({ kind: 'link', id: edge.id, a: { x: a.x, y: a.y }, b: { x: b.x, y: b.y } });
    }
    for (const line of linesAsDrawn()) {
      segments.push({ kind: 'line', id: line.id, a: flow.flowToScreenPosition({ x: line.x1, y: line.y1 }), b: flow.flowToScreenPosition({ x: line.x2, y: line.y2 }) });
    }
    setLinesSelected(withLines(rectangleStartedWith.current, linesInside({ left, top, right: left + selectionRect.width, bottom: top + selectionRect.height }, segments)));
    // Only the rectangle moving takes lines in or lets them go.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectionRect]);

  // ---- Rename in place: a click on the title of what is selected, or F2 ----
  const titlePressed = (event: React.PointerEvent, wasSelected: boolean) => {
    pressedAt.current = { x: event.clientX, y: event.clientY, wasSelected };
  };
  const stopRenameLater = () => {
    if (renameLater.current) window.clearTimeout(renameLater.current);
    renameLater.current = null;
  };
  /** A box is renamed at once; a card's title waits out a double-click, which opens the Item instead. */
  const titleClicked = (id: string, kind: 'card' | 'box', event: React.MouseEvent) => {
    const press = pressedAt.current;
    pressedAt.current = null;
    stopRenameLater();
    if (!clickRenames(press, { x: event.clientX, y: event.clientY, detail: event.detail, shiftKey: event.shiftKey, metaKey: event.metaKey, ctrlKey: event.ctrlKey, altKey: event.altKey }, readOnly)) return;
    if (kind === 'box') setRenamingId(id);
    else
      renameLater.current = window.setTimeout(() => {
        renameLater.current = null;
        // Still the one selected: a click on another card, or a drag, in the meantime leaves it be.
        if (renameStillWanted(nodesNow.current.filter((node) => node.selected).map((node) => node.id), id)) setRenamingId(id);
      }, DOUBLE_MS + 20);
  };
  const renameCard = (item: Item, title: string | null) => {
    setRenamingId(null);
    if (title === null || title === '' || title === item.title) return;
    void run({ name: 'set_title', payload: { ...envelope(), itemId: item.id, title } }, 'The title was not changed.');
  };

  // ---- Take a card off: the card and nothing else ----
  const takeOff = (card: PlacedCard) => {
    const item = items.get(card.itemId);
    const answer = send({ name: 'take_card_off', payload: { ...envelope(), cardId: card.id } });
    answer.catch(() => {});
    // The card was the Item's last place when taking it off puts the Item in the Inbox (issue 2281).
    const backInTheInbox = data ? itemsLeftInTheInboxByTakingOff(data, [card.id]).length > 0 : false;
    const panelName = data?.panels.find((one) => one.id === panelId)?.name ?? 'this panel';
    offerToUndo({
      what: `“${item ? itemLabel(item) : 'Item'}” removed from ${panelName}${backInTheInbox ? ', back in the Inbox' : ''}`,
      unlessRefused: answer,
      undo: () => send({ name: 'put_cards_back', payload: { ...envelope(), cardIds: [card.id] } }),
    });
  };

  // ---- Dropped on a card: Child of it, or Merge into it ----
  /** The card on the board under a point on it, other than `leaving`: the one drawn last where several overlap. */
  const cardAt = (point: { x: number; y: number }, leaving: ReadonlySet<string>): PlacedCard | null => {
    const frames = board.cards.flatMap((card) => {
      const node = items.has(card.itemId) && !hiddenByCollapse(board.boxes, card.boxId) ? flow.getInternalNode(card.id) : undefined;
      if (!node) return [];
      const { x, y } = node.internals.positionAbsolute;
      return [{ id: card.id, x, y, w: node.measured.width ?? cardWidth, h: node.measured.height ?? CARD_H }];
    });
    const id = cardUnder(frames, point, leaving);
    return id ? (cardOf(id) ?? null) : null;
  };
  const pointerOf = (event: MouseEvent | TouchEvent | React.MouseEvent | React.TouchEvent) => {
    const at = 'changedTouches' in event ? event.changedTouches[0] : event;
    return at ? { x: at.clientX, y: at.clientY } : null;
  };
  /**
   * *Child of* moves the Item, as *Move to…*'s Child of an Item does ("Panels: Items put inside a parent stay where they were",
   * issue 1876): a card leaves the Panels of this Dashboard it is on, as a selection here does, and a lone row the
   * Panel or parent it was lifted from, as a row dropped onto a row does. Its own card here comes off too, since the
   * parent's unfolded card draws it now, and Undo puts it back once the Item is back where it was.
   */
  const putInside = (ask: DropAsk) => {
    const target = cardOf(ask.targetCardId);
    const parent = target && items.get(target.itemId);
    const child = items.get(ask.itemId);
    if (!parent || !child || !data) return;
    const from = ask.fromCardId ? cardOf(ask.fromCardId) : undefined;
    setUnfolded((was) => new Set([...was, parent.id]));
    addAsChildren(
      {
        workspaceId,
        send,
        latest,
        data,
        // What it clears was said in the drop menu, under Child of.
        stageAsked: true,
        where: pickedOnTheBoard(dashboardId, ask.lifted),
        offerToUndo: offeredWithItsCard(
          offerToUndo,
          from
            ? {
                takeOff: () => send({ name: 'take_card_off', payload: { ...envelope(), cardId: from.id } }),
                putBack: () => send({ name: 'put_cards_back', payload: { ...envelope(), cardIds: [from.id] } }),
              }
            : null,
        ),
      },
      [child],
      parent,
    );
  };
  const answerDrop = (answer: 'inside' | 'merge' | null) => {
    const ask = dropAsk;
    setDropAsk(null);
    setDropTargetId(null);
    if (!ask || !answer) return;
    if (answer === 'inside') putInside(ask);
    else {
      // The dropped Item's words go into the card's Item, which keeps its title; Undo brings the dropped Item back.
      const target = cardOf(ask.targetCardId);
      const into = target && items.get(target.itemId);
      const merged = items.get(ask.itemId);
      if (into && merged && data) void import('../topFiling').then(({ mergeInto }) => mergeInto({ workspaceId, send, latest, offerToUndo, data, readEveryInboxAgain: () => {} }, into, [merged]));
    }
  };

  /** Where a node now sits on the board itself. */
  const absoluteNow = (node: FlowNode) => flow.getInternalNode(node.id)?.internals.positionAbsolute ?? node.position;

  /** Whether the last press, or key, was held with Shift, Ctrl or Cmd: a card selected then is added to what is selected, lines too, and not instead of it. */
  const addingToSelection = useRef(false);
  /** The lines selected when the rectangle began, kept by one drawn with a modifier held. */
  const rectangleStartedWith = useRef<LinesSelected>(NO_LINES);
  const onNodesChange = useCallback((changes: NodeChange<FlowNode>[]) => {
    // A card or box selected on its own lets the selected lines go, as it lets go of the other cards.
    if (!addingToSelection.current && changes.some((change) => change.type === 'select' && change.selected)) setLinesSelected(NO_LINES);
    setNodes((was) => {
      // A box resized from its left or top edge moves what it holds with it, as the store keeps it: the library's changes
      // that hold them still on screen are left out, so the cards do not stay put during the drag and jump when it ends (“Whiteboard: a card dropped over a box's edge…”, issue 2295).
      const kept = withoutHoldStill(
        changes.filter((change) => change.type !== 'remove'),
        (id) => was.find((node) => node.id === id)?.parentId,
      );
      return applyNodeChanges(kept, was);
    });
  }, []);

  // ---- A card dragged off the board onto another Panel asks *Move* or *Add* as a row does (issue 2282) ----
  /** The Panel under a point outside this board that takes Items, with the element that draws it; null over anything else, and over this board's own Panel. */
  const panelOfItemsUnder = (point: { x: number; y: number }) => {
    const area = wrapper.current?.getBoundingClientRect();
    if (!area || (point.x >= area.left && point.x <= area.right && point.y >= area.top && point.y <= area.bottom)) return null;
    const cell = document.elementFromPoint(point.x, point.y)?.closest<HTMLElement>('[data-panel-cell]') ?? null;
    const target = data?.panels.find((one) => one.id === cell?.getAttribute('data-panel-cell'));
    return cell && target && target.id !== panelId && panelTakesItems(target) ? { cell, panel: target } : null;
  };
  /** The Panel a dragged card is ringed over, so letting go there is seen to file it. */
  const cardOver = useRef<HTMLElement | null>(null);
  const ringPanel = (cell: HTMLElement | null) => {
    if (cardOver.current === cell) return;
    cardOver.current?.removeAttribute('data-card-over');
    cell?.setAttribute('data-card-over', '');
    cardOver.current = cell;
  };
  /** What letting go of this card over that Panel does, which the label and the drop read alike; null where the Panel holds the Item already. */
  const cardLetGoOver = (card: PlacedCard, target: { id: string }, event: Parameters<typeof keysOf>[0]) => {
    const item = items.get(card.itemId);
    if (!item || !stillOpen(item) || data?.filings.some((one) => one.itemId === item.id && one.panelId === target.id)) return null;
    return whatLettingGoDoes({ panelId, arriving: true }, { kind: 'panel', panelId: target.id, addRefused: addGreyedFor(data, [item], target.id) !== null }, keysOf(event));
  };

  /** The card a lone card being dragged is over, which would take it, ringed while it is. */
  const onNodeDrag = (event: MouseEvent | TouchEvent | React.MouseEvent | React.TouchEvent, node: FlowNode, dragged: FlowNode[]) => {
    const pointer = pointerOf(event);
    const outside = pointer && node.type === 'card' && dragged.length === 1 ? panelOfItemsUnder(pointer) : null;
    const dragging = outside ? cardOf(node.id) : undefined;
    const goes = outside && dragging ? cardLetGoOver(dragging, outside.panel, event) : null;
    ringPanel(goes ? outside!.cell : null);
    if (pointer) sayWhatLettingGoDoes(goes?.label ?? null, { clientX: pointer.x, clientY: pointer.y });
    const over = pointer && node.type === 'card' && dragged.length === 1 ? cardAt(flow.screenToFlowPosition(pointer), new Set([node.id])) : null;
    setDropTargetId(over?.id ?? null);
    // The box each dragged card or box would be let go in, outlined; none while a card is over another card, which asks instead, or while a lone card is over another Panel, which files it there (“Whiteboard: a card dropped over a box's edge…”, issue 2295).
    outlineBoxes(over || outside ? [] : dragged.flatMap((one) => landsIn(one, dragged) ?? []));
  };
  /** The box a dragged card or box would land in: what the drop files it in and what the drag outlines (`boxUnder`). */
  const landsIn = (node: FlowNode, dragged: readonly FlowNode[]) =>
    boxUnder(board.boxes, absoluteNow(node), new Set(dragged.flatMap((one) => (one.type === 'box' ? [...boxesWithin(board.boxes, one.id)] : []))));
  const outlineBoxes = (boxes: readonly BoardBox[]) => setDropBoxKey([...new Set(boxes.map((box) => box.id))].sort().join(','));

  /** The card let go over a Panel of items, answered by the keys held or asked: filed at the gap it was let go in. */
  const fileCardLetGo = (card: PlacedCard, over: { cell: HTMLElement; panel: { id: string; name: string } }, pointer: { x: number; y: number }, goes: string, addBlocked: string | null) => {
    const item = items.get(card.itemId)!;
    // Counted among the rows the Panel draws, as a row dropped there is (`placeAmongHeld`).
    const rows = [...over.cell.querySelectorAll<HTMLElement>('[data-item-row]')].filter((row) => {
      const inside = row.closest('[data-child-rows]');
      return inside === null || !over.cell.contains(inside);
    });
    const gap = whereItWouldLand(rows.map((row) => row.getBoundingClientRect().top + row.getBoundingClientRect().height / 2), pointer.y);
    const held = filedOrderOnPanel(data?.filings ?? [], over.panel.id);
    const order = orderWithItemAt(held, item.id, placeAmongHeld(held, rows.map((row) => row.dataset.itemId ?? ''), item.id, gap));
    const target = { panelId: over.panel.id, name: over.panel.name, order };
    if (goes === 'move' || goes === 'add') fileCardOnAPanel({ workspaceId, send, latest, offerToUndo, data }, target, goes, { item, cardId: card.id, boardId: panelId });
    else if (goes === 'refused') offerToUndo({ what: `“${itemLabel(item)}” was not added to ${over.panel.name}. ${addBlocked ?? ''}`.trim() });
    else setCardAsk({ cardId: card.id, itemId: item.id, target, addBlocked });
  };

  /** Let go: each dragged card or box lands in the box under it, or on open space, where it was left. A lone card let go over another asks what to do instead. */
  const onNodeDragStop = (event: MouseEvent | TouchEvent | React.MouseEvent | React.TouchEvent, first: FlowNode, dragged: FlowNode[]) => {
    setDropTargetId(null);
    outlineBoxes([]);
    // A node drag is pointer-based, so the label's own HTML5 drag events never end it.
    forgetWhatLettingGoDoes();
    const pointer = pointerOf(event);
    ringPanel(null);
    // Let go over another Panel of items: the card goes back where it was, and the Item is filed there as a row is.
    const outside = pointer && first.type === 'card' && dragged.length === 1 ? panelOfItemsUnder(pointer) : null;
    const lifted = outside ? cardOf(first.id) : undefined;
    if (outside && pointer && lifted) {
      setRedrawn((was) => was + 1);
      const goes = cardLetGoOver(lifted, outside.panel, event);
      if (goes) fileCardLetGo(lifted, outside, pointer, goes.does, addGreyedFor(data, [items.get(lifted.itemId)!], outside.panel.id));
      else {
        // Nothing to file, and the card has gone back: say why, as a drop a Panel refuses does.
        const held = items.get(lifted.itemId);
        if (held && data?.filings.some((one) => one.itemId === held.id && one.panelId === outside.panel.id)) offerToUndo({ what: `“${itemLabel(held)}” is already on ${outside.panel.name}` });
      }
      return;
    }
    const over = pointer && first.type === 'card' && dragged.length === 1 ? cardAt(flow.screenToFlowPosition(pointer), new Set([first.id])) : null;
    const held = over && first.type === 'card' ? cardOf(first.id) : undefined;
    if (over && held && pointer) {
      // It goes back to where it was: nothing moves until one of the two is chosen.
      setRedrawn((was) => was + 1);
      setDropAsk({ at: pointer, targetCardId: over.id, itemId: held.itemId, fromCardId: held.id, lifted: null });
      return;
    }
    const plan = planTheDrop(
      board.boxes,
      board.cards,
      dragged.map((node): LetGo => {
        const measured = flow.getInternalNode(node.id)?.measured;
        const box = node.type === 'box' ? boxOf(node.id) : undefined;
        return {
          kind: node.type === 'box' ? 'box' : 'card',
          id: node.id,
          topLeft: absoluteNow(node),
          size: { w: measured?.width ?? box?.w ?? cardWidth, h: box ? box.h : (measured?.height ?? ROW_CARD_H) },
        };
      }),
      envelope,
    );
    const refusalOf = (change: CommandArgs, failure: unknown) =>
      `${change.name === 'resize_box' ? 'The box was not resized.' : change.name === 'move_box' ? 'The box was not moved.' : 'The card was not moved.'} ${whyNotDone(failure)}`;
    const answers = plan.send.map((change) => {
      const answer = send(change);
      // Where the drop offers an Undo, the line it replaces is not overwritten by a refusal: `saidAfter` reports it.
      if (plan.slidInto) answer.catch(() => {});
      else answer.catch((failure: unknown) => offerToUndo({ what: refusalOf(change, failure) }));
      return answer;
    });
    // One Undo for a drop that slid something inside its box or grew the box: each thing back at its old point, then each box at its old frame.
    if (plan.slidInto) {
      offerToUndo({
        what: `Moved inside “${plan.slidInto.label || 'Box'}”${plan.grew ? ', box grown to fit' : ''}`,
        // Offered unless every change was refused: what landed is put back, as a drop on a board does.
        saidAfter: Promise.allSettled(answers).then((settled) => {
          const refused = settled.findIndex((one) => one.status === 'rejected');
          if (refused < 0) return undefined;
          const what = refusalOf(plan.send[refused]!, (settled[refused] as PromiseRejectedResult).reason);
          return settled.every((one) => one.status === 'rejected') ? { what, nothingLanded: true as const } : { what };
        }),
        undo: () => undoTheDrop(plan, answers, send),
      });
    }
    const moved = plan.moved;
    keepTheSidesFacing(moved);
  };
  /**
   * Behind a drag's moves, the free lines held to what it moved keep the sides their held ends showed while it moved,
   * facing the other end, for everyone (issue 2066): one change for every hundred such lines.
   */
  const keepTheSidesFacing = (moved: ReadonlySet<string>) => {
    if (moved.size === 0) return;
    const nodeOf = (id: string) => flow.getInternalNode(id);
    const movedHere = (held: { on: string }) => {
      for (let node = nodeOf(held.on); node; node = node.parentId ? nodeOf(node.parentId) : undefined) if (moved.has(node.id)) return true;
      return false;
    };
    const within = wrapper.current;
    const zoomNow = flow.getZoom();
    const kept = endsKeptAfterDrag(board.lines, (held) => heldFrameOf(nodeOf, held, zoomNow, within), movedHere);
    // The links held to what moved keep their facing sides on this board too ("Whiteboard lines: a link ignores the dots it was drawn between…", issue 2067).
    const endFrame = (end: { cardId: string; inside: string | null }) => heldFrameOf(nodeOf, { on: end.cardId, inside: end.inside, side: 'top' }, zoomNow, within);
    const keptLinks = linkSidesKeptAfterDrag(
      linksOnBoard.map((drawn) => ({ linkId: drawn.link.id, held: board.linkSides.get(drawn.link.id), from: drawn.from, to: drawn.to })),
      endFrame,
      (end) => movedHere({ on: end.cardId }),
    );
    for (const change of holdEndsChanges(kept, keptLinks)) {
      void run({ name: 'hold_ends', payload: { ...envelope(), panelId, ...change } }, 'The lines were not kept on their dots.');
    }
  };

  // ---- A selected link's ends are grips: dragging one moves that end to another dot of its Item, or to another Item (issue 2067) ----
  const linkGrips: LinkGrips | null = (() => {
    const only = [...linesNow.links];
    if (readOnly || only.length !== 1 || linesNow.lines.size > 0 || nodes.some((node) => node.selected)) return null;
    return {
      linkId: only[0]!,
      dragging: linkRegrip?.end ?? null,
      onDown: (drawn, end, ends, event) => {
        if (event.button !== 0) return;
        event.stopPropagation();
        event.preventDefault();
        event.currentTarget.setPointerCapture(event.pointerId);
        setLinkMenu(null);
        setLinkRegrip({ linkId: drawn.link.id, end, down: { x: event.clientX, y: event.clientY }, fixed: end === 'from' ? ends.to : ends.from, at: ends[end] });
      },
      onMove: (event) => {
        if (!linkRegrip) return;
        const { at, dot } = gripLanding(event.clientX, event.clientY);
        showDots(event.currentTarget, event.clientX, event.clientY, dot);
        setLinkRegrip({ ...linkRegrip, at });
      },
      onUp: (event) => {
        const moving = linkRegrip;
        setLinkRegrip(null);
        hideDots();
        const drawn = moving && linksOnBoard.find((one) => one.link.id === moving.linkId);
        if (!moving || !drawn) return;
        // A grip clicked rather than dragged moves nothing, though the facing dot under it is not the side held.
        if (Math.hypot(event.clientX - moving.down.x, event.clientY - moving.down.y) < GRIP_CLICK_SLOP) return;
        const { dot } = gripLanding(event.clientX, event.clientY);
        const held = board.linkSides.get(drawn.link.id);
        const [here, there] = moving.end === 'from' ? [drawn.from, drawn.to] : [drawn.to, drawn.from];
        const was = { itemId: moving.end === 'from' ? drawn.link.fromItemId : drawn.link.toItemId, ...here, side: held?.[moving.end] ?? null };
        const other = { itemId: moving.end === 'from' ? drawn.link.toItemId : drawn.link.fromItemId, ...there };
        const to = linkEndMoved({ was, other, onDot: dot?.anchor ?? null, itemOf: (anchor) => anchor.inside ?? cardOf(anchor.nodeId)?.itemId ?? null });
        // A box, open space, the dot it was on or the Item at the other end: the end goes back where it was.
        if (!to) return;
        const answer = send({ name: 'move_link_end', payload: { ...envelope(), linkId: drawn.link.id, panelId, end: moving.end, ...to } });
        // Refused, the bar says why: the two are linked that way already, or what it names has gone.
        answer.catch((failure: unknown) => offerToUndo({ what: `The link end was not moved. ${whyNotDone(failure)}` }));
        offerToUndo({
          what: 'Link end moved',
          unlessRefused: answer,
          undo: () => send({ name: 'move_link_end', payload: { ...envelope(), linkId: drawn.link.id, panelId, end: moving.end, itemId: was.itemId, side: was.side } }),
        });
      },
      onCancel: () => {
        setLinkRegrip(null);
        hideDots();
      },
    };
  })();
  // A grip whose link is let go or removed mid-drag hears no pointerup: the drag ends with it.
  const gripLinkId = linkGrips?.linkId ?? null;
  useEffect(() => {
    if (!linkRegrip || linkRegrip.linkId === gripLinkId) return;
    setLinkRegrip(null);
    hideDots();
  }, [linkRegrip, gripLinkId]);

  // ---- A selected free line's ends are grips: dragging one moves that end, snapping to a dot in reach (issue 2066) ----
  /** Where a grip being dragged would land: on the dot in reach, exactly, or under the pointer. */
  const gripLanding = (clientX: number, clientY: number): { at: Point; dot: PageDot | null } => {
    const dot = nearestDot(dotsOnBoard(), { x: clientX, y: clientY });
    return { at: dot ? flowOfDot(dot) : flow.screenToFlowPosition({ x: clientX, y: clientY }, { snapToGrid: false }), dot };
  };
  const grips: Grips | null = (() => {
    const only = [...linesNow.lines];
    if (readOnly || only.length !== 1 || linesNow.links.size > 0 || nodes.some((node) => node.selected)) return null;
    return {
      lineId: only[0]!,
      dragging: regrip?.end ?? null,
      onDown: (line, end, ends, event) => {
        if (event.button !== 0) return;
        event.stopPropagation();
        event.preventDefault();
        event.currentTarget.setPointerCapture(event.pointerId);
        setLineMenu(null);
        setRegrip({ lineId: line.id, end, fixed: end === 'start' ? ends.end : ends.start, at: ends[end] });
      },
      onMove: (event) => {
        if (!regrip) return;
        const { at, dot } = gripLanding(event.clientX, event.clientY);
        showDots(event.currentTarget, event.clientX, event.clientY, dot);
        setRegrip({ ...regrip, at });
      },
      onUp: (event) => {
        const moving = regrip;
        setRegrip(null);
        hideDots();
        const line = moving && board.lines.find((one) => one.id === moving.lineId);
        if (!moving || !line) return;
        const { at, dot } = gripLanding(event.clientX, event.clientY);
        const was = moving.end === 'start' ? { x: line.x1, y: line.y1, held: line.start ?? null } : { x: line.x2, y: line.y2, held: line.end ?? null };
        const to = endMoved({ was, letGoAt: at, onDot: dot?.anchor ?? null, otherEnd: moving.fixed, grid: grid ? GRID : null });
        if (!to) return;
        const answer = send({ name: 'move_line_end', payload: { ...envelope(), lineId: line.id, end: moving.end, ...to } });
        answer.catch(() => {});
        offerToUndo({
          what: 'Line end moved',
          unlessRefused: answer,
          undo: () => send({ name: 'move_line_end', payload: { ...envelope(), lineId: line.id, end: moving.end, x: was.x, y: was.y, held: was.held } }),
        });
      },
      onCancel: () => {
        setRegrip(null);
        hideDots();
      },
    };
  })();
  // A grip whose line is let go or removed mid-drag hears no pointerup: the drag ends with it.
  const gripLineId = grips?.lineId ?? null;
  useEffect(() => {
    if (!regrip || regrip.lineId === gripLineId) return;
    setRegrip(null);
    hideDots();
  }, [regrip, gripLineId]);

  /** A double-click opens only when both clicks hit the same card, in time, with no key held. */
  const onNodeClick = (event: React.MouseEvent, node: FlowNode) => {
    setLine(null);
    // A plain click on a card already the only one selected changes no selection of the flow's, so the lines are let go here.
    if (!(event.shiftKey || event.ctrlKey || event.metaKey)) setLinesSelected(NO_LINES);
    if (node.type !== 'card') return;
    if (readOnly) {
      openItem(node.data.itemId);
      return;
    }
    if (event.shiftKey || event.metaKey || event.ctrlKey || event.altKey) {
      lastClick.current = null;
      return;
    }
    const at = performance.now();
    const last = lastClick.current;
    if (last && last.id === node.id && at - last.at < DOUBLE_MS) {
      lastClick.current = null;
      stopRenameLater();
      openItem(node.data.itemId);
      return;
    }
    lastClick.current = { id: node.id, at };
  };

  // ---- Draw box ----
  const local = (clientX: number, clientY: number) => {
    const rect = wrapper.current!.getBoundingClientRect();
    return { x: clientX - rect.left, y: clientY - rect.top };
  };
  // ---- A line's ends snap to the nearest dot within reach, and the dots of what is under the pointer show ----
  /** Every dot on the page, with where its centre is on screen. */
  const dotsOnBoard = (): PageDot[] =>
    [...(wrapper.current?.querySelectorAll<HTMLElement>('.react-flow__handle.board-dot:not(.board-dot-unseen)') ?? [])].flatMap((el) => {
      const anchor = anchorOf({ nodeId: el.closest('.react-flow__node')?.getAttribute('data-id') ?? '', id: el.getAttribute('data-handleid') });
      const at = el.getBoundingClientRect();
      // A dot with no size is on a card or box that is not drawn.
      return anchor && at.width > 0 ? [{ anchor, x: at.left + at.width / 2, y: at.top + at.height / 2, el }] : [];
    });
  /** Where a dot is on the board, exactly: the flow's own conversion would round it to the grid. */
  const flowOfDot = (dot: Dot) => flow.screenToFlowPosition({ x: dot.x, y: dot.y }, { snapToGrid: false });
  const dotsShown = useRef<HTMLElement[]>([]);
  const dotLit = useRef<HTMLElement | null>(null);
  const startDot = useRef<PageDot | null>(null);
  /** The dots of what is under the pointer show, and the one a line's end would snap to is lit. */
  const showDots = (overlay: HTMLElement, clientX: number, clientY: number, dot: PageDot | null) => {
    for (const el of dotsShown.current) el.removeAttribute('data-dots-on');
    const under = (typeof document === 'undefined' ? [] : document.elementsFromPoint(clientX, clientY)).find((el) => !overlay.contains(el));
    const shown = [under?.closest<HTMLElement>('[data-nested-item]'), under?.closest<HTMLElement>('[data-card-id]'), under?.closest<HTMLElement>('[data-box]')].filter(
      (el): el is HTMLElement => Boolean(el),
    );
    for (const el of shown) el.setAttribute('data-dots-on', '');
    dotsShown.current = shown;
    dotLit.current?.classList.remove('board-dot-snap');
    dot?.el.classList.add('board-dot-snap');
    dotLit.current = dot?.el ?? null;
  };
  const hideDots = () => {
    for (const el of dotsShown.current) el.removeAttribute('data-dots-on');
    dotsShown.current = [];
    dotLit.current?.classList.remove('board-dot-snap');
    dotLit.current = null;
  };
  // Leaving Draw line any way but a pointer event on the overlay (a key, the toolbar) must not leave dots showing.
  useEffect(() => {
    if (tool !== 'line') hideDots();
  }, [tool]);
  const overlayDown = (event: React.PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    const at = local(event.clientX, event.clientY);
    event.currentTarget.setPointerCapture(event.pointerId);
    const start = tool === 'line' ? nearestDot(dotsOnBoard(), { x: event.clientX, y: event.clientY }) : null;
    startDot.current = start;
    const rect = wrapper.current!.getBoundingClientRect();
    const x0 = start ? start.x - rect.left : at.x;
    const y0 = start ? start.y - rect.top : at.y;
    setDrawing({ x0, y0, x1: x0, y1: y0 });
  };
  const overlayMove = (event: React.PointerEvent<HTMLDivElement>) => {
    const end = tool === 'line' ? nearestDot(dotsOnBoard(), { x: event.clientX, y: event.clientY }) : null;
    if (tool === 'line') showDots(event.currentTarget, event.clientX, event.clientY, end);
    if (!drawing) return;
    const at = local(event.clientX, event.clientY);
    const rect = wrapper.current!.getBoundingClientRect();
    setDrawing({ ...drawing, x1: end ? end.x - rect.left : at.x, y1: end ? end.y - rect.top : at.y });
  };
  const overlayUp = (event: React.PointerEvent<HTMLDivElement>) => {
    if (!drawing) return;
    setDrawing(null);
    setTool('select');
    hideDots();
    const rect = wrapper.current!.getBoundingClientRect();
    const fromDot = startDot.current;
    startDot.current = null;
    const endDot = tool === 'line' ? nearestDot(dotsOnBoard(), { x: event.clientX, y: event.clientY }) : null;
    const endX = endDot ? endDot.x : event.clientX;
    const endY = endDot ? endDot.y : event.clientY;
    const a = flow.screenToFlowPosition({ x: drawing.x0 + rect.left, y: drawing.y0 + rect.top }, { snapToGrid: false });
    const b = flow.screenToFlowPosition({ x: endX, y: endY }, { snapToGrid: false });
    const snap = (v: number) => (grid ? Math.round(v / GRID) * GRID : Math.round(v));
    if (tool === 'line') {
      // A press with no drag draws nothing, nor a line under 12 board units long once snapped; a line drawn asks for its label at once, which may be left empty.
      // An end on a dot is exactly there, and one let go elsewhere is rounded to the grid when it is on.
      const { x: x1, y: y1 } = pointSent(fromDot ? a : null, a, grid ? GRID : null);
      const { x: x2, y: y2 } = pointSent(endDot ? b : null, b, grid ? GRID : null);
      if (Math.hypot(endX - rect.left - drawing.x0, endY - rect.top - drawing.y0) < 12 || Math.hypot(x2 - x1, y2 - y1) < 12) return;
      const lineId = uuidv7();
      void run(
        {
          name: 'draw_line',
          // Each end that landed on a dot is held to it (issue 2066).
          payload: { ...envelope(), lineId, panelId, x1, y1, x2, y2, label: '', start: fromDot ? heldEndOf(fromDot.anchor) : null, end: endDot ? heldEndOf(endDot.anchor) : null },
        },
        'The line was not drawn.',
      );
      setLineMenu({ lineId, at: { x: event.clientX, y: event.clientY } });
      return;
    }
    // A box's corners are rounded to the grid before its size is taken, so its far edge lands on the grid line the pointer was nearest.
    const [sa, sb] = [{ x: snap(a.x), y: snap(a.y) }, { x: snap(b.x), y: snap(b.y) }];
    const topLeft = { x: Math.min(sa.x, sb.x), y: Math.min(sa.y, sb.y) };
    const parent = boxAt(board.boxes, topLeft);
    const place = relativeTo(board.boxes, parent, topLeft);
    setPending({ ...place, w: Math.max(MIN_BOX.w, Math.abs(sb.x - sa.x)), h: Math.max(MIN_BOX.h, Math.abs(sb.y - sa.y)), parentBoxId: parent?.id ?? null });
  };
  const drawn = (label: string | null) => {
    const was = pending;
    setPending(null);
    if (!was || label === null) return;
    void run(
      { name: 'draw_box', payload: { ...envelope(), boxId: uuidv7(), panelId, parentBoxId: was.parentBoxId, label, colour: null, x: was.x, y: was.y, w: was.w, h: was.h } },
      'The box was not drawn.',
    );
  };

  // ---- A row dropped on the board ----
  const onDragOver = (event: React.DragEvent) => {
    if (readOnly || !event.dataTransfer.types.includes(ITEM_BEING_DRAGGED)) return;
    event.preventDefault();
    // What the row allows (`ItemRow`): placing takes nothing from where it was, but any other effect refuses the drop.
    event.dataTransfer.dropEffect = 'move';
    // A row over a card rings it: letting go there asks what to do with the two.
    const under = cardUnderPointer(event.target);
    if (under !== dropTargetId) setDropTargetId(under);
    // The box the row would land in, outlined, as `onDrop` files it (“Whiteboard: a card dropped over a box's edge…”, issue 2295): a lone row over a card
    // asks instead, several are placed in the box under the pointer even over a card, and none is outlined where nothing would be placed.
    const asks = under !== null && rowsCarried().length === 1;
    const landing = asks || rowsToPlace().length === 0 ? null : boxAt(board.boxes, flow.screenToFlowPosition({ x: event.clientX, y: event.clientY }));
    outlineBoxes(landing ? [landing] : []);
    // What a held key makes letting go do, said at the pointer as on a Panel (`whatLettingGoDoes`, which the drop reads the same way).
    sayWhatLettingGoDoes(under ? null : whatLettingGoDoes(...rowLetGo(), keysOf(event)).label, event);
  };
  /** The Items in the air, as `onDrop` counts them. */
  const rowsCarried = () => {
    const air = itemInTheAir();
    const selection = selectionCarried();
    return air === null ? [] : selection?.ids.includes(air) ? selection.ids : [air];
  };
  /** Those a drop here would place as new cards: not on this board yet, and open, as `onDrop` reads them. */
  const rowsToPlace = () =>
    rowsCarried().filter((id) => {
      const item = items.get(id);
      return !board.cards.some((card) => card.itemId === id) && item !== undefined && stillOpen(item);
    });
  /** Where the row or selection in the air comes from and whether it leaves anything by landing here: the arguments of `whatLettingGoDoes`. */
  const rowLetGo = (): [Parameters<typeof whatLettingGoDoes>[0], Parameters<typeof whatLettingGoDoes>[1]] => {
    const carried = itemInTheAir();
    const ids = selectionCarried()?.ids ?? (carried === null ? [] : [carried]);
    const arriving = ids.some((id) => !board.cards.some((card) => card.itemId === id) && isFiledElsewhere(data, id, panelId));
    return [{ panelId: carried === null ? null : panelLiftedFrom(carried), arriving }, { kind: 'whiteboard', panelId }];
  };
  const cardUnderPointer = (target: EventTarget | null): string | null =>
    (target as Element | null)?.closest?.('.react-flow__node-card')?.getAttribute('data-id') ?? null;
  const onDrop = (event: React.DragEvent) => {
    if (readOnly || !data || !event.dataTransfer.types.includes(ITEM_BEING_DRAGGED)) return;
    event.preventDefault();
    const itemId = event.dataTransfer.getData(ITEM_BEING_DRAGGED);
    if (!itemId) return;
    const carried = selectionCarried();
    const ids = carried?.ids.includes(itemId) ? [...carried.ids] : [itemId];
    const point = flow.screenToFlowPosition({ x: event.clientX, y: event.clientY });
    // One row let go on a card is asked about, as a card dragged there is; several are placed as cards.
    const onCard = cardUnderPointer(event.target);
    setDropTargetId(null);
    outlineBoxes([]);
    if (ids.length === 1 && onCard) {
      const target = cardOf(onCard);
      if (target?.itemId === itemId) flash(target.id);
      else if (target) {
        // A row whose Item has a card of its own here: that card comes off if it is put inside.
        const own = board.cards.find((card) => card.itemId === itemId);
        // Read now: the drag forgets where it was lifted from once it ends. A selection of one leaves as a selection does.
        const lifted = carried?.ids.includes(itemId) ? null : { panelId: panelLiftedFrom(itemId), parentId: parentLiftedFrom(itemId) };
        setDropAsk({ at: { x: event.clientX, y: event.clientY }, targetCardId: target.id, itemId, fromCardId: own?.id ?? null, lifted });
      }
      return;
    }
    // A card files its Item (issue 2281), so a row is filed here as on any Panel (issue 2282): from the Inbox it just lands, from
    // somewhere else it asks *Move* or *Add* unless Shift or Ctrl (Option) answers. One already on the board keeps its card.
    const inSelection = carried?.ids.includes(itemId) ?? false;
    const lifted = inSelection ? null : { panelId: panelLiftedFrom(itemId), parentId: parentLiftedFrom(itemId) };
    // A selection leaves the Panels of the Dashboard it was picked on, which is not the one on screen where the drag switched on the way.
    const pickedOn = carried && inSelection ? (dashboardOfScope(carried.scope) ?? dashboardId) : null;
    const [from, on] = rowLetGo();
    const dropped: Dropped[] = [];
    // Rows let go together in one box slide and grow it as a group, so none lands on another (`slideGroup`); the box's frame is sent ahead of the filing.
    const landing: { item: Item; id: string; into: BoardBox | null; place: { x: number; y: number } }[] = [];
    ids.forEach((id) => {
      const already = board.cards.find((card) => card.itemId === id);
      const item = items.get(id);
      if (already) {
        flash(already.id);
        return;
      }
      if (!item || !stillOpen(item)) return;
      const into = boxAt(board.boxes, point);
      landing.push({ item, id, into, place: droppedAt(board.boxes, into, point, cardWidth, landing.length) });
    });
    const fits = new Map(
      [...new Set(landing.flatMap((l) => l.into ?? []))].map((into) => [
        into.id,
        slideGroup(into, landing.filter((l) => l.into?.id === into.id).map((l): Frame => ({ ...l.place, w: cardWidth, h: ROW_CARD_H }))),
      ]),
    );
    for (const { item, id, into, place: raw } of landing) {
      const fit = into ? fits.get(into.id) : undefined;
      const place = fit ? { x: Math.round(raw.x + fit.shift.x), y: Math.round(raw.y + fit.shift.y) } : raw;
      const grew: Dropped['grew'] = into && fit?.grow ? { boxId: into.id, was: { x: into.x, y: into.y, w: into.w, h: into.h }, now: { x: into.x, y: into.y, ...fit.grow } } : undefined;
      dropped.push({
        item,
        ...(grew ? { grew } : {}),
        card: { cardId: uuidv7(), boxId: into?.id ?? null, ...place },
        leaving: whatARowLeaves(data, id, panelId, { selectionDashboardId: pickedOn, panelId: lifted?.panelId ?? null, parentId: lifted?.parentId ?? null }),
      });
    }
    setLine(null);
    if (dropped.length === 0) return;
    const arrives = dropped.some(({ item }) => isFiledElsewhere(data, item.id, panelId));
    const goes = whatLettingGoDoes({ ...from, arriving: arrives }, on, keysOf(event)).does;
    if (goes === 'ask') {
      const names = [...new Set(dropped.flatMap(({ leaving }) => leaving.panelIds.map((id) => data?.panels.find((one) => one.id === id)?.name ?? 'a panel')))];
      const parent = dropped.length === 1 && dropped[0]!.leaving.parentIds[0] ? items.get(dropped[0]!.leaving.parentIds[0]!) : undefined;
      setFilingAsk({ dropped, leaves: parent ? itemLabel(parent) : names.length > 0 ? names.join(', ') : undefined });
      return;
    }
    answerFiling(goes === 'move' || goes === 'add' ? goes : 'file', dropped);
  };
  const boardName = data?.panels.find((one) => one.id === panelId)?.name ?? 'this panel';
  const answerFiling = (answer: FilingAnswer, dropped: Dropped[]) =>
    fileOnABoard({ workspaceId, send, latest, offerToUndo, data }, panelId, boardName, answer, dropped);

  // ---- Keys ----
  useEffect(() => {
    nodesNow.current = nodes;
  }, [nodes]);
  const selectedNodes = nodes.filter((node) => node.selected);
  const lone = selectedNodes.length === 1 ? selectedNodes[0]! : null;
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented) return;
      if (event.key === 'F2') {
        // On the board, with one card or box selected and nothing else asking for a key.
        const typing = event.target instanceof HTMLElement && (/INPUT|TEXTAREA/.test(event.target.tagName) || event.target.isContentEditable);
        const windowOpen = document.querySelector('[role="dialog"], [role="alertdialog"], [role="menu"]') !== null;
        const focusOnBoard = wrapper.current?.contains(document.activeElement) ?? false;
        if (!lone || !f2Renames({ readOnly, selected: selectedNodes.length, typing, windowOpen, focusOnBoard })) return;
        event.preventDefault();
        stopRenameLater();
        setRenamingId(lone.id);
        return;
      }
      if (event.key === 'Delete' || event.key === 'Backspace') {
        if (deleteKeyNow.current(event)) event.preventDefault();
        return;
      }
      if (event.key === 'ContextMenu' || (event.key === 'F10' && event.shiftKey)) {
        if (menuOfSelectedLine.current()) event.preventDefault();
        return;
      }
      if (event.key !== 'Escape') return;
      // Lines let go only when Escape had nothing else to leave, and was not typed into a name or label.
      const typingNow = event.target instanceof HTMLElement && (/INPUT|TEXTAREA/.test(event.target.tagName) || event.target.isContentEditable);
      if (!escapeLeavesOthers.current && !typingNow) setLinesSelected(NO_LINES);
      // Claims the key only when there was something to leave, so the next Escape reaches the selection held beside the board.
      if (escapable.current) event.preventDefault();
      if (full) setFull(false);
      setTool('select');
      setDrawing(null);
      setLinkMenu(null);
      setLineMenu(null);
      // A grip being dragged is let go where it was.
      setRegrip(null);
      setLinkRegrip(null);
      hideDots();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [full, lone?.id, selectedNodes.length, readOnly]);
  useEffect(() => stopRenameLater, []);
  // A name kept or let go hands the focus back to what was renamed, so F2 renames it again.
  const wasRenaming = useRef<string | null>(null);
  useEffect(() => {
    const was = wasRenaming.current;
    wasRenaming.current = renamingId;
    if (renamingId !== null || was === null) return;
    const node = [...(wrapper.current?.querySelectorAll<HTMLElement>('.react-flow__node') ?? [])].find((one) => one.dataset.id === was);
    node?.focus({ preventScroll: true });
  }, [renamingId]);

  /** The smallest a box may be drawn: what it holds and the padding, from where the board has drawn it (“Whiteboard: a card dropped over a box's edge…”, issue 2295). */
  const smallestOf = (box: BoardBox): Size => {
    const holds = nodes
      .filter((node) => node.parentId === box.id)
      .map((node): Frame => {
        const inner = node.type === 'box' ? board.boxes.find((one) => one.id === node.id) : undefined;
        return {
          x: node.position.x,
          y: node.position.y,
          w: node.measured?.width ?? inner?.w ?? cardWidth,
          h: node.measured?.height ?? (inner ? (inner.collapsed ? BOX_HEAD : inner.h) : ROW_CARD_H),
        };
      });
    return smallestBox(box, holds);
  };
  const ctx: Ctx = {
    readOnly,
    cardWidth,
    items,
    childrenOf,
    attachmentIdsOf,
    sourceNames: data?.sourceNames,
    statusNameOf: (item) => itemStatusLabel(item, data?.stageLists),
    now,
    unfolded,
    flashId,
    dropTargetId,
    dropBoxIds,
    smallestOf,
    renamingId,
    titlePressed,
    titleClicked,
    renameCard,
    toggleUnfolded: (itemId) =>
      setUnfolded((was) => {
        const next = new Set(was);
        if (!next.delete(itemId)) next.add(itemId);
        return next;
      }),
    cardMenu: (cardId, at) => {
      const card = cardOf(cardId);
      if (card) setCardMenu((was) => ({ itemId: card.itemId, at, n: (was?.n ?? 0) + 1 }));
    },
    boxMenu: (boxId, at) => setBoxMenu({ boxId, at }),
    openItem,
    toggleCollapsed,
    zoomTo,
    startRenaming: setRenamingId,
    rename,
    resized,
  };
  const menuBox = boxMenu ? boxOf(boxMenu.boxId) : undefined;
  const pendingAt = pending ? originOf(board.boxes, pending.parentBoxId) : null;
  const empty = board.boxes.length === 0 && board.cards.length === 0;

  return (
    <BoardContext.Provider value={ctx}>
      {/* The selected link's grips, which its edge draws (issue 2067). */}
      <LinkGripsContext.Provider value={linkGrips}>
      <style>{`
        [data-whiteboard] .board-dot { width: 10px; height: 10px; background: var(--color-surface); border: 2px solid var(--color-accent); opacity: 0; transition: opacity .12s; }
        [data-whiteboard] [data-card-id]:hover > .board-dot, [data-whiteboard] .react-flow__node-card.selected [data-card-id] > .board-dot, [data-whiteboard] .board-dot.connectingfrom,
        [data-whiteboard] [data-box]:hover > .board-dot, [data-whiteboard] .react-flow__node-box.selected [data-box] > .board-dot,
        [data-whiteboard] [data-nested-item]:hover > .board-dot, [data-whiteboard] [data-dots-on] > .board-dot { opacity: 1; }
        [data-whiteboard] .board-dot.connectingto, [data-whiteboard] .board-dot.board-dot-snap { opacity: 1; background: var(--color-accent); box-shadow: 0 0 0 4px color-mix(in srgb, var(--color-accent) 35%, transparent); }
        [data-whiteboard] [data-nested-item] > .board-dot { width: 8px; height: 8px; }
        [data-whiteboard] .board-dot:hover { background: var(--color-accent); }
        [data-whiteboard] .board-dot.board-dot-unseen { visibility: hidden; }
        [data-whiteboard] .react-flow__node-box .board-dot { z-index: 2; }
        [data-whiteboard] .react-flow__resize-control.box-resize-band { border-width: 0; }
        [data-whiteboard] .box-resize-band.left, [data-whiteboard] .box-resize-band.right { width: calc(8px / var(--board-zoom, 1)); }
        [data-whiteboard] .box-resize-band.top, [data-whiteboard] .box-resize-band.bottom { height: calc(8px / var(--board-zoom, 1)); }
        [data-whiteboard] .react-flow__resize-control.box-resize-corner { width: calc(16px / var(--board-zoom, 1)); height: calc(16px / var(--board-zoom, 1)); border: 0; border-radius: 0; background: transparent; }
        [data-whiteboard] .box-resize-corner::after { content: ''; position: absolute; inset: calc(3px / var(--board-zoom, 1)); border: calc(1px / var(--board-zoom, 1)) solid var(--color-accent); border-radius: 1px; background: var(--color-surface); }
      `}</style>
      <div
        ref={wrapper}
        data-whiteboard={panelId}
        onPointerDownCapture={(event) => {
          addingToSelection.current = event.shiftKey || event.ctrlKey || event.metaKey;
        }}
        onKeyDownCapture={() => {
          addingToSelection.current = false;
        }}
        onDragOver={onDragOver}
        onDragLeave={(event) => {
          if (event.currentTarget.contains(event.relatedTarget as globalThis.Node | null)) return;
          setDropTargetId(null);
          outlineBoxes([]);
        }}
        onDrop={onDrop}
        className={`${full ? 'fixed inset-0 z-floating' : 'relative h-full w-full'} overflow-hidden rounded-md border border-shade/10 bg-surface`}
        // The board's zoom, so a selected box's resize band and corners are the same size on screen at any zoom ("Whiteboard: resizing a box is hit-and-miss…", issue 2294).
        style={{ '--board-zoom': zoom } as CSSProperties}
      >
        <ReactFlow<FlowNode, LinkEdge>
          nodes={nodes}
          edges={edges}
          nodeTypes={nodeTypes}
          edgeTypes={edgeTypes}
          onNodesChange={onNodesChange}
          onConnectEnd={onConnectEnd}
          connectionMode={LINK_CONNECTION_MODE}
          // The reach is in screen pixels, so it is this many board units at the zoom the board is at.
          connectionRadius={SNAP_REACH / zoom}
          connectOnClick={false}
          connectionLineStyle={{ stroke: lineInk(kind), strokeWidth: 2, ...(DASHES[kind.style] ? { strokeDasharray: DASHES[kind.style] } : {}) }}
          onEdgeClick={(event, edge) => {
            if (!readOnly) selectLine({ kind: 'link', id: edge.id }, event.shiftKey || event.ctrlKey || event.metaKey);
          }}
          onEdgeContextMenu={(event, edge) => {
            if (readOnly) return;
            event.preventDefault();
            openLineMenu({ kind: 'link', id: edge.id }, { x: event.clientX, y: event.clientY });
          }}
          onEdgeMouseEnter={(_, edge) => setHoveredLink(edge.id)}
          onEdgeMouseLeave={() => setHoveredLink(null)}
          onNodeDragStart={(event) => {
            stopRenameLater();
            if (!(event.shiftKey || event.ctrlKey || event.metaKey)) setLinesSelected(NO_LINES);
          }}
          onNodeDrag={onNodeDrag}
          onNodeDragStop={onNodeDragStop}
          onNodeClick={onNodeClick}
          onNodeContextMenu={(event, node) => {
            if (readOnly) return;
            event.preventDefault();
            if (node.type === 'card') ctx.cardMenu(node.id, { x: event.clientX, y: event.clientY });
            else setBoxMenu({ boxId: node.id, at: { x: event.clientX, y: event.clientY } });
          }}
          onPaneClick={() => {
            setLine(null);
            setLinesSelected(NO_LINES);
          }}
          onSelectionStart={() => {
            // A rectangle drawn with Shift, Ctrl or Cmd held adds its lines to the ones selected; a plain one replaces them.
            rectangleStartedWith.current = addingToSelection.current ? linesNow : NO_LINES;
            setLinesSelected(rectangleStartedWith.current);
          }}
          minZoom={0.1}
          maxZoom={2.5}
          zoomOnDoubleClick={false}
          elevateNodesOnSelect={false}
          snapToGrid={grid}
          snapGrid={[GRID, GRID]}
          nodesDraggable={!readOnly}
          nodesConnectable={!readOnly}
          elementsSelectable={!readOnly}
          // A right-drag, a middle-drag or a Space-drag pans; a left-drag on blank space draws a selection box.
          panOnDrag={[1, 2]}
          selectionOnDrag={!readOnly}
          // A card or link dragged to the board's edge moves the board a quarter as fast as React Flow's default (15).
          autoPanSpeed={4}
          // A board in its Panel comes back where the person left it, in this browser: a move of their own carries the
          // event, so the first fit, a card brought into view and Fit in window (all null) are never kept.
          onMoveEnd={(event, viewport) => {
            if (inPanel && event) writeBoardView(browserStore(), panelId, viewport);
          }}
          // A right-drag pans, so the browser's own menu never opens on blank board space.
          onPaneContextMenu={(event) => event.preventDefault()}
          panOnScroll={!inPanel}
          zoomOnScroll={!inPanel}
          preventScrolling={!inPanel}
          zoomActivationKeyCode={['Meta', 'Control']}
          selectionKeyCode={readOnly ? null : 'Shift'}
          selectionMode={SelectionMode.Partial}
          multiSelectionKeyCode={['Shift', 'Meta', 'Control']}
          deleteKeyCode={null}
          proOptions={{ hideAttribution: true }}
        >
          {grid && <Background variant={BackgroundVariant.Dots} gap={GRID} size={1.4} color="var(--color-shade)" style={{ opacity: 0.25 }} />}
          <ViewportPortal>
            <HeldFreeLines
              lines={board.lines}
              selected={linesNow.lines}
              readOnly={readOnly}
              grips={grips}
              onSelect={(one, additive) => selectLine({ kind: 'line', id: one.id }, additive)}
              onMenu={(one, at) => openLineMenu({ kind: 'line', id: one.id }, at)}
            />
            {regrip && <LineEndBeingMoved fixed={regrip.fixed} at={regrip.at} />}
            {linkRegrip && <LineEndBeingMoved fixed={linkRegrip.fixed} at={linkRegrip.at} />}
            {pending && pendingAt && (
              // A box being drawn, named in its header before it is made.
              <div
                className="absolute rounded-lg border-2 border-dashed border-accent bg-accent-tint/30 p-2"
                style={{ left: pendingAt.x + pending.x, top: pendingAt.y + pending.y, width: pending.w, height: pending.h, pointerEvents: 'all' }}
              >
                <div className="flex">
                  <BoxName initial="" placeholder="Name the new box" onDone={drawn} />
                </div>
              </div>
            )}
          </ViewportPortal>
        </ReactFlow>

        {!readOnly && tool !== 'select' && (
          <div
            // touch-none: a finger drawing a line or box draws it, rather than being taken over by the browser as a scroll a few pixels in.
            className="absolute inset-0 z-10 cursor-crosshair touch-none"
            {...(tool === 'box' ? { 'data-drawing-box': '' } : { 'data-drawing-line': '' })}
            onPointerDown={overlayDown}
            onPointerMove={overlayMove}
            onPointerUp={overlayUp}
            onPointerCancel={() => {
              setDrawing(null);
              hideDots();
            }}
            onPointerLeave={() => !drawing && hideDots()}
          >
            {drawing && tool === 'line' && (
              <svg className="pointer-events-none absolute inset-0 h-full w-full">
                <LineBeingDrawn {...drawing} />
              </svg>
            )}
            {drawing && tool === 'box' && (
              <svg className="pointer-events-none absolute inset-0 h-full w-full">
                <rect
                  x={Math.min(drawing.x0, drawing.x1)}
                  y={Math.min(drawing.y0, drawing.y1)}
                  width={Math.abs(drawing.x1 - drawing.x0)}
                  height={Math.abs(drawing.y1 - drawing.y0)}
                  rx={10}
                  fill="color-mix(in srgb, var(--color-accent) 8%, transparent)"
                  stroke="var(--color-accent)"
                  strokeWidth={2}
                />
              </svg>
            )}
          </div>
        )}

        {!inPanel && <BoardToolbar
          tool={tool}
          onTool={setTool}
          kindPicker={<KindPicker kinds={kinds} kind={kind} compact={narrow && !toolsHere} onPick={setKindId} onAdd={addKind} onEdit={editKind} onDelete={deleteKind} />}
          showLabels={showLabels}
          onShowLabels={() => setShowLabels((was) => !was)}
          grid={grid}
          onGrid={toggleGrid}
          cardSize={cardSizeOf(thisPanel?.cardSize)}
          onCardSize={() => thisPanel && switchCardSize({ workspaceId, send, offerToUndo }, thisPanel)}
          zoom={zoom}
          onZoomIn={() => void flow.zoomIn({ duration: 200 })}
          onZoomOut={() => void flow.zoomOut({ duration: 200 })}
          onFit={fitAll}
          full={full}
          onFull={() => setFull((was) => !was)}
          narrow={narrow}
          readOnly={readOnly}
          toolsIn={toolsHere}
        />}

        {line && (
          <p role="status" className="absolute bottom-3 left-1/2 z-20 max-w-[90%] -translate-x-1/2 rounded bg-toast px-3 py-1.5 text-center text-xs text-white">
            {line}
          </p>
        )}
        {empty && !pending && (
          <p className="pointer-events-none absolute inset-x-4 top-1/2 text-center text-sm text-ink-faint">
            {readOnly ? 'Nothing on this whiteboard yet.' : inPanel ? 'Drag a row here to place it as a card. Open the board to draw a box.' : 'Drag a row here to place it as a card, or draw a box.'}
          </p>
        )}
      </div>

      {/* A card's menu is the menu of a row of this whiteboard Panel: drawn by that row kept out of sight, opened where the card was pressed. */}
      {cardMenu &&
        items.has(cardMenu.itemId) &&
        createPortal(
          <div
            key={cardMenu.n}
            aria-hidden="true"
            className="pointer-events-none fixed w-[320px] opacity-0"
            style={{ left: 0, top: 0 }}
            ref={(el) => {
              if (!el || el.dataset.opened) return;
              const open = (tries: number) => {
                const row = el.querySelector('li');
                if (!row) {
                  if (tries < 40) window.setTimeout(() => open(tries + 1), 25);
                  return;
                }
                el.dataset.opened = '1';
                row.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: cardMenu.at.x, clientY: cardMenu.at.y, button: 2 }));
              };
              open(0);
            }}
          >
            <ItemList
              workspaceId={workspaceId}
              items={[items.get(cardMenu.itemId)!]}
              openDashboardId={dashboardId}
              panelId={panelId}
              asACardMenu
              emptyMessage=""
              onTakeOffTheWhiteboard={() => {
                const card = board.cards.find((one) => one.itemId === cardMenu.itemId);
                if (card) takeOff(card);
              }}
              itsCard={(() => {
                const card = board.cards.find((one) => one.itemId === cardMenu.itemId);
                return card
                  ? {
                      takeOff: () => send({ name: 'take_card_off', payload: { ...envelope(), cardId: card.id } }),
                      putBack: () => send({ name: 'put_cards_back', payload: { ...envelope(), cardIds: [card.id] } }),
                    }
                  : undefined;
              })()}
            />
          </div>,
          document.body,
        )}

      {boxMenu && menuBox && (
        <Floating at={boxMenu.at} label={`Actions for ${menuBox.label || 'Box'}`} onClose={() => setBoxMenu(null)}>
          <p className="px-3 pt-1 text-xs text-ink-soft">Colour</p>
          <div className="flex flex-wrap items-center gap-1.5 px-2 py-1.5" role="group" aria-label="Colour">
            {SWATCHES.map((colour) => (
              <button
                key={colour}
                type="button"
                role="menuitemradio"
                aria-checked={menuBox.colour === colour}
                aria-label={colour[0]!.toUpperCase() + colour.slice(1)}
                title={colour[0]!.toUpperCase() + colour.slice(1)}
                onClick={() => {
                  setBoxMenu(null);
                  setColour(menuBox, colour);
                }}
                className={`size-6 rounded-full border-2 ${menuBox.colour === colour ? 'ring-2 ring-accent ring-offset-1' : ''}`}
                style={{ background: tint(colour), borderColor: ink(colour) }}
              />
            ))}
            <button
              type="button"
              role="menuitemradio"
              aria-checked={menuBox.colour === null}
              onClick={() => {
                setBoxMenu(null);
                setColour(menuBox, null);
              }}
              className={`rounded-full border border-shade/20 px-2 text-xs text-ink-soft ${menuBox.colour === null ? 'ring-2 ring-accent ring-offset-1' : ''}`}
            >
              None
            </button>
          </div>
          {(
            [
              [menuBox.collapsed ? 'Expand' : 'Collapse', () => toggleCollapsed(menuBox)],
              ['Zoom to this box', () => zoomTo(menuBox.id)],
              ['Delete box…', () => setDeleting(menuBox), true],
            ] as [string, () => void, boolean?][]
          ).map(([label, act, destructive]) => (
            <button
              key={label}
              type="button"
              role="menuitem"
              onClick={() => {
                setBoxMenu(null);
                act();
              }}
              className={`${entryClass} ${destructive ? 'text-over-ink' : ''}`}
            >
              {label}
            </button>
          ))}
        </Floating>
      )}

      {linkMenu && (
        <LinkMenu
          at={linkMenu.at}
          link={(allLinks ?? []).find((one) => one.id === linkMenu.linkId)}
          kinds={kinds}
          onKind={(linkId, to) => void run({ name: 'set_link_kind', payload: { ...envelope(), linkId, kindId: to } }, 'The link was not changed.')}
          onLabel={(linkId, label) => void run({ name: 'set_link_label', payload: { ...envelope(), linkId, label } }, 'The label was not changed.')}
          onRemove={removeLink}
          onClose={() => setLinkMenu(null)}
        />
      )}
      {lineMenu && (
        <LineMenu
          at={lineMenu.at}
          line={board.lines.find((one) => one.id === lineMenu.lineId)}
          onLabel={(lineId, label) => void run({ name: 'set_line_label', payload: { ...envelope(), lineId, label } }, 'The label was not changed.')}
          onRemove={removeLine}
          onClose={() => setLineMenu(null)}
        />
      )}
      {filingAsk && (
        <Suspense fallback={null}>
          <MoveOrAddQuestion
            open
            itemTitle={filingAsk.dropped.length === 1 ? itemLabel(filingAsk.dropped[0]!.item) : ''}
            {...(filingAsk.dropped.length > 1 ? { several: filingAsk.dropped.length } : {})}
            panelName={boardName}
            leaves={filingAsk.leaves}
            onMove={() => {
              answerFiling('move', filingAsk.dropped);
              setFilingAsk(null);
            }}
            onAdd={() => {
              answerFiling('add', filingAsk.dropped);
              setFilingAsk(null);
            }}
            onCancel={() => setFilingAsk(null)}
          />
        </Suspense>
      )}
      {cardAsk && items.get(cardAsk.itemId) && (
        <Suspense fallback={null}>
          <MoveOrAddQuestion
            open
            itemTitle={itemLabel(items.get(cardAsk.itemId)!)}
            panelName={cardAsk.target.name}
            leaves={boardName}
            addBlocked={cardAsk.addBlocked}
            onMove={() => {
              fileCardOnAPanel({ workspaceId, send, latest, offerToUndo, data }, cardAsk.target, 'move', { item: items.get(cardAsk.itemId)!, cardId: cardAsk.cardId, boardId: panelId });
              setCardAsk(null);
            }}
            onAdd={() => {
              fileCardOnAPanel({ workspaceId, send, latest, offerToUndo, data }, cardAsk.target, 'add', { item: items.get(cardAsk.itemId)!, cardId: cardAsk.cardId, boardId: panelId });
              setCardAsk(null);
            }}
            onCancel={() => setCardAsk(null)}
          />
        </Suspense>
      )}
      {dropAsk && <DropQuestion ask={dropAsk} board={board} items={items} children={data?.children ?? []} held={data} onAnswer={answerDrop} />}

      <DeleteQuestion
        open={deleting !== null}
        question={`Delete box “${deleting?.label || 'Box'}”? The boxes and cards in it come off the whiteboard; an Item whose only place was a card in it goes back to the Inbox.`}
        confirmText="Delete box"
        confirmLabel="Delete box"
        onCancel={() => setDeleting(null)}
        onConfirm={() => deleting && deleteBox(deleting)}
      />
      </LinkGripsContext.Provider>
    </BoardContext.Provider>
  );
}

export default function Whiteboard(props: BoardProps) {
  return (
    <ReactFlowProvider>
      <BoardInner {...props} />
    </ReactFlowProvider>
  );
}

const NOTHING = () => {};

/**
 * A whiteboard Panel drawn on its Dashboard as a still picture of its board,
 * scaled to fit (issue 1917): its boxes, cards, links and free lines as the
 * opened board draws them, and nothing on it answers the pointer, so scrolling
 * over it scrolls the Dashboard and a click or double-click is the Panel's.
 */
function PictureInner({ workspaceId, panelId, dashboardId }: { workspaceId: string; panelId: string; dashboardId: string }) {
  const { data } = useSnapshot(workspaceId);
  // The card of every Item picked on the Dashboard is filled, as its row is.
  const { picked } = useSelection(dashboardScope(dashboardId));
  const flow = useReactFlow<FlowNode, LinkEdge>();
  const initialised = useNodesInitialized();
  const area = useRef<HTMLDivElement>(null);
  const board = useMemo(() => boardOf(data, panelId), [data, panelId]);
  const items = useMemo(() => new Map((data?.items ?? []).map((item) => [item.id, item])), [data?.items]);
  const childrenOf = useCallback(
    (itemId: string) => childIdsOf(data?.children ?? [], itemId).flatMap((id) => (items.has(id) ? [items.get(id)!] : [])),
    [data?.children, items],
  );
  const attachmentIdsByItem = useMemo(() => {
    const owned = new Map<string, string[]>();
    for (const attachment of data?.attachments ?? []) owned.set(attachment.itemId, [...(owned.get(attachment.itemId) ?? []), attachment.id]);
    return owned;
  }, [data?.attachments]);
  const kinds = useMemo(() => kindsOrFixed(workspaceId, data?.whiteboards?.lineKinds), [workspaceId, data?.whiteboards?.lineKinds]);
  const nodes = useMemo((): FlowNode[] => {
    const boxes = board.boxes.map(
      (box): BoxNode => ({
        id: box.id,
        type: 'box',
        position: { x: box.x, y: box.y },
        ...(box.parentBoxId ? { parentId: box.parentBoxId } : {}),
        width: box.w,
        height: box.collapsed ? BOX_HEAD : box.h,
        hidden: hiddenByCollapse(board.boxes, box.parentBoxId),
        data: { box },
      }),
    );
    const cards = board.cards
      .filter((card) => items.has(card.itemId))
      .map(
        (card): CardNode => ({
          id: card.id,
          type: 'card',
          position: { x: card.x, y: card.y },
          ...(card.boxId ? { parentId: card.boxId } : {}),
          hidden: hiddenByCollapse(board.boxes, card.boxId),
          selected: picked.has(card.itemId),
          data: { itemId: card.itemId },
        }),
      );
    return [...boxes, ...cards];
  }, [board, items, picked]);
  const edges = useMemo(
    () =>
      linksDrawn(data?.whiteboards?.links ?? [], kinds, board, items, () => []).map((drawn) =>
        // On the sides each is held to on this board, as the opened board draws it (issue 2067).
        linkEdgeOf(drawn, { hovered: false, selected: false, showLabels: false, held: board.linkSides.get(drawn.link.id) ?? null }),
      ),
    [data?.whiteboards?.links, kinds, board, items],
  );
  // Fitted to its cards, boxes and free lines together, again whenever what is on it, or the room it has, changes.
  const fit = useCallback(() => {
    const shown = flow.getNodes().filter((node) => !node.hidden);
    // Held ends where they are drawn, on their dots (issue 2066).
    const lines = freeLinesAsDrawn(board.lines, (id) => flow.getInternalNode(id), flow.getZoom(), area.current);
    const bounds = pictureBounds(shown.length > 0 ? flow.getNodesBounds(shown) : null, lines);
    if (bounds) void flow.fitBounds(bounds, { padding: 0.08 });
  }, [flow, board.lines]);
  useEffect(() => {
    // A board of free lines alone has no node to wait on.
    if (initialised || nodes.length === 0) fit();
  }, [initialised, nodes, fit]);
  useEffect(() => {
    const el = area.current;
    if (!el || typeof ResizeObserver !== 'function') return;
    const watch = new ResizeObserver(() => fit());
    watch.observe(el);
    return () => watch.disconnect();
  }, [fit]);
  // clock-ok: the due pills on cards are read against now, as a row's are.
  const now = Date.now();
  const ctx: Ctx = {
    readOnly: true,
    cardWidth: cardWidthFor(data?.panels.find((one) => one.id === panelId)?.cardSize),
    items,
    childrenOf,
    attachmentIdsOf: (itemId) => attachmentIdsByItem.get(itemId) ?? [],
    sourceNames: data?.sourceNames,
    statusNameOf: (item) => itemStatusLabel(item, data?.stageLists),
    now,
    unfolded: new Set(),
    flashId: null,
    dropTargetId: null,
    dropBoxIds: NO_BOXES,
    smallestOf: () => MIN_BOX,
    renamingId: null,
    titlePressed: NOTHING,
    titleClicked: NOTHING,
    renameCard: NOTHING,
    toggleUnfolded: NOTHING,
    cardMenu: NOTHING,
    boxMenu: NOTHING,
    openItem: NOTHING,
    toggleCollapsed: NOTHING,
    zoomTo: NOTHING,
    startRenaming: NOTHING,
    rename: NOTHING,
    resized: NOTHING,
  };
  const empty = board.boxes.length === 0 && board.cards.length === 0 && board.lines.length === 0;
  return (
    <BoardContext.Provider value={ctx}>
      <div ref={area} data-board-picture={panelId} aria-hidden="true" className="pointer-events-none absolute inset-0 select-none [&_.board-dot]:invisible">
        <ReactFlow<FlowNode, LinkEdge>
          nodes={nodes}
          edges={edges}
          nodeTypes={nodeTypes}
          edgeTypes={edgeTypes}
          connectionMode={LINK_CONNECTION_MODE}
          minZoom={0.01}
          maxZoom={1}
          nodesDraggable={false}
          nodesConnectable={false}
          elementsSelectable={false}
          nodesFocusable={false}
          edgesFocusable={false}
          panOnDrag={false}
          panOnScroll={false}
          zoomOnScroll={false}
          zoomOnPinch={false}
          zoomOnDoubleClick={false}
          preventScrolling={false}
          proOptions={{ hideAttribution: true }}
        >
          <ViewportPortal>
            <HeldFreeLines lines={board.lines} selected={new Set()} readOnly onSelect={NOTHING} onMenu={NOTHING} />
          </ViewportPortal>
        </ReactFlow>
        {empty && <p className="absolute inset-x-3 top-1/2 -translate-y-1/2 text-center text-sm text-ink-faint">Nothing on this whiteboard yet.</p>}
      </div>
    </BoardContext.Provider>
  );
}

export function BoardPicture(props: { workspaceId: string; panelId: string; dashboardId: string }) {
  return (
    <ReactFlowProvider>
      <PictureInner {...props} />
    </ReactFlowProvider>
  );
}

import { Fragment, Suspense, lazy, useContext, useEffect, useRef, useState } from 'react';
import * as ContextMenu from '@radix-ui/react-context-menu';
import * as DropdownMenu from '@radix-ui/react-dropdown-menu';
import { SURE_PILL, SURE_WORD } from '../shownSuggestions';
import { VERB } from '../filingWords';
import { RecurringMark } from './RecurringMark';
import { WhateverTheQuestionDoes } from './WhateverTheQuestionDoes';
import {
  closeAs,
  closedPillText,
  endingOfPick,
  endingPick,
  itemHasOpenReadings,
  asNextAction,
  itemLabel,
  isDraftStarting,
  isLinkedInConversation,
  isFollowedThroughItsSource,
  isWaiting,
  itemStatus,
  pickOf,
  doneOfHeld,
  holdsItems,
  runBlocksAStart,
  STARTING_GIVES_UP_AFTER_MS,
  uuidv7,
  workspaceIsDecided,
  type AgentRun,
  type Conversation,
  type DigestStory,
  type Item,
  type Mailbox,
  type FilingSureness,
  type FilingSuggestion,
  type Priority,
  type RepeatRule,
  type StageGroup,
  type StatusPick,
  type StatusState,
} from '@cockpit/shared';
import { QueryClientContext } from '@tanstack/react-query';
import { useCommand, useSendCommand, whyNotDone } from '../api/queries';
import { putCardsBackAfter } from '../cardsPutBack';
import { phoneLinksOnThisDevice } from '../phoneDevice';
import { FOLLOW_AN_EMAIL, askToFollowAnEmail } from '../followEmailAsk';
import { draftBeingStarted, emailEntryFor, emailFromItem, lastMailboxIn, useDraftReplacing, useDraftStarting, writeEntryFor } from '../emailDraft';
import { deviceTimeZone } from '../deviceTimeZone';
import { replyDaysHeld } from '../replyDays';
import { momentDayMonthLabel } from '../dateFormat';
import { STATUS_NAMES, statusLines, tickedPick } from '../statusChoices';
import { fieldWrites } from '../itemFieldCommands';
import { runChipFor, sessionHrefFor } from '../agentRunChip';
import { CHANGED_ELSEWHERE } from '../bulkEdit';
import { claudeEntriesFor, endCommand, reopenCommand, whatWasEnded } from '../claudeRunEnd';
import { NeedsYouChip } from './NeedsYouChip';
import { WaitingPill } from './WaitingPill';
import { isCutOff } from '../cutOff';
import { DUE_WORD_INKS, dueDateLabel, dueWordOf } from '../dueDate';
import { ITEM_BEING_DRAGGED } from '../dropAt';
import { dragEnded, inTheOrderDrawn, liftItem, useCarriedIds } from '../itemInTheAir';
import { pickedNow, useCoarsePointer } from '../selection';
import { HOLD_MS, stillHolding } from '../hold';
import { useDockedItem } from '../itemForm';
import { fromHeadingClass, MailboxChoice, mailboxMenuClass } from './MailboxChoice';
import { capturingApp, sourceNamed, sourceOnARow, type MessageLinks, type PhoneLinks, type SourceNames } from '../itemSource';
import { conversationLine, conversationOpensAt, conversationSourceName, latestText, openEntryFor, openLabel } from '../conversationLine';
import { howFarItHasGone, whatTheSwipeIsPromising, whatTheSwipeMeant } from '../swipe';
import { useRoomForTheInbox } from '../roomForTheInbox';
import { useUndo } from '../undo';
import { selectionBeingExtended } from '../inboxKeys';
import { PRIORITY_FLAG_INKS, PRIORITY_LABELS } from '../priority';
import { swatchInk, swatchLabel } from '../panelColour';
import type { Swatch } from '@cockpit/shared/board';
import { ColourDot, ColourSwatches } from './ItemColour';
import {
  ContextMenuContent,
  MenuContent,
  MenuTrigger,
  destructiveItemClass,
  menuButtonClassName,
  menuItemClass,
  unavailableItemClass,
  menuItemSplitClass,
} from './Menu';

/** The expander of a row holding Items ("Brainstorming: an Item can't hold other Items", issue 1825). */
/** The reading digest's ✓ and thumbs, which only its own Panel's rows draw, so the rest of the app does not load them (issue 2447). */
const StoryButtons = lazy(() => import('./StoryButtons').then((loaded) => ({ default: loaded.StoryButtons })));
const Unfolder = lazy(() => import('./HeldRows').then((loaded) => ({ default: loaded.Unfolder })));
/** *How did it end?*, fetched the first time a row closes ("Endings: closing an Item records nothing about how it ended", issue 1956). */
const EndingQuestion = lazy(() => import('./HowDidItEnd').then((loaded) => ({ default: loaded.EndingQuestion })));
/** The *Wait for reply…* question, fetched the first time a row asks it (WaitForReply.tsx; "Set an Item Waiting for reply", issue 1463). */
const WaitPopover = lazy(() => import('./WaitForReply').then((loaded) => ({ default: loaded.WaitPopover })));

/** What the item menu is drawn with: Radix's dropdown menu and context menu share these parts. */
type MenuPrimitive = Pick<
  typeof DropdownMenu,
  'Item' | 'Separator' | 'Sub' | 'SubTrigger' | 'SubContent' | 'Portal'
>;

/** The Status submenu's width, which on a phone it also steps back from the menu's edge by. */
const SUBMENU_WIDTH_PX = 192;

/** No stages to offer: To do · In progress · Done, as a row filed on no Panel with stages has. */
const NO_STAGES: { choices: readonly StageGroup[]; named: string | null } = { choices: [], named: null };
/** No endings to offer: Done is plain, as a row filed on no Panel with endings has. */
const NO_ENDINGS: { choices: readonly StageGroup[]; named: string | null } = { choices: [], named: null };

/**
 * The flag's label at each level ("Show and edit an item's priority", issue
 * 433). The colour is `--color-priority-*` (styles.css), which explains the
 * choice of it.
 */
const PRIORITY_MARKS: Record<Priority, { label: string; className: string }> = {
  low: { label: `${PRIORITY_LABELS.low} priority`, className: PRIORITY_FLAG_INKS.low },
  normal: { label: `${PRIORITY_LABELS.normal} priority`, className: PRIORITY_FLAG_INKS.normal },
  high: { label: `${PRIORITY_LABELS.high} priority`, className: PRIORITY_FLAG_INKS.high },
};

export function ItemRow({
  item,
  sourceNames,
  messageLinks,
  phoneLinks,
  workspaceId,
  inInbox = false,
  liftedFrom,
  liftedFromParent,
  receiving = false,
  onMoveTo,
  asksToFile = false,
  onAddTo,
  onOpen,
  onRemoveFromHere,
  onMoveHere,
  routingProposal,
  onAcceptRouting,
  onAcceptSelection,
  inProposalGroup = false,
  underCategoryHeading = false,
  underEndingHeading = false,
  story,
  landing,
  onFileGroup,
  mayBeADuplicate,
  duplicateOf,
  onSettleNotADuplicate,
  selecting,
  openRun,
  onSendToClaude,
  recurring,
  conversation,
  mailboxes,
  onSplit,
  splitUnavailable,
  onAddChild,
  onTakeOffTheWhiteboard,
  stages = NO_STAGES,
  endings = NO_ENDINGS,
  statusName: statusNamed,
  card = false,
}: {
  /**
   * That the row is a board card's content ("Board view: a card hides the row's flag, next action, source and age", issue 1928): the frame is the board's, so the row draws no rule under itself and tightens its padding to sit in it. It is dragged as a row is ("Board view: a card only drags between its own board's columns", issue 1930), and the board's columns take what is dropped on them.
   */
  card?: boolean;
  /**
   * The stages its Status offers, from the Panels it is filed on wherever the
   * row is drawn, and the name of the stage it is at ("Board view: an Item's
   * step in a process can't be recorded", issue 1895). Resolved by the list,
   * as `openRun` is.
   */
  stages?: { choices: readonly StageGroup[]; named: string | null } | undefined;
  /**
   * The endings closing it offers, from the Panels it is filed on wherever the row is drawn, and the name of the one it was
   * closed with ("Endings: closing an Item records nothing about how it ended", issue 1956). Resolved by the list, as `stages` is.
   */
  endings?: { choices: readonly StageGroup[]; named: string | null } | undefined;
  /** What the row's status is called, as every screen names it: its stage or its ending, a deleted one marked (`itemStatusLabel`, issue 2135). Resolved by the list, as `stages` is. */
  statusName?: string | undefined;
  /** *Remove from this panel*, on a card's menu ("Brainstorming: cards on the whiteboard can't be nested, combined or moved between boxes", issue 1830): the card comes off its board, which sends an Item held only by it back to the Inbox. */
  onTakeOffTheWhiteboard?: (() => void) | undefined;
  /** *Add a child item…* ("Panels: a new Item can't be added straight inside another Item or under a category heading", issue 2088): Capture with this row as the parent, whether or not it holds children yet. */
  onAddChild?: (() => void) | undefined;
  /** *Split…* ("Brainstorming: a note holding several ideas can't be taken apart", issue 1828): opens the Item as blocks to take apart. */
  onSplit?: ((from: HTMLElement | null) => void) | undefined;
  /** Why *Split…* cannot be chosen (nothing to cut between), said on the greyed entry rather than hiding it. */
  splitUnavailable?: string | undefined;
  item: Item;
  /** What each source is called, from the Workspace's snapshot, handed in by the list rather than looked up per row. */
  sourceNames?: SourceNames;
  /** The addresses of each source's own messages, from the same snapshot, for opening an Item at one in its text. */
  messageLinks?: MessageLinks;
  /** How each source's own website wants an address on a phone, from the same snapshot (issue 1837). */
  phoneLinks?: PhoneLinks;
  workspaceId: string;
  /**
   * That this row is drawn in the Inbox rather than on a Panel or a Filter
   * panel ("Take the ✓ off Inbox rows", issue 880), which is what withholds
   * its ✓.
   */
  inInbox?: boolean;
  /**
   * The Panel this row is filed on, which a drag carries so the Panel it is
   * dropped on can take the Item off this one and no other ("Move an Item from
   * one Panel's row without taking it off its other Panels", issue 923). Absent
   * in the Inbox and on a Filter panel, whose rows are filed on none of their own.
   */
  liftedFrom?: string;
  /** The parent whose unfolded rows this row is drawn in: a drop onto a row leaves it (issue 1857). */
  liftedFromParent?: string;
  /** That a dragged row would go inside this one, shown as an outline and a tint with no line (issue 1857). */
  receiving?: boolean;
  /**
   * Asked to move this item somewhere, and handed the control the menu was
   * opened from so whatever opens can put the focus back there. Absent on a
   * Filter panel's row, whose place is a consequence of the Item and so has
   * nothing to move from; with it goes the swipe right.
   *
   * The picker itself belongs to the list rather than to the row (ItemList),
   * because one dialog per row would be a dozen dialogs in an Inbox of a dozen.
   */
  onMoveTo?: (openedFrom: HTMLElement | null) => void;
  /**
   * That `onMoveTo` opens *File…* rather than *Move to…* ("Inbox filing suggestions: putting a note inside an Item or
   * merging it is buried in the row menu", issue 2039): an Inbox row's menu entry, swipe band and chip say and do that.
   */
  asksToFile?: boolean;
  /**
   * Asked to show this item on a second panel as well, and to stop showing it
   * on this one ("Ask whether to move an item to a panel or add it to one",
   * issue 142).
   *
   * Both absent in the Inbox: there is no panel to add alongside, and none to
   * remove it from.
   */
  onAddTo?: (openedFrom: HTMLElement | null) => void;
  /**
   * Asked to open this Item's form ("Edit an item's title and description on a
   * form of its own", issue 159). Two ways in, neither the lesser: a
   * double-click on the row, and **Open** in its menu - which is the only way a
   * keyboard has and the comfortable way on a phone, where a double-tap is a
   * gesture the browser has already spent on zooming.
   */
  onOpen?: () => void;
  onRemoveFromHere?: () => void;
  /**
   * Asked to make this the item's workspace ("Capture something before you know
   * which workspace it belongs to", issue 165) - the one you are looking at.
   *
   * Offered only where the row belongs to no workspace yet, which the row works
   * out for itself from the item rather than being told twice.
   */
  onMoveHere?: () => void;
  /**
   * The top of Claude's suggestions for filing this note, of whichever of the three kinds - offered rather than filed
   * ("Inbox filing suggestions: the row's chip, groups, Enter and File all only know a Panel", issue 2040). The chip
   * reads its kind and target and is coloured by how sure it is. `target` is the name of the Panel or Item, resolved by
   * the list, which holds what the row is not given; `place` is where it is, for the hover.
   *
   * Absent once this row is not in the Inbox, and where nothing the list names can still be done.
   */
  routingProposal?: { kind: FilingSuggestion['kind']; target: string; chipTarget?: string; place: string; reason: string; sureness: FilingSureness } | undefined;
  /**
   * Taking the proposal above - the same filing the picker's own "Move to"
   * makes, by being the same call (`ItemList`'s `move`), so accepting a chip
   * and choosing the same Panel by hand land the Item in the same place in
   * its order and are undone by the same bar.
   */
  onAcceptRouting?: (() => void) | undefined;
  /**
   * That this note may be saying what another one already said ("Flag a
   * captured note that says what another one already said", issue 407) - and
   * nothing about which, which waits until the form is opened, exactly as the
   * readings mark above does.
   *
   * Worked out by the list rather than read off the Item: a pair is a fact
   * about two Items, and whether it is offered depends on what is filed, which
   * the row is not given.
   */
  mayBeADuplicate?: boolean | undefined;
  /** The note(s) the chip's hover names ("Dismiss a possible duplicate from its warning", issue 1114). */
  duplicateOf?: string | undefined;
  /**
   * Settles every pair this row is currently flagged in as not a duplicate
   * ("Say a flagged pair is not a duplicate", issue 408) - offered in the menu
   * only where `mayBeADuplicate` is, and undefined for the same reason
   * `onAcceptRouting` can be: the list already knows there is nothing to
   * settle.
   */
  onSettleNotADuplicate?: (() => void) | undefined;
  /**
   * Enter on this row while a selection is held: files each picked Item on its
   * own proposed Panel ("Accept the proposals of a selection with Enter",
   * issue 1112). Given to an Inbox row only.
   */
  onAcceptSelection?: (() => void) | undefined;
  /**
   * Drawn under a proposal group's header, which already names what the group is filed on: the
   * chip says only `File`, still coloured by how sure it is ("Group the Inbox's rows under a header per proposed Panel", issue 1166).
   */
  inProposalGroup?: boolean;
  /** Drawn under a heading that names its category, which a label would say again (issue 1998). */
  underCategoryHeading?: boolean;
  /** A board card drawn under the row of the ending it closed with, which then names it, so the pill says only the day. */
  underEndingHeading?: boolean;
  /** The reading digest's story behind this Item, with what its second line says and its ✓ and thumb down (issues 2447, 2501): only the digest's own Panel hands one in. */
  story?: { story: DigestStory; line: string } | undefined;
  /**
   * That a dragged row would land before this one, or after it when this is the
   * last, in a Panel drawn in columns - shown as an accent edge on this row,
   * where one column draws a line between two.
   */
  landing?: 'before' | 'after';
  /**
   * Shift+Enter, and the header's File all: files the whole proposal group this
   * row is drawn in ("File a proposal group in one action", issue 1167).
   * Absent outside a group, where Shift+Enter files this row alone.
   */
  onFileGroup?: (() => void) | undefined;
  /**
   * Picking this row out to be acted on with others ("Select several items, and
   * file them all in one go", issue 169), and whether it is picked.
   *
   * `revealed` is the list saying its selection is several rows - which is what
   * suspends this row's own menu, swipe, ✓ and keys ("Pick a row by
   * ctrl/shift-click instead of aiming for a checkbox, and suspend single-row
   * actions while a selection is held", issue 438). **One picked row suspends
   * nothing** ("Pick a row with a plain click, and keep a single pick's own
   * actions", issue 1236), so `held` - anything picked at all - is what a tap
   * on a phone extends and a drag of an unpicked row ends.
   */
  selecting?: {
    picked: boolean;
    revealed: boolean;
    held: boolean;
    /** A plain click: this row alone is picked, whatever was. */
    onPickAlone: () => void;
    /** Where the selection is held, which a drag of a picked row carries (issue 1217). */
    scope?: string | undefined;
    onPick: (withShift: boolean) => void;
    /** Everything a selection put on screen, gone - what ending one does. */
    onEndSelection: () => void;
  } | undefined;
  /**
   * This Item's open run wherever it is drawn, the Inbox's included: an Item
   * sent to Claude ("Send an item to Cowork or Claude Code with its prompt
   * reviewed first", issue 1159), or one an Agent started before Agents were
   * retired (issue 1165), which still names it.
   */
  openRun?: AgentRun | undefined;
  /**
   * Opens the review window for sending this Item to Cowork or Claude Code.
   * Absent where the list offers none; the row also leaves the entry off a
   * phone, where `claude://` has no app to open.
   */
  onSendToClaude?: (from: HTMLElement | null) => void;
  /** The Item's own schedule, which the row marks with ↻; none for an Item that does not repeat ("Recurring items: ones made in the Recurring items window do not follow the new chip…", issue 2236). */
  recurring?: RepeatRule | null;
  /**
   * The conversation this Item follows at its source, where it follows one ("A
   * Gmail starred conversation is one Item whose status follows who wrote
   * last", issue 1705): the row's line then says who wrote last and when, in
   * place of the source and sender, and that line is the link to the conversation.
   * Resolved by the list, as `openRun` is.
   */
  conversation?: Conversation | undefined;
  /**
   * The Workspace's connections *Email…* can make a draft in ("Email… makes a
   * Gmail draft the Item then follows", issue 1708): none, and the row offers
   * no *Email…*. Handed in by the list, from the Workspace read.
   */
  mailboxes?: readonly Mailbox[] | undefined;
}) {
  const command = useCommand();
  const queryClient = useContext(QueryClientContext);
  const send = useSendCommand();
  const offerToUndo = useUndo();
  /** Belongs to no workspace yet, so it is in every workspace's Inbox at once. */
  const undecided = !workspaceIsDecided(item);
  const trigger = useRef<HTMLButtonElement>(null);
  /** Whether the menu a right-click opens is open - controlled so a touch can be refused (see the wrapper below). */
  const [contextOpen, setContextOpen] = useState(false);
  /** True while the entry just chosen is opening something that wants the focus. */
  const opening = useRef(false);
  /**
   * Whether this row's own menu is open, controlled rather than left to Radix
   * ("Pick a row by ctrl/shift-click instead of aiming for a checkbox, and
   * suspend single-row actions while a selection is held", issue 438) -
   * disabling the trigger only keeps a *new* menu from opening, so a menu
   * already open when a selection starts elsewhere needs something to close
   * it, and the trigger's own `aria-disabled` says nothing about opening at
   * all (found in review).
   */
  const [menuOpen, setMenuOpen] = useState(false);
  // Synced rather than left to spring back: forcing `open` shut below closes
  // the menu on screen without this, but leaves `menuOpen` itself still true -
  // so the moment the selection that suspended it ends, `open` reads that
  // stale `true` again and the menu reopens on its own, having asked nobody.
  useEffect(() => {
    if (selecting?.revealed) {
      setMenuOpen(false);
      setContextOpen(false);
      setPillMenuOpen(false);
      setWaitAsked(false);
      setWaitFromPill(false);
    }
  }, [selecting?.revealed]);

  const envelope = () => ({
    commandId: uuidv7(),
    issuedAt: new Date().toISOString(),
    workspaceId,
    itemId: item.id,
  });

  /** The connector a draft is being made at for this Item, while *Email…* waits on it (issue 1708), or null. */
  const draftingAt = useDraftStarting(item.id);
  /**
   * To do, In progress or Done ("Mark an item In progress, and see since when", issue 568); waiting is `waiting`, beside it (issue 1893). A list never draws a finished Item (`stillOpen`, `packages/shared/src/domain/filing.ts`); a board's Done card reaches this row as one.
   * In progress from the click on *Email…*, before the server has answered (issue 1708).
   */
  const status = draftingAt ? 'in_progress' : itemStatus(item);
  // A new email that replaces the followed one is drawn as a conversation of its own, the old one being paused (issue 2072).
  const replacingNow = useDraftReplacing(item.id);
  /** Waiting for a reply, beside the status ("Board view: setting an Item waiting takes it out of In progress", issue 1893). The server ends the wait as a replacing draft starts. */
  const waiting = isWaiting(item) && !replacingNow;
  /** The conversation the row's line draws, *Draft started* from that click on (issue 1708). */
  const shownConversation = draftingAt && (replacingNow || !conversation?.draftStarted) ? draftBeingStarted(item.id, draftingAt, replacingNow ? undefined : conversation) : conversation;
  /** *Email…* or *Reply…*, and the mailboxes it offers, last used first (issue 1708); null where the row offers neither. */
  const emailEntry = emailEntryFor(conversation, mailboxes, lastMailboxIn(workspaceId));
  /** *Write…* beside *Reply…* where the Item follows an email (issue 2072): warned first, since the new email takes the followed one's place. */
  const writeEntry = writeEntryFor(item, conversation, mailboxes, lastMailboxIn(workspaceId));
  const writeNewWith = (mailbox: Mailbox) => {
    void emailFromItem(
      queryClient,
      { workspaceId, itemId: item.id, mailbox, label: itemLabel(item), replacing: { conversation: conversation!, replyMailboxes: emailEntry?.mailboxes ?? [] }, ...(phoneLinks ? { phoneLinks } : {}) },
      offerToUndo,
    );
  };
  const emailWith = (mailbox: Mailbox) => {
    void emailFromItem(queryClient, { workspaceId, itemId: item.id, mailbox, label: itemLabel(item), followed: conversation, ...(phoneLinks ? { phoneLinks } : {}) }, offerToUndo);
  };
  /** Whether this is a desk-width screen (768px and up): where the Status submenu has room beside the menu. Watched, so a window resized under an open menu is answered. */
  const roomBesideTheMenu = useRoomForTheInbox();
  // Where a touch tap opens the Item (the row's click below), so no part of the second line may be a link that takes the tap
  // out of Cockpit ("Phone rows: a tap on the source line or the Claude chip opens an external page instead of the Item",
  // issue 2469). Asked of the screen at render, since the click's own pointer type comes too late to decide markup.
  const tapOpens = useCoarsePointer() && !roomBesideTheMenu;

  /**
   * Starting work, and taking that back - no undo bar either way, unlike
   * marking done or dismissing: both leave the row on screen with the same
   * menu, offering the way back at once rather than for as long as a bar
   * lasts.
   */
  const setStarted = (started: boolean, stageId: string | null = null) => {
    // Not a per-call `onError`, which dies with this row: on a board the card is in another column, and so another row, before the answer comes.
    command.mutateAsync({ name: 'set_started', payload: { ...envelope(), started, ...(started && { stageId }) } }).catch((failure: unknown) =>
      // Drawn back by the queue; the bar says why, as a card moved by a drop says it.
      offerToUndo({ what: `“${itemLabel(item)}” was not moved. ${whyNotDone(failure)}` }),
    );
  };
  /**
   * A finished Item given a status from its menu, which a board's Done column draws: reopened first, as `set_started` refuses a finished one (`fieldWrites`).
   */
  const reopenAs = (pick: StatusPick, name: string) => {
    const from: StatusState = { status: itemStatus(item), started: item.startedAt !== null, waiting: item.waitingSince !== null, stage: item.stageId, ending: item.endingId };
    const writes = fieldWrites('status', envelope, pick, from, deviceTimeZone() ?? 'UTC');
    Promise.all(writes.map((write) => send(write.command))).catch((failure: unknown) =>
      offerToUndo({ what: `“${itemLabel(item)}” was not moved to ${name}. ${whyNotDone(failure)}` }),
    );
  };
  /** Where the row stands among Status's choices: its stage, where it is In progress at one (issue 1895). */
  const standsAt: StatusPick = pickOf({ status, started: true, waiting: false, stage: item.stageId });
  const statusName = statusNamed ?? STATUS_NAMES[status];

  /** Whether the *Wait for reply…* question is open, beside the row's ⋯ ("Set an Item Waiting for reply", issue 1463). */
  const [waitAsked, setWaitAsked] = useState(false);
  /** That the question was asked from the *Waiting since* pill, beside which it opens and to which the focus returns. */
  const [waitFromPill, setWaitFromPill] = useState(false);
  const pill = useRef<HTMLButtonElement>(null);
  /** Whether the pill's menu is open, held so a selection can close it as it closes the row's own menus. */
  const [pillMenuOpen, setPillMenuOpen] = useState(false);
  // The wait ending elsewhere takes the pill away, and the question asked from it with it.
  useEffect(() => {
    if (!waiting && waitFromPill) {
      setWaitAsked(false);
      setWaitFromPill(false);
      setPillMenuOpen(false);
    }
  }, [waiting, waitFromPill]);
  /**
   * Waiting for a reply, or waiting again: drawn at once, with no undo bar, as
   * starting work is. A refusal takes the pill and the due date back, and the
   * bar says why.
   */
  const waitForReply = (days: number) => {
    // Refused, *Wait again…* leaves it waiting on its old due date.
    const notDone = waiting ? 'still waits on its old due date' : 'is not waiting for a reply';
    send({ name: 'wait_for_reply', payload: { ...envelope(), days, timeZone: deviceTimeZone() ?? 'UTC' } }).catch(
      (failure: unknown) => offerToUndo({ what: `“${itemLabel(item)}” ${notDone}. ${whyNotDone(failure)}` }),
    );
  };
  /**
   * *Stop waiting*: drawn at once, due the reply delay from today (issue 1952), with no undo bar, as *Wait for reply…*
   * is; a refusal takes the pill and the old due date back and the bar says why.
   */
  const stopWaiting = () => {
    send({ name: 'stop_waiting', payload: { ...envelope(), replyDays: replyDaysHeld(queryClient, workspaceId), timeZone: deviceTimeZone() ?? 'UTC' } }).catch(
      (failure: unknown) => offerToUndo({ what: `“${itemLabel(item)}” still waits for a reply. ${whyNotDone(failure)}` }),
    );
  };
  /**
   * *Colour ▸*: drawn at once, with no undo bar, as a priority is; a refusal draws the stripe back and the bar says why.
   */
  const setColour = (colour: Swatch | null) => {
    send({ name: 'set_item_colour', payload: { ...envelope(), colour } }).catch((failure: unknown) =>
      offerToUndo({ what: `“${itemLabel(item)}” kept its colour. ${whyNotDone(failure)}` }),
    );
  };
  /**
   * *Stop following* ("Mail follow-up: an Item can't stop following an email", issue 2071): offered where the Item follows an email, which is neither one still being started, a LinkedIn one (answered in LinkedIn, not an email), nor one the source's own mark keeps following (taken off at the source). Drawn
   * at once, with no undo bar, as *Stop waiting* is; a refusal puts the line and the pill back and the bar says why.
   */
  const canStopFollowing = conversation !== undefined && !isDraftStarting(conversation) && !isLinkedInConversation(conversation) && !isFollowedThroughItsSource(item, conversation) && !draftingAt && !item.completedAt;
  const stopFollowing = () => {
    send({ name: 'stop_following', payload: envelope() }).catch((failure: unknown) =>
      offerToUndo({ what: `“${itemLabel(item)}” still follows its email. ${whyNotDone(failure)}` }),
    );
  };
  /**
   * *Follow an email…* ("Mail follow-up: an existing Item can't follow an email", issue 2073): offered where the Item follows nothing and a
   * mailbox of the Workspace lists mail (the ones that can make a draft do). A window lists the newest conversations; a pick is
   * drawn at once.
   */
  const canFollowAnEmail = conversation === undefined && emailEntry !== null && !draftingAt && !item.completedAt;
  const askToFollow = () => askToFollowAnEmail({ workspaceId, itemId: item.id, label: itemLabel(item) });
  const askToWait = () => {
    // The question takes the focus itself, as the pickers do.
    opening.current = true;
    setWaitAsked(true);
  };

  /** What a key pressed on this row could not do, said beside it until the next key (issue 1111). */
  const [rowNotice, setRowNotice] = useState<string | null>(null);
  const run = openRun;
  /**
   * Redrawn once a run still starting reaches the moment the row stops
   * believing it, rather than whenever something else happens to redraw the
   * row - a quiet dashboard would otherwise say "Starting Claude…" for good.
   */
  const [, redrawAtGiveUp] = useState(0);
  useEffect(() => {
    if (run?.status !== 'starting') return;
    const left = Date.parse(run.startedAt) + STARTING_GIVES_UP_AFTER_MS - Date.now();
    if (left < 0) return;
    const timer = setTimeout(() => redrawAtGiveUp((n) => n + 1), left + 1);
    return () => clearTimeout(timer);
  }, [run?.status, run?.startedAt]);
  const chip = run ? runChipFor(run, Date.now()) : null;
  const sessionHref = run && chip ? sessionHrefFor(run, chip) : null;
  /**
   * Finishing with it, and the way back offered for as long as the bar lasts
   * ("Undo what just happened", issue 144).
   *
   * It needs the offer more than dismissing does, not less: it takes the item
   * off the Inbox and off every panel it was filed on at once, and there is no
   * list left that it can be found in to be put back by hand.
   */
  const markDone = (endingId?: string) => {
    // Done ends the open run on the server; the Undo names it, to have it back.
    const endedRunId = run?.id;
    const answer = command.mutateAsync({ name: 'set_done', payload: { ...envelope(), done: true, ...(endingId && { endingId }) } });
    // Offered at the click rather than once the server has answered: the row is
    // already gone, and the Undo waits its turn behind the change it reverses.
    offerToUndo({
      what: `“${itemLabel(item)}” marked done`,
      unlessRefused: answer,
      undo: () =>
        send({
          name: 'set_done',
          payload: {
            commandId: uuidv7(),
            issuedAt: new Date().toISOString(),
            workspaceId,
            itemId: item.id,
            done: false,
            // The stage it left from, which closing cleared: one reopen puts it back there (issue 2136).
            ...(item.stageId && { stageId: item.stageId }),
            ...(endedRunId && { reopensRunId: endedRunId }),
          },
        }),
    });
  };

  /** Whether *How did it end?* is open beside the row, asked by the ✓ and the Inbox's key where its Panels offer several endings (issues 1956, 2138). */
  const [endingAsked, setEndingAsked] = useState(false);
  const rowElement = useRef<HTMLLIElement>(null);
  /**
   * Marking it done from the ✓, Status's plain Done or the Inbox's key (`closeAs`): plain where the Panels it is filed on
   * offer no ending, with the one ending where they offer exactly one, and *How did it end?* where they offer several.
   * Choosing an ending in Status skips the question, as `markDone` takes it.
   */
  const closeIt = () => {
    const close = closeAs(endings.choices);
    if (close.how === 'ask') setEndingAsked(true);
    else markDone(close.how === 'with' ? close.endingId : undefined);
  };
  /** A finished Item given another ending, or none: only the ending changes, and when it finished stays (`applySetDone`). */
  const reendWith = (endingId: string | null) => {
    send({ name: 'set_done', payload: { ...envelope(), done: true, endingId } }).catch((failure: unknown) =>
      offerToUndo({ what: `“${itemLabel(item)}” kept how it ended. ${whyNotDone(failure)}` }),
    );
  };

  /**
   * *End Claude run*: the chip and its session link leave the row and the Item
   * keeps its Status; the Undo names the run, to have it back ("End a Claude run
   * from its row, and make Needs you say what Claude is asking", issue 1770).
   */
  const endRun = () => {
    if (!run) return;
    const ended = run;
    const answer = command.mutateAsync(endCommand(ended, envelope()));
    offerToUndo({
      what: whatWasEnded([{ item, run: ended }]),
      unlessRefused: answer,
      undo: async () => {
        if (!(await send(reopenCommand(ended, envelope()))).applied) throw new Error(CHANGED_ELSEWHERE);
      },
    });
  };

  /**
   * Dismissing, with the way back offered for as long as the bar lasts ("Undo
   * what just happened", issue 144).
   *
   * It is the one gesture here that takes an item off every list at once, and
   * on a phone it is a swipe ("Swipe an inbox row right to file it, left to
   * dismiss it", issue 145) - the easiest thing to do by accident and the
   * hardest to see the result of.
   *
   * **Undoing it is the same change with the flag turned round**, which is what
   * being finished with an item and being rid of it becoming two flags bought
   * ("An item is either yours to deal with or finished with", issue 154): there
   * is no previous state to read off the row and hand back, so a dismissal
   * cannot put back the wrong one.
   */
  const dismiss = () => {
    const endedRunId = run?.id;
    const answer = command.mutateAsync({ name: 'set_dismissed', payload: { ...envelope(), dismissed: true } });
    offerToUndo({
      what: `“${itemLabel(item)}” dismissed`,
      unlessRefused: answer,
      // Its own cards come back with it; those of the Items it held that the move to the Inbox took, after it.
      undo: putCardsBackAfter(send, workspaceId, [answer], () =>
        send({
          name: 'set_dismissed',
          payload: {
            commandId: uuidv7(),
            issuedAt: new Date().toISOString(),
            workspaceId,
            itemId: item.id,
            dismissed: false,
            ...(endedRunId && { reopensRunId: endedRunId }),
          },
        }),
      ),
    });
  };

  /**
   * Which finger is swiping, where it started, and how far it has come.
   *
   * The start is a ref because nothing on screen depends on it; the distance is
   * state because the row is drawn at it. Null start means no gesture is
   * running, which is what a mouse and a released finger both leave behind.
   *
   * **The pointer id is what makes a second finger harmless.** Without it a
   * finger resting on the row mid-swipe overwrote where the gesture began, and
   * the first finger's release was then measured from the second one's
   * position - so a swipe that had barely moved reported the gap between the
   * two fingers and, past the threshold, dismissed an item nobody swiped.
   */
  const from = useRef<{ pointer: number; x: number; y: number } | null>(null);
  /** That a swipe has just ended, so the click that may follow it on the chip or the link is not a tap (issue 2468). */
  const swiped = useRef(false);
  const [gone, setGone] = useState(0);

  /**
   * Whether the label is showing less than it holds (src/cutOff.ts).
   *
   * Answered when the pointer arrives and forgotten when it leaves, rather than
   * worked out when the row is drawn: what fits depends on how wide the panel
   * is, and a panel is widened by dragging the line beside it ("Drag a row
   * taller and a panel wider, on the dashboard itself", issue 255) without this
   * row being drawn again. Measuring at the one moment the answer is wanted is
   * the whole of the cost - no observer, nothing per render - and dropping it
   * on the way out leaves no answer to go stale behind a label that changes.
   */
  const [labelCutOff, setLabelCutOff] = useState(false);
  /** The same, for the Next action line - the title's hover rule applied to it. */
  const [nextCutOff, setNextCutOff] = useState(false);

  /** The best label this Item has, worked out once for the two places the row draws it. */
  const label = itemLabel(item);
  /** That it holds Items, by the count kept on it. */
  const holds = holdsItems(item);
  /** The Next action as the row draws it - trimmed, and none for a blank one - or null where there is none. */
  const nextAction = asNextAction(item.nextAction);
  const atSource = openEntryFor(item, conversation, sourceNames, messageLinks, phoneLinksOnThisDevice(phoneLinks));
  /** Where the followed conversation's *Open ↗* goes, where the Item follows one with a web address. */
  const conversationAt = shownConversation ? conversationOpensAt(shownConversation, phoneLinksOnThisDevice(phoneLinks)) : null;

  /**
   * The priority mark's label and colour, or nothing for an unset priority.
   */
  const priorityMark = item.priority ? PRIORITY_MARKS[item.priority] : undefined;
  // A finished Item has nothing left to be late for, so a board's Done card shows none.
  const finished = item.completedAt !== null;
  const dueDateText = finished ? null : dueDateLabel(item.dueDate);
  // The chip's hover and accessible name: what it does to the note, where, why, and how sure Claude is.
  const routingLabel = routingProposal
    ? `${VERB[routingProposal.kind]} ${routingProposal.target}${routingProposal.place ? ` (${routingProposal.place})` : ''}${routingProposal.reason ? ` - ${routingProposal.reason}` : ''} (Claude is ${SURE_WORD[routingProposal.sureness]})`
    : undefined;
  /**
   * How near the due date is, as one coloured word at the row's right end
   * (`dueDate.ts`'s `dueWordOf`, proved without a clock) - the row itself stays
   * as it is however overdue. `Date.now()` the way the row reads the real clock
   * elsewhere.
   */
  const dueWord = finished ? null : dueWordOf(item.dueDate, Date.now());
  /** Where it came from, by the name its connector gives the source ("Take source names out of the shared contract", issue 927) and the sender beside it. */
  const sourceLine = `${sourceOnARow(item, sourceNames)}${item.sender && !capturingApp(item) ? ` · ${item.sender}` : ''}`;
  /**
   * Since when this has waited for a reply ("Set an Item Waiting for reply",
   * issue 1463), as text on the meta line that still opens *Wait again…*.
   */
  const waitingPill = waiting && item.waitingSince && (
    // The wait's control: *Wait again…* and *Stop waiting* open from it ("Waiting for reply: the wait is set and ended from the Status menu though it is not a status", issue 1953).
    <WaitingPill
      ref={pill}
      disabled={selecting?.revealed === true}
      open={pillMenuOpen}
      onOpenChange={setPillMenuOpen}
      waitingSince={item.waitingSince}
      className="min-w-[2.75rem] shrink-[99] truncate rounded-sm hover:text-ink hover:underline"
      onWaitAgain={() => {
        // The pill's menu takes the focus back itself, so no row menu has to be told to let it go.
        setWaitFromPill(true);
        setWaitAsked(true);
      }}
      onStopWaiting={stopWaiting}
    />
  );

  /**
   * The finger resting on this row, waiting to become a selection ("Start a
   * selection with a long press, so a phone can do it too", issue 170).
   *
   * Set while a touch is down and still; cleared the moment it moves too far,
   * lifts, or is taken away by the browser deciding it was a scroll after all.
   */
  const holding = useRef<ReturnType<typeof setTimeout> | null>(null);
  /**
   * That this gesture has already picked the row out, so it cannot go on to
   * mean something else as well.
   *
   * The finger is still down when a hold fires, and what it does next is still
   * measured from where it started - so without this, resting on a row and then
   * sliding away picked the row out *and* dismissed it: two changes from one
   * unbroken touch, which is the thing `swipe.ts` refuses to let a mouse do.
   */
  const held = useRef(false);
  const dock = useDockedItem();
  /** The rows a selection in the air carries, which fade where they stand. */
  const carriedInTheAir = useCarriedIds();
  /**
   * Which kind of pointer last pressed down on this row, read back when a
   * click follows - a click carries no `pointerType` of its own, and a plain
   * tap means something different from a plain click ("Pick a row by
   * ctrl/shift-click instead of aiming for a checkbox, and suspend
   * single-row actions while a selection is held", issue 438).
   */
  const lastPointerType = useRef<string>('mouse');
  const letGo = () => {
    if (holding.current) clearTimeout(holding.current);
    holding.current = null;
  };
  // A row can leave the list under a finger - filed from another device, or
  // dismissed in another tab - and a timer left running would pick out a row
  // that is not there.
  useEffect(() => letGo, []);

  /**
   * The swipes ("Swipe an inbox row right to file it, left to dismiss it",
   * issue 145). Touch only, and `pointerType` is the whole of that check: a
   * desktop row is dragged into a panel instead, and a mouse drag that both
   * selected text and dismissed an item would be two gestures wearing one
   * movement.
   *
   * `touch-action: pan-y` below is what makes the two coexist. The browser
   * keeps vertical panning - the list still scrolls under the same finger - and
   * hands the horizontal component here, so neither has to be guessed at from
   * coordinates alone.
   */
  const swipe = {
    onPointerDown: (event: React.PointerEvent) => {
      lastPointerType.current = event.pointerType;
      // Any press is a new gesture, so a swipe's refusal ends here: every tap starts with one.
      swiped.current = false;
      if (event.pointerType !== 'touch') {
        // A mouse never holds, so nothing below is its concern - except this
        // reset, which the touch-only one further down never reaches for a
        // mouse press. Without it, a long-press's `held` stayed stuck, and a
        // later mouse click on the same row was silently swallowed until some
        // other touch happened to land on it (found in review).
        held.current = false;
        return;
      }
      // A touch that starts on a control that opens a menu belongs to that
      // control. The menu opens on pointerdown and the same event bubbles up
      // here, so without this, tapping the three dots both opened the menu and
      // began a swipe - and the release then landed on a menu entry in a portal
      // outside this row, so no pointerup ever arrived to end it and the row
      // stayed shifted sideways. Every other control - the chip, the source
      // link, the fold arrow - acts on the click, so a swipe may start on it
      // ("Swiping rows on a phone: a swipe starting on the suggestion chip or
      // the source link does nothing…", issue 2468), and the row's
      // `onClickCapture` keeps the click that may follow from acting too.
      if ((event.target as Element).closest(OPENS_A_MENU_WHEN_TOUCHED)) return;
      // One finger swipes; a second one landing on the row is ignored rather
      // than taken for the first - and must not reset `held` out from under
      // it: a second finger touching down after the first's hold has already
      // fired must not un-stick the click-suppression that hold just earned
      // (found in review, alongside the mouse case above).
      if (from.current) return;
      from.current = { pointer: event.pointerId, x: event.clientX, y: event.clientY };
      setGone(0);
      held.current = false;
      // A press resting on the chip, the link or the fold arrow is that
      // control's, and picks nothing: only a swipe may start there.
      if (selecting && !(event.target as Element).closest('a, button')) {
        holding.current = setTimeout(() => {
          holding.current = null;
          held.current = true;
          // Back where it started. A hold allows a little drift, so the row can
          // already be drawn a few pixels across when this fires - and nothing
          // moves it back afterwards, because a spent gesture stops drawing.
          setGone(0);
          selecting.onPick(false);
        }, HOLD_MS);
      }
    },
    onPointerMove: (event: React.PointerEvent) => {
      const start = from.current;
      if (!start || event.pointerId !== start.pointer) return;
      // A spent gesture draws nothing. The row slides under the finger and says
      // what letting go would do, and letting go will now do nothing at all -
      // so without this it promises a dismissal it has already refused to make.
      if (held.current) return;
      const dx = event.clientX - start.x;
      const dy = event.clientY - start.y;
      // Gone somewhere, so it is no longer resting - whether it went on to mean
      // a swipe or nothing at all.
      if (!stillHolding(dx, dy)) letGo();
      // A selection already held has no swipe to promise - the release below
      // will not file or dismiss it, only toggle it, so the row has nothing to
      // slide toward ("...suspend single-row actions while a selection is
      // held", issue 438).
      if (selecting?.revealed) return;
      const across = howFarItHasGone(dx, dy);
      // Nothing to file it with, so a swipe right uncovers nothing and moves
      // nothing; a swipe left still dismisses.
      setGone(!onMoveTo && across > 0 ? 0 : across);
    },
    onPointerUp: (event: React.PointerEvent) => {
      const start = from.current;
      if (!start || event.pointerId !== start.pointer) return;
      from.current = null;
      letGo();
      setGone(0);
      // Moved far enough that the finger was swiping, not tapping: the click
      // some browsers still send to the control it started on is not a tap.
      swiped.current = Math.abs(event.clientX - start.x) > TAP_SLOP_PX;
      // A gesture that has already picked the row out is finished, whatever the
      // finger did afterwards.
      if (held.current) return;
      // The swipe is suspended while a selection is held ("Pick a row by
      // ctrl/shift-click instead of aiming for a checkbox, and suspend
      // single-row actions while a selection is held", issue 438). A plain tap
      // still toggles the row, but that is the `onClick` below's to decide,
      // once - deciding it here as well would toggle it twice, since a tap
      // this short also earns the row a click.
      if (selecting?.revealed) return;
      const meant = whatTheSwipeMeant(event.clientX - start.x, event.clientY - start.y);
      if (meant === 'dismiss') dismiss();
      // The same picker the menu's Move to… opens, so filing is one gesture on
      // a phone and the same question either way.
      if (meant === 'file') onMoveTo?.(null);
    },
    // A gesture the browser took over - a scroll it decided was a scroll after
    // all - is not a swipe that stopped short, it is no swipe at all.
    onPointerCancel: (event: React.PointerEvent) => {
      if (from.current && event.pointerId !== from.current.pointer) return;
      from.current = null;
      letGo();
      setGone(0);
    },
  };

  /**
   * Choosing Move to… opens the picker, which takes the focus itself; Radix
   * would put it back on the menu's trigger as it closes and take it straight
   * off the dialog. Every other entry here opens nothing, so Radix's own
   * return of the focus stands.
   */
  const keepFocusIfSomethingOpened = (event: Event) => {
    if (!opening.current) return;
    opening.current = false;
    event.preventDefault();
  };

  /**
   * The four statuses an Item can be set to, ticking the one it is in: drawn
   * into the row menu's Status submenu and into the small menu the hover ✓
   * opens on a right-click ("Item rows: setting a status other than Done
   * takes two steps through the row menu: right-click the hover ✓ to pick any
   * status", issue 1772). One list,
   * so the two cannot come to offer different things. Choosing the ticked one
   * changes nothing.
   */
  const statusEntries = (M: Pick<MenuPrimitive, 'Item'>, keyed: (key: string) => object = () => ({})) =>
    (statusLines(stages.choices, endings.choices).map((line, _, lines) => {
      // The Panel a list of stages or endings is from, where the Item's Panels have two (issue 1895).
      if ('heading' in line) {
        return (
          <div key={`${line.ending ? 'ending-' : ''}heading-${line.heading}`} className="px-2 pt-1.5 pb-0.5 text-xs text-ink-faint">
            {line.heading}
          </div>
        );
      }
      const { pick, name } = line;
      const finished = item.completedAt !== null;
      const endingOfRow = item.endingId ? endingPick(item.endingId) : null;
      // A closed Item ticks the ending it has, or Done where the menu does not offer it (its Panel's was deleted, or it has none).
      const ticked = finished
        ? pick === (endingOfRow !== null && lines.some((one) => 'pick' in one && one.pick === endingOfRow) ? endingOfRow : 'done')
        : pick !== 'done' && !line.ending && pick === tickedPick(standsAt, lines);
      const ending = endingOfPick(pick);
      return (
        <M.Item
          key={pick}
          role="menuitemradio"
          aria-checked={ticked}
          className={menuItemSplitClass}
          {...(pick === 'done' ? keyed('D') : {})}
          onSelect={() => {
            if (ticked) return;
            // A finished Item's plain Done line is unticked only where it holds an ending, which it takes off and keeps the finish.
            if (finished && pick === 'done') reendWith(null);
            else if (ending !== null) {
              // *Done › Rejected* closes with it and asks nothing; on a finished Item it changes only the ending.
              if (item.completedAt !== null) reendWith(ending);
              else markDone(ending);
            } else if (pick === 'done') closeIt();
            else if (item.completedAt !== null) reopenAs(pick, name);
            else if (pick === 'to_do') setStarted(false);
            else setStarted(true, pick === 'in_progress' ? null : pick);
          }}
        >
          <span>{name}</span>
          {ticked && <span aria-hidden="true">✓</span>}
        </M.Item>
      );
    }) as React.ReactElement[]);

  /**
   * What this row offers, drawn into whichever primitive opens it - the
   * dropdown its three dots open, and the context menu a right-click on the row
   * opens (the way a tab's does, issue 267). One list, so
   * the two ways in cannot come to offer different things.
   *
   * Both primitives are Radix's menu underneath and share an item and a
   * separator with the same props, which is what lets one list serve both.
   */
  const menuEntries = (M: MenuPrimitive) => {
    const flexItemClass = menuItemSplitClass;
    // The key that does the same from the keyboard, where there is one: an
    // Inbox row at a desk (issue 1111), as C, G and F are shown.
    const keyed = (key: string) => (inInbox && roomBesideTheMenu ? { 'data-key': key, 'aria-keyshortcuts': key } : {});
    const subTriggerClass = `${flexItemClass} data-[state=open]:bg-accent-tint`;
    /** A submenu of the entries given, or nothing where none of them is offered on this row. */
    const subGroup = (Mp: MenuPrimitive, key: string, label: string, list: React.ReactNode[]) => {
      const shown = list.filter(Boolean);
      if (shown.length === 0) return null;
      return (
        <Mp.Sub key={key}>
          <Mp.SubTrigger className={subTriggerClass}>
            <span>{label}</span>
            <span aria-hidden="true" className="text-xs text-ink-faint">
              ▸
            </span>
          </Mp.SubTrigger>
          <Mp.Portal>
            <Mp.SubContent sideOffset={roomBesideTheMenu ? 0 : -SUBMENU_WIDTH_PX} style={{ width: SUBMENU_WIDTH_PX }} className={mailboxMenuClass}>
              {shown}
            </Mp.SubContent>
          </Mp.Portal>
        </Mp.Sub>
      );
    };
    // The entries about where the Item goes and what it holds, which an Inbox row draws flat and a Panel row in two submenus.
    const filing = {
      // The common case in one press ("Capture something before you know which workspace it belongs to", issue 165): a row
      // read in Work is usually Work's, and saying so should not cost a dialog listing every alternative. Only on a row
      // that belongs to no workspace: on any other it would be an entry that does nothing.
      moveHere: undecided && onMoveHere && (
        <M.Item key="move-here" className={menuItemClass} onSelect={onMoveHere}>
          Move to this workspace
        </M.Item>
      ),
      moveTo: onMoveTo && (
        <M.Item
          key="move-to"
          {...keyed('M')}
          className={menuItemClass}
          onSelect={() => {
            opening.current = true;
            onMoveTo(trigger.current);
          }}
        >
          {asksToFile ? 'File…' : 'Move to…'}
        </M.Item>
      ),
      alsoShowOn: onAddTo && (
        <M.Item
          key="also-show-on"
          className={menuItemClass}
          onSelect={() => {
            opening.current = true;
            onAddTo(trigger.current);
          }}
        >
          Also show on…
        </M.Item>
      ),
      removeFromHere: onRemoveFromHere && (
        <M.Item key="remove-from-here" className={menuItemClass} onSelect={onRemoveFromHere}>
          Remove from this panel
        </M.Item>
      ),
      // A Panel of items' row only, so never on an Inbox row's flat group.
      addChild: onAddChild && (
        <M.Item
          key="add-child-item"
          className={menuItemClass}
          onSelect={() => {
            opening.current = true;
            onAddChild();
          }}
        >
          Add a child item…
        </M.Item>
      ),
      split: onSplit && (
        <M.Item
          key="split"
          {...(splitUnavailable ? { 'aria-disabled': true, 'aria-label': `Split…: ${splitUnavailable}` } : {})}
          className={splitUnavailable ? unavailableItemClass : menuItemClass}
          onSelect={(event) => {
            if (splitUnavailable) {
              event.preventDefault();
              return;
            }
            opening.current = true;
            onSplit(trigger.current);
          }}
        >
          Split…
          {splitUnavailable && <span className="block text-xs">{splitUnavailable}</span>}
        </M.Item>
      ),
      takeOff: onTakeOffTheWhiteboard && (
        <M.Item key="take-off-the-whiteboard" className={menuItemClass} onSelect={onTakeOffTheWhiteboard}>
          Remove from this panel
        </M.Item>
      ),
    };
    // The menu is grouped by kind, a divider only between groups that have
    // something to offer on this row ("Group the item row's menu by kind, and
    // name its entries for what they do", issue 683); a group left empty draws neither entries nor divider.
    const groups: React.ReactNode[][] = [
      // Open.
      [
        onOpen && (
          <M.Item
            key="open"
            {...keyed('O')}
            className={menuItemClass}
            onSelect={() => {
              // The form takes the focus itself, like the pickers below.
              opening.current = true;
              onOpen();
            }}
          >
            Open
          </M.Item>
        ),
        // An `<a>` rather than a select handler, so it is a real link the
        // browser opens in a new tab and not a script opening one; Radix
        // closes the menu on its own selection either way.
        atSource && (
          <M.Item key="open-in" asChild className={menuItemClass}>
            <a href={atSource.link} target="_blank" rel="noopener noreferrer">
              Open in {atSource.name}
            </a>
          </M.Item>
        ),
      ],
      // Where it goes and what it holds. An Inbox row keeps one flat group (File…, Split…); a Panel row groups the same
      // entries as Place ▸ and Children ▸, each drawn only where one of its entries is shown ("Panels: a new Item can't be
      // added straight inside another Item or under a category heading, the row menu is too long to scan…", issue 2083).
      ...(asksToFile
        ? [[filing.moveHere, filing.moveTo, filing.alsoShowOn, filing.removeFromHere, filing.split, filing.takeOff]]
        : [
            [
              subGroup(M, 'place', 'Place', [filing.moveHere, filing.moveTo, filing.alsoShowOn, filing.removeFromHere, filing.takeOff]),
              subGroup(M, 'children', 'Children', [filing.addChild, filing.split]),
            ],
          ]),
      // Claude. *Send to Claude…* where nothing is already running on the row,
      // then the run's own way on while it is open: the session itself, a real
      // link in a new tab as "Open in …" above is, then *End Claude run*, which
      // ends it without finishing the Item (issue 1770).
      claudeEntriesFor({
        canSend: Boolean(onSendToClaude && roomBesideTheMenu && !runBlocksAStart(run)),
        sessionHref,
        // Where a tap opens the Item the chip is text, so what a Ready run's chip opens, when it is not the session, needs
        // an entry here ("Phone rows: a tap on the source line or the Claude chip opens an external page…", issue 2469).
        resultHref: tapOpens ? (chip?.href ?? null) : null,
        hasRun: run !== undefined,
      }).map((entry) =>
        entry === 'result' ? (
          <M.Item key="claude-result" asChild className={menuItemClass}>
            <a href={chip!.href!} target="_blank" rel="noopener noreferrer">
              Open what Claude made ↗
            </a>
          </M.Item>
        ) : entry === 'send' ? (
          <M.Item
            key="send-to-claude"
            className={menuItemClass}
            onSelect={() => {
              // The window takes the focus itself, like the pickers.
              opening.current = true;
              onSendToClaude?.(trigger.current);
            }}
          >
            Send to Claude…
          </M.Item>
        ) : entry === 'session' ? (
          <M.Item key="session" asChild className={menuItemClass}>
            <a href={sessionHref!} target="_blank" rel="noopener noreferrer">
              Open the Claude session ↗
            </a>
          </M.Item>
        ) : (
          <M.Item key="end-claude-run" className={menuItemClass} onSelect={endRun}>
            End Claude run
          </M.Item>
        ),
      ),
      // Email, then Status: one row showing where the item stands, a submenu of
      // its statuses and, below them, the wait for a reply asked for or asked
      // again, then *Stop waiting* ("Set an Item Waiting for reply", issue
      // 1463; the wait is no status: "Waiting for reply: the wait is set and ended from the Status menu though it is not a status", issue 1953). Choosing the state it is already in
      // changes nothing.
      [
        // One Email entry: Write… on an Item that follows nothing; Write… and Reply… on one that follows an email (issues 1708, 2072). One mailbox is
        // used as it is; several are asked between, the last used first. The draft opens in a tab the choice itself opens, so no
        // pop-up blocker refuses it.
        // *Stop following* closes it, where the Item follows an email ("Mail follow-up: an Item can't stop following an email", issue 2071).
        ...(emailEntry || canStopFollowing
          ? [
              <M.Sub key="email">
                <M.SubTrigger className={subTriggerClass}>
                  <span>Email</span>
                  <span aria-hidden="true" className="text-xs text-ink-faint">
                    ▸
                  </span>
                </M.SubTrigger>
                <M.Portal>
                  <M.SubContent sideOffset={roomBesideTheMenu ? 0 : -SUBMENU_WIDTH_PX} style={{ width: SUBMENU_WIDTH_PX }} className={mailboxMenuClass}>
                    {/* Write… before Reply…, as the choices are on the form; each asks which mailbox where there are several. */}
                    {[
                      ...(writeEntry ? [{ key: 'write', entry: writeEntry, choose: writeNewWith }] : []),
                      ...(emailEntry ? [{ key: 'email', entry: emailEntry, choose: emailWith }] : []),
                    ].map(({ key, entry, choose }) =>
                      entry.mailboxes.length === 1 ? (
                        <M.Item key={key} className={menuItemClass} onSelect={() => choose(entry.mailboxes[0]!)}>
                          {entry.label}
                        </M.Item>
                      ) : (
                        <M.Sub key={key}>
                          <M.SubTrigger className={subTriggerClass}>
                            <span>{entry.label}</span>
                            <span aria-hidden="true" className="text-xs text-ink-faint">
                              ▸
                            </span>
                          </M.SubTrigger>
                          <M.Portal>
                            <M.SubContent sideOffset={roomBesideTheMenu ? 0 : -320} className={mailboxMenuClass}>
                              <div className={fromHeadingClass}>From</div>
                              {entry.mailboxes.map((mailbox) => (
                                <M.Item key={mailbox.sourceAccountId} className={menuItemClass} onSelect={() => choose(mailbox)}>
                                  <MailboxChoice mailbox={mailbox} names={sourceNames} />
                                </M.Item>
                              ))}
                            </M.SubContent>
                          </M.Portal>
                        </M.Sub>
                      ),
                    )}
                    {canFollowAnEmail && (
                      <M.Item className={menuItemClass} onSelect={askToFollow}>
                        {FOLLOW_AN_EMAIL}
                      </M.Item>
                    )}
                    {canStopFollowing && (
                      <M.Item className={menuItemClass} onSelect={stopFollowing}>
                        Stop following
                      </M.Item>
                    )}
                  </M.SubContent>
                </M.Portal>
              </M.Sub>,
            ]
          : []),
        <M.Sub key="status">
          <M.SubTrigger className={subTriggerClass}>
            <span>Status</span>{' '}
            <span className="text-xs text-ink-faint">
              {statusName}
              <span aria-hidden="true"> ▸</span>
            </span>
          </M.SubTrigger>
          <M.Portal>
            {/* On a phone the menu fills the width, leaving no room beside it for
                the four states: they are laid over its right-hand end instead,
                a submenu's own width back from the edge. */}
            <M.SubContent
              sideOffset={roomBesideTheMenu ? 0 : -SUBMENU_WIDTH_PX}
              style={{ width: SUBMENU_WIDTH_PX }}
              className="z-floating max-h-[60vh] overflow-y-auto rounded-md border border-shade/10 bg-surface p-1 shadow-lg"
            >
              {statusEntries(M, keyed)}
              {/* The wait for a reply, asked for or asked again, then Stop waiting: below the statuses it is no status of (issue 1953). */}
              <M.Separator className="my-1 h-px bg-shade/10" />
              <M.Item key="wait" className={menuItemClass} onSelect={askToWait}>
                {waiting ? 'Wait again…' : 'Wait for reply…'}
              </M.Item>
              {waiting && (
                <M.Item key="stop-waiting" className={menuItemClass} onSelect={stopWaiting}>
                  Stop waiting
                </M.Item>
              )}
            </M.SubContent>
          </M.Portal>
        </M.Sub>,
        // Colour ▸, after Status: the eight swatches, then None ("Item colour", issue 2152).
        <M.Sub key="colour">
          <M.SubTrigger className={subTriggerClass}>
            <span>Colour</span>{' '}
            <span className="flex items-center gap-1 text-xs text-ink-faint">
              {item.colour ? (
                <>
                  <ColourDot colour={item.colour} />
                  {/* The dot is a picture: its name is said to a screen reader, as None is. */}
                  <span className="sr-only">{swatchLabel(item.colour)}</span>
                </>
              ) : (
                'None'
              )}
              <span aria-hidden="true"> ▸</span>
            </span>
          </M.SubTrigger>
          <M.Portal>
            <M.SubContent
              sideOffset={roomBesideTheMenu ? 0 : -SUBMENU_WIDTH_PX}
              style={{ width: SUBMENU_WIDTH_PX }}
              className="z-floating rounded-md border border-shade/10 bg-surface p-1 shadow-lg"
            >
              <ColourSwatches M={M} current={item.colour} onPick={setColour} />
            </M.SubContent>
          </M.Portal>
        </M.Sub>,
      ],
      // Suggestions - what Cockpit changed is on the item's own form, not here.
      [
        mayBeADuplicate && onSettleNotADuplicate && (
          <M.Item key="not-a-duplicate" className={menuItemClass} onSelect={onSettleNotADuplicate}>
            Not a duplicate
          </M.Item>
        ),
        mayBeADuplicate && onSettleNotADuplicate && (
          <M.Item key="dismiss-as-duplicate" className={menuItemClass} onSelect={dismiss}>
            Dismiss as duplicate
          </M.Item>
        ),
      ],
      // Dismiss.
      [
        <M.Item
          key="dismiss"
          {...keyed('X')}
          className={destructiveItemClass}
          onSelect={dismiss}
        >
          Dismiss
        </M.Item>,
      ],
    ];
    return (
      <>
        {groups
          .map((group) => group.filter(Boolean))
          .filter((group) => group.length > 0)
          .map((group, at) => (
            <Fragment key={at}>
              {at > 0 && <M.Separator className="my-1 h-px bg-shade/10" />}
              {group}
            </Fragment>
          ))}
      </>
    );
  };

  return (
    // `gap-1.5` rather than `gap-2`: the row gained a mark at its head and an
    // age at its tail, and the Inbox column is a fifth of the screen, so the
    // space between them is space the title does not get.
    // A right-click anywhere on the row opens the same menu the three dots do,
    // where the pointer is - the way a tab's and a Panel's header's does
    // ("Change a workspace or a dashboard on the tab it is", issue 267). Not on
    // touch, which has the three dots and spends a long press on picking the
    // row out (refused where it opens, `onOpenChange`, since Radix starts its own
    // long press on any touch - a pen's is let through, having no hold of the
    // row's own to open over); and not while a selection is held, which
    // suspends every row's own menu, so the browser's is left alone then.
    <ContextMenu.Root
      open={contextOpen}
      onOpenChange={(next) => {
        if (next && lastPointerType.current === 'touch') return;
        setContextOpen(next);
      }}
    >
      <ContextMenu.Trigger asChild disabled={selecting?.revealed === true}>
    <li
      ref={rowElement}
      // What a list measures when it works out where a dragged row would land,
      // so the line drawn between rows is not counted as one of them.
      data-item-row=""
      // Focusable by a click or a program, never by Tab: the row the keyboard is
      // on is what J and K move from (`InboxPanel`).
      tabIndex={-1}
      // Which Item this is, for Show on the undo bar to find the row it
      // highlights (`PanelBoard`).
      data-item-id={item.id}
      // Outlined and tinted while a drop would put a dragged row inside this one (issue 1857).
      data-receiving={receiving ? '' : undefined}
      {...swipe}
      // The click after a swipe that started on the chip or the link: refused before either hears it, and the link's
      // own navigation with it. A tap, which moves no further than the slop, never sets the flag.
      onClickCapture={(event) => {
        if (!swiped.current || !(event.target as Element).closest('a, button')) return;
        swiped.current = false;
        event.stopPropagation();
        event.preventDefault();
      }}
      // The whole row, rather than a grip on it: a row is a card, and what a
      // person aims at when moving one is the card. It is what makes a mouse
      // drag across the text a move rather than a selection, which is the trade
      // this gesture is - and the reason there is no drag on touch at all,
      // where the same movement is a swipe.
      draggable
      // Picks the row out, from anywhere on it: a plain click picks it alone,
      // replacing any selection, and ctrl/cmd or shift add to one ("Pick a row
      // with a plain click, and keep a single pick's own actions", issue 1236,
      // reversing issue 456's "a plain click opens nothing"). A double-click, or
      // the menu's own **Open**, is what opens a row.
      //
      // *A plain tap on touch* extends a selection already held instead, and
      // picks nothing from none, since touch has no ctrl key of its own to pick
      // with and spends a long press on starting one - unchanged from issue 438.
      // Below `ROOM_FOR_THE_INBOX` (a phone) it opens the Item when nothing is held.
      //
      // *Guarded exactly as the double-click below is*: a portal-rendered menu
      // entry reaches this through the React tree rather than the DOM one, and
      // the menu's own trigger and the routing chip are controls of the row's
      // own rather than the row itself.
      //
      // *Held, not merely clicked*: the finger that just picked this row out
      // with a long press is still the one the browser turns into this click,
      // and `held` is what tells that click apart from a fresh one - without
      // it, the row it had just picked out was toggled straight back off.
      //
      // **While a form is docked open, a plain click also shows that row in it**
      // ("Let the item's form dock to the side of the screen instead of opening
      // as a dialog", issue 481): the dock is there to be read alongside the
      // lists, and a click is how a row is asked for. A modifier only picks.
      onClick={(event) => {
        const hit = event.target as Node;
        if (!event.currentTarget.contains(hit)) return;
        if ((hit as Element).closest?.('a, button')) return;
        if (held.current) return;
        // Alt too: it is this row's own modifier for filing to a proposed panel
        // on a double-click, whose first click must not replace the open form.
        const plain = !event.shiftKey && !event.ctrlKey && !event.metaKey && !event.altKey;
        const touch = lastPointerType.current === 'touch';
        // A tap that extends a selection is a pick, not a request for the form.
        if (plain && dock.openId !== null && dock.openId !== item.id && !(touch && selecting?.held)) {
          dock.show(item.id);
        }
        // A plain tap on a phone opens the Item, as in every phone app; a long press picks it, and a tap while a
        // selection is held extends that selection ("Phone shell: tap opens an Item, long press picks it", issue 2330).
        if (touch && plain && !roomBesideTheMenu && !selecting?.held) {
          onOpen?.();
          return;
        }
        if (!selecting) return;
        if (event.shiftKey || event.ctrlKey || event.metaKey) {
          selecting.onPick(event.shiftKey);
          return;
        }
        if (touch) {
          if (selecting.held) selecting.onPick(false);
          return;
        }
        if (plain) selecting.onPickAlone();
      }}
      // A double-click also opens the form, alongside the menu's own Open,
      // since a plain click only picks (issue 456); a phone's tap opens it too.
      //
      // **Only when the row itself was double-clicked**, which is two different
      // questions because a React event bubbles through the component tree
      // rather than the DOM one.
      //
      // *Inside this row at all*: the menu's entries are drawn in a portal on
      // the body, so a double press on one reaches this handler while sitting
      // nowhere near the `li` in the DOM. `contains` is what tells them apart.
      //
      // *And not on a control of the row's own*: the menu's three dots is a
      // button inside the `li`, so containment alone would let a double press
      // on it open the form as well as the menu.
      onDoubleClick={(event) => {
        const hit = event.target as Node;
        if (!event.currentTarget.contains(hit)) return;
        if ((hit as Element).closest?.('a, button')) return;
        // Alt held, where Cockpit has proposed a Panel: take the proposal - the
        // chip's own filing, without opening the form first. A plain
        // double-click still opens. Alt rather than ctrl/cmd or shift, which
        // already pick the row out (issue 438): a ctrl-double-click would pick
        // and un-pick it on the way to filing it.
        // Not while a selection is held, which suspends every single-row
        // action but the chip itself (issue 438).
        if (event.altKey && !selecting?.revealed && routingProposal && onAcceptRouting) {
          onAcceptRouting();
          return;
        }
        onOpen?.();
      }}
      // A focused row (Find lands on one, issue 828) opens with Enter and offers
      // its menu with the menu key or Shift+F10, as a double-click and a
      // right-click do (issue 830). Only for the row itself: a button inside it
      // keeps its own Enter, and the menu's entries reach here from a portal.
      onKeyDown={(event) => {
        if (event.target !== event.currentTarget) return;
        setRowNotice(null);
        // At a desk, an Inbox row takes a key for each thing triage does, and
        // Enter files in place of opening ("Act on the focused Inbox row with
        // one key, and move on", issue 1111). Not while a selection is held,
        // which suspends every single-row action (issue 438).
        // A chord is not a triage key: Ctrl+Enter still opens, as it did.
        const chord = event.ctrlKey || event.altKey || event.metaKey || event.shiftKey;
        // A Shift+J / K still fetching the code that extends the selection has
        // not made one yet: the key waits for it and is pressed again, so it
        // acts on the selection and not on this row alone.
        const extending = selectionBeingExtended();
        // Shift+Enter, alone: this row's whole proposal group, or this row
        // outside one. Not while a selection is held, which suspends the row's
        // own actions (issue 438), and then it opens as it did.
        if (
          inInbox && roomBesideTheMenu && !selecting?.revealed && event.key === 'Enter' && event.shiftKey &&
          !event.ctrlKey && !event.altKey && !event.metaKey
        ) {
          // Not prevented: the press is read again once the code has loaded,
          // and a prevented one reads as claimed by somebody else.
          if (extending) return;
          const row = event.currentTarget;
          const press = event.nativeEvent;
          const show = dock.show;
          import('../inboxTriage').then(
            (follow) =>
              follow.triageGroup(press, row, onFileGroup ?? onAcceptRouting, show, () =>
                setRowNotice('Nothing was suggested. M files it.'),
              ),
            () => undefined,
          );
          return;
        }
        if (extending && inInbox && roomBesideTheMenu && !chord && /^(Enter|[dmox])$/i.test(event.key)) {
          event.preventDefault();
          const row = event.currentTarget;
          const key = event.key;
          void extending.then(() =>
            setTimeout(() => {
              if (row.isConnected) row.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
            }, 0),
          );
          return;
        }
        if (inInbox && roomBesideTheMenu && !chord && !selecting?.revealed && /^(Enter|[dmox])$/i.test(event.key)) {
          // Fetched on the first such key: which of them it is, what each does,
          // and where the focus goes once the row has left the list.
          const row = event.currentTarget;
          const press = event.nativeEvent;
          const show = dock.show;
          import('../inboxTriage').then(
            (follow) =>
              follow.triage(
                press,
                row,
                { accept: onAcceptRouting, move: onMoveTo, done: closeIt, dismiss, open: onOpen },
                show,
                () => setRowNotice('Nothing was suggested. M files it.'),
              ),
            () => undefined,
          );
          return;
        }
        if (inInbox && roomBesideTheMenu && !chord && selecting?.revealed && event.key === 'Enter' && onAcceptSelection) {
          event.preventDefault();
          onAcceptSelection();
          return;
        }
        if (event.key === 'Enter') {
          event.preventDefault();
          // A double-click's first click picks the row; Enter has no click, so it ends several.
          if (selecting?.revealed) selecting.onEndSelection();
          onOpen?.();
        } else if (event.key === 'ContextMenu' || (event.key === 'F10' && event.shiftKey)) {
          event.preventDefault();
          lastPointerType.current = 'mouse';
          const box = event.currentTarget.getBoundingClientRect();
          event.currentTarget.dispatchEvent(
            new MouseEvent('contextmenu', {
              bubbles: true,
              cancelable: true,
              clientX: box.left + 16,
              clientY: box.top + box.height / 2,
            }),
          );
        }
      }}
      // Nothing drawn in a portal from this row opens the row's menu: its own
      // dropdown's entries reach here through the React tree, and a menu opening
      // over a menu is not what a right-click on an entry means.
      onContextMenu={(event) => {
        if (!event.currentTarget.contains(event.target as Node)) {
          event.preventDefault();
          return;
        }
        // With one row picked, a right-click on another moves the pick to it, so
        // the highlighted row is the one whose menu opens (a file manager's
        // way). Several leave the menu suspended.
        if (selecting?.held && !selecting.revealed && !selecting.picked) selecting.onPickAlone();
      }}
      onDragStart={(event) => {
        event.dataTransfer.setData(ITEM_BEING_DRAGGED, item.id);
        // Its own type *and* text, because Firefox starts no drag at all
        // without something it recognises on the transfer.
        event.dataTransfer.setData('text/plain', itemLabel(item));
        event.dataTransfer.effectAllowed = 'move';
        // **A picked row carries every picked row, and an unpicked one is picked
        // alone, letting the others go, and goes alone** ("Drag a selection, and
        // drop it on the Dashboard it was picked on", issue 1217; "Pick the row you
        // drag", issue 2030). One picked row is not a selection to carry: it goes
        // as a row always has.
        const carrying =
          selecting?.picked && selecting.scope && pickedNow(selecting.scope).size > 1
            ? { ids: inTheOrderDrawn(pickedNow(selecting.scope)), scope: selecting.scope }
            : null;
        liftItem(item.id, liftedFrom ?? null, carrying, liftedFromParent ?? null);
        // After the event returns, for the reason `itemInTheAir` tells the rows
        // a tick late: the picture the browser draws is taken when it does.
        if (selecting && !selecting.picked) setTimeout(selecting.onPickAlone, 0);
        if (carrying) underThePointer(event.dataTransfer, carrying.ids.length);
      }}
      onDragEnd={dragEnded}
      // `touch-action: pan-y` leaves vertical scrolling to the browser and
      // gives this the horizontal component. `select-none` stops a long press
      // turning the row into selected text mid-swipe, and is
      // `pointer-coarse:` rather than plain: a mouse never swipes, and taking
      // selection off a row for everyone would mean a title that cannot be
      // copied to pay for a gesture only a finger makes.
      //
      // **The row's own colour, and nothing about the swipe.** It used to tint
      // itself past the threshold, in the same fill a picked row wears - so a
      // row swiped far enough to file looked exactly like a row somebody had
      // ticked. What the swipe would do is the band below instead,
      // which can say it in words.
      //
      // **The row's own colour says only whether it is picked.** How near its
      // deadline is belongs to the pill, which is why an
      // overdue row is no longer filled red. The row being shown in a docked
      // form is ringed instead, and named to assistive tech.
      aria-current={dock.openId === item.id ? 'true' : undefined}
      className={`group relative touch-pan-y outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent ${card ? '' : 'border-b border-shade/12 last:border-b-0'} pointer-coarse:select-none ${
        selecting?.picked ? 'row-picked hover:row-picked-hover' : 'hover:bg-row-hover'
      } ${
        dock.openId === item.id || receiving ? 'ring-2 ring-inset ring-accent ' : ''
      }${receiving ? 'bg-accent/10 ' : ''}${carriedInTheAir?.has(item.id) ? 'opacity-40 ' : ''}${
        landing === 'before'
          ? 'shadow-landing-before '
          : landing === 'after'
            ? 'shadow-landing-after '
            : ''
      }`}
    >
      {/* Says what letting go on this row does, once the pointer has rested on it (issue 1982). */}
      {receiving && (
        <span className="pointer-events-none absolute right-2 top-0.5 z-10 rounded bg-accent px-1.5 py-0.5 text-[11px] font-medium text-white shadow">
          Child or merge
        </span>
      )}
      {/* The Item's colour, a stripe down the row's left edge and nothing else: the row is never tinted ("Item colour", issue 2152). */}
      {item.colour && (
        <span aria-hidden="true" data-item-colour={item.colour} className="pointer-events-none absolute inset-y-1 left-0.5 w-[3px] rounded-full" style={{ background: swatchInk(item.colour) }} />
      )}
      <WhatLettingGoWouldDo across={gone} fileWord={asksToFile} />
      {/* The row itself, which is what moves: the band above has to stay where
          the finger uncovered it, so the transform cannot be on the `li` any
          more. Everything the row is made of - its padding, its spacing - came
          down here with it, and the `li` keeps what belongs to its place in the
          list. */}
      <div
        className={`flex items-center gap-1.5 py-2 ${card ? 'pl-2.5 pr-1' : 'pl-4 pr-2'}`}
        style={gone === 0 ? undefined : { transform: `translateX(${gone}px)` }}
      >
        {/* The priority flag, the row's one leading mark: a small flag in the
            level's colour, drawn only where a level is set. The slot stays
            either way, so every title starts in the same place. */}
        {priorityMark ? (
          <svg
            viewBox="0 0 14 14"
            className={`mt-[3px] size-3.5 shrink-0 self-start ${priorityMark.className}`}
            aria-label={priorityMark.label}
            role="img"
          >
            <title>{priorityMark.label}</title>
            <path d="M3 13V1.5M3 2h8l-2 3 2 3H3" fill="currentColor" stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round" />
          </svg>
        ) : (
          <span aria-hidden="true" className="w-3.5 shrink-0" />
        )}
        <span className="min-w-0 flex-1">
          <span className="flex min-w-0 items-center gap-1 text-sm">
            {/* A native `title`, as the two marks further along this row
                already use, spelling out the same label the row draws rather
                than the Item's stored title - so the hover cannot say something
                different from the text it is explaining. */}
            {/* An Item holding Items folds and unfolds them under its row,
                and does nothing else: no open, no pick ("Brainstorming: an
                Item can't hold other Items", issue 1825). */}
            {holds && (
              // Fetched with the child rows it unfolds (`HeldRows`), holding its place meanwhile.
              <Suspense fallback={<span className="w-3 shrink-0" />}>
                <Unfolder itemId={item.id} label={label} />
              </Suspense>
            )}
            {/* On a board card `min-w-12` keeps the title on the row whatever the column: the pill beside it gives way first (`shrink-[99]`), then the title is cut short with an ellipsis, never to nothing ("Guest demo: a board card can show no title, and a whiteboard's still picture draws no links", issue 1970). */}
            <span
              className={card ? 'min-w-12 truncate' : 'truncate'}
              onPointerEnter={(event) =>
                setLabelCutOff(
                  isCutOff(event.currentTarget.scrollWidth, event.currentTarget.clientWidth),
                )
              }
              onPointerLeave={() => setLabelCutOff(false)}
              title={labelCutOff ? label : undefined}
            >
              {label}
            </span>
            {holds && <span className="shrink-0 text-xs text-ink-faint">· {doneOfHeld(item)}</span>}
            {/* That this Item repeats, its hover saying how often. */}
            <RecurringMark rule={recurring} />
            {/* That this note reads more than one way, and nothing about which
                - the readings themselves wait until the form is opened on
                purpose ("Offer the other readings when a captured note says
                two things", issue 297). `itemHasOpenReadings` is what pairs
                this with `textsSettledAt`: once you have taken the texts
                over there is nothing left for an alternate reading to be an
                alternative to, so the mark stops rather than pointing at a
                choice already made. */}
            {itemHasOpenReadings(item) && (
              <span
                className="shrink-0 text-ink-faint"
                title="Reads more than one way"
                aria-label="Reads more than one way"
                role="img"
              >
                ⁇
              </span>
            )}
            {/* That this note may be saying what another one already said, and
                nothing about which - the other note waits until the form is
                opened, for the reason the readings mark above does: a row is a
                row, and what it might be repeating is a link rather than a
                word. */}
            {mayBeADuplicate && (
              <span
                className="shrink-0 rounded-full bg-accent-tint px-1.5 text-xs text-accent-deep"
                title={duplicateOf ? `May repeat ${duplicateOf}` : 'Possible duplicate'}
              >
                Duplicate?
              </span>
            )}
          </span>
          {/* The Next action, on a line of its own between the title and the
              source line - on a phone too, where the pills and the source
              follow it. A row without one has no line at all. */}
          {nextAction && (
            <span
              className="block truncate text-[13px] leading-[18px] text-ink"
              onPointerEnter={(event) =>
                setNextCutOff(isCutOff(event.currentTarget.scrollWidth, event.currentTarget.clientWidth))
              }
              onPointerLeave={() => setNextCutOff(false)}
              title={nextCutOff ? `Next: ${nextAction}` : undefined}
            >
              <span className="font-semibold text-accent-deep">Next:</span> {nextAction}
            </span>
          )}
          {/* Where it came from, on one line under the title. Its own element,
              so it is a thing on the row rather than part of a sentence. */}
          {/* Wraps where the status, the chip and the wait leave the
              source no room, rather than squeezing it to nothing: a waiting Item
              keeps its In progress mark beside its wait (issue 1893). */}
          <span className="flex min-w-0 flex-wrap gap-x-1 text-xs text-ink-faint">
            {/* Its category, a small label of the Item's own wherever it is drawn ("Item categories: an Item can't be
                given a category", issue 1997). Square-cornered, so it does not read as one of the status pills. */}
            {item.category && !underCategoryHeading && !story && (
              <span className="max-w-40 shrink-0 truncate rounded-sm border border-accent/40 px-1 text-accent-deep" title={`Category: ${item.category}`}>
                {item.category}
              </span>
            )}
            {/* The one thing worth saying about status on a row that already
                leaves Done off it - a row wears no mark at all for To do, its
                own long-standing default ("Mark an item In progress, and see
                since when", issue 568). */}
            {/* In progress, a row names the stage the Item is at (*Interview*, issue 1895), else plain *In progress*; a card on any board leaves both out (issue 2167). */}
            {status === 'in_progress' && !card && (
              <StatusPill text={stages.named && item.stageId ? stages.named : 'In progress'} />
            )}
            {/* How a closed Item ended and the day: *Rejected · 21 Nov* (issue 1956). A closed Item names no stage. */}
            {finished && item.endingId && endings.named && item.completedAt && (
              <StatusPill
                text={
                  card && underEndingHeading
                    ? momentDayMonthLabel(item.completedAt, new Date())
                    : closedPillText({
                        ending: endings.named,
                        day: momentDayMonthLabel(item.completedAt, new Date()),
                      })
                }
              />
            )}
            {/* The run on this Item, and the Agent that started it where one
                did ("Drop an agent on an item to start a Claude Code session
                on it", issue 571) - a link to the session where there is one,
                a control of the row's own that its handlers step aside for, as
                the source link below is. */}
            {chip &&
              (chip.href && tapOpens ? (
                /* Where a tap opens the Item the chip is its text only; the session opens from the menu (issue 2469). */
                <span
                  title={chip.hint ?? undefined}
                  className={`max-w-full truncate rounded-full px-1.5 ${
                    chip.waiting ? 'bg-due-soft text-due-ink' : 'bg-accent-tint text-accent-deep'
                  }`}
                >
                  {chip.agent ? `${chip.agent} · ` : ''}{chip.text.replace(/ ↗$/, '')}
                </span>
              ) : chip.href ? (
                <a
                  href={chip.href}
                  target="_blank"
                  rel="noopener noreferrer"
                  onContextMenu={(event) => event.stopPropagation()}
                  title={chip.hint ?? undefined}
                  className={`max-w-full truncate rounded-full px-1.5 underline ${
                    chip.waiting ? 'bg-due-soft text-due-ink' : 'bg-accent-tint text-accent-deep'
                  }`}
                >
                  {chip.agent ? `${chip.agent} · ` : ''}{chip.text}
                </a>
              ) : chip.box ? (
                <NeedsYouChip
                  box={chip.box}
                  label={`${chip.agent ? `${chip.agent} · ` : ''}${chip.text}`}
                  className="max-w-full truncate rounded-full bg-due-soft px-1.5 text-due-ink"
                  onEnd={endRun}
                  onLoadFailure={() => setRowNotice('What Claude needs could not load. Reload Cockpit to try again.')}
                />
              ) : (
                <span
                  title={chip.hint ?? undefined}
                  className={`max-w-full truncate rounded-full px-1.5 ${
                    chip.trouble
                      ? 'bg-over/15 text-over-deep-ink'
                      : chip.waiting
                        ? 'bg-due-soft text-due-ink'
                        : 'bg-accent-tint text-accent-deep'
                  }`}
                >
                  {chip.agent ? `${chip.agent} · ` : ''}{chip.text}
                </span>
              ))}
            {story ? (
              /* A story's newsletters, then its category or the day it came in, in place of the source line (issue 2447). */
              <span className="truncate" data-story-line>
                {story.line}
              </span>
            ) : shownConversation ? (
              /* Who wrote last in the conversation this Item follows, in place
                 of the source and sender, its latest lines on hover ("A Gmail
                 starred conversation is one Item whose status follows who wrote
                 last", issue 1705) - or *Draft started* while a draft Email…
                 made is unsent (issue 1708). The line is the link to the
                 conversation where it can open. */
              conversationAt ? (
                <SourceLink
                  asText={tapOpens}
                  href={conversationAt}
                  title={`${openLabel(shownConversation, conversationSourceName(shownConversation, sourceNames))}
${latestText(shownConversation) ?? ''}`}
                >
                  {conversationLine(shownConversation, conversationSourceName(shownConversation, sourceNames), Date.now())}
                </SourceLink>
              ) : (
                <span className="truncate" title={latestText(shownConversation)}>
                  {conversationLine(shownConversation, conversationSourceName(shownConversation, sourceNames), Date.now())}
                </span>
              )
            ) : atSource ? (
              /* The way back to the original, where the source gave one ("Open an Item at its source", issue 487): the
                 source line itself, a real link in a new tab. It is one of the controls the row's own click handlers step aside
                 for (`closest('a, …')` above), so following it neither picks the row nor opens its form; a swipe may start on
                 it (issue 2468). Where a tap opens the Item it is plain text instead (issue 2469). */
              <SourceLink asText={tapOpens} href={atSource.link} title={`Open in ${atSource.name}`}>
                {sourceLine}
              </SourceLink>
            ) : item.source === 'internal' && !capturingApp(item) ? null : (
              <span className="truncate">{sourceLine}</span>
            )}
            {/* Since when it has waited for a reply, as text that opens *Wait again…*. */}
            {waitingPill}
            {/* Cockpit's own proposal, not yet taken - a click is the whole of
                accepting it, and `title` is where "in your own terms rather
                than the model's" lives, the reason written for this hover and
                nothing else. `stopPropagation` here is belt-and-suspenders:
                the row's own `closest('button')` guard already refuses any
                click landing inside a button, chip included; a swipe may start on it, and `onClickCapture` refuses the click after one. */}
            {routingProposal && onAcceptRouting && (
              <button
                type="button"
                // Coloured by how sure Claude is; the fill gives way to the accent on hover, as every chip's does.
                className={`flex min-w-0 max-w-full items-baseline overflow-hidden rounded-full px-1.5 hover:bg-accent hover:text-on-accent ${SURE_PILL[routingProposal.sureness]}`}
                title={
                  inInbox && roomBesideTheMenu
                    ? `${routingLabel}\nEnter files it here${inProposalGroup ? '\nShift+Enter files the group' : ''}`
                    : routingLabel
                }
                aria-label={routingLabel}
                onClick={(event) => {
                  event.stopPropagation();
                  // On an Inbox row the chip opens *File…*; the keys still file at once.
                  if (asksToFile && onMoveTo) onMoveTo(event.currentTarget);
                  else onAcceptRouting();
                }}
              >
                {inProposalGroup ? (
                  <span className="shrink-0">File</span>
                ) : (
                  <>
                    {/* The kind's words stay whole; it is the Item's or Panel's name that is cut. */}
                    <span className="shrink-0">{VERB[routingProposal.kind]}&nbsp;</span>
                    <span className="truncate">{routingProposal.chipTarget ?? routingProposal.target}</span>
                  </>
                )}
              </button>
            )}
          </span>
          {/* What a key pressed on this row could not do - kept to this row,
              and gone with the next key. */}
          {rowNotice && (
            <span role="alert" className="block text-xs text-over-ink">
              {rowNotice}
            </span>
          )}
        </span>

        {story && (
          <Suspense fallback={<span className="h-7 w-16 shrink-0" />}>
            <StoryButtons workspaceId={workspaceId} item={item} story={story.story} openRunId={run?.id} disabled={selecting?.revealed} />
          </Suspense>
        )}

        {/* When it is due, as one coloured word: red once passed, amber within a week, plain beyond it. The date itself is the hover. */}
        {dueWord && (
          <span
            data-due
            className={`shrink-0 self-center whitespace-nowrap text-xs font-medium ${DUE_WORD_INKS[dueWord.tone]}`}
            title={dueDateText ? `Due ${dueDateText}` : undefined}
          >
            {dueWord.text}
          </span>
        )}

        {/* Mark done in one click ("Mark an item done with a ✓ that appears on
            hover", issue 716): the menu's Status ▸ Done, sent the same way, so
            the Undo bar offers it back identically. A right-click on it opens
            the Status submenu's own entries alone ("Item
            rows: setting a status other than Done takes two steps through the
            row menu: right-click the hover ✓ to pick any status", issue 1772),
            not the row's full menu. Shown only under a fine pointer hovering
            the row, so never on touch, which keeps the menu and
            the long press, and never while a selection is held, like every other
            single-row action. Invisible rather than absent at rest, so the row
            keeps its width and its title does not re-truncate under the pointer.
            While a selection is held it is a blank spot of the same width, not
            the button: dropping it would widen the title and slide the age
            sideways under the person choosing between rows, and the hover rule
            that shows the button must not reach it.
            Drawn 24px wide, not the menu's 36px, to give the title the room;
            that still meets the 24px minimum target size.

            Not drawn on an Inbox row: the Inbox is for deciding where an Item
            belongs, and a ✓ under the pointer made finishing it the easiest
            thing to do there (issue 880). Its menu keeps Status ▸ Done. Nor on a
            story's row, whose own ✓ is always shown (issue 2501). */}
        {!story && !inInbox && !finished && selecting?.revealed && (
          <span aria-hidden="true" className="size-9 w-6! shrink-0 pointer-coarse:hidden" />
        )}
        {!story && !inInbox && !selecting?.revealed && !finished && (
          // The right-click still reaches the row, which moves a single pick
          // here as it does for a right-click anywhere on the row, but the row's
          // full menu stays shut: Radix opens no menu for a right-click whose
          // default this one's trigger has already taken.
          <ContextMenu.Root>
            <ContextMenu.Trigger asChild>
              <button
                type="button"
                aria-label="Mark done"
                title="Mark done · right-click for other statuses"
                onClick={(event) => {
                  event.stopPropagation();
                  closeIt();
                }}
                className={menuButtonClassName('w-6! invisible pointer-coarse:hidden pointer-fine:group-hover:visible')}
              >
                <svg viewBox="0 0 16 16" className="size-4" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d="M3 8.5l3.2 3.2L13 4.8" />
                </svg>
              </button>
            </ContextMenu.Trigger>
            <ContextMenu.Portal>
              <ContextMenu.Content
                aria-label="Status"
                onCloseAutoFocus={keepFocusIfSomethingOpened}
                style={{ width: SUBMENU_WIDTH_PX }}
                className="z-floating max-h-[60vh] overflow-y-auto rounded-md border border-shade/10 bg-surface p-1 shadow-lg"
              >
                {statusEntries(ContextMenu)}
              </ContextMenu.Content>
            </ContextMenu.Portal>
          </ContextMenu.Root>
        )}

        <DropdownMenu.Root
          // Closed outright while a selection is held, whether or not it was
          // already open - the trigger's own `disabled` only refuses a new
          // open, and a menu already open when a selection starts elsewhere
          // would otherwise stay fully actionable (found in review).
          open={selecting?.revealed ? false : menuOpen}
          onOpenChange={(next) => {
            if (selecting?.revealed) return;
            setMenuOpen(next);
          }}
        >
          {/* 24px wide like the ✓ beside it, and pulled 4px towards it, so the
              ✓ and ⋯ sit about 10px apart, icon to icon; still 36px tall. Shown
              under a pointer resting on the row or while its menu is open, and
              faintly on every row of a touch screen, which has no pointer to rest. */}
          <MenuTrigger label="Item actions" ref={trigger} disabled={selecting?.revealed} className="w-6! -ml-1 pointer-fine:opacity-0 pointer-fine:group-hover:opacity-100 pointer-fine:group-focus-within:opacity-100 data-[state=open]:opacity-100! pointer-coarse:opacity-40" />
          <MenuContent
            onCloseAutoFocus={keepFocusIfSomethingOpened}
          >
            {menuEntries(DropdownMenu)}
          </MenuContent>
        </DropdownMenu.Root>
        {endingAsked && (
          // A chunk that never arrives closes the question and leaves it open, as Escape does.
          <WhateverTheQuestionDoes onFailure={() => setEndingAsked(false)}>
            <Suspense fallback={null}>
              <EndingQuestion
                anchor={rowElement}
                workspaceId={workspaceId}
                subtitle={stages.named && item.startedAt ? `${label} · from ${stages.named}` : label}
                groups={endings.choices}
                onCancel={() => setEndingAsked(false)}
                onChoose={(endingId) => {
                  setEndingAsked(false);
                  markDone(endingId);
                }}
              />
            </Suspense>
          </WhateverTheQuestionDoes>
        )}
        {waitAsked && (
          // A chunk that never arrives closes the question and says so on the row, rather than taking the board down.
          <WhateverTheQuestionDoes
            onFailure={() => {
              setWaitAsked(false);
              setRowNotice('Wait for reply could not load. Reload Cockpit to try again.');
              (waitFromPill ? pill : trigger).current?.focus();
              setWaitFromPill(false);
            }}
          >
            <Suspense fallback={null}>
              <WaitPopover
                anchor={waitFromPill ? pill : trigger}
                workspaceId={workspaceId}
                waitingSince={waiting ? item.waitingSince : null}
                onClose={() => {
                  setWaitAsked(false);
                  setWaitFromPill(false);
                }}
                onWait={waitForReply}
              />
            </Suspense>
          </WhateverTheQuestionDoes>
        )}
      </div>
    </li>
      </ContextMenu.Trigger>
      <ContextMenuContent label="Item menu" onCloseAutoFocus={keepFocusIfSomethingOpened}>
        {menuEntries(ContextMenu)}
      </ContextMenuContent>
    </ContextMenu.Root>
  );
}

/**
 * The band a swipe uncovers, naming what letting go would do ("Show what a
 * swipe will do before the finger lifts").
 *
 * **Exactly as wide as the row has moved**, pinned to the edge it moved away
 * from, so it is the strip of floor the row has left bare rather than a layer
 * the row is drawn on top of. That is what lets the row go on being transparent
 * over the well it sits in: an opaque row would be a fourth surface colour to
 * keep in step with the Inbox's well, the panels' well and the sheet.
 *
 * **The word sits against the outer edge and stays there**, clipped by the band
 * rather than centred in it, so it slides into view as the gap widens instead
 * of drifting across the screen under the thumb.
 *
 * Nothing here is announced: a screen reader reaches these two actions by their
 * names in the row's own menu, and a band that appears and vanishes under a
 * finger has nothing to tell it.
 */
function WhatLettingGoWouldDo({ across, fileWord = false }: { across: number; fileWord?: boolean }) {
  // Asked with no vertical component because `across` has already had that rule
  // applied to it - a thumb scrolling the list has left it at zero, and zero is
  // what promises nothing. Derived here rather than handed in beside the
  // distance, so a band's colour cannot be answering one gesture and its width
  // another.
  const promise = whatTheSwipeIsPromising(across, 0);
  if (!promise) return null;
  const filing = promise.action === 'file';
  return (
    <span
      aria-hidden="true"
      className={`absolute inset-y-0 flex items-center overflow-hidden whitespace-nowrap text-xs font-medium transition-colors ${
        filing ? 'left-0 justify-start pl-3' : 'right-0 justify-end pr-3'
      } ${
        promise.wouldAct
          ? filing
            ? 'bg-accent-deep text-white'
            : 'bg-over-deep text-white'
          : // Not the picked row's fill (`row-picked`): a row ticked and then
            // swiped uncovered a band exactly the shade of itself, so nothing
            // appeared until the threshold - the stretch of the gesture this
            // whole band exists to cover.
            filing
            ? 'bg-accent-soft/45 text-accent-deep'
            : 'bg-over/25 text-over-ink'
      }`}
      style={{ width: `${Math.abs(across)}px` }}
    >
      {/* Reversed on the dismissing side so the icon is the outermost thing
          either way: it sits against the screen edge the row is moving away
          from, which is where the band starts, so it is the first thing to
          come into view rather than the last. */}
      <span className={`flex shrink-0 items-center gap-1.5 ${filing ? '' : 'flex-row-reverse'}`}>
        {filing ? <IntoAPanel /> : <Gone />}
        {/* The menu's own words rather than new ones for the gesture, so the two
            ways to the same action are not two things to learn. Filing keeps its
            ellipsis because it opens the picker rather than making a move that
            has already been decided. */}
        {Math.abs(across) >= ROOM_FOR_THE_WORD && (filing ? (fileWord ? 'File…' : 'Move to…') : 'Dismiss')}
      </span>
    </span>
  );
}

/**
 * How wide the band has to be before the word goes in it, in CSS pixels.
 *
 * **A word half off the edge is worse than no word**, which is what a band
 * narrower than this one holds: the band clips whatever will not fit, and on
 * the dismissing side it clips the front of the word, so a barely-swiped row
 * read "s ✕". Below this the icon says which way the gesture is going on its
 * own, and it is the icon rather than the word because an icon has no wrong
 * half to show.
 *
 * Measured in the browser rather than reasoned about: the wider of the two
 * groups - the icon, the gap and "Move to…" - comes to 79px, and the band's
 * padding to 12, so 91 is what it takes and this is that with a little room.
 * A swipe that acts passes it long before the finger stops, since the row
 * keeps moving under a thumb that has decided.
 */
const ROOM_FOR_THE_WORD = 96;

/** An item dropping into one of the boxes on a dashboard. */
function IntoAPanel() {
  return (
    <svg viewBox="0 0 16 16" className="size-4 shrink-0" aria-hidden="true">
      <path
        d="M2.5 9.5v3a1 1 0 001 1h9a1 1 0 001-1v-3M8 2v7.5M5 6.5L8 9.5l3-3"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

/** An item being got rid of. */
function Gone() {
  return (
    <svg viewBox="0 0 16 16" className="size-4 shrink-0" aria-hidden="true">
      <path
        d="M4.5 4.5l7 7M11.5 4.5l-7 7"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
      />
    </svg>
  );
}

/**
 * What the pointer carries while a selection is in the air: a count, in place of
 * the row's own picture ("3 items"). Drawn off the screen for the one moment the
 * browser takes its picture, then taken away.
 */
function underThePointer(transfer: DataTransfer, count: number) {
  // A transfer with no picture to set - a test's, or an old browser's - has
  // nothing to say it with, and the rows fading say the rest.
  if (!transfer.setDragImage) return;
  const label = document.createElement('div');
  label.textContent = `${count} items`;
  label.className =
    'fixed -left-96 -top-96 rounded-md bg-accent px-3 py-1.5 text-sm font-medium text-on-accent';
  document.body.appendChild(label);
  transfer.setDragImage(label, 12, 12);
  setTimeout(() => label.remove(), 0);
}

/** Radix sets this on every control that opens a menu on pointerdown: the ⋮ and the waiting pill. */
const OPENS_A_MENU_WHEN_TOUCHED = '[aria-haspopup="menu"]';

/** How far a finger may drift and still have tapped. */
const TAP_SLOP_PX = 10;

/**
 * The source line as a link back to the original, in a new tab: quiet at rest,
 * accent and underlined with a ↗ under the pointer. A control of the row's own
 * that its click handlers step aside for, as the chip's link is; a swipe may
 * start on it (issue 2468). **`asText` where a tap
 * opens the Item**: plain text with no ↗, so the tap reaches the row ("Phone rows:
 * a tap on the source line or the Claude chip opens an external page instead of
 * the Item", issue 2469); the way out is *Open in …* in the menu.
 */
function SourceLink({
  href,
  title,
  asText,
  children,
}: {
  href: string;
  title: string;
  asText: boolean;
  children: React.ReactNode;
}) {
  if (asText) return <span className="truncate">{children}</span>;
  return (
    <a
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      onContextMenu={(event) => event.stopPropagation()}
      title={title}
      // The text is what gives way to the row's width, never the ↗, which is what says this is a link.
      className="flex min-w-0 gap-1 hover:text-accent-deep hover:underline"
    >
      <span className="truncate">{children}</span>
      <span aria-hidden="true" className="shrink-0 pointer-fine:invisible pointer-fine:group-hover:visible">
        ↗
      </span>
    </a>
  );
}

/**
 * A status pill of a row or card. With no room it is cut off with an ellipsis rather than run under the row's ⋮, and
 * hovering a cut-off one gives its full text, as the Next action line does (issue 2167).
 */
function StatusPill({ text }: { text: string }) {
  const [cutOff, setCutOff] = useState(false);
  return (
    <span
      data-status-pill
      className="max-w-full truncate font-medium text-accent-deep"
      onPointerEnter={(event) => setCutOff(isCutOff(event.currentTarget.scrollWidth, event.currentTarget.clientWidth))}
      onPointerLeave={() => setCutOff(false)}
      title={cutOff ? text : undefined}
    >
      {text}
    </span>
  );
}

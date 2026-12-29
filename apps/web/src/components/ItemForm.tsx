import {
  Suspense,
  lazy,
  useCallback,
  useEffect,
  useId,
  useContext,
  useLayoutEffect,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import * as DropdownMenu from '@radix-ui/react-dropdown-menu';
import { MenuContent, menuItemClass } from './Menu';
import { useParams } from '@tanstack/react-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  ACCOUNT_WIDE,
  DEFAULT_ITEM_FORM_PRESENTATION,
  NEXT_ACTION_LENGTH,
  TITLE_LENGTH,
  additionsOf,
  canBeThumbnail,
  dayOf,
  daysOnFrom,
  conversationOf,
  storyOf,
  endingChoicesOf,
  endingOfPick,
  itemHasOpenReadings,
  itemLabel,
  itemStatus,
  isStatus,
  pickOf,
  stageChoicesOf,
  statusLabel,
  uuidv7,
  type Attachment,
  type AttachmentContentType,
  type Item,
  type ItemFormPresentation,
  type Priority,
  type RepeatFrequency,
  type StatusPick,
  type StatusState,
  filingsThatFile,
} from '@cockpit/shared';
import type { Swatch } from '@cockpit/shared/board';
import { CommandRefused, attachmentUrl, uploadAttachment, uploadThumbnail } from '../api/client';
import { changes } from '../api/changes';
import { readAfterOwnChange } from '../api/snapshotReads';
import { refuseWhileOffline } from '../offline';
import { deviceTimeZone } from '../deviceTimeZone';
import { replyDaysHeld } from '../replyDays';
import { addedLabel, dateTimeLabel, momentDateLabel } from '../dateFormat';
import { newSectionPlace } from '../itemPanels';
import { useSendCommand, whyNotDone } from '../api/queries';
import { useWorkspaces } from '../api/useWorkspaces';
import { useSnapshotWithFinishedItems } from '../api/finishedItems';
import { useWorkspaceHolding } from '../api/useWorkspaceHolding';
import { checkAttachmentFiles, formatFileSize, takesFiles } from '../attachmentQueue';
import { ItemFormLine } from './ItemFormLine';
import { useItemPanels } from '../useItemPanels';
import { DescriptionBox } from './DescriptionBox';
import { DESCRIPTION_TEXT_CLASS } from '../description/textClass';
import { possibleDuplicatesOf } from '../duplicates';
import {
  FIELDS,
  FIELD_NAMES,
  asStored,
  fieldWrites,
  repeatWrite,
  type Draft,
  type Field,
  type Repeat,
  type RepeatWrite,
  type Wait,
  type WaitPutBack,
} from '../itemFieldCommands';
import {
  AssistantTakes,
  useDockedItem,
  useItemForm,
  useOpenItem,
  useQuietOpening,
  useReportDocked,
  useReportUnsaved,
  useSettleQuietOpening,
} from '../itemForm';
import { capturingApp, sourceNamed } from '../itemSource';
import { phoneLinksOnThisDevice } from '../phoneDevice';
import { StoryButtons } from './StoryButtons';
import { SourceLines } from './SourceLines';
import { itemLinks } from '../itemLinks';
import { isTypedInto } from '../inboxCollapsed';
import { useUndo } from '../undo';
import { putCardsBackAfter } from '../cardsPutBack';
import { copyItemLinkAndSay } from '../itemLink';
import { browserStore } from '../lastVisited';
import { rememberItemFormSize, rememberedItemFormSize, type Size } from '../itemFormSize';
import {
  clampItemFormDockedWidth,
  clampItemFormDockedWidthBesideChat,
  readItemFormDockedWidth,
  writeItemFormDockedWidth,
} from '../itemFormDockedWidth';
import { DASHBOARD_BESIDE_CHAT_PX } from '../assistant/open';
import { useScreenWidth } from '../panels/useScreenWidth';
import { ROOM_FOR_THE_INBOX_PX } from '../roomForTheInbox';
import { WhateverTheQuestionDoes } from './WhateverTheQuestionDoes';
import { DeleteQuestion } from './DeleteQuestion';
import { publishItemPage, type ItemPage } from '../phoneItemPage';
import { rewriteToShow } from '../cockpitChanges';
import { useCockpitChanges } from '../useCockpitChanges';
import { useRewriting } from './useRewriting';

/** The tab's list and its before-and-after, loaded the first time the tab is opened; only the note's check is in the form's own code (issue 690). */
const WhatCockpitChangedList = lazy(() => import('./WhatCockpitChangedList'));
/** The Relations tab, fetched when it opens ("Brainstorming: an Item can't hold other Items", issue 1825). */
const ItemRelationsTab = lazy(() => import('./ItemRelationsTab'));
/** The Relations count and where a held Item is, fetched with the form's first draw (issue 1825). */
const RelationCount = lazy(() => import('./ItemFormHeld').then((loaded) => ({ default: loaded.RelationCount })));

/** The *On panels* field, loaded behind the form like the editor, so the initial bundle does not carry it (issue 1106). */
const FileOnLine = lazy(() => import('./FileOnLine').then((loaded) => ({ default: loaded.FileOnLine })));

/** The duplicate warning's cards, loaded only where a note is flagged, so the initial bundle does not carry them (issue 1451). */
const KeepWhichNote = lazy(() => import('./KeepWhichNote').then((loaded) => ({ default: loaded.KeepWhichNote })));

/** The phone page's chips, loaded only where the form is a page (issue 787). */
const ItemFormChips = lazy(() => import('./ItemFormChips'));
/** *Split…* with its window (issue 1828), on the fields line or the chips, or, where the chips could not load, under the description of a phone page: fetched with the form, not in the initial bundle. */
const ItemFormSplit = lazy(() => import('./ItemFormSplit'));
/** *Email…* or *Reply…* among the fields' buttons (issue 1935): fetched with the form, not in the initial bundle. */
const ItemFormEmail = lazy(() => import('./ItemFormEmail'));
/** The conversation an Item follows (issue 1706), with *Draft started* after a click on Email… or Reply…; a phone page whose chips could not load also keeps Reply…, or Email… where it follows none (issue 1708), there: fetched the first time a form opens. */
const ItemFormConversation = lazy(() => import('./ItemFormConversation').then((loaded) => ({ default: loaded.ItemFormConversation })));

const DESCRIPTION_LIMIT = 60_000;

/** The form's tabs, left to right; the last is always there, whether or not Cockpit has changed anything. */
const TABS = ['item', 'attachments', 'details', 'relations', 'changes'] as const;
const TAB_NAMES: Record<(typeof TABS)[number], string> = {
  item: 'Item',
  attachments: 'Attachments',
  details: 'Details',
  relations: 'Relations',
  changes: 'Suggestions',
};

/** How many of an Item's files the Item tab's line shows as icons; the Attachments tab has the rest. */
const FILES_ON_THE_LINE = 4;

const CHANGED_ELSEWHERE = 'That item changed somewhere else. Copy what you want to keep and reopen it.';

/** The boxes as the Item fills them. */
const draftOf = (from: Item): Draft => ({
  title: from.title,
  nextAction: from.nextAction ?? '',
  description: from.description ?? '',
  priority: from.priority,
  dueDate: from.dueDate,
  status: itemStatus(from),
  started: !!from.startedAt,
  waiting: !!from.waitingSince,
  stage: from.stageId ?? null,
  ending: from.endingId ?? null,
  wait: null,
  category: from.category ?? null,
  colour: from.colour ?? null,
  repeat: from.repeatFrequency ? { frequency: from.repeatFrequency, anchorOn: from.repeatAnchorOn ?? null } : null,
});

/** The boxes that follow a change made elsewhere together, since one is written with the others: a due date with its wait and schedule, a status with its stage. */
const FOLLOWS: (keyof Draft)[][] = [['title'], ['nextAction'], ['description'], ['priority'], ['category'], ['colour'], ['dueDate', 'wait', 'repeat'], ['status', 'started', 'waiting', 'stage', 'ending']];
const same = (one: unknown, other: unknown) => JSON.stringify(one ?? null) === JSON.stringify(other ?? null);

/** The boxes once the Repeats box has chosen a schedule, or stopped it: the due date it gives moves with it, and a stopped one keeps its date. */
const repeatChosen = (
  draft: Draft,
  repeat: { frequency: RepeatFrequency; anchorOn: string; dueDate: string } | null,
): Draft =>
  repeat === null
    ? { ...draft, repeat: null }
    : { ...draft, repeat: { frequency: repeat.frequency, anchorOn: repeat.anchorOn }, dueDate: repeat.dueDate };

/**
 * What a field's box and its baseline hold once its write has landed: the
 * value, or - for the status - the item's own times, and for a wait those with
 * the due date it gave.
 */
const landedAs = (field: Field, drafted: Draft[Field], held: StatusState | null, now: Pick<Draft, 'dueDate'>): Partial<Draft> => {
  if (field === 'wait' && drafted) return { ...held, wait: drafted as Wait, dueDate: (drafted as Wait).dueDate };
  // A schedule that names its day is written with the due date it gives, so the baseline takes both.
  if (field === 'repeat' && drafted && (drafted as Repeat).anchorOn !== null && now.dueDate !== null) return { repeat: drafted as Repeat, dueDate: now.dueDate };
  return held ?? { [field]: drafted };
};

/**
 * A wait refused: no longer chosen, and the due date it `gave` put `back` -
 * only while the box still holds that date, since one chosen after it stands.
 */
const waitTakenBack = (now: Draft, gave: string | null | undefined, back: string | null): Partial<Draft> => ({
  wait: null,
  ...(now.dueDate === gave && { dueDate: back }),
});

/** Two waits chosen alike: the same days, on the same day. */
const sameWait = (a: Wait | null, b: Wait | null) => a?.days === b?.days && a?.dueDate === b?.dueDate;

/** What a wait undone goes back to: the Item's status and due date as they were before it. */
const putBackFrom = (was: Draft): WaitPutBack => ({
  status: was.status,
  started: was.started,
  waiting: was.waiting,
  dueDate: was.dueDate,
  ending: was.ending ?? null,
});

/** Whether a paste landing here is a text box's to handle rather than the form's. */
function isATextBox(target: EventTarget | null): boolean {
  if (target instanceof HTMLTextAreaElement) return true;
  if (target instanceof HTMLInputElement) {
    return !['button', 'checkbox', 'file', 'radio', 'reset', 'submit'].includes(target.type);
  }
  // Not `isContentEditable`, which jsdom leaves undefined.
  return target instanceof Element && target.closest('[contenteditable]:not([contenteditable="false"])') !== null;
}

/** A file chosen or dropped, still uploading - drawn as its own chip until it either lands or is refused. */
interface PendingAttachment {
  id: string;
  filename: string;
}

/**
 * How many changes the phone's Item page says it holds ("N changes", issue 2330): the fields `whatChanged` finds
 * against what the page opened with, plus one for any change to the Panels it is filed on. A field typed back to
 * what it was is no change, so the header is back to *Close*.
 */
export function changesOnThePage(was: Draft, now: Draft, panelsChanged: boolean): number {
  return Object.keys(whatChanged(was, now)).length + (panelsChanged ? 1 : 0);
}

/**
 * What Save has to send: the boxes that actually moved, and nothing else
 * (functional definition, "Editing more than one field at a time"). An
 * untouched box must send no change at all, or it would carry the value it was
 * opened with over an edit made somewhere else in the meantime - the whole
 * reason there are two commands rather than one save.
 *
 * **`was` is what the boxes were filled from, not what the item says now.**
 * Against the live item this rule inverts: a change arriving over the live
 * updates stream while the form is open moves the item and not the untouched
 * box, so the box reads as edited and Save writes the value it was opened with
 * back over the newer one. Which is precisely the revert the two commands
 * exist to prevent.
 *
 * Compared on the trimmed text, because that is what would be stored: adding a
 * space to the end of a title and pressing Save is not a change to the title.
 */
export function whatChanged(
  was: Draft,
  now: Draft,
): {
  title?: string;
  nextAction?: string | null;
  description?: string | null;
  priority?: Priority | null;
  dueDate?: string | null;
  status?: StatusPick;
  wait?: number;
  category?: string | null;
  colour?: Swatch | null;
  repeat?: RepeatWrite;
} {
  const changed: {
    title?: string;
    nextAction?: string | null;
    description?: string | null;
    priority?: Priority | null;
    dueDate?: string | null;
    status?: StatusPick;
    wait?: number;
    category?: string | null;
    colour?: Swatch | null;
    repeat?: RepeatWrite;
  } = {};
  const title = now.title.trim();
  const description = now.description.trim();
  const nextAction = now.nextAction.trim();

  if (title !== was.title.trim()) changed.title = title;
  if (nextAction !== was.nextAction.trim()) changed.nextAction = nextAction || null;
  if (description !== was.description.trim()) changed.description = description || null;
  // An enum, not text - nothing to trim, and no third state to collapse into.
  if (now.priority !== was.priority) changed.priority = now.priority;
  // A wait chosen here is one change that also sets the due date it gives, so
  // that is not sent beside it - unless a date was typed after.
  const waits = now.wait !== null && !sameWait(now.wait, was.wait);
  if (waits) changed.wait = now.wait!.days;
  // A calendar date or null - nothing to trim either.
  // Beside a wait, a date is typed only where it differs from the one the wait gives - even back to the stored one.
  // Not beside a schedule that names its day, which is written with the due date it gives ("Repeating Items: the Repeats box shows a due date you can’t set there…", issue 2287).
  const repeats = now.repeat?.frequency !== was.repeat?.frequency || now.repeat?.anchorOn !== was.repeat?.anchorOn;
  const carried = repeats && now.repeat !== null && now.repeat.anchorOn !== null && now.dueDate !== null;
  if (!carried && (waits ? now.dueDate !== now.wait!.dueDate : now.dueDate !== was.dueDate)) changed.dueDate = now.dueDate;
  // Compared as the status chosen - a stage's id where one is - never the start time it may keep.
  if (pickOf(now) !== pickOf(was)) changed.status = pickOf(now);
  // Already trimmed by its picker, so compared as it is.
  if (now.category !== was.category) changed.category = now.category;
  if (now.colour !== was.colour) changed.colour = now.colour;
  if (repeats) changed.repeat = repeatWrite(now);
  return changed;
}

/**
 * The Item's form: a modal over whatever page the address resolves to, opened
 * and closed by that address ("Edit an item's title and description on a form
 * of its own", issue 159).
 *
 * Drawn by the Layout rather than by the lists, because there is one form open
 * at a time and it belongs to the shell the address hangs off, not to whichever
 * list the row was double-clicked in.
 */
export function ItemForm() {
  const { openItemId, close } = useItemForm();
  const { workspaceId: pageWorkspaceId } = useParams({ strict: false }) as {
    workspaceId?: string;
  };
  // The Item's own Workspace where this tab holds one that has it, so the form opens on a page that names none
  // (the phone Capture page) and on one that names another ("Open a captured Item's form from the Captured line",
  // issue 1639). Nothing is read to look: an Item in no held Workspace opens on the page's, as it always did.
  const workspaceId = useWorkspaceHolding(openItemId, pageWorkspaceId) ?? pageWorkspaceId;

  // Held here rather than in `TheForm`, so following a docked form to another
  // row (`key` below remounts it) keeps the presentation this open form was
  // locked to instead of re-reading a snapshot that may not yet carry a choice
  // just made - which drew the next item's form centered and modal. Forgotten
  // once no form is open, so the next one reads the account afresh.
  const [fixedPresentation, setFixedPresentation] = useState<ItemFormPresentation | null>(null);
  const open = Boolean(openItemId && workspaceId);
  useEffect(() => {
    if (!open) setFixedPresentation(null);
  }, [open]);
  // A write arriving after the form has closed - a refused Dock or Center
  // reverting itself - is dropped, as it was when this state died with the
  // form, rather than left to lock the next one to a stale choice.
  const stillOpen = useRef(open);
  stillOpen.current = open;
  const lockTo = useCallback((next: ItemFormPresentation | null) => {
    if (stillOpen.current) setFixedPresentation(next);
  }, []);

  if (!openItemId || !workspaceId) return null;
  // Keyed on the item, so going from one item's form straight to another's -
  // a pasted link, a step through history - starts the boxes again from the
  // item now named. Without it the draft is kept across the change and Save
  // writes the first item's text onto the second.
  return (
    <TheForm
      key={openItemId}
      itemId={openItemId}
      workspaceId={workspaceId}
      onClose={close}
      fixedPresentation={fixedPresentation}
      setFixedPresentation={lockTo}
    />
  );
}

/** How far into the dialog's own corner a `mousedown` still counts as taking
 *  hold of the native resize handle, rather than pressing whatever else is
 *  drawn nearby - generous enough to find with a mouse, narrower than the
 *  padding around the buttons that sit closest to it. */
const RESIZE_CORNER = 16;

/** The dialog's own default size, unclamped - `56rem`/`46rem`
 *  (`--item-form-w`/`-h`, styles.css) at the browser default root size. The
 *  fallback of last resort for an axis a drag never touched and nothing was
 *  ever remembered for: the *current* render is not it, because on a screen
 *  short or narrow enough to be clamping that axis already, that measures
 *  the clamped-down size, not the size nobody chose - persisting that would
 *  follow the person to a bigger screen and keep it short there too, rather
 *  than leaving the live clamp below (`max-w-`/`max-h-`, now
 *  `--item-form-max-w`/`-h` - a real ceiling above this default, issue 480)
 *  to answer that question fresh on every open the way it already does for
 *  the axis that did move. */
const DEFAULT_SIZE: Size = { width: 896, height: 736 };

function TheForm({
  itemId,
  workspaceId,
  onClose,
  fixedPresentation,
  setFixedPresentation,
}: {
  itemId: string;
  workspaceId: string;
  onClose: () => void;
  fixedPresentation: ItemFormPresentation | null;
  setFixedPresentation: (presentation: ItemFormPresentation | null) => void;
}) {
  // The Workspace's read, and - for an address naming an Item it does not hold - the Workspace's finished Items
  // beside it, fetched before the Item is said to be gone ("Fetch a Workspace's finished Items the first time All items opens", issue 1434).
  // Offline, an Item finished more than a day ago is in no read this device holds ("Open a Workspace without its
  // finished Items", issue 1435), so the form says it needs a connection rather than that the Item is gone.
  const {
    data,
    workspace,
    reading: readingFinished,
    refreshing: refreshingFinished,
    unread: finishedUnread,
    needsAConnection: finishedNeedsAConnection,
  } = useSnapshotWithFinishedItems(workspaceId, { itemId });
  const { isLoading, isFetching } = workspace;
  const queryClient = useQueryClient();
  const send = useSendCommand();
  const offerToUndo = useUndo();
  const openItem = useOpenItem();
  const { show: moveTo } = useDockedItem();
  const isQuietOpening = useQuietOpening();
  const [openedQuietly] = useState(() => isQuietOpening(itemId));
  /**
   * Whether this form was opened for a note captured a moment ago, and so is
   * expected to arrive with the re-read still in flight: the dock moves to a
   * capture the instant it lands, a beat before the snapshot carrying it. Held
   * only until that first read settles, so a later refetch of a note that
   * really is gone does not flicker back to "Opening…".
   */
  const [arriving, setArriving] = useState(openedQuietly);
  const settleQuietOpening = useSettleQuietOpening();
  useEffect(() => settleQuietOpening(), [settleQuietOpening]);
  const item = data?.items.find((candidate) => candidate.id === itemId);
  useEffect(() => {
    if (item || !isFetching) setArriving(false);
  }, [item, isFetching]);
  /** The reading digest's story behind this Item, on whichever Panel it is opened from (issue 2447). */
  const story = item ? storyOf(data?.stories, item.id) : undefined;
  /** Each source and its links, drawn under the next action and dropped from the *Conversation* box (issue 2478). */
  const sourceLines = item
    ? itemLinks({
        item,
        story,
        conversation: conversationOf(data?.conversations, itemId),
        mailSources: data?.mailSources,
        sourceNames: data?.sourceNames,
        messageLinks: data?.messageLinks,
        phone: phoneLinksOnThisDevice(data?.phoneLinks),
      })
    : [];
  /**
   * Whether this Item is filed on a Panel, which is what a link to it needs ("Copy an
   * Item's link from its menu and its form", issue 1247): in the Inbox it is
   * in no workspace to name. Read from the snapshot as the Inbox is
   * (`itemsInTheInbox`), so moving the Item onto a Panel with the form open
   * brings the button.
   */
  const filedOnAPanel =
    !!item && filingsThatFile(data?.filings ?? [], data?.panels ?? [], data?.whiteboards?.cards).some((filing) => filing.itemId === itemId);
  const copyLink = () => {
    if (item) void copyItemLinkAndSay(workspaceId, item, offerToUndo);
  };
  const headerButtonClass =
    'rounded-md border border-shade/10 bg-surface px-2 py-1 text-xs text-ink-faint hover:border-accent hover:bg-accent-tint hover:text-ink disabled:opacity-50';
  /** *Email…* or *Reply…* and *Split…* for the fields line and the chips, each drawn in the class the line gives it (issue 1935). */
  const emailButton = (className: string) =>
    item && !item.completedAt ? (
      <Suspense fallback={null}>
        <ItemFormEmail
          item={item}
          itemId={itemId}
          workspaceId={workspaceId}
          conversations={data?.conversations}
          mailboxes={data?.mailboxes}
          sourceNames={data?.sourceNames}
          phoneLinks={data?.phoneLinks}
          className={className}
          disabled={saving}
        />
      </Suspense>
    ) : null;
  const splitButton = (className: string) =>
    item && !item.completedAt ? (
      <Suspense fallback={null}>
        <ItemFormSplit workspaceId={workspaceId} item={item} unwritten={Object.keys(changing).length > 0} onSplit={onClose} buttonClass={className} disabled={saving} onTheLine />
      </Suspense>
    ) : null;
  /** *Rewrite* beside *Split…*, through the slot that draws it on the fields line at a desk and among the chips of a phone ("Item form: a description can't be rewritten once words were added at its end…", issue 2160). */
  const splitAndRewrite = (className: string) => (
    <>
      {splitButton(className)}
      {rewrite.button(className)}
    </>
  );
  /** What Cockpit changed on this item: read behind the paint, so the form is drawn without it. */
  const cockpit = useCockpitChanges(itemId, item);
  /** Read at the moment a save lands rather than when its function was made, which may be a render ago. */
  const markSeen = useRef(cockpit.markSeen);
  markSeen.current = cockpit.markSeen;

  /**
   * Centered or docked to the side ("Let the item's form dock to the side of
   * the screen instead of opening as a dialog", issue 481) - an account-wide
   * choice, read from the same snapshot `item` above is.
   *
   * **Locked once read, the same reason the dragged size above is read into
   * `remembered` rather than applied live.** The account's own choice can
   * change while this form is open - from the control below, or from another
   * device entirely - and only the first of those two is supposed to move
   * this open form; the second must leave it exactly where it was until it is
   * closed and reopened. `fixedPresentation` is what tells those apart:
   * pressing the control sets it directly, so this render picks it up at
   * once, while a change arriving over `data` alone never touches it.
   */
  useEffect(() => {
    if (fixedPresentation === null && data) {
      // A form opened quietly with none open before it is the Inbox's J or K
      // (issue 1110; a capture and a row follow only a form already docked):
      // docked for this opening, held here like any lock and never written to
      // the account.
      setFixedPresentation(openedQuietly ? 'docked' : data.itemFormPresentation);
    }
  }, [data, fixedPresentation, setFixedPresentation, openedQuietly]);
  const presentation = fixedPresentation ?? (openedQuietly ? 'docked' : data?.itemFormPresentation ?? DEFAULT_ITEM_FORM_PRESENTATION);
  const chosenDocked = presentation === 'docked';
  /** What the assistant's column takes, 0 while it is closed: a docked form leaves it that room. */
  const besideTheChat = useContext(AssistantTakes);
  const screenWidth = useScreenWidth();
  /**
   * Whether the form is a page of its own rather than a window: below the
   * width at which Capture is a page on a phone (`ROOM_FOR_THE_INBOX_PX`), at
   * the same address, whatever the account chose.
   */
  const onAPage = screenWidth < ROOM_FOR_THE_INBOX_PX;
  /** The phone page's chips chunk never arrived: the rest of the form stays, and says so. */
  const [chipsFailed, setChipsFailed] = useState(false);
  /** The *On panels* field's chunk never arrived: the rest of the form stays, and says so. */
  const [onPanelsFailed, setOnPanelsFailed] = useState(false);
  /** The duplicate warning's chunk never arrived: the rest of the form stays, and says so. */
  const [keepWhichFailed, setKeepWhichFailed] = useState(false);
  /**
   * What is actually drawn - the account's own choice, unless the screen is
   * a page (`onAPage`), which is never docked: "out of scope" has to mean
   * "not drawn", not "renders anyway" at the docked width's own 320px floor,
   * non-modal, with the page behind it still interactive (found in review).
   */
  const docked = chosenDocked && !onAPage;

  /**
   * Flips the account's own choice, and this open form along with it.
   *
   * **Reverted on refusal.** The flip is drawn before the round trip lands -
   * the same as everywhere else in this file that answers a press at once
   * rather than waiting on the network - so a request that fails must put
   * `fixedPresentation` back rather than leave this form showing a
   * presentation the account never actually adopted (found in review).
   */
  const togglePresentation = async () => {
    const was = presentation;
    // `chosenDocked`, not `docked`: the account's real choice is what flips,
    // not what this screen happens to draw.
    const next: ItemFormPresentation = chosenDocked ? 'centered' : 'docked';
    setFixedPresentation(next);
    // Docking is the moment "nothing is written until Save" stops being the
    // rule for this form, and there is no Save left to write what is already
    // typed. Only once the choice has been accepted, so a refused one leaves
    // the centered form's typed text unwritten and its refusal standing. A
    // page offers no Dock, so there is no narrow screen to refuse it.
    const dockedHere = next === 'docked';
    try {
      await send({
        name: 'set_item_form_presentation',
        payload: {
          commandId: uuidv7(),
          issuedAt: new Date().toISOString(),
          workspaceId: ACCOUNT_WIDE,
          presentation: next,
        },
      });
      if (dockedHere) {
        void commitFields(FIELDS);
        void onPanels.save();
      }
    } catch (failure) {
      setFixedPresentation(was);
      setRefusal(failure instanceof Error ? failure.message : 'That could not be saved');
    }
  };

  /** This Item's own files, out of the workspace's whole list ("Attach a file to an item", issue 441). */
  const attachments: Attachment[] =
    data?.attachments.filter((attachment) => attachment.itemId === itemId) ?? [];
  /** What was added to it after it was captured, oldest first, for its Details tab (issue 1640). */
  const additions = additionsOf(data?.additions, itemId);
  /**
   * The notes this one may be saying again ("Flag a captured note that says
   * what another one already said", issue 407) - worked out from the same
   * snapshot the row's own mark is, so the form and the row can never disagree
   * about whether there is anything to show.
   */
  const saidAgain = possibleDuplicatesOf(
    itemId,
    data?.items ?? [],
    // The reading the row's own mark is built from, which is what "the same
    // snapshot" above means: a filing onto a Filter leaves its Item in the
    // Inbox (`filingsThatFile`), and which Items are in the Inbox is half of
    // the rule a pair is offered by.
    filingsThatFile(data?.filings ?? [], data?.panels ?? [], data?.whiteboards?.cards),
    data?.duplicates ?? [],
    data?.children,
  );
  /**
   * The other ways this note could genuinely be read, or `null` where the
   * texts are already somebody's own ("Offer the other readings when a
   * captured note says two things", issue 297) - read once here rather than
   * inline in the banner below, which needs the same answer to decide
   * whether it is drawn at all.
   */
  const openReadings = item && itemHasOpenReadings(item) && item.readings ? item.readings : null;

  /**
   * Settles one pair as not a duplicate, or - from the bar the settling
   * offers - takes that back ("Say a flagged pair is not a duplicate", issue
   * 408). About the pair rather than about `itemId` alone, so it reads the
   * same whichever of the two Items' forms it was pressed from.
   */
  const settleNotADuplicate = (otherId: string, other: Item) => {
    const envelope = () => ({
      commandId: uuidv7(),
      issuedAt: new Date().toISOString(),
      workspaceId,
      itemId,
      otherItemId: otherId,
    });
    // Drawn at the press, so the warning is gone and the way back offered at once;
    // a refusal takes the offer back (`unlessRefused`) and is said here, where the
    // warning returns.
    const answer = send({
      name: 'set_duplicate_settled',
      payload: { ...envelope(), settled: true },
    });
    answer.catch((failure: unknown) =>
      setRefusal(failure instanceof Error ? failure.message : 'That could not be settled'),
    );
    offerToUndo({
      what: `"${itemLabel(other)}" is not a duplicate`,
      unlessRefused: answer,
      undo: () =>
        send({
          name: 'set_duplicate_settled',
          payload: { ...envelope(), settled: false },
        }),
    });
  };

  /**
   * Dismisses one of the two notes a warning asks about as the copy ("Dismiss
   * a possible duplicate from its warning", issue 1114; "Choose which of two
   * possible duplicates to keep, from the warning", issue 1451): the same
   * change the row's Dismiss sends, with the same way back, naming the note.
   * What the form does next is the caller's, since it depends on which note
   * went.
   */
  const dismissAsDuplicate = (note: Item) => {
    // Dismissing ends the Item's open run; the undo names it, as the row's does.
    const endedRunId = data?.agentRuns?.find((run) => run.itemId === note.id)?.id;
    const endedFor = (dismissed: boolean) => ({
      commandId: uuidv7(),
      issuedAt: new Date().toISOString(),
      workspaceId,
      itemId: note.id,
      dismissed,
      ...(!dismissed && endedRunId && { reopensRunId: endedRunId }),
    });
    const label = itemLabel(note);
    // Drawn at once, so the Item is already gone from every list: the offer to
    // undo is made at the click, and a refusal is said in the bar, where the
    // offer was - also once the form has moved on to the other note.
    const answer = send({ name: 'set_dismissed', payload: endedFor(true) });
    answer.catch((failure: unknown) => {
      offerToUndo({
        what: `“${label}” was not dismissed. ${failure instanceof Error ? failure.message : 'That could not be dismissed'}`,
      });
    });
    offerToUndo({
      what: `“${label}” dismissed`,
      // Gone with a refusal: nothing was dismissed.
      unlessRefused: answer,
      undo: putCardsBackAfter(send, workspaceId, [answer], () => send({ name: 'set_dismissed', payload: endedFor(false) })),
    });
  };

  /**
   * *Keep this one* on the other note's card: this note goes, and the form
   * moves to the other. Replacing this note's address rather than stacking on
   * it (`show`, the one open form changing its Item), so Back from the other
   * note leaves the form instead of landing on a note that has been dismissed.
   */
  const keepTheOther = (current: Item, other: Item) => {
    dismissAsDuplicate(current);
    moveTo(other.id);
  };

  /**
   * Attaches files as they are chosen or dropped, one upload at a time and
   * each sent the moment it arrives - unlike the title, description and
   * priority above, an attachment is not batched into Save (issue 441's own
   * UI test case: "a second Save doesn't resurrect it").
   *
   * Checked against the allowlist and the size cap here too, before the
   * round trip - the server enforces both for real, this is only what
   * saves a person a wait for a refusal the file's own name already
   * predicts.
   */
  const [pendingAttachments, setPendingAttachments] = useState<PendingAttachment[]>([]);
  /** How many files the Item has, counting those still uploading. */
  const fileCount = attachments.length + pendingAttachments.length;
  const anyFiles = fileCount > 0;
  const [attachmentError, setAttachmentError] = useState<string | null>(null);
  /** A file being dragged over the form anywhere a drop would attach it. */
  const [filesOver, setFilesOver] = useState(false);
  const attachmentInputRef = useRef<HTMLInputElement | null>(null);
  /** + Photo's picker on a phone: images only, so Android opens its gallery (issue 2011). */
  const photoInputRef = useRef<HTMLInputElement | null>(null);
  const attachFiles = async (files: Iterable<File>) => {
    const { accepted, rejections } = checkAttachmentFiles(files);
    setAttachmentError(rejections.length > 0 ? rejections.join(' ') : null);

    let at: string | undefined;
    for (const file of accepted) {
      const upload = { commandId: uuidv7(), workspaceId, itemId, attachmentId: uuidv7() };
      setPendingAttachments((was) => [...was, { id: upload.attachmentId, filename: file.name }]);
      try {
        refuseWhileOffline();
        ({ at } = await uploadAttachment({ ...upload, file }));
        // Drawn as its chip before *Attaching…* goes, and kept until a read begun after this answer has landed.
        changes.attached(
          { ...upload, issuedAt: new Date().toISOString(), filename: file.name, size: file.size, contentType: file.type as AttachmentContentType },
          at,
        );
      } catch (failure) {
        setAttachmentError(
          failure instanceof Error ? failure.message : `"${file.name}" could not be attached`,
        );
      } finally {
        setPendingAttachments((was) => was.filter((pending) => pending.id !== upload.attachmentId));
      }
    }
    // Once for the whole batch, not once per file - a drop of several files
    // has no reason to re-read the whole workspace that many times.
    if (accepted.length > 0) readAfterOwnChange(queryClient, workspaceId, at);
  };

  const removeAttachment = async (attachment: Attachment) => {
    try {
      await send({
        name: 'remove_attachment',
        payload: {
          commandId: uuidv7(),
          issuedAt: new Date().toISOString(),
          workspaceId,
          itemId,
          attachmentId: attachment.id,
        },
      });
    } catch (failure) {
      setAttachmentError(failure instanceof Error ? failure.message : 'That could not be removed');
    }
  };

  /** The picture whose tag has been pressed, which then offers *Stop using as thumbnail*. */
  const [stopOffered, setStopOffered] = useState<string | null>(null);
  /**
   * *Use as thumbnail* and *Stop using as thumbnail* ("Item form: there is no
   * way to mark which image stands for an Item", issue 1863). The tag moves at
   * once, drawn over the held copy by the queue; a pick makes the small copy
   * and uploads it as its own send, and a refusal puts the tag back and says
   * why in the undo bar.
   */
  const chooseThumbnail = async (attachment: Attachment | null) => {
    setStopOffered(null);
    setAttachmentError(null);
    const envelope = { commandId: uuidv7(), issuedAt: new Date().toISOString(), workspaceId, itemId };
    // Started now, outside the queue, so the decode has a head start; the request below only awaits it.
    const decoding = new AbortController();
    // Loaded only on a pick, so the copy's code stays out of the initial bundle. A picture
    // that cannot be read says so; a dropped load or an abort reads as not reached.
    const made = attachment
      ? import('../thumbnailCopy').then(({ makeThumbnailCopy, ThumbnailUnreadable }) =>
          makeThumbnailCopy(attachmentUrl(attachment.id), decoding.signal).catch((failure: unknown) => {
            throw failure instanceof ThumbnailUnreadable ? new CommandRefused(0, failure.message) : failure;
          }),
        )
      : undefined;
    made?.catch(() => {});
    try {
      refuseWhileOffline();
      const answer = await changes.enqueue(
        { name: 'set_thumbnail', payload: { ...envelope, attachmentId: attachment?.id ?? null } },
        (result) => readAfterOwnChange(queryClient, workspaceId, result.at),
        undefined,
        attachment
          ? async (signal) => {
              signal.addEventListener('abort', () => decoding.abort());
              refuseWhileOffline();
              const copy = await made!;
              return uploadThumbnail({ ...envelope, attachmentId: attachment.id, copy, signal });
            }
          : undefined,
      );
      return answer;
    } catch (failure) {
      decoding.abort();
      offerToUndo({ what: `The thumbnail was not changed. ${whyNotDone(failure)}` });
    }
  };

  /**
   * An image put into the description, attached to this Item like any other
   * file ("Embed an image inline in an item's description", issue 442). The
   * address the text points at is known from the attachment's id, so it is
   * answered at once and the editor draws the image before the upload ends
   * ("Show an image in a description the moment you put it in", issue 1368).
   * Listed as "Attaching…" while it uploads, then as its chip. A failure is said
   * in the undo bar, and rejects so the editor takes the image back out.
   */
  const uploadImage = (file: File): { src: string; uploaded: Promise<void> } => {
    const upload = { commandId: uuidv7(), workspaceId, itemId, attachmentId: uuidv7() };
    setPendingAttachments((was) => [...was, { id: upload.attachmentId, filename: file.name }]);
    const uploaded = (async () => {
      try {
        refuseWhileOffline();
        const { at } = await uploadAttachment({ ...upload, file });
        changes.attached(
          { ...upload, issuedAt: new Date().toISOString(), filename: file.name, size: file.size, contentType: file.type as AttachmentContentType },
          at,
        );
        readAfterOwnChange(queryClient, workspaceId, at);
      } catch (failure) {
        offerToUndo({ what: `${file.name} was not put in the description. ${whyNotDone(failure)}` });
        throw failure;
      } finally {
        setPendingAttachments((was) => was.filter((pending) => pending.id !== upload.attachmentId));
      }
    })();
    return { src: attachmentUrl(upload.attachmentId), uploaded };
  };

  /**
   * Whether this form is still the one on screen. An image that finishes
   * uploading after it has closed, or been swapped for another Item's, is
   * attached to the Item it was put into and changes no description: that
   * text is no longer anybody's.
   */
  const onScreen = useRef(true);
  useEffect(() => {
    onScreen.current = true;
    return () => {
      onScreen.current = false;
    };
  }, []);
  const descriptionCell = useRef<HTMLDivElement | null>(null);

  /** A file pasted into the form or dropped on it, outside the description text, is attached. */
  const inTheDescriptionText = (target: EventTarget | null) =>
    target instanceof Element && target.closest(`.${DESCRIPTION_TEXT_CLASS}`) !== null;

  /** The expanded description is a portal child of the form: React bubbles its events here, but what is dropped on that window is not the form's to attach. */
  const inThisForm = (event: { currentTarget: Element; target: EventTarget | null }) =>
    event.target instanceof Node && event.currentTarget.contains(event.target);

  // A callback ref rather than an object one: Radix's `Content` mounts behind
  // its own exit-animation machinery (`Presence`), so the node an object ref
  // would carry is not necessarily there on the tick after this component's
  // own mount - which is exactly when the size it opened at needs measuring,
  // below. A callback ref has no such gap; React calls it exactly when the
  // node is attached, whenever that turns out to be.
  const [contentEl, setContentEl] = useState<HTMLDivElement | null>(null);
  /**
   * What the box opens at - `null` until read, then either what was
   * remembered or, if there was nothing to remember, confirmed as nothing by
   * staying `null`.
   *
   * **Read here, in a layout effect, rather than at render with a lazy
   * `useState` initializer.** A straight swap from one item's form to
   * another's (`ItemForm`, `key={openItemId}`) unmounts the outgoing
   * `TheForm` and mounts this one within a single React update - and the
   * write below runs from that outgoing instance's own layout-effect
   * cleanup, which fires during the commit React makes for that same
   * update, strictly after every component's *render* has already
   * happened. A lazy initializer runs at render, before any of that commit
   * has taken place, so it would read what was remembered *before* the item
   * being swapped away from had a chance to write what it was just dragged
   * to. A layout effect runs during the commit itself, after the outgoing
   * instance's cleanup - late enough to see it.
   */
  const [remembered, setRemembered] = useState<Size | null>(null);
  const appliedRemembered = useRef(false);
  /** The stored preference as it was found at mount, kept aside from
   *  `remembered` (React state, used only to size the box) so the fallback
   *  below always has the true original to hand rather than whatever
   *  `remembered` has since re-rendered with. */
  const original = useRef<Size | null>(null);
  useLayoutEffect(() => {
    if (!contentEl || appliedRemembered.current) return;
    appliedRemembered.current = true;
    const stored = rememberedItemFormSize(browserStore());
    original.current = stored;
    if (stored) setRemembered(stored);
  }, [contentEl]);
  /**
   * The box's own size as of the `mousedown` that began the drag currently
   * in progress, and `known` - the best current understanding of what
   * should be persisted, evolved from it once that drag's `mouseup` arrives.
   *
   * **Settled at `mouseup`, but only while `inProgress` says a drag is
   * actually the reason for it.** There is no `resizeend` event, so a
   * `mouseup` is what stands in for one - but a `mouseup` happens after
   * every ordinary click too (typing into Title, pressing Cancel), and
   * `checkpoint` alone cannot tell those apart from a real drag's end: once
   * anything has set it, a later *unrelated* `mouseup` would still find the
   * box measuring differently if a live viewport reclamp had moved it in
   * between, with no drag involved at all. `inProgress`, set only by a
   * qualifying `mousedown` and cleared the moment its own `mouseup` is
   * handled, is what a `mouseup` checks first - an unrelated one finds it
   * false and changes nothing. Settling at close instead of `mouseup` would
   * have the same gap: the box measured then reflects everything since the
   * drag ended, not only the drag itself.
   *
   * **`known` keeps only what a drag actually moved, per axis, across
   * possibly several drags in the same open.** The first time an axis is
   * seen to move, its fallback is the *original* stored preference, or
   * `DEFAULT_SIZE` where there was none - never the box's own current
   * render, which on a screen already clamping that axis is the
   * clamped-down size rather than one anybody chose. Every settlement after
   * that folds forward from whatever `known` already holds, so a second
   * drag that leaves one axis alone keeps what the *first* drag left it at,
   * not the original value from before either
   * of them.
   */
  const checkpoint = useRef<Size | null>(null);
  const known = useRef<Size | null>(null);
  const inProgress = useRef(false);
  useEffect(() => {
    // The native corner handle only exists on the centered presentation
    // (`sm:resize`, below) - docked is resized by its own edge handle
    // further down, which does not go through this at all.
    if (!contentEl || docked || onAPage) return;
    const measure = (): Size | null => {
      const box = contentEl.getBoundingClientRect();
      return box.width > 0 && box.height > 0
        ? { width: Math.round(box.width), height: Math.round(box.height) }
        : null;
    };
    // A `mousedown` inside the handle's own corner, checked for the primary
    // button, and only that: the grip is drawn inside the box's own
    // padding, over nothing else, so a press landing there has this element
    // as its target and nowhere close to the target a press on Cancel or
    // Save would have. `sm:resize` (below) is the only thing that makes the
    // handle interactive at all, and this effect does not run on a page.
    const onDown = (e: MouseEvent) => {
      if (e.button !== 0 || e.target !== contentEl) return;
      const box = contentEl.getBoundingClientRect();
      const inCorner =
        e.clientX >= box.right - RESIZE_CORNER &&
        e.clientX <= box.right &&
        e.clientY >= box.bottom - RESIZE_CORNER &&
        e.clientY <= box.bottom;
      const now = measure();
      if (!inCorner || !now) return;
      checkpoint.current = now;
      inProgress.current = true;
    };
    // Not corner-gated, unlike `mousedown`: a drag can be dragged past the
    // box's own edge before the button lifts. Gated on `inProgress` instead,
    // so a `mouseup` that is not this drag's own changes nothing.
    const onUp = () => {
      if (!inProgress.current) return;
      inProgress.current = false;
      const was = checkpoint.current;
      const now = measure();
      if (!was || !now || (now.width === was.width && now.height === was.height)) return;
      const base = known.current ?? original.current ?? DEFAULT_SIZE;
      known.current = {
        width: now.width === was.width ? base.width : now.width,
        height: now.height === was.height ? base.height : now.height,
      };
    };
    contentEl.addEventListener('mousedown', onDown);
    window.addEventListener('mouseup', onUp);
    return () => {
      contentEl.removeEventListener('mousedown', onDown);
      window.removeEventListener('mouseup', onUp);
    };
  }, [contentEl, docked, onAPage]);
  /**
   * Remembers whatever a drag left `known` holding, on the way out.
   *
   * **A cleanup, not a call from Cancel or Save.** A cleanup runs regardless
   * of *why* the dialog goes - Cancel, Save, Escape, a press outside, or a
   * straight swap from one item's form to another's (`ItemForm`,
   * `key={openItemId}`) skips both of those and unmounts this component
   * directly, which is the one path a call hung off Cancel or Save would
   * have missed a drag on.
   *
   * **A layout effect, not a plain one - the same reason the read above
   * is one.** A layout effect's cleanup for an unmounting fiber runs
   * synchronously during the same commit, before layout effect *setup* runs
   * for a newly mounted sibling - which is what makes the read above see
   * this write on a same-commit swap. A plain effect's cleanup for that
   * fiber is not guaranteed to run until the passive phase, which normally
   * follows layout, and by no documented rule precedes a sibling's mount;
   * relying on that would be trusting an ordering nothing here actually
   * grants.
   */
  useLayoutEffect(() => {
    return () => {
      if (known.current) rememberItemFormSize(browserStore(), known.current);
    };
  }, []);

  /**
   * How wide the docked presentation is dragged to - a per-device preference,
   * the same as the centered presentation's own dragged size
   * (`itemFormDockedWidth.ts`'s own header says why it is per-device rather
   * than the account's). Read once, from a lazy initializer: an effect would
   * paint the default width first and jump to the stored one a frame later.
   *
   * **The drag itself follows the Inbox column's own edge-drag**
   * (`pages/Layout.tsx`, "Let the Inbox column be resized horizontally",
   * issue 331) rather than the centered presentation's native corner handle
   * above: docked has one edge to drag, not a corner, and stays non-modal
   * throughout, so a native `resize` (which the browser would still apply to
   * the whole box, corner included) is the wrong shape for it.
   */
  const [dockedWidth, setDockedWidth] = useState<number | null>(() =>
    readItemFormDockedWidth(browserStore()),
  );
  const [dockDragPreview, setDockDragPreview] = useState<number | null>(null);
  const dockResizingFrom = useRef<{
    startWidth: number;
    startX: number;
    latest: number;
    pointerId: number;
  } | null>(null);
  /** Read by the drag's own `pointermove` handler, which is declared once per
   *  drag rather than once per render - the same reason the Inbox column's
   *  own `availableRowWidthRef` is a ref rather than a closed-over value. */
  const screenWidthRef = useRef(screenWidth);
  screenWidthRef.current = screenWidth;

  const clearDockDrag = useCallback(() => {
    dockResizingFrom.current = null;
    setDockDragPreview(null);
  }, []);

  const takeDockHandle = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      if (event.button !== 0 || dockResizingFrom.current || !contentEl) return;
      event.preventDefault();
      const startWidth = contentEl.getBoundingClientRect().width;
      dockResizingFrom.current = {
        startWidth,
        startX: event.clientX,
        latest: startWidth,
        pointerId: event.pointerId,
      };
      setDockDragPreview(startWidth);
      try {
        event.currentTarget.setPointerCapture(event.pointerId);
      } catch {
        // Allowed to fail, as the Inbox column's own capture is: the moves
        // still arrive while the pointer is over the handle, nearly all of
        // the gesture.
      }
    },
    [contentEl],
  );

  const commitDockHandle = useCallback(() => {
    const held = dockResizingFrom.current;
    clearDockDrag();
    if (!held || held.latest === held.startWidth) return;
    setDockedWidth(held.latest);
    writeItemFormDockedWidth(browserStore(), held.latest);
  }, [clearDockDrag]);

  const draggingDock = dockDragPreview !== null;
  useEffect(() => {
    if (!draggingDock) return;
    // Centered has no way to reach this drag's own handle mid-gesture, but
    // the account-wide toggle does - pressing "Center" from another input
    // while this one is still captured by the handle (found in review, a
    // multi-pointer device only). Discarding rather than letting it run on
    // is the same call `Cancel` makes for the boxes above: a size dragged to
    // for a presentation just left is not one worth keeping.
    if (!docked) {
      clearDockDrag();
      return;
    }
    const pointerId = dockResizingFrom.current?.pointerId;
    const ownsPointer = (event: PointerEvent) => event.pointerId === pointerId;
    const onMove = (event: PointerEvent) => {
      if (!ownsPointer(event)) return;
      const held = dockResizingFrom.current;
      if (!held) return;
      // Docked to the *right* edge, so dragging its left edge left is what
      // widens it - the opposite sign the Inbox column's own left-edge
      // handle uses for a column that grows to the right instead.
      held.latest = clampItemFormDockedWidth(
        held.startWidth - (event.clientX - held.startX),
        screenWidthRef.current,
      );
      setDockDragPreview(held.latest);
    };
    const onUp = (event: PointerEvent) => {
      if (ownsPointer(event)) commitDockHandle();
    };
    const onCancel = (event: PointerEvent) => {
      if (ownsPointer(event)) clearDockDrag();
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      // Claimed, so the same key does not also drop the selection.
      event.preventDefault();
      clearDockDrag();
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onCancel);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onCancel);
      window.removeEventListener('keydown', onKey);
    };
  }, [draggingDock, docked, commitDockHandle, clearDockDrag]);

  /** What the docked presentation is drawn at: the drag's own number while one is running, the stored preference otherwise, both brought inside the window's current bounds. */
  const preferredDockedWidth = dockDragPreview ?? dockedWidth ?? DEFAULT_SIZE.width;
  // The Inbox and Dashboard have given way (`pages/Layout.tsx`), so the form keeps what the chat's own width leaves rather than half of it.
  const dashboardGivesWay = besideTheChat > 0 && screenWidth < DASHBOARD_BESIDE_CHAT_PX;
  const dockedWidthPx = dashboardGivesWay
    ? clampItemFormDockedWidthBesideChat(preferredDockedWidth, screenWidth, besideTheChat)
    : clampItemFormDockedWidth(preferredDockedWidth, screenWidth - besideTheChat);

  /**
   * Says how much of the right edge the docked form covers, so the bar that
   * offers to undo a field it has just written (`undo.tsx`) is centred in the
   * page left over rather than laid across the form's own footer - which
   * docked is where every such offer is about. It is also the room the shell
   * gives the form (`pages/Layout.tsx`), so it is written before the frame
   * is painted: a passive effect ran a frame after the form's own width
   * during a drag, and the page's edge trailed the form's.
   */
  useLayoutEffect(() => {
    if (!docked) return;
    const root = document.documentElement;
    root.style.setProperty('--docked-form-w', `${dockedWidthPx}px`);
    return () => {
      root.style.removeProperty('--docked-form-w');
    };
  }, [docked, dockedWidthPx]);

  /** What the boxes hold, and what they were filled from. */
  const [editing, setEditing] = useState<{ was: Draft; now: Draft } | null>(null);
  /**
   * The same value, held where an async commit can read what is in the boxes
   * *now* rather than what the render it started in closed over - updated in
   * the same breath as the state by `changeEditing`, never a render later.
   */
  const editingRef = useRef(editing);
  const changeEditing = (
    change: (held: { was: Draft; now: Draft } | null) => { was: Draft; now: Draft } | null,
  ) => {
    editingRef.current = change(editingRef.current);
    setEditing(editingRef.current);
  };
  /** The box and its baseline both put on what the item holds. */
  const settleOn = (held: Partial<Draft>) =>
    changeEditing((now) => (now ? { was: { ...now.was, ...held }, now: { ...now.now, ...held } } : now));
  const draft = editing?.now ?? null;
  const setDraft =(now: Draft) => changeEditing((held) => (held ? { ...held, now } : held));
  const [saving, setSaving] = useState(false);
  const [refusal, setRefusal] = useState<string | null>(null);
  const { data: workspaceList } = useWorkspaces();
  /** The *On panels* field: written at once docked, held for Save otherwise (issue 1106). */
  const onPanels = useItemPanels({ item, workspaceId, data, docked });
  /** What the phone's page header counts: the fields changed against what it opened with, and the Panels filed on. */
  const changeCount = editing ? changesOnThePage(editing.was, editing.now, onPanels.pending) : 0;
  const pageChanged = changeCount > 0;
  /** The bar's question "Discard N changes?", and what to do once it is answered Discard (issue 2330). */
  const [asking, setAsking] = useState<{ leave: () => void; count: number } | null>(null);
  /** The count the question was last asked with, which it keeps saying while it fades out after Discard. */
  const askedAbout = useRef(0);
  const pageForTheBar = useRef<ItemPage | null>(null);
  const onCloseNow = useRef(onClose);
  onCloseNow.current = onClose;
  useEffect(() => {
    if (!onAPage) return;
    const mine: ItemPage = { changes: changeCount, close: () => onCloseNow.current(), ask: (leave) => {
        askedAbout.current = changeCount;
        setAsking({ leave, count: changeCount });
      },
    };
    pageForTheBar.current = mine;
    publishItemPage(mine);
    return () => {
      pageForTheBar.current = null;
      publishItemPage(null);
    };
  }, [onAPage, changeCount]);
  /**
   * Bumped every time a reading is chosen or a phone page's Cancel puts the text back, and handed to `DescriptionBox` as
   * its `resetKey` below - the editor owns its document once it is made and
   * ignores a new `value` fed into the same instance, so replacing the
   * description wholesale (a reading, not a keystroke) needs the editor
   * rebuilt rather than a prop change ("Offer the other readings when a
   * captured note says two things", issue 297).
   */
  const [readingPicked, setReadingPicked] = useState(0);

  /**
   * Which tab is showing: the form itself, or the item's technical record -
   * what was captured, its id, when it was made. The record used to be two
   * buttons in the footer; a tab is where a person looks for it ("Give the
   * item's form more room, and put clutter out of the way", issue 480).
   * Starts on the form each time it opens.
   */
  const [tab, setTab] = useState<(typeof TABS)[number]>('item');
  const formId = useId();
  /** How a tab's panel is named: by its tab, or by its own name where a page draws no tabs (they are under ⋯). */
  const panelNamed = (which: (typeof TABS)[number]) =>
    onAPage ? { 'aria-label': TAB_NAMES[which] } : { 'aria-labelledby': `${formId}-${which}-tab` };
  /** Opening the tab is seeing what Cockpit changed, so the note under the tabs goes, and stays gone for that change. */
  const seeChanges = cockpit.markSeen;
  useEffect(() => {
    if (tab === 'changes') seeChanges();
  }, [tab, seeChanges]);

  /**
   * The boxes start from the Item and are then the person's own, and what they
   * started from is kept beside them. `was` is what Save compares against, so a
   * change arriving over the live updates stream is not mistaken for something
   * typed here.
   */
  useEffect(() => {
    if (item && editing === null) {
      const from = draftOf(item);
      changeEditing(() => ({ was: from, now: { ...from } }));
    }
  }, [item, editing]);

  /** The person chose what the description box holds: typed in it (the old words typed back too), took a reading, or put a rewrite back. A finished rewrite is then not put over it. */
  const descriptionIsTheirs = useRef(false);

  /** Fields handed to be written and not yet answered: their baseline already holds what was typed, so the box looks untouched until a refusal puts it back. */
  const writing = useRef(new Set<string>());

  /**
   * A change arriving while the form is open, from the assistant or another
   * tab, shows in each box the person has not typed in, with its baseline
   * ("Assistant: it can talk about your Items but not change them", issue
   * 2409). **A box they typed in keeps their words**, and the last write wins on Save.
   */
  useEffect(() => {
    const held = editingRef.current;
    if (!item || !held) return;
    const from = draftOf(item);
    let { was, now } = held;
    let description = false;
    for (const group of FOLLOWS) {
      if (group.every((key) => same(was[key], from[key])) || group.some((key) => !same(now[key], was[key]) || writing.current.has(key))) continue;
      if (group[0] === 'description') {
        if (descriptionIsTheirs.current) continue;
        description = true;
      }
      const taken = Object.fromEntries(group.map((key) => [key, from[key]]));
      was = { ...was, ...taken };
      now = { ...now, ...taken };
    }
    if (was === held.was) return;
    changeEditing(() => ({ was, now }));
    // The description's editor keeps the document it was typed into, so it is rebuilt from the words that came.
    if (description) setReadingPicked((count) => count + 1);
    // Only an Item that changed is followed; the boxes are read through editingRef.
  }, [item]);

  /** Cancel on the page: every field back to what the Item holds now, which a change made elsewhere while editing may have moved. */
  const stopEditing = () => {
    onPanels.discard();
    descriptionIsTheirs.current = false;
    const from = item ? draftOf(item) : null;
    changeEditing((held) => (held ? { was: from ?? held.was, now: { ...(from ?? held.was) } } : held));
    // The description's editor keeps the document it was typed into, so it is rebuilt from the text put back.
    setReadingPicked((was) => was + 1);
    setRefusal(null);
  };

  /**
   * Over the cap in a box that is actually being sent, not in one that merely
   * holds too much.
   *
   * The read model is permissive on purpose - a title from before the cap
   * existed still opens - so measuring the whole draft would open such an item
   * with Save already disabled, and refuse a description-only edit for a title
   * nothing was going to send. What is refused is what would be written.
   */
  const changing = editing ? whatChanged(editing.was, editing.now) : {};
  const overCap =
    (changing.nextAction != null && changing.nextAction.length > NEXT_ACTION_LENGTH
      ? ('nextAction' as const)
      : undefined) ??
    (changing.title !== undefined && changing.title.length > TITLE_LENGTH
      ? ('title' as const)
      : undefined) ??
    (changing.description != null && changing.description.length > DESCRIPTION_LIMIT
      ? ('description' as const)
      : undefined);
  const tooLong = overCap !== undefined;

  const envelope = () => ({
    commandId: uuidv7(),
    issuedAt: new Date().toISOString(),
    workspaceId,
    itemId,
  });

  /**
   * One field's change, or - for a status moving between To do, In progress and
   * Done - the two the row's own rules can make it, one after the other.
   *
   * **Handed to the tab's queue before it returns**, so the change is drawn on
   * the rows at once (`changeQueue.ts`); `settled` answers once the server has.
   * `reaches` is what the item holds if every write lands, known without waiting.
   *
   * **A refusal is returned, not thrown, with what the item holds.** A status
   * change from Done can land its first command and not its second, leaving the
   * item no longer Done and not yet what was chosen; the caller puts the box
   * and its baseline on `held` so the form shows the status the item has.
   */
  const startField = (
    field: Field,
    value: ReturnType<typeof asStored> | WaitPutBack,
    from: Draft,
    /** An undo of a Done names the run that Done ended, so the server reopens exactly that one. */
    reopensRunId?: string,
  ): { reaches: StatusState | null; settled: Promise<{ failure: string | null; held: StatusState | null }> } => {
    const written = fieldWrites(field, envelope, value as string | WaitPutBack | null, from, deviceTimeZone() ?? 'UTC');
    const writes = written.map((write) => ({
      ...write,
      command:
        reopensRunId && write.command.name === 'set_done' && !write.command.payload.done
          ? { ...write.command, payload: { ...write.command.payload, reopensRunId } }
          : write.command,
    }));
    const sends = writes.map((write) => send(write.command));
    // Awaited in order below; a refusal met before its turn is not unhandled.
    sends.forEach((sent) => sent.catch(() => {}));
    const settled = (async () => {
      let held: StatusState | null = null;
      for (const [at, write] of writes.entries()) {
        let failure: string | null = null;
        try {
          if (!(await sends[at]!).applied) failure = CHANGED_ELSEWHERE;
        } catch (error) {
          failure = error instanceof Error ? error.message : 'That could not be saved';
        }
        if (failure !== null) {
          // A wait's value is its days when set, and what it replaced when an undo takes it back.
          const said =
            field === 'status'
              ? 'The status change failed.'
              : typeof value === 'number'
                ? 'The wait for a reply was not set.'
                : 'The wait for a reply was not taken back.';
          return field === 'status' || field === 'wait'
            ? {
                failure: `${said} ${failure}`,
                held: held ?? { status: from.status, started: from.started, waiting: from.waiting, stage: from.stage ?? null, ending: from.ending ?? null },
              }
            : { failure, held: null };
        }
        held = write.held;
      }
      // A title or description the person has now set is one Cockpit's change to it no longer needs pointing out.
      if (field === 'title' || field === 'nextAction' || field === 'description') markSeen.current();
      return { failure: null, held };
    })();
    return { reaches: writes.at(-1)?.held ?? null, settled };
  };
  const writeField = (...args: Parameters<typeof startField>) => startField(...args).settled;

  const showRewrittenWords = (words: string) => {
    changeEditing((now) => (now && now.now.description === now.was.description ? { was: { ...now.was, description: words }, now: { ...now.now, description: words } } : now));
    setReadingPicked((was) => was + 1);
  };
  /**
   * A rewrite that landed before the form read the history is never seen under way, so it is shown from the history alone
   * (`rewriteToShow`): where the Item says its words, the box still holds the ones it replaced, and the person did not choose them.
   */
  useEffect(() => {
    if (!item || !editing || descriptionIsTheirs.current) return;
    const words = rewriteToShow(cockpit.entries ?? [], item.description, editing.now.description);
    if (words !== null) showRewrittenWords(words);
    // showRewrittenWords reads the newest state through editingRef.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cockpit.entries, item?.description, editing]);

  /** *Rewrite* on the form: asked of the Worker, which writes the description in the background; what it wrote is shown here once read back. */
  const rewrite = useRewriting({
    workspaceId,
    item,
    entries: cockpit.entries,
    unwritten: Object.keys(changing).length > 0,
    disabled: saving,
    // Shown where nothing was typed over the words it replaced; what was typed stays, and is written over the rewrite when saved.
    onWords: showRewrittenWords,
    putBack: async (words) => {
      // The box holds the old words by choice while the Item still says the rewrite, until the write is read back.
      descriptionIsTheirs.current = true;
      // Words typed and not saved are the person's: the old description goes back to the store and the box keeps what was typed.
      const typed = editingRef.current!.now.description !== editingRef.current!.was.description;
      const { failure } = await writeField('description', asStored({ ...editingRef.current!.now, description: words }, 'description'), editingRef.current!.was);
      if (failure !== null) throw new Error(failure);
      if (typed) {
        changeEditing((now) => (now ? { ...now, was: { ...now.was, description: words } } : now));
        return;
      }
      settleOn({ description: words });
      setReadingPicked((was) => was + 1);
    },
  });

  const save = async () => {
    if (!item || !editing || tooLong) return;
    const changed = changing;
    setSaving(true);
    setRefusal(null);
    /**
     * Each text as it lands, and the baseline moved with it.
     *
     * **Moving the baseline is what makes a second Save mean something.** The
     * two are sent one after the other, so the first can land and the second
     * fail; without this the form would still believe neither had, and pressing
     * Save again would re-send a title that is already stored - bumping its
     * time and dropping a genuinely newer edit from somewhere else as stale.
     * Cancel would also be lying, since what it discards is by then only the
     * half that did not land.
     *
     * **`applied` is read, not just the absence of a throw.** A change made
     * against an older version of an item is answered `{ applied: false }` with
     * a 200 (`isStale`), so a form that took "it did not throw" for "it saved"
     * would close on it and take what was typed with it.
     */
    const landed = async (what: Field, value: ReturnType<typeof asStored>): Promise<boolean> => {
      const { failure, held } = await writeField(what, value, editingRef.current!.was);
      const settled = failure === null ? landedAs(what, editing.now[what], held, editing.now) : (held ?? {});
      const waitRefused = ({ was, now }: { was: Draft; now: Draft }): Partial<Draft> =>
        what === 'wait' && now.wait ? waitTakenBack(now, now.wait.dueDate, was.dueDate) : {};
      changeEditing((now) =>
        now
          ? {
              // A status that did not all land shows what the item holds, not what was chosen.
              now: failure === null ? now.now : { ...now.now, ...held, ...waitRefused(now) },
              was: { ...now.was, ...settled },
            }
          : now,
      );
      if (failure !== null) setRefusal(failure);
      return failure === null;
    };

    try {
      for (const field of FIELDS) {
        const value = changed[field];
        if (value === undefined) continue;
        if (!(await landed(field, value))) return;
      }
      // After the fields, so a refusal here leaves them saved; the hook says which Panel failed.
      if ((await onPanels.save()) !== null) return;
      // A phone's page stays open, now holding what was saved; a desk's form closes.
      // The baseline takes what was typed, but keeps the Item's own times as `landed` settled them: `now` never carried those.
      if (onAPage) changeEditing((held) => (held ? { was: { ...held.now, started: held.was.started, waiting: held.was.waiting, ...(held.was.ending !== undefined && { ending: held.was.ending }) }, now: held.now } : held));
      else onClose();
    } catch (failure) {
      // The form stays open and says why, so nothing typed is lost to a
      // refusal - the one case where closing would throw work away.
      setRefusal(failure instanceof Error ? failure.message : 'That could not be saved');
    } finally {
      setSaving(false);
    }
  };

  /**
   * Docked, a field is written when it is done being edited rather than all at
   * once behind Save ("Save a docked item's fields as you finish them, not
   * behind one Save button", issue 483): a form meant to stay open for a while
   * has no session boundary for Save to be, and would sit holding an hour of
   * unsaved edits. The same commands `save` sends, one per field.
   *
   * **Handed to the queue at the gesture, each reading the boxes as they are
   * then.** A blur and the next blur can land a round trip apart, and a second
   * commit started against a baseline the first has not yet moved would send the
   * same field twice - so the baseline moves as a write is handed over, and goes
   * back if it is refused. Only what the answers say waits its turn (`inTurn`).
   *
   * **A field that has not moved sends nothing**, the same `whatChanged`
   * reading `save` uses, so leaving a box unchanged, or one field's commit
   * finding another already sent, is a no-op rather than a rewrite.
   *
   * **One offer to undo per gesture**, however many fields it committed: a
   * reading chosen fills two boxes and is one thing to take back. The undo
   * puts the boxes back with the item, so the form never claims a value the
   * item no longer has.
   */
  const inTurn = useRef<Promise<void>>(Promise.resolve());
  /** How many commits are still unanswered: `writing` holds a field once, however many of its writes are out. */
  const underWay = useRef(0);
  /**
   * Fields a refused write left unwritten. The refusal stays up until every
   * one of them is written or put back by hand, so an unrelated field's
   * write succeeding cannot wipe out a message that is still true.
   */
  const unwritten = useRef(new Set<Field>());
  /**
   * Whether a close has already been refused for what is unwritten now, so the
   * next one may leave anyway. Rearmed whenever `unwritten` drains, so each
   * refusal gets its own warning before it can be overridden.
   */
  const closeRefused = useRef(false);
  const commitFields = (fields: readonly Field[]): Promise<void> => {
    // Everything up to handing the writes to the queue happens now, at the
    // gesture, so each field is drawn on the rows at once and a second commit
    // never waits for the first to be answered. The baseline moves with each
    // field as it is handed over and goes back if the write is refused.
    const held = editingRef.current;
    if (!held) return inTurn.current;
    const changed = whatChanged(held.was, held.now);
    // One put back by hand is no longer unwritten, so nothing is left to refuse.
    const wasUnwritten = unwritten.current.size;
    for (const field of unwritten.current) {
      if (changed[field] === undefined) unwritten.current.delete(field);
    }
    if (wasUnwritten > 0 && unwritten.current.size === 0) {
      closeRefused.current = false;
      setRefusal(null);
    }
    const pending = fields.filter((field) => changed[field] !== undefined);
    if (pending.length === 0) return inTurn.current;
    /** `after` is what the box and baseline hold once it landed, which an undo starts from. */
    const committed: { field: Field; before: Draft[Field] | WaitPutBack; after: Partial<Draft>; endedRunId?: string }[] = [];
    const started: {
      field: Field;
      /** For a wait, the status and due date it replaced. */
      before: Draft[Field] | WaitPutBack;
      after: Partial<Draft>;
      endedRunId?: string;
      settled: Promise<{ failure: string | null; held: StatusState | null }>;
    }[] = [];
    for (const field of pending) {
      // What would be written, not what is merely held: an over-long text
      // is refused where it stands (`tooLong`, below) and left in its box.
      const value = asStored(held.now, field);
      if (
        typeof value === 'string' &&
        value.length > (field === 'title' ? TITLE_LENGTH : field === 'nextAction' ? NEXT_ACTION_LENGTH : DESCRIPTION_LIMIT)
      ) {
        continue;
      }
      // Done ends the Item's open run on the server; the undo names it, as the row's does.
      const endedRunId =
        field === 'status' && (value === 'done' || endingOfPick(String(value)) !== null) ? data?.agentRuns?.find((run) => run.itemId === itemId)?.id : undefined;
      const { reaches, settled } = startField(field, value, editingRef.current!.was);
      const after = landedAs(field, held.now[field], reaches, held.now);
      // A status goes back as the pick it was, its stage with it ("Board view: an Item's step in a process can't be recorded", issue 1895).
      const before =
        field === 'wait' ? putBackFrom(editingRef.current!.was) : field === 'status' ? pickOf(held.was) : held.was[field];
      started.push({ field, before, after, ...(endedRunId && { endedRunId }), settled });
      writing.current.add(field);
      changeEditing((now) => (now ? { ...now, was: { ...now.was, ...after } } : now));
    }
    const turn = inTurn.current.then(async () => {
      let stopped: string | null = null;
      for (const write of started) {
        const { failure, held: reached } = await write.settled;
        writing.current.delete(write.field);
        if (failure === null) {
          committed.push({
            field: write.field,
            before: write.before,
            after: write.after,
            ...(write.endedRunId && { endedRunId: write.endedRunId }),
          });
          unwritten.current.delete(write.field);
          continue;
        }
        stopped ??= failure;
        if (reached && write.field === 'wait') {
          // A wait refused shows the status the item holds, and takes its due date back with it.
          const back = (write.before as WaitPutBack).dueDate;
          changeEditing((now) => {
            if (!now) return now;
            const settled = { ...reached, ...waitTakenBack(now.now, write.after.dueDate, back) };
            return { was: { ...now.was, ...settled }, now: { ...now.now, ...settled } };
          });
        } else if (reached) {
          // A status that did not all land shows what the item holds.
          settleOn(reached);
        } else {
          // A schedule that named its day went with its due date, which goes back with it.
          changeEditing((now) =>
            now ? { now: now.now, was: { ...now.was, [write.field]: write.before, ...(write.field === 'repeat' && 'dueDate' in write.after && { dueDate: held.was.dueDate }) } } : now,
          );
        }
      }
      if (stopped !== null) {
        // What the box already shows as the item holds is not left unwritten.
        const now = editingRef.current;
        const stillDiffers = now ? whatChanged(now.was, now.now) : {};
        for (const field of pending) {
          if (!committed.some((done) => done.field === field) && stillDiffers[field] !== undefined) {
            unwritten.current.add(field);
          }
        }
        setRefusal(stopped);
      } else if (unwritten.current.size === 0) {
        closeRefused.current = false;
        setRefusal(null);
      }
    });
    inTurn.current = turn;
    underWay.current += 1;
    void turn.finally(() => (underWay.current -= 1));
    if (started.length > 0) {
      offerToUndo({
        // Taken back if none of it landed: there is nothing to put back.
        unlessRefused: turn.then(() => {
          if (committed.length === 0) throw new Error('none of it landed');
        }),
        what: `Changed the ${started.map(({ field }) => FIELD_NAMES[field]).join(' and the ')}`,
        // Offered at the gesture, and queued behind any write still in flight,
        // for the reason the writes are queued behind each other: run alongside
        // one, it could land first and be overwritten by a value the person had
        // already gone back past. What it puts back is what had landed by then.
        undo: () => {
          const run = inTurn.current.then(async () => {
            for (const { field, before, after, endedRunId } of [...committed].reverse()) {
              const back =
                field === 'wait' || field === 'status'
                  ? (before as WaitPutBack | StatusPick)
                  : asStored(field === 'repeat' ? { ...held.now, repeat: before as Repeat | null, dueDate: held.was.dueDate } : { ...held.now, [field]: before }, field);
              const { failure, held: reached } = await writeField(field, back, { ...held.now, ...after }, endedRunId);
              if (failure !== null) {
                if (reached) settleOn(reached);
                throw new Error(failure);
              }
              // A schedule that carried its due date goes back with it. Where the schedule put back names no date (the Item
              // did not repeat, or its own pair is not one the store takes), the date goes back by itself, after the schedule.
              const dateMoved = field === 'repeat' && 'dueDate' in after;
              if (dateMoved && !(back as RepeatWrite)?.schedule) {
                const { failure: dateFailure } = await writeField('dueDate', held.was.dueDate, { ...held.now, ...after });
                if (dateFailure !== null) throw new Error(dateFailure);
              }
              // The status goes back with the start time it had, not only its name; a wait, with the due date it replaced.
              settleOn(
                field === 'wait'
                  ? { ...reached, wait: null, dueDate: (before as WaitPutBack).dueDate }
                  : {
                      ...landedAs(field, before as Draft[Field], reached, field === 'repeat' ? { dueDate: held.was.dueDate } : held.now),
                      ...(dateMoved && { dueDate: held.was.dueDate }),
                    },
              );
              // The editor owns its document once made, so a description put
              // back from outside needs it rebuilt (`readingPicked`).
              if (field === 'description') setReadingPicked((was) => was + 1);
            }
          });
          inTurn.current = run.then(
            () => {},
            () => {},
          );
          return run;
        },
      });
    }
    return turn;
  };

  /**
   * Closing a docked form keeps what is in it, by whatever route it closes: the
   * close button, Escape, the back button, another item opening in its place.
   * None of those blur a box that still holds the cursor, so this is what
   * stops them discarding it. Centered, closing discards, as it always has.
   * Read through refs because a cleanup only sees the render it was made in.
   *
   * **The close button and Escape wait for the write, and stay open on a
   * refusal**, for the reason the batched Save does: closing is the one case
   * where a write that did not land would throw away what was typed, with
   * nobody left to tell. The second press leaves anyway, so a form that can
   * never write - offline, an item since deleted - is not a trap. The routes
   * that are not ours to hold back (the back button, another item opening)
   * write on the way out and cannot wait.
   */
  const closing = useRef(false);
  const closeDocked = async () => {
    // A press while one is still waiting on its write is the same press, not
    // the second one that leaves: that has to come after the refusal is seen.
    if (closing.current) return;
    closing.current = true;
    try {
      await commitFields(FIELDS);
      if (unwritten.current.size > 0 && !closeRefused.current) {
        closeRefused.current = true;
        setRefusal((was) => `${was ?? 'That could not be saved.'} Close again to leave without it.`);
        return;
      }
      onClose();
    } finally {
      closing.current = false;
    }
  };
  /**
   * What a press that closes a docked form waits for: what is typed handed over, and, where a write is still unanswered, whether it
   * all landed. `null` where nothing is under way. Unlike `closeDocked`, a second press never leaves without the text.
   */
  const typedLands = (): Promise<boolean> | null => {
    const turn = commitFields(FIELDS);
    return underWay.current === 0 ? null : turn.then(() => unwritten.current.size === 0);
  };
  // Tells the rows a plain click now follows this form ("Let the item's form
  // dock to the side of the screen instead of opening as a dialog", issue
  // 481). Cleared on unmount, so a form that closes - or is replaced by
  // another Item's - leaves nothing claiming a dock; the replacement reports
  // again in the same commit.
  const reportDocked = useReportDocked();
  useEffect(() => {
    reportDocked(docked);
    return () => reportDocked(false);
  }, [docked, reportDocked]);
  const dockedNow = useRef(docked);
  dockedNow.current = docked;
  // Tells the shell what to ask before the assistant moves the screen: a centered form
  // holding changes only Save would write must not be closed or replaced by it. Read from
  // the refs at that moment, since a render may not have caught up with the last keystroke.
  const reportUnsaved = useReportUnsaved();
  const panelsPendingNow = useRef(onPanels.pendingNow);
  panelsPendingNow.current = onPanels.pendingNow;
  const onAPageNow = useRef(onAPage);
  onAPageNow.current = onAPage;
  useEffect(() => {
    reportUnsaved(() => {
      if (dockedNow.current || onAPageNow.current) return false;
      const held = editingRef.current;
      return panelsPendingNow.current() || (held !== null && Object.keys(whatChanged(held.was, held.now)).length > 0);
    });
    return () => reportUnsaved(null);
  }, [reportUnsaved]);
  const commitNow = useRef(commitFields);
  commitNow.current = commitFields;
  useEffect(
    () => () => {
      if (dockedNow.current) void commitNow.current(FIELDS);
    },
    [],
  );

  /**
   * *Wait for reply…* and *Wait again…* ("Set an Item Waiting for reply, and
   * wait again after chasing", issue 1463): the status and the due date the wait
   * gives drawn in the boxes, and written by the form's usual rule - at once
   * docked, on Save otherwise - as one change.
   */
  const waitChoice = draft
    ? {
        workspaceId,
        waitingSince: editing?.was.waiting && editing.was.status !== 'done' ? (item?.waitingSince ?? null) : null,
        onWait: (days: number) => {
          const dueDate = daysOnFrom(dayOf(new Date()), days);
          setDraft({ ...draft, dueDate, wait: { days, dueDate } });
          if (docked) void commitFields(['wait']);
        },
      }
    : undefined;
  /**
   * The Category chip after Status ("Item categories: an Item can't be given a
   * category", issue 1997): a choice is drawn in the chip and written by the
   * form's usual rule, at once docked and on Save otherwise, as Status is.
   */
  const categoryChoice =
    draft && item
      ? {
          workspaceId,
          itemId: item.id,
          label: itemLabel(item),
          category: draft.category,
          onCategory: (category: string | null) => {
            setDraft({ ...draft, category });
            if (docked) void commitFields(['category']);
          },
        }
      : undefined;
  /**
   * The Colour chip after Category ("Item colour", issue 2152): a choice is
   * drawn in the chip and written by the form's usual rule, at once docked and
   * on Save otherwise, as Category is.
   */
  const colourChoice = draft
    ? {
        colour: draft.colour,
        onColour: (colour: Swatch | null) => {
          setDraft({ ...draft, colour });
          if (docked) void commitFields(['colour']);
        },
      }
    : undefined;
  /**
   * The Repeats chip after the due date ("Recurring items: there is no way to make an Item repeat from the Item itself",
   * issue 2234): a choice is drawn in the chip and written by the form's usual rule, at once docked and on Save otherwise,
   * as Category and Colour are. Offered on every Item: one a recurring item of the old kind made carries its schedule
   * as its own ("Recurring items: ones made in the Recurring items window do not follow the new chip…", issue 2236).
   */
  const repeatChoice =
    draft && item
      ? {
          frequency: draft.repeat?.frequency ?? null,
          dueDate: draft.dueDate,
          // The day the schedule counts from, which the box reads its rule back from.
          anchorOn: draft.repeat?.anchorOn ?? null,
          onRepeat: (repeat: { frequency: RepeatFrequency; anchorOn: string; dueDate: string } | null) => {
            setDraft(repeatChosen(draft, repeat));
            if (docked) void commitFields(['repeat']);
          },
        }
      : undefined;
  /**
   * *Stop waiting* ("Board view: setting an Item waiting takes it out of In
   * progress", issue 1893): written at once, docked or not, as the row's is -
   * the wait ends, the status stays, and the Item is due the reply delay from
   * today ("Waiting for reply: ending a wait… leaves the wrong due date", issue
   * 1952) - and taken back in the boxes, old due date and all, if it is
   * refused. Offered only where the Item carries a wait: a finished Item keeps
   * its wait unseen, and the server refuses it.
   */
  const stopWaiting = editing?.was.waiting && editing.was.status !== 'done'
    ? () => {
        const e = envelope();
        const replyDays = replyDaysHeld(queryClient, workspaceId);
        const dueDate = daysOnFrom(dayOf(new Date(e.issuedAt)), replyDays);
        const before = { now: editing.now.dueDate, was: editing.was.dueDate };
        const settle = (waiting: boolean, due: { now: string | null; was: string | null }) =>
          // The wait chosen before is spent, so choosing the same one again is a change.
          changeEditing((held) =>
            held
              ? { now: { ...held.now, waiting, wait: null, dueDate: due.now }, was: { ...held.was, waiting, wait: null, dueDate: due.was } }
              : held,
          );
        settle(false, { now: dueDate, was: dueDate });
        send({ name: 'stop_waiting', payload: { ...e, replyDays, timeZone: deviceTimeZone() ?? 'UTC' } }).then(
          (answer) => {
            if (!answer.applied) {
              settle(true, before);
              setRefusal(CHANGED_ELSEWHERE);
            }
          },
          (failure: unknown) => {
            settle(true, before);
            setRefusal(failure instanceof Error ? failure.message : 'The wait for a reply was not stopped.');
          },
        );
      }
    : undefined;
  /**
   * A status chosen in the boxes leaves a wait chosen beside it: the two are
   * sent one after the other. A stage is In progress at it; plain In progress
   * and To do have none (issue 1895).
   */
  const chooseStatus = (pick: StatusPick) => {
    const ending = endingOfPick(pick);
    setDraft({
      ...draft!,
      // Done holds the ending chosen with it (issue 1956) and no stage, which closing clears (issue 2136); every other status has none but a stage picked.
      ...(ending !== null
        ? { status: 'done' as const, stage: null, ending }
        : isStatus(pick)
          ? { status: pick, stage: null, ending: null }
          : { status: 'in_progress' as const, stage: pick, ending: null }),
    });
  };
  // An Item inside another has its own status and no stage ("One flow per Item", issue 1993), and is offered no ending (issue 2138).
  const insideAnother = (data?.children ?? []).some((row) => row.childId === itemId);
  /** The endings closing it offers, from the Panels it is filed on (issue 1956). */
  const endingChoices = insideAnother ? [] : endingChoicesOf(itemId, data?.filings ?? [], data?.panels ?? [], data?.stageLists ?? []);
  /** A status picked in the Status control. Where its Panels offer endings they stand in place of Done, so a close here is an ending already chosen and asks nothing ("Item status: let endings replace Done in Status and the close question", issue 2138). */
  const pickStatus = (pick: StatusPick, commit: boolean) => {
    chooseStatus(pick);
    if (commit) void commitFields(['status']);
  };
  /** The stages its Status offers, from the Panels it is filed on, and the name of the one it is at (issue 1895). */
  const stageChoices = insideAnother ? [] : stageChoicesOf(itemId, data?.filings ?? [], data?.panels ?? [], data?.stageLists ?? []);
  const statusName = draft ? statusLabel({ ...draft, stage: insideAnother ? null : draft.stage }, data?.stageLists) : '';
  /** The attachments as chips, on the Attachments tab, above its + Add. */
  const attachmentChips =
    anyFiles ? (
      <div className="flex w-full flex-col gap-1.5">
        {attachments.map((attachment) => (
          <div key={attachment.id} className="flex flex-col gap-1">
          <div
            className={`flex items-center gap-2 rounded-md border bg-field px-3 py-2 text-sm ${
              item?.thumbnailAttachmentId === attachment.id ? 'border-accent' : 'border-shade/10'
            }`}
          >
            <a
              href={attachmentUrl(attachment.id)}
              target="_blank"
              rel="noreferrer"
              className="flex min-w-0 flex-1 items-center gap-2"
            >
              {attachment.contentType.startsWith('image/') ? (
                <img
                  src={attachmentUrl(attachment.id)}
                  alt={attachment.filename}
                  className="h-8 w-8 shrink-0 rounded object-cover"
                />
              ) : (
                <span className="shrink-0 text-lg" aria-hidden="true">
                  📄
                </span>
              )}
              <span className="min-w-0">
                <span className="block truncate font-medium text-ink">
                  {attachment.filename}
                </span>
                <span className="block text-xs text-ink-faint">
                  {formatFileSize(attachment.size)}
                </span>
              </span>
            </a>
            <button
              type="button"
              disabled={saving}
              onClick={() => void removeAttachment(attachment)}
              title="Remove"
              aria-label={`Remove ${attachment.filename}`}
              className="shrink-0 rounded-md border border-shade/10 px-2 text-sm text-ink-faint hover:border-accent hover:bg-accent-tint hover:text-ink disabled:opacity-50"
            >
              ✕
            </button>
          </div>
          {canBeThumbnail(attachment.contentType) &&
            (item?.thumbnailAttachmentId === attachment.id ? (
              stopOffered === attachment.id ? (
                <button
                  type="button"
                  onClick={() => void chooseThumbnail(null)}
                  className="self-start rounded-full border border-accent bg-field px-2 py-0.5 text-xs text-ink hover:bg-accent-tint"
                >
                  Stop using as thumbnail
                </button>
              ) : (
                <button
                  type="button"
                  aria-pressed="true"
                  onClick={() => setStopOffered(attachment.id)}
                  className="self-start rounded-full bg-accent-tint px-2 py-0.5 text-xs font-semibold text-ink"
                >
                  Thumbnail
                </button>
              )
            ) : (
              <button
                type="button"
                onClick={() => void chooseThumbnail(attachment)}
                className="self-start rounded-full border border-accent bg-field px-2 py-0.5 text-xs text-ink hover:bg-accent-tint"
              >
                Use as thumbnail
              </button>
            ))}
          </div>
        ))}
        {pendingAttachments.map((pending) => (
          <div
            key={`pending-${pending.id}`}
            className="flex items-center gap-2 rounded-md border border-shade/10 px-3 py-2 text-sm text-ink-faint"
          >
            <span aria-hidden="true">⏳</span>
            <span className="min-w-0 flex-1 truncate">{pending.filename}</span>
            <span>Attaching…</span>
          </div>
        ))}
      </div>
    ) : null;

  return (
    <Dialog.Root
      open
      // Non-modal while docked: the whole point of that presentation is
      // that the page behind it stays usable, which Radix's own modal
      // behaviour (an inert background, a focus trap) would undo. A phone's
      // page is non-modal for the bottom bar under it, which has to stay
      // pressable: a press on the bar asks "Discard N changes?" first, where
      // a modal's outside press would have closed the page without asking.
      modal={!docked && !onAPage}
      onOpenChange={(stillOpen) => {
        // Escape, the close control and a press outside all land here, and all
        // three discard: Cancel means cancel (functional definition, "Editing
        // more than one field at a time"). Save is what writes, and it is
        // sitting in the form unpressed.
        if (stillOpen || saving) return;
        if (docked) void closeDocked();
        else onClose();
      }}
    >
      <Dialog.Portal>
        {/* No scrim while docked - the page behind stays visible as well as
            clickable, which a dimming overlay over it would contradict. */}
        {/* A file let go just outside the form lands here, and is kept from
            the browser for the reason the form's own drop is. */}
        {!docked && !onAPage && (
          <Dialog.Overlay
            className="fixed inset-0 z-floating bg-scrim/30"
            onDragOver={(event) => {
              if (takesFiles(event)) event.preventDefault();
            }}
            onDrop={(event) => {
              if (takesFiles(event)) event.preventDefault();
            }}
          />
        )}
        <Dialog.Content
          ref={setContentEl}
          // Marks the one window that leaves the list its keys (`inboxKeys.ts`).
          data-docked-form={docked ? '' : undefined}
          data-item-page={onAPage ? '' : undefined}
          aria-describedby={undefined}
          onOpenAutoFocus={(event) => {
            // A switch that keeps the keyboard where it is (`show`, `keepFocus`).
            if (openedQuietly && docked) event.preventDefault();
          }}
          onInteractOutside={(event) => {
            // Non-modal already keeps a press on the page behind from
            // reaching it; this stops Radix reading that same press as a
            // request to close the *form*, which is the one part "non-modal"
            // does not already cover on its own. The same on a phone's page,
            // whose bar answers a press itself (`phoneItemPage.ts`).
            if (docked || onAPage) event.preventDefault();
          }}
          // Files dragged anywhere over the form are the form's, never left to
          // the browser - which would open the file in Cockpit's place. Outside
          // the description text a drop attaches them; inside it, the editor
          // has already put an image in or said why not.
          onDragOver={(event) => {
            if (!takesFiles(event)) return;
            event.preventDefault();
            setFilesOver(!saving && !inTheDescriptionText(event.target) && inThisForm(event));
          }}
          onDragLeave={(event) => {
            if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setFilesOver(false);
          }}
          onDrop={(event) => {
            if (!takesFiles(event)) return;
            event.preventDefault();
            setFilesOver(false);
            if (saving || !item || inTheDescriptionText(event.target) || !inThisForm(event)) return;
            if (event.dataTransfer.files.length > 0) void attachFiles(Array.from(event.dataTransfer.files));
          }}
          // Pasted with the cursor in no text box, a file is attached; in one,
          // the paste is that box's.
          onPaste={(event) => {
            const files = Array.from(event.clipboardData.files);
            if (files.length === 0 || saving || !item || isATextBox(event.target) || !inThisForm(event)) return;
            event.preventDefault();
            void attachFiles(files);
          }}
          onEscapeKeyDown={(event) => {
            // Radix's own Escape handling runs in the capture phase, ahead
            // of the drag effect's own `keydown` listener below - so without
            // this, Escape pressed mid-drag closes the whole form and
            // discards the draft instead of merely cancelling the resize
            // (found in review). The drag effect's listener still cancels
            // the drag itself once this stops it from also closing the form.
            if (draggingDock) event.preventDefault();
            // Escape in a field of a form docked beside the Inbox hands the
            // keyboard back to this Item's row and keeps the form open, with
            // what was typed (the field's blur writes it): J and K type in a
            // field and move the focus on a row (issue 1110). A second Escape,
            // from the row, closes the form as it always has.
            const row = docked
              ? document.querySelector<HTMLElement>('[data-inbox] [data-item-id="' + itemId + '"]')
              : null;
            if (row && isTypedInto(event.target)) {
              event.preventDefault();
              row.focus();
            }
          }}
          // An explicit size rather than one that grows and shrinks with what
          // is inside it - the editor's async-loading placeholder is a fixed
          // 12 rows, usually taller than the real editor once it swaps in, so
          // sizing to content shrank the box the instant it arrived ("Fix the
          // item form's resize jank, and let it be resized", issue 295). A
          // remembered size starts the box here as `width`/`height`; with
          // nothing remembered it opens at `--item-form-w`/`-h` (styles.css).
          // The ceiling it can grow to - by a drag or by what was remembered
          // - is the taller `--item-form-max-w`/`-h`, a real limit above that
          // default rather than the default doubling as its own ceiling
          // ("Give the item's form more room, and put clutter out of the
          // way", issue 480) - still the tallest dialog in the app, so on a
          // phone it fills the screen.
          //
          // **`max-`/`min-` stay live for the life of the dialog, not just its
          // opening.** A remembered `width`/`height` only sets where the box
          // starts; the class list goes on tracking the screen the whole time
          // it is open, so the same formula that clamps an oversized
          // remembered size down to fit also reclamps it live if the window
          // or the device's own orientation changes under it - the reason a
          // size clamped down on a small screen is the full size again on a
          // big one, without ever rewriting what was remembered. The floor is
          // wrapped in the same `min(...)` as the ceiling for the reason
          // `--item-form-max-h`'s own comment gives: on a screen too short for
          // even `18rem`, an unclamped floor would win over the safe-area
          // formula and put the title back under the status bar.
          //
          // **Resizable at a desk and not on a phone**, the `sm:` breakpoint
          // the Capture box's own textarea already gates its resize handle on
          // (`pages/CapturePage.tsx`): there is no room to grow into and the
          // handle is one more thing under a thumb. Both axes rather than
          // that box's vertical-only, since a dialog can be usefully too wide
          // as well as too tall. `overflow` has to be something other than
          // `visible` for the handle to appear at all; the title and
          // description already scroll inside their own box below, so
          // nothing is lost by it.
          //
          // **Docked keeps the same body**, per the issue this presentation
          // shipped in: "everything else about the docked presentation
          // matches today's form exactly" - only the positioning, the sizing
          // and the modality below it are its own.
          className={`${
            onAPage
              ? 'fixed z-floating flex flex-col overflow-hidden bg-surface left-[var(--edge-left)] right-[var(--edge-right)] top-[var(--edge-top)] bottom-[calc(var(--phone-bar-h,0px)+var(--edge-bottom))]'
              : docked
              ? 'fixed z-floating right-0 top-0 flex h-full flex-col overflow-hidden rounded-l-lg border border-shade/10 bg-surface p-5 shadow-lg'
              : 'fixed z-floating left-1/2 top-1/2 flex h-[var(--item-form-h)] max-h-[var(--item-form-max-h)] min-h-[min(18rem,var(--item-form-max-h))] w-[var(--item-form-w)] max-w-[var(--item-form-max-w)] min-w-[min(20rem,var(--item-form-max-w))] -translate-x-1/2 -translate-y-1/2 flex-col resize-none overflow-hidden rounded-lg border border-shade/10 bg-surface p-5 shadow-lg sm:resize'
          }${filesOver ? ' ring-2 ring-accent' : ''}`}
          style={
            onAPage
              ? undefined
              : docked
              ? { width: `${dockedWidthPx}px` }
              : remembered
                ? {
                    width: `${remembered.width}px`,
                    height: `${remembered.height}px`,
                  }
                : undefined
          }
        >
          {docked && (
            // Dragged to resize, the same idiom the Inbox column's own edge
            // uses (`pages/Layout.tsx`) rather than the centered
            // presentation's native corner handle above - docked has one
            // edge to drag, not a corner.
            <div
              role="separator"
              aria-orientation="vertical"
              aria-label="Resize the form"
              onPointerDown={takeDockHandle}
              className="absolute inset-y-0 left-0 z-10 w-2 cursor-col-resize touch-none"
            />
          )}
          {/* The account-wide choice between this presentation and the
              centered one, switched from the form itself ("Let the item's
              form dock to the side of the screen instead of opening as a
              dialog", issue 481). Its own row above the title rather than
              floated over a corner, which the title box below would
              otherwise run under - full width, like the row it sits above. */}
          {onAPage ? (
            // The way out on the left (Close, or Cancel once something changed), how many changes in the middle, and
            // Save once there is something to save. ⋯ holds what the desk's tabs hold, and stays beside Save.
            <div className="flex min-h-14 shrink-0 items-center justify-between gap-1 border-b border-shade/10 px-2">
              {tab !== 'item' ? (
                <button type="button" onClick={() => setTab('item')} className="min-h-11 shrink-0 px-2 text-base text-ink-soft">
                  ‹ Item
                </button>
              ) : pageChanged ? (
                <button type="button" disabled={saving} onClick={stopEditing} className="min-h-11 shrink-0 px-2 text-base text-ink-soft disabled:opacity-50">
                  Cancel
                </button>
              ) : (
                <Dialog.Close className="min-h-11 shrink-0 px-2 text-base text-ink-soft">Close</Dialog.Close>
              )}
              <span className="min-w-0 flex-1 truncate text-center text-sm text-ink-faint">
                {pageChanged ? (changeCount === 1 ? '1 change' : `${changeCount} changes`) : tab !== 'item' ? TAB_NAMES[tab] : ''}
              </span>
              {pageChanged && (
                <button
                  type="button"
                  disabled={!item || saving || tooLong}
                  onClick={() => void save()}
                  className="milled min-h-10 shrink-0 rounded-md bg-accent px-4 text-base font-medium text-on-accent hover:bg-accent-hover disabled:opacity-50"
                >
                  Save
                </button>
              )}
              <DropdownMenu.Root>
                <DropdownMenu.Trigger aria-label="More" className="min-h-11 min-w-11 shrink-0 px-2 text-xl text-ink-soft">
                  ⋯
                </DropdownMenu.Trigger>
                <MenuContent>
                  {TABS.filter((which) => which !== 'item').map((which) => (
                    <DropdownMenu.Item key={which} onSelect={() => setTab(which)} className={menuItemClass}>
                      {TAB_NAMES[which]}
                      {which === 'attachments' && anyFiles ? ` (${fileCount})` : ''}
                    </DropdownMenu.Item>
                  ))}
                  {filedOnAPanel && (
                    <DropdownMenu.Item onSelect={copyLink} className={menuItemClass}>
                      Copy link
                    </DropdownMenu.Item>
                  )}
                </MenuContent>
              </DropdownMenu.Root>
            </div>
          ) : (
            <div className="flex shrink-0 items-center justify-end gap-2">
              {filedOnAPanel && (
                <button type="button" onClick={copyLink} className={headerButtonClass}>
                  Copy link
                </button>
              )}
              <button
                type="button"
                disabled={saving}
                onClick={() => void togglePresentation()}
                className={headerButtonClass}
              >
                {chosenDocked ? 'Center' : 'Dock'}
              </button>
              {docked && (
                // Nothing to save and nothing to discard: each field was written
                // as it was left (`commitFields`), and closing keeps whatever is
                // still in a box. In the top row rather than a row of its own at
                // the foot, which held nothing else.
                <Dialog.Close className={headerButtonClass}>Close</Dialog.Close>
              )}
            </div>
          )}

          {/* Said rather than shown. A dialog has to name itself, and this one
              is opened by a row whose label is now the title box directly under
              it - so drawing it would put the same words on the form twice,
              which is the duplicate capture writing the title removed. Read
              from the stored item rather than from the boxes, so it holds still
              while a new title is being typed under it. */}
          <Dialog.Title className="sr-only">{item ? itemLabel(item) : 'Item'}</Dialog.Title>

          {!item ? (
            <p role="alert" className={`pt-3 text-sm text-ink-soft${onAPage ? ' px-4' : ''}`}>
              {isLoading || readingFinished || refreshingFinished || (arriving && isFetching)
                ? 'Opening…'
                : finishedNeedsAConnection
                  ? 'That item needs a connection to open. Go online to see it.'
                  : finishedUnread
                    ? 'That item could not be looked up. Try opening it again.'
                    : 'That item is not here any more.'}
            </p>
          ) : (
            draft && (
              // `overflow-y-auto` is the fallback the body below otherwise has
              // none of: title and the banner both refuse to shrink
              // (`shrink-0`), so a short dialog with a tall banner could
              // squeeze the region to nothing with no way to scroll it into
              // view (found in review). `-mx-1 … px-1` is
              // the same trick the region it replaces already needed:
              // `overflow-y-auto` computes `overflow-x` as non-`visible` too,
              // which would otherwise clip a flush `w-full` child's own
              // `focus:ring-2`.
              <div
                className={
                  onAPage
                    ? 'flex min-h-0 flex-1 flex-col overflow-y-auto px-4 pb-4 pt-3'
                    : '-mx-1 mt-4 flex min-h-0 flex-1 flex-col overflow-y-auto px-1'
                }
              >
                <label className="block shrink-0 text-xs font-semibold uppercase tracking-wide text-ink-faint">
                  <span className={onAPage ? 'sr-only' : undefined}>Title</span>
                  {onAPage ? (
                    // A phone wraps a long title. It is still one line of text, since every list draws it as one. The box is as
                    // tall as the unseen copy of the text beside it in the same cell.
                    <span
                      data-title-copy={draft.title}
                      className="grid text-xl font-semibold normal-case leading-7 tracking-normal after:invisible after:whitespace-pre-wrap after:py-1 after:[grid-area:1/1] after:[overflow-wrap:anywhere] after:content-[attr(data-title-copy)_'_']"
                    >
                      <textarea
                        rows={1}
                        enterKeyHint="done"
                        disabled={saving}
                        value={draft.title}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') e.preventDefault();
                        }}
                        onChange={(e) => {
                          // A pasted line break is a space; the caret stays where it was.
                          const box = e.target;
                          const title = box.value.replace(/\r\n|\r|\n/g, ' ');
                          if (title !== box.value) {
                            const at = box.selectionStart;
                            box.value = title;
                            box.setSelectionRange(at, at);
                          }
                          setDraft({ ...draft, title });
                        }}
                        className="w-full resize-none overflow-hidden border-0 bg-transparent px-0 py-1 text-ink outline-none [grid-area:1/1] [overflow-wrap:anywhere]"
                      />
                    </span>
                  ) : (
                    <input
                      autoFocus={!(openedQuietly && docked)}
                      // Both boxes are closed while a save is in flight, for the
                      // reason Cancel and Save are: what is sent is worked out
                      // before the round trip, so a keystroke landing during it
                      // would be typed into a draft nobody is going to read and
                      // lost when the form closes.
                      disabled={saving}
                      value={draft.title}
                      onChange={(e) => setDraft({ ...draft, title: e.target.value })}
                      onBlur={() => {
                        if (docked) void commitFields(['title']);
                      }}
                      className="mt-1 w-full rounded-md border border-shade/10 bg-field px-3 py-2 text-sm font-normal normal-case tracking-normal text-ink outline-none focus:border-accent focus:ring-2 focus:ring-accent-soft/40"
                    />
                  )}
                </label>

                {/* The Next action, one line directly under the title: written as the title is
                    (at once docked, on Save otherwise), emptied to clear it. */}
                <label className="mt-3 block shrink-0 text-xs font-semibold uppercase tracking-wide text-ink-faint">
                  <span className={onAPage ? 'sr-only' : undefined}>Next action</span>
                  <input
                    disabled={saving}
                    maxLength={NEXT_ACTION_LENGTH}
                    placeholder="What happens next"
                    value={draft.nextAction}
                    onChange={(e) => setDraft({ ...draft, nextAction: e.target.value })}
                    onBlur={() => {
                      if (docked) void commitFields(['nextAction']);
                    }}
                    className={
                      onAPage
                        ? 'w-full border-0 bg-transparent px-0 py-1 text-base font-normal normal-case tracking-normal text-ink outline-none placeholder:text-ink-faint'
                        : 'mt-1 w-full rounded-md border border-shade/10 bg-field px-3 py-2 text-sm font-normal normal-case tracking-normal text-ink outline-none focus:border-accent focus:ring-2 focus:ring-accent-soft/40'
                    }
                  />
                </label>

                {/* Where this came from and every way back to it, each address once ("Item form: a story links to its article twice, and a phone
                    wastes space above the text…", issue 2478). Above the tabs so it shows on all of them. */}
                <SourceLines lines={sourceLines} />

                {/* The tabs: the form, its files ("Give an Item's
                    attachments a tab of their own", issue 1410), its technical
                    record ("Give the item's form more room, and put clutter
                    out of the way", issue 480), its parents and children
                    (issue 1825) and the suggestions Cockpit made on it (issue
                    690). The
                    form's panel stays mounted while another shows, only
                    hidden, so the editor and whatever is half typed are still
                    there when the person comes back. */}
                {/* A phone's page has no strip of tabs: the others open from ⋯ in its header, and ‹ Item comes back (issue 2330). */}
                {!onAPage && (
                  <div
                    role="tablist"
                    aria-label="Item"
                    className="mt-3 flex shrink-0 gap-4 border-b border-shade/10"
                    onKeyDown={(e) => {
                      if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
                      e.preventDefault();
                      const at = TABS.indexOf(tab);
                      const next = TABS[(at + (e.key === 'ArrowRight' ? 1 : TABS.length - 1)) % TABS.length]!;
                      setTab(next);
                      document.getElementById(`${formId}-${next}-tab`)?.focus();
                    }}
                  >
                    {TABS.map((which) => (
                      <button
                        key={which}
                        id={`${formId}-${which}-tab`}
                        type="button"
                        role="tab"
                        aria-selected={tab === which}
                        aria-controls={tab === which ? `${formId}-${which}` : undefined}
                        tabIndex={tab === which ? 0 : -1}
                        onClick={() => setTab(which)}
                        className={`-mb-px shrink-0 whitespace-nowrap border-b-2 px-1 pb-1.5 text-sm font-medium ${
                          tab === which
                            ? 'border-accent text-ink'
                            : 'border-transparent text-ink-faint hover:text-ink'
                        }`}
                      >
                        {TAB_NAMES[which]}
                        {/* Titled with how many, as the POC's (issue 1825). */}
                        {which === 'relations' && item && (
                          <Suspense fallback={null}>
                            <RelationCount workspaceId={workspaceId} item={item} />
                          </Suspense>
                        )}
                        {which === 'attachments' && anyFiles && (
                          <>
                            {' '}
                            <span className="ml-0.5 text-xs text-ink-faint">{fileCount}</span>
                          </>
                        )}
                      </button>
                    ))}
                  </div>
                )}

                <div
                  role="tabpanel"
                  id={`${formId}-item`}
                  {...panelNamed('item')}
                  className={
                    tab === 'item' ? `flex flex-1 flex-col${onAPage ? '' : ' min-h-0'}` : 'hidden'
                  }
                >
                  {/* Said once, where the surprise is, and only where Cockpit
                      changed the title or description: the rest is in the
                      last tab ("Show what Cockpit changed on the item
                      itself", issue 690). */}
                  {cockpit.note && (
                    <p className="mt-2 shrink-0 text-xs text-ink-faint">
                      {cockpit.note.words} ·{' '}
                      <button
                        type="button"
                        onClick={() => setTab('changes')}
                        className="text-accent-deep underline"
                      >
                        See suggestions
                      </button>
                    </p>
                  )}
                  {/* Readings and duplicates both need a decision, so both sit
                    in one banner directly under the title rather than being
                    buried below attachments ("Give the item's form more
                    room, and put clutter out of the way", issue 480). Drawn
                    only where there is a decision to make - neither shows no
                    banner at all. */}
                  {(openReadings || saidAgain.length > 0) && (
                    // Tall enough for one pair's two cards and Keep both without a scrollbar of its own (issue 1451); on a page the cards stack, and the page scrolls instead.
                    <div className={`mt-3 flex shrink-0 flex-col gap-3 overflow-y-auto rounded-md border border-accent-soft/40 bg-accent-tint/50 p-3 ${saidAgain.length > 0 ? 'md:max-h-80' : 'max-h-48'}`}>
                      {/* The other ways this note could genuinely be read,
                        offered beside the one already sitting in the two
                        boxes above ("Offer the other readings when a
                        captured note says two things", issue 297). Taking one
                        only fills the boxes - it still has to be saved, the
                        same as typing it in by hand would. */}
                      {openReadings && (
                        <div>
                          <p className="text-xs font-semibold uppercase tracking-wide text-ink-faint">
                            Reads more than one way
                          </p>
                          <div className="mt-1 flex flex-col gap-1.5">
                            {openReadings.map((reading) => (
                              <button
                                key={reading.title}
                                type="button"
                                disabled={saving}
                                onClick={() => {
                                  descriptionIsTheirs.current = true;
                                  setDraft({
                                    ...draft,
                                    title: reading.title,
                                    description: reading.description,
                                  });
                                  setReadingPicked((was) => was + 1);
                                  // A choice, not typing: nothing else will
                                  // blur to commit it, so docked it is written
                                  // now, as one thing to undo.
                                  if (docked) void commitFields(['title', 'description']);
                                }}
                                className="rounded-md border border-shade/10 bg-surface px-3 py-2 text-left text-sm hover:border-accent hover:bg-accent-tint disabled:opacity-50"
                              >
                                <span className="block font-medium text-ink">{reading.title}</span>
                                <span className="block text-xs text-ink-faint">{reading.meaning}</span>
                              </button>
                            ))}
                          </div>
                        </div>
                      )}

                      {/* The notes this one may be saying again, each asked
                        about as a pair: keep this one, keep the other, or keep
                        both ("Flag a captured note that says what another one
                        already said", issue 407; "Choose which of two possible
                        duplicates to keep, from the warning", issue 1451).
                        Offered rather than acted on, the way a proposed Panel
                        is: nothing here merges, files or deletes anything, and
                        the two notes go on being two notes until somebody
                        decides otherwise. */}
                      {saidAgain.length > 0 && item && (
                        <div>
                          <p className="text-xs font-semibold uppercase tracking-wide text-ink-faint">
                            Possible duplicate · keep which one?
                          </p>
                          {keepWhichFailed ? (
                            <p role="alert" className="mt-1 text-sm text-over-ink">
                              The warning could not load. Reload Cockpit to try again.
                            </p>
                          ) : (
                          <WhateverTheQuestionDoes onFailure={() => setKeepWhichFailed(true)}>
                          <Suspense fallback={<div className="h-14" aria-hidden="true" />}>
                          <div className="mt-1 flex flex-col gap-3">
                            {saidAgain.map((other) => (
                              <KeepWhichNote
                                key={other.id}
                                thisNote={item}
                                other={other}
                                sourceNames={data?.sourceNames}
                                disabled={saving}
                                // The answer "this one is the copy": it goes, the other stays.
                                onKeepOther={() => keepTheOther(item, other)}
                                // The answer "the other is the copy": it goes, this form stays.
                                onKeepThis={() => dismissAsDuplicate(other)}
                                // Opening the other one is a change of address, so the
                                // back button comes back here (`useOpenItem`,
                                // src/itemForm.tsx) - which is what makes this a link
                                // between two notes rather than a jump out of one.
                                onOpenOther={() => openItem(other.id)}
                                // About this pair, not about either note ("Say a
                                // flagged pair is not a duplicate", issue 408) - it
                                // is drawn settled at the press, and offered undo.
                                onKeepBoth={() => settleNotADuplicate(other.id, other)}
                              />
                            ))}
                          </div>
                          </Suspense>
                          </WhateverTheQuestionDoes>
                          )}
                        </div>
                      )}
                    </div>
                  )}

                  {/* The fields, the description and the files' line stacked
                    in one column at every width, the description taking the
                    form's full width: the files have a tab of their own
                    (issue 1410), where they once had a column beside it. */}
                  <div className={`mt-4 flex flex-1 flex-col${onAPage ? '' : ' min-h-0'}`}>
                    {/* **Four cells written in the order a person reads them -
                      the short fields, the description, the Panels, then the
                      files' line - which is also the order Tab and a screen
                      reader take, so what is drawn and what is announced never
                      disagree.** The description takes whatever height is left
                      above a floor a couple of lines tall (a track of its own,
                      since a `flex-1 1 0%` box has nothing to shrink *from* and
                      a long list once left it at a genuine zero - found in
                      review, issue 480); the files' line is the fourth, an
                      implicit row, and not drawn at all with no files. */}
                    {/* On a phone each cell is as tall as what it holds, so what follows the text sits right under it. */}
                    <div
                      className={
                        onAPage
                          ? 'grid grid-cols-1 content-start gap-4'
                          : 'grid min-h-0 flex-1 grid-cols-1 grid-rows-[auto_minmax(10rem,1fr)_auto] gap-4'
                      }
                    >
                      <div className="flex min-w-0 flex-col gap-3">
                      {!onAPage && (
                        // One line at a desk, docked and modal: a choice is written at once docked, held until Save otherwise (issue 1102).
                        <ItemFormLine
                          status={pickOf(draft)}
                          stages={stageChoices}
                          statusName={statusName}
                          priority={draft.priority}
                          dueDate={draft.dueDate}
                          disabled={saving}
                          endings={endingChoices}
                          onStatus={(status) => pickStatus(status, docked)}
                          category={categoryChoice}
                          colour={colourChoice}
                          repeats={repeatChoice}
                          onPriority={(priority) => {
                            setDraft({ ...draft, priority });
                            if (docked) void commitFields(['priority']);
                          }}
                          onDueDate={(dueDate) => {
                            setDraft({ ...draft, dueDate });
                            if (docked) void commitFields(['dueDate']);
                          }}
                          wait={waitChoice}
                          onStopWaiting={stopWaiting}
                          onAttach={() => attachmentInputRef.current?.click()}
                          email={emailButton}
                          split={splitAndRewrite}
                        />
                      )}
                      {onAPage && chipsFailed && (
                        <p role="alert" className="text-sm text-over-ink">
                          The fields could not load. Reload Cockpit to try again.
                        </p>
                      )}
                      {onAPage && !chipsFailed && (
                        // Chips, one row, each opening its own picker; a choice is held in the draft until Save ("Edit an Item's status, priority and due date from chips on a phone", issue 787). Fetched only here, so a desk never loads it.
                        <WhateverTheQuestionDoes onFailure={() => setChipsFailed(true)}>
                        <Suspense fallback={<div className="h-9" aria-hidden="true" />}>
                          <ItemFormChips
                            foldTheRest={onAPage}
                            status={pickOf(draft)}
                            stages={stageChoices}
                            statusName={statusName}
                            priority={draft.priority}
                            dueDate={draft.dueDate}
                            disabled={saving}
                            endings={endingChoices}
                            onStatus={(status) => pickStatus(status, false)}
                            category={categoryChoice && { ...categoryChoice, onCategory: (category: string | null) => setDraft({ ...draft, category }) }}
                            colour={colourChoice && { ...colourChoice, onColour: (colour: Swatch | null) => setDraft({ ...draft, colour }) }}
                            repeats={repeatChoice && { ...repeatChoice, onRepeat: (repeat: { frequency: RepeatFrequency; anchorOn: string; dueDate: string } | null) => setDraft(repeatChosen(draft, repeat)) }}
                            onPriority={(priority) => setDraft({ ...draft, priority })}
                            onDueDate={(dueDate) => setDraft({ ...draft, dueDate })}
                            wait={waitChoice}
                            onStopWaiting={stopWaiting}
                            onAttach={() => attachmentInputRef.current?.click()}
                            onPhoto={() => photoInputRef.current?.click()}
                            email={emailButton}
                            split={splitAndRewrite}
                          />
                        </Suspense>
                        </WhateverTheQuestionDoes>
                      )}
                      </div>

                      {/* Formatted, with the Markdown behind it one button away
                        ("Format a description, and edit its source", issue 160).
                        The editor is fetched behind this form rather than on the
                        cold-open path, which is why this is a component and not a
                        box: the states around that fetch are the bulk of it.
                        Fills whatever height the form has, rather than shrinking
                        to fit only what it holds (issue 480). */}
                      <div
                        ref={descriptionCell}
                        className={onAPage ? 'flex min-w-0 flex-col' : 'flex min-h-0 flex-col'}
                        // Left for something outside the description - the Source
                        // toggle and the editor trade the cursor between them
                        // without leaving it.
                        onBlur={(e) => {
                          if (docked && !e.currentTarget.contains(e.relatedTarget)) {
                            void commitFields(['description']);
                          }
                        }}
                      >
                        <DescriptionBox
                          resetKey={readingPicked}
                          value={draft.description}
                          onChange={(description) => {
                            if (!onScreen.current) return;
                            if (description !== draft.description) descriptionIsTheirs.current = true;
                            setDraft({ ...draft, description });
                            // Nothing but an image put in (a drop with the
                            // cursor elsewhere) or taken back out after a
                            // failed upload changes the text with the cursor
                            // elsewhere. Docked, that is written as leaving
                            // the description would have.
                            if (docked && !descriptionCell.current?.contains(document.activeElement)) {
                              void commitFields(['description']);
                            }
                          }}
                          uploadImage={uploadImage}
                          editable={!saving}
                          onAPage={onAPage}
                          compact={docked}
                          expandable={
                            onAPage || docked
                              ? undefined
                              : {
                                  title: draft.title,
                                  status: statusName,
                                }
                          }
                          newSection={{ place: newSectionPlace(onPanels.shown, data?.panels ?? []), heading: () => momentDateLabel(new Date()) }}
                        />
                      </div>

                      {story && item && (
                        <section data-story aria-label="Story">
                          {/* A press closes the form, so it waits while that would lose something: anything held for Save, or, docked, what is still being written, a text too long or a Panel refused, whose alert already says so. */}
                          <StoryButtons
                            inTheForm
                            workspaceId={workspaceId}
                            item={item}
                            story={story}
                            openRunId={data?.agentRuns?.find((run) => run.itemId === item.id)?.id}
                            onCleared={onClose}
                            disabled={docked ? tooLong || onPanels.pending : saving || changeCount > 0}
                            settles={docked ? typedLands : undefined}
                            waitsFor={!docked && changeCount > 0 ? 'Save your changes first' : undefined}
                          />
                        </section>
                      )}

                      {/* *Split…* is on the fields line and among the chips; a page whose chips could not load has neither, so it sits under the words it takes apart (issues 1828 and 1935). */}
                      {onAPage && chipsFailed && item && !item.completedAt && (
                        <Suspense fallback={null}>
                          <ItemFormSplit workspaceId={workspaceId} item={item} unwritten={Object.keys(changing).length > 0} onSplit={onClose} buttonClass={headerButtonClass} disabled={saving} />
                        </Suspense>
                      )}

                      {/* The conversation this Item follows, from the row the Workspace
                        read carries ("Show the conversation an Item follows in its
                        form", issue 1706); none for an Item that follows none. A phone
                        page whose chips could not load also holds
                        Reply… here, or Email… where it follows none (issue 1708). */}
                      <Suspense fallback={null}>
                        <ItemFormConversation
                          item={item}
                          itemId={itemId}
                          workspaceId={workspaceId}
                          conversations={data?.conversations}
                          mailboxes={data?.mailboxes}
                          sourceNames={data?.sourceNames}
                          phoneLinks={data?.phoneLinks}
                          linked={sourceLines.flatMap((line) => line.links.map((link) => link.href))}
                          withButton={onAPage && chipsFailed}
                          disabled={saving}
                        />
                      </Suspense>

                      {/* The Panels it is filed on, each with ✕, and the search that adds more - Capture's *File on* in the Item's own Workspace (issue 1106). Docked a change is written at once with Undo; otherwise it waits for Save. */}
                      <div>
                        {onPanelsFailed ? (
                          <p role="alert" className="text-sm text-over-ink">
                            The Panels could not load. Reload Cockpit to try again.
                          </p>
                        ) : (
                          <WhateverTheQuestionDoes onFailure={() => setOnPanelsFailed(true)}>
                            <Suspense fallback={<div className="h-14" aria-hidden="true" />}>
                              <FileOnLine
                                inTheItemForm
                                where={workspaceId}
                                from={workspaceId}
                                workspaces={workspaceList?.workspaces ?? []}
                                filed={onPanels.shown.map((one) => ({ ...one, workspaceId }))}
                                disabled={saving}
                                onAdd={(option) => onPanels.add({ panelId: option.panelId, name: option.name }, option.made)}
                                onRemove={onPanels.remove}
                              />
                            </Suspense>
                          </WhateverTheQuestionDoes>
                        )}
                        {onPanels.refusal && (
                          <p role="alert" className="pt-1 text-sm text-over-ink">
                            {onPanels.refusal}
                          </p>
                        )}
                      </div>

                      {/* A screenshot, a scan or a clip the note is really about
                        ("Attach a file to an item", issue 441) - added by button
                        or drag-and-drop, drawn as a chip, opened or downloaded by
                        a click on it. */}
                      {(anyFiles || attachmentError || filesOver) && (
                        <div role="group" aria-label="Attachments">
                          {/* Dropped on, a file is attached by the form's own
                              drop, which takes one anywhere outside the
                              description text ("Embed an image inline in an
                              item's description", issue 442). */}
                          <div
                            className={`flex flex-wrap items-center gap-1.5 rounded-md ${
                              filesOver ? 'border border-dashed border-accent bg-accent-tint px-3 py-2' : ''
                            }`}
                          >
                            {!anyFiles && filesOver && <p className="text-sm text-ink-faint">Drop to attach</p>}
                            {attachments.slice(0, FILES_ON_THE_LINE).map((attachment) => (
                              <a
                                key={attachment.id}
                                href={attachmentUrl(attachment.id)}
                                target="_blank"
                                rel="noreferrer"
                                title={attachment.filename}
                                className="flex h-7 w-7 shrink-0 items-center justify-center overflow-hidden rounded border border-shade/10 bg-field hover:border-accent"
                              >
                                {attachment.contentType.startsWith('image/') ? (
                                  <img src={attachmentUrl(attachment.id)} alt={attachment.filename} className="h-full w-full object-cover" />
                                ) : (
                                  <>
                                    <span className="text-sm" aria-hidden="true">
                                      📄
                                    </span>
                                    <span className="sr-only">{attachment.filename}</span>
                                  </>
                                )}
                              </a>
                            ))}
                            {pendingAttachments.length > 0 && <span className="text-xs text-ink-faint">Attaching…</span>}
                            {anyFiles && (
                              <button
                                type="button"
                                onClick={() => setTab('attachments')}
                                className="ml-1 text-sm text-accent-deep hover:underline"
                              >
                                {fileCount === 1 ? '1 attachment' : `${fileCount} attachments`} <span aria-hidden="true">→</span>
                              </button>
                            )}
                          </div>
                          {attachmentError && (
                            <p role="alert" className="mt-1 text-sm text-over-ink">
                              {attachmentError}
                            </p>
                          )}
                        </div>
                      )}
                    </div>
                    {/* The one file picker, here so + Attach on the line, the chips and the Attachments tab's + Add all open it whichever tab is showing. */}
                    <input
                      ref={attachmentInputRef}
                      type="file"
                      multiple
                      aria-label="Files to attach"
                      className="hidden"
                      onChange={(e) => {
                        if (e.target.files && e.target.files.length > 0) {
                          void attachFiles(e.target.files);
                        }
                        e.target.value = '';
                      }}
                    />
                    <input
                      ref={photoInputRef}
                      type="file"
                      accept="image/*"
                      multiple
                      aria-label="Photos to attach"
                      className="hidden"
                      onChange={(e) => {
                        if (e.target.files && e.target.files.length > 0) {
                          void attachFiles(e.target.files);
                        }
                        e.target.value = '';
                      }}
                    />
                  </div>
                </div>

                {tab === 'attachments' && (
                  // Every file as its chip, then the ways to add one; a drop or a paste anywhere on the form does the same, whichever tab is open ("Give an Item's attachments a tab of their own", issue 1410).
                  <div
                    role="tabpanel"
                    id={`${formId}-attachments`}
                    {...panelNamed('attachments')}
                    className="mt-4 min-h-0 flex-1 overflow-y-auto"
                  >
                    <div
                      className={`flex flex-col gap-1.5 rounded-md border border-dashed px-3 py-2 ${
                        filesOver ? 'border-accent bg-accent-tint' : 'border-shade/10'
                      }`}
                    >
                      {attachmentChips}
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          disabled={saving}
                          onClick={() => attachmentInputRef.current?.click()}
                          className="rounded-md border border-shade/10 px-3 py-1.5 text-sm text-ink-soft hover:border-accent hover:bg-accent-tint disabled:opacity-50"
                        >
                          + Add
                        </button>
                        <button
                          type="button"
                          disabled={saving}
                          onClick={() => photoInputRef.current?.click()}
                          className="rounded-md border border-shade/10 px-3 py-1.5 text-sm text-ink-soft hover:border-accent hover:bg-accent-tint disabled:opacity-50 sm:hidden"
                        >
                          + Photo
                        </button>
                        <span className="text-sm text-ink-faint">or drop, or paste</span>
                      </div>
                    </div>
                    {attachmentError && (
                      <p role="alert" className="mt-1 text-sm text-over-ink">
                        {attachmentError}
                      </p>
                    )}
                  </div>
                )}

                {tab === 'relations' && item && (
                  <div
                    role="tabpanel"
                    id={`${formId}-relations`}
                    {...panelNamed('relations')}
                    className="mt-4 min-h-0 flex-1 overflow-y-auto"
                  >
                    <Suspense fallback={null}>
                      <ItemRelationsTab workspaceId={workspaceId} item={item} />
                    </Suspense>
                  </div>
                )}

                {tab === 'details' && (
                  <div
                    role="tabpanel"
                    id={`${formId}-details`}
                    {...panelNamed('details')}
                    className="mt-4 min-h-0 flex-1 overflow-y-auto"
                  >
                    <dl className="flex flex-col gap-4 text-sm">
                      {item.capturedMessage && (
                        <div>
                          <dt className="text-xs font-semibold uppercase tracking-wide text-ink-faint">
                            Captured message
                          </dt>
                          {/* A record, not a control: it can never be edited,
                              so there is no box to put a cursor in. */}
                          <dd className="mt-1 whitespace-pre-wrap text-ink-soft">
                            {item.capturedMessage}
                          </dd>
                        </div>
                      )}
                      {/* Each note added since, under the captured message and
                          never in it (issue 1640): a record too, oldest first. */}
                      {additions.map((addition) => (
                        <div key={addition.id}>
                          <dt className="text-xs font-semibold uppercase tracking-wide text-ink-faint">
                            {/* Words a Merge brought in name the Item they came from (issue 2090). */}
                            {addition.fromItemId ? `Added from ${addition.fromTitle?.trim() || 'a merged item'}` : `Added ${addedLabel(addition.createdAt, item.createdAt)}`}
                          </dt>
                          <dd className="mt-1 whitespace-pre-wrap text-ink-soft">{addition.message}</dd>
                        </div>
                      ))}
                      <div>
                        <dt className="text-xs font-semibold uppercase tracking-wide text-ink-faint">
                          Source
                        </dt>
                        <dd className="mt-1 text-ink-soft">
                          {capturingApp(item) ??
                            (item.source === 'internal' ? 'Cockpit' : sourceNamed(data?.sourceNames, item.source))}
                          {item.sender && !capturingApp(item) ? ` - ${item.sender}` : ''}
                        </dd>
                      </div>
                      <div>
                        <dt className="text-xs font-semibold uppercase tracking-wide text-ink-faint">
                          ID
                        </dt>
                        {/* The item's own id, in full - what a rewrite-history
                            row identifies this item by, since its title is the
                            very thing a rewrite changes ("See the history of
                            what Cockpit proposed for the Inbox's items", issue
                            444). */}
                        <dd className="mt-1 flex items-center gap-2">
                          <code className="min-w-0 flex-1 truncate rounded bg-shade/5 px-1.5 py-0.5 font-mono text-sm text-ink-soft">
                            {item.id}
                          </code>
                          <button
                            type="button"
                            onClick={() => void navigator.clipboard.writeText(item.id).catch(() => {})}
                            className="shrink-0 rounded-md border border-shade/10 px-2 py-1 text-sm text-ink-faint hover:border-accent hover:bg-accent-tint hover:text-accent-deep"
                          >
                            Copy
                          </button>
                        </dd>
                      </div>
                      <div>
                        <dt className="text-xs font-semibold uppercase tracking-wide text-ink-faint">
                          Created
                        </dt>
                        <dd className="mt-1 text-ink-soft">
                          {dateTimeLabel(item.createdAt)}
                        </dd>
                      </div>
                      <div>
                        <dt className="text-xs font-semibold uppercase tracking-wide text-ink-faint">
                          Last changed
                        </dt>
                        <dd className="mt-1 text-ink-soft">
                          {dateTimeLabel(item.updatedAt)}
                        </dd>
                      </div>
                    </dl>
                  </div>
                )}

                {tab === 'changes' && (
                  <div
                    role="tabpanel"
                    id={`${formId}-changes`}
                    {...panelNamed('changes')}
                    className="mt-4 min-h-0 flex-1 overflow-y-auto text-sm"
                  >
                    <p className="mb-3 text-ink-faint">
                      What Cockpit set or changed on this Item from what your note said, field by field, with what each was before.
                    </p>
                    <Suspense fallback={null}>
                      <WhatCockpitChangedList
                        changes={cockpit.changes}
                        error={cockpit.error}
                        loading={cockpit.loading}
                        onRetry={cockpit.retry}
                        savedByAnOlderVersion={cockpit.savedByAnOlderVersion}
                        unavailableOffline={cockpit.unavailableOffline}
                        putBackId={cockpit.putBackId}
                        onPutBack={(entry) => void rewrite.putBackRow(entry)}
                      />
                    </Suspense>
                  </div>
                )}
              </div>
            )
          )}

          {tooLong && (
            <p role="alert" className={`shrink-0 pt-3 text-sm text-over-ink${onAPage ? ' px-4' : ''}`}>
              {overCap === 'title'
                ? `A title is at most ${TITLE_LENGTH} characters.`
                : overCap === 'nextAction'
                  ? `A next action is at most ${NEXT_ACTION_LENGTH} characters.`
                  : `A description is at most ${DESCRIPTION_LIMIT.toLocaleString()} characters.`}
            </p>
          )}
          {refusal && (
            <p role="alert" className={`shrink-0 pt-3 text-sm text-over-ink${onAPage ? ' px-4' : ''}`}>
              {refusal}
            </p>
          )}

          {!onAPage && !docked && (
            <div className="flex shrink-0 items-center justify-end gap-2 pt-4">
              <div className="flex gap-2">
                <Dialog.Close
                  disabled={saving}
                  className="shrink-0 rounded-md border border-shade/10 px-3 py-1.5 text-sm text-ink-soft hover:bg-accent-tint hover:text-accent-deep disabled:opacity-50"
                >
                  Cancel
                </Dialog.Close>
                <button
                  type="button"
                  disabled={!item || saving || tooLong}
                  onClick={() => void save()}
                  className="milled shrink-0 rounded-md bg-accent px-4 py-1.5 text-sm font-medium text-on-accent hover:bg-accent-hover disabled:opacity-50"
                >
                  Save
                </button>
              </div>
            </div>
          )}
        </Dialog.Content>
      </Dialog.Portal>
      {/* A press on the phone's bottom bar with changes unsaved: asked, since leaving gives them up (issue 2330). */}
      <DeleteQuestion
        question={`Discard ${askedAbout.current === 1 ? '1 change' : `${askedAbout.current} changes`}?`}
        confirmLabel="Discard changes"
        confirmText="Discard"
        cancelText="Keep editing"
        open={asking !== null}
        onCancel={() => setAsking(null)}
        onConfirm={() => {
          const leave = asking?.leave;
          setAsking(null);
          stopEditing();
          // Given up already, so the press the bar replays leaves without asking again.
          if (pageForTheBar.current) pageForTheBar.current.changes = 0;
          leave?.();
        }}
      />
    </Dialog.Root>
  );
}

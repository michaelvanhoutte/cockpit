import {
  asNextAction,
  DEFAULT_ITEM_FORM_PRESENTATION,
  FIRST_DASHBOARD_NAME,
  FOLLOW_UP_DAYS,
  REPLY_DAYS,
  FIRST_PANEL_NAME,
  NO_CONDITIONS,
  dayOf,
  daysOnFrom,
  firstDashboardId,
  itemSchema,
  textsOfNewCapture,
  nextColor,
  offeredListIdsOf,
  panelIsAWhiteboard,
  panelTakesFilings,
  panelTakesItems,
  cardIdFor,
  cardWidthFor,
  nextCardPlace,
  reopenLanding,
  stillOpen,
  themeOf,
  type AgentRun,
  type CommandPayload,
  type Dashboard,
  type FilingCard,
  type Item,
  type Panel,
  type PanelKind,
  type Role,
  type SaveLayoutCommand,
  type Workspace,
  type WorkspaceList,
  type WorkspaceSnapshot,
} from '@cockpit/shared';
import type { BoardCard } from '@cockpit/shared/board';
import type { CommandArgs } from './api/queries';
import { endedRun } from './endedRuns';
import { mergedAhead, unmergedAhead } from './mergeDrawn';
import { onDashboard, withStagesSettled } from './stageLoss';

/**
 * A change a window makes with a request of its own rather than a command ("Show a
 * connected app or user change the moment you make it", issue 1371): the admin's
 * user changes and disconnecting a connected app. It joins the queue as it is
 * (`enqueue`'s `request`), so the saving sign and the leave-site prompt count it,
 * and the window's own chunk draws it. **An added user's `userId` is one this tab
 * made up** to tell the row apart; the server decides the real one.
 */
export type Requested =
  | { name: 'disconnect_app'; payload: { appId: string } }
  | { name: 'add_user'; payload: { userId: string; name: string; email: string } }
  | { name: 'change_user'; payload: { userId: string; name: string; role: Role } }
  | { name: 'set_user_access'; payload: { userId: string; disabled: boolean } }
  | { name: 'delete_user'; payload: { userId: string } };

/** A change the screen draws: those the queue sends, an upload, which it holds but never sends, and a window's own requests. */
export type Drawn = CommandArgs | { name: 'add_attachment'; payload: CommandPayload<'add_attachment'> } | Requested;

/**
 * What the screen shows of a change the server has not answered yet ("Show an
 * Item or filing change the moment you make it", issue 1329).
 *
 * **The Workspace as the server sent it, with the change applied to a copy.**
 * The copy the tab holds, and the one it saves on the device, are never
 * written to: a read in flight would overwrite the change, and the device
 * would keep it unconfirmed. `changeQueue.ts` decides which changes are still
 * to be drawn; this decides what each one draws.
 *
 * **Only what an Item row, a Panel, the form or the Dashboard bar shows.** What a change also does
 * on the server - ending an Item's open run (except *End Claude run*, drawn by `runEndedAhead`), withdrawing a proposal, recording
 * where it was filed - arrives with the next read.
 *
 * **A filing is the order it carries, written over the Panel's.** An order is the
 * Panel's whole arrangement afterwards, so drawing it is replacing the Panel's
 * filings with it, bar a finished Item's it leaves out, which the server keeps;
 * what a move takes the Item off is the Panels it names, else every one.
 *
 * **A Dashboard change is drawn as the server will make it** ("Show a Dashboard
 * change the moment you make it", issue 1362): a new one at the end of the bar
 * with the Panel it arrives with, a deleted one gone with its Panels, Layout and
 * filings, and a rename the name rule would refuse drawn all the same until the
 * refusal puts the old name back.
 *
 * **So is a captured note** ("Show a capture in the Inbox the moment you make it",
 * issue 1353): an Inbox row with the note as typed - the priority and due date
 * the strip chose, and none of what Cockpit makes of it - in the Workspace it was
 * captured to, or in every one while it belongs to none. It comes from the outbox
 * (`changeQueue.ts`), never from a change sent by the queue.
 *
 * **So is a Panel change** ("Show a Panel change the moment you make it", issue
 * 1363): a new Panel at the foot of its Dashboard, the settings, filter and sort
 * as saved, a deleted Panel gone with its filings, a moved Panel on the other
 * Dashboard, and an arrangement as the Layout the Dashboard has from then on
 * (which is how a Section is added). **What the server decides is not
 * predicted**: a moved Panel keeps its own name until the rename arrives with the
 * next read.
 *
 * **So is an attachment** ("Keep an attachment's chip drawn from the moment you
 * choose the file, and remove one at once", issue 1367): an uploaded file is a
 * chip on its Item as the server will read it back, and a removed one is gone. An
 * upload is held by the queue once the server has answered it, and never sent by
 * it.
 */
export function drawnAhead(snapshot: WorkspaceSnapshot, change: Drawn): WorkspaceSnapshot {
  const drawn = drawnOnce(snapshot, change);
  const touched = stagesTouchedBy(snapshot, change);
  return touched === null ? drawn : withStagesSettled(drawn, touched);
}

/**
 * The Items whose stage the store may clear inside this change ("One flow per Item", issue 1993): the ones put inside a
 * parent or taken off a Panel, and those on a Panel (or a Dashboard's Panels) that goes or is given other stages. Read from the copy before the
 * change, which still holds the Panel's filings. Null for every change that moves none.
 */
function stagesTouchedBy(snapshot: WorkspaceSnapshot, change: Drawn): ReadonlySet<string> | null {
  switch (change.name) {
    case 'put_inside':
    case 'add_children':
    case 'combine_under_new_parent':
      return new Set(change.payload.childIds);
    case 'move_item_to_panel':
    case 'remove_item_from_panel':
      return new Set([change.payload.itemId]);
    case 'delete_panel':
    case 'set_panel_stages':
      return new Set(snapshot.filings.filter((filing) => filing.panelId === change.payload.panelId).map((filing) => filing.itemId));
    case 'delete_dashboard':
      return new Set(onDashboard(snapshot, change.payload.dashboardId).itemIds);
    default:
      return null;
  }
}

/** The copy without the cards `gone` names, which it leaves alone where it holds no whiteboards. */
function withoutCards(snapshot: WorkspaceSnapshot, gone: (card: BoardCard) => boolean): WorkspaceSnapshot {
  const boards = snapshot.whiteboards;
  if (!boards || !boards.cards.some(gone)) return snapshot;
  return { ...snapshot, whiteboards: { ...boards, cards: boards.cards.filter((card) => !gone(card)) } };
}

function drawnOnce(snapshot: WorkspaceSnapshot, change: Drawn): WorkspaceSnapshot {
  switch (change.name) {
    case 'end_claude_run':
      return runEndedAhead(snapshot, change.payload);
    case 'capture_item': {
      const drawn = capturedAhead(snapshot, change.payload);
      const { follows, itemId, workspaceId, issuedAt, dueDate } = change.payload;
      // A note that follows an email is drawn following it, as the store makes it (issue 2075); one the read holds already is left.
      // Not in a Workspace's copy whose mailboxes lack the one picked: an undecided capture is drawn in every Workspace.
      const hasMailbox = snapshot.mailboxes === undefined || snapshot.mailboxes.some((one) => one.sourceAccountId === follows?.sourceAccountId);
      return follows && hasMailbox && drawn !== snapshot ? followEmailDrawn(drawn, { ...follows, itemId, workspaceId, issuedAt }, dueDate !== undefined) : drawn;
    }
    case 'append_to_item':
      return appendedAhead(snapshot, change.payload);
    case 'add_attachment': {
      const { attachmentId: id, itemId, filename, size, contentType, issuedAt: createdAt, workspaceId } = change.payload;
      // Once, whether or not a read begun before the answer already holds it.
      return workspaceId !== snapshot.workspace.id ||
        !snapshot.items.some((item) => item.id === itemId) ||
        snapshot.attachments.some((held) => held.id === id)
        ? snapshot
        : { ...snapshot, attachments: [...snapshot.attachments, { id, tenantId: snapshot.workspace.tenantId, itemId, filename, size, contentType, createdAt }] };
    }
    case 'remove_attachment': {
      if (change.payload.workspaceId !== snapshot.workspace.id) return snapshot;
      const { attachmentId, itemId } = change.payload;
      const without = { ...snapshot, attachments: snapshot.attachments.filter((held) => held.id !== attachmentId) };
      // The file that stood for its Item takes the thumbnail with it, as the server does.
      return snapshot.items.some((item) => item.id === itemId && item.thumbnailAttachmentId === attachmentId)
        ? withItem(without, itemId, { thumbnailAttachmentId: null })
        : without;
    }
    case 'set_thumbnail':
      return withItem(snapshot, change.payload.itemId, { thumbnailAttachmentId: change.payload.attachmentId });
    case 'set_done': {
      // As the server writes it: an ending named on a finished Item changes only the ending, reopening clears it, and a plain Done leaves the one a person chose (issue 1956).
      const { done, endingId, issuedAt, stageId } = change.payload;
      const held = snapshot.items.find((item) => item.id === change.payload.itemId);
      const wasFinished = !!held?.completedAt;
      // A close clears the stage and a reopen lands where the store decides, the step named or the list's first live step (issue 2136); an open Item reopened keeps its own.
      const landing =
        !done && held && wasFinished
          ? reopenLanding({
              started: held.startedAt !== null,
              named: stageId,
              lists: snapshot.stageLists ?? [],
              offeredListIds: offeredListIdsOf(
                snapshot.filings
                  .filter((filing) => filing.itemId === held.id)
                  .flatMap((filing) => snapshot.panels.filter((panel) => panel.id === filing.panelId))
                  .map((panel) => ({ kind: panel.kind, stageListId: panel.stageListId ?? null })),
              ),
              inside: (snapshot.children ?? []).some((row) => row.childId === held.id),
            })
          : null;
      const finished = withItem(snapshot, change.payload.itemId, {
        completedAt: !done ? null : endingId !== undefined && wasFinished ? held!.completedAt : issuedAt,
        endingId: !done ? null : (endingId ?? (wasFinished ? (held?.endingId ?? null) : null)),
        ...(done ? { stageId: null } : landing ? { stageId: landing.stageId, startedAt: landing.started ? (held!.startedAt ?? issuedAt) : held!.startedAt } : {}),
      });
      return children ? children.done(snapshot, finished, change.payload) : finished;
    }
    case 'set_started': {
      const { itemId, started, stageId, issuedAt } = change.payload;
      const held = snapshot.items.find((item) => item.id === itemId);
      return withItem(snapshot, itemId, {
        // Kept from when it first started, as the server keeps it.
        startedAt: started ? (held?.startedAt ?? issuedAt) : null,
        // A stage named is drawn at once, none named keeps it, To do drops it ("Board view: an Item's step in a process can't be recorded", issue 1895).
        stageId: started ? (stageId === undefined ? (held?.startedAt ? (held.stageId ?? null) : null) : stageId) : null,
        // A wait is left as it is ("Board view: setting an Item waiting takes it out of In progress", issue 1893).
      });
    }
    case 'wait_for_reply':
      return waitDrawn(snapshot, change.payload);
    // The account's Follow-ups numbers, which every Workspace carries, so a Stop waiting or a wait made straight after
    // sends the number just chosen ("Waiting for reply: ending a wait… leaves the wrong due date", issue 1952).
    case 'set_follow_up_days':
      return { ...snapshot, followUpDays: change.payload.days };
    case 'set_reply_days':
      return { ...snapshot, replyDays: change.payload.days };
    // A hint settled: the account's guides carry its row at once, so it does not show again on this device while the
    // change is in flight. The first settle of a guide stands, as the store keeps it.
    case 'settle_guide': {
      const { name, how, issuedAt } = change.payload;
      if (snapshot.guides?.some((guide) => guide.name === name)) return snapshot;
      return { ...snapshot, guides: [...(snapshot.guides ?? []), { name, how, settledAt: issuedAt }] };
    }
    case 'stop_waiting': {
      // Due the reply delay after the day it was made on, where the change carries one (issue 1952); else the date
      // stays. Nothing moves on an Item not waiting, as the server writes nothing for one.
      const { itemId, replyDays, issuedAt } = change.payload;
      if (!snapshot.items.find((item) => item.id === itemId)?.waitingSince) return snapshot;
      return withItem(snapshot, itemId, {
        waitingSince: null,
        ...(replyDays !== undefined && { dueDate: daysOnFrom(dayOf(new Date(issuedAt)), replyDays) }),
      });
    }
    case 'stop_following': {
      // The row loses its email line and its wait at once, the status and due date staying, as the server writes it.
      const { itemId } = change.payload;
      const held = snapshot.conversations?.some((conversation) => conversation.itemId === itemId);
      const waiting = snapshot.items.find((item) => item.id === itemId)?.waitingSince;
      if (!held && !waiting) return snapshot;
      const ended = waiting ? withItem(snapshot, itemId, { waitingSince: null }) : snapshot;
      return held ? { ...ended, conversations: snapshot.conversations!.filter((conversation) => conversation.itemId !== itemId) } : ended;
    }
    case 'follow_email':
      return followEmailDrawn(snapshot, change.payload);
    case 'set_priority':
      return withItem(snapshot, change.payload.itemId, { priority: change.payload.priority });
    case 'set_due_date': {
      // A repeating Item's schedule moves with its due date, as the store does; clearing the date leaves it where it was.
      const { itemId, dueDate } = change.payload;
      const repeats = snapshot.items.find((item) => item.id === itemId)?.repeatFrequency;
      return withItem(snapshot, itemId, repeats && dueDate !== null ? { dueDate, repeatAnchorOn: dueDate } : { dueDate });
    }
    case 'set_item_category':
      return withItem(snapshot, change.payload.itemId, { category: change.payload.category });
    case 'set_item_colour':
      return withItem(snapshot, change.payload.itemId, { colour: change.payload.colour });
    case 'set_repeat': {
      // The Item's own schedule, drawn on its row and chip at once; the next Item is not predicted: it comes with the read after the finish
      // ("Recurring items: there is no way to make an Item repeat from the Item itself", issue 2234). It counts from the due date, or the day it was made to repeat, and keeps the day it had.
      const { itemId, repeat, issuedAt } = change.payload;
      const held = snapshot.items.find((item) => item.id === itemId);
      if (!held) return snapshot;
      return withItem(
        snapshot,
        itemId,
        repeat === null
          ? { repeatFrequency: null, repeatAnchorOn: null, repeatTimeZone: null }
          : {
              repeatFrequency: repeat.frequency,
              // Named by the Repeats box with the due date it gives, as the store writes them together ("Repeating Items: the Repeats box shows a due date you can’t set there…", issue 2287).
              repeatAnchorOn:
                repeat.anchorOn ?? (held.repeatFrequency ? (held.repeatAnchorOn ?? null) : (held.dueDate ?? dayOf(new Date(issuedAt)))),
              repeatTimeZone: repeat.timeZone,
              ...(repeat.dueDate !== undefined && { dueDate: repeat.dueDate }),
            },
      );
    }
    case 'set_title':
      return withItem(snapshot, change.payload.itemId, { title: change.payload.title });
    case 'set_description':
      return withItem(snapshot, change.payload.itemId, { description: change.payload.description });
    case 'set_next_action':
      return withItem(snapshot, change.payload.itemId, { nextAction: asNextAction(change.payload.nextAction) });
    case 'set_dismissed':
      // The Workspace read holds open Items only, so a dismissed Item is simply absent.
      // Undoing one has no copy to draw it from and waits for the next read.
      if (!change.payload.dismissed) return snapshot;
      return children
        ? children.dismissed(snapshot, change.payload.itemId)
        : { ...snapshot, items: snapshot.items.filter((item) => item.id !== change.payload.itemId) };
    case 'rate_story': {
      // The thumb on the story at once; a down takes the Item off every list as a dismissal does and an up finishes it as Done does, and the Undo of either waits for the next read ("Reading digest: thumbs up is the only quick way to mark a story read…", issue 2501).
      const { itemId, rating, bringsBack, reopens, commandId, issuedAt, workspaceId } = change.payload;
      const rated = snapshot.stories?.some((story) => story.itemId === itemId)
        ? { ...snapshot, stories: snapshot.stories.map((story) => (story.itemId === itemId ? { ...story, rating } : story)) }
        : snapshot;
      if (bringsBack !== undefined || reopens !== undefined) return rated;
      if (rating === 'up' && rated.items.some((item) => item.id === itemId && item.completedAt === null)) {
        return drawnOnce(rated, { name: 'set_done', payload: { commandId, issuedAt, workspaceId, itemId, done: true } });
      }
      if (rating !== 'down') return rated;
      return children
        ? children.dismissed(rated, itemId)
        : { ...rated, items: rated.items.filter((item) => item.id !== itemId) };
    }
    case 'set_duplicate_settled':
      return pairSettled(snapshot, change.payload);
    case 'move_item_to_panel': {
      const filed = filedAhead(snapshot, change.payload, 'move');
      // To the Inbox is out of every Item holding it too, as the server does; onto a Panel, out of the parents it names
      // (issue 1859). Each with its row gone and its counts shrunk; a copy that never fetched them has none to take out.
      const { commandId, issuedAt, workspaceId, itemId, panelId, fromParentIds } = change.payload;
      const out =
        panelId === null ? (filed.children ?? []).filter((row) => row.childId === itemId).map((row) => row.parentId) : (fromParentIds ?? []);
      const outOfParents =
        children && out.length > 0
          ? out.reduce((drawn, parentId) => children!.takenOut(drawn, { commandId, issuedAt, workspaceId, parentId, childId: itemId }), filed)
          : filed;
      // To the Inbox takes every card off too, unasked: a card files its Item (issue 2281).
      return panelId === null ? withoutCards(outOfParents, (card) => card.itemId === itemId) : outOfParents;
    }
    case 'add_item_to_panel':
      return filedAhead(snapshot, change.payload, 'add');
    case 'remove_item_from_panel':
      if (change.payload.workspaceId !== snapshot.workspace.id) return snapshot;
      // On a whiteboard the filing is the card, which comes off with it (issue 2281).
      return withoutCards(
        {
          ...snapshot,
          filings: snapshot.filings.filter(
            (filing) => !(filing.itemId === change.payload.itemId && filing.panelId === change.payload.panelId),
          ),
        },
        (card) => card.itemId === change.payload.itemId && card.panelId === change.payload.panelId && (change.payload.cardId === undefined || card.id === change.payload.cardId),
      );
    case 'add_children':
      return children ? children.put(snapshot, change.payload) : snapshot;
    case 'put_inside':
      return children ? children.putInsideInOrder(snapshot, change.payload) : snapshot;
    case 'combine_under_new_parent':
      return children ? children.combined(snapshot, change.payload) : snapshot;
    case 'merge_items':
      return mergedAhead(snapshot, change.payload);
    case 'unmerge_items':
      return unmergedAhead(snapshot, change.payload);
    case 'remove_child':
      return children ? children.takenOut(snapshot, change.payload) : snapshot;
    case 'add_dashboard':
      return dashboardAdded(snapshot, change.payload);
    case 'rename_dashboard':
      return onDashboards(snapshot, change.payload.workspaceId, (dashboards) =>
        dashboards.map((one) => (one.id === change.payload.dashboardId ? { ...one, name: change.payload.name } : one)),
      );
    case 'delete_dashboard':
      return dashboardDeleted(snapshot, change.payload);
    case 'reorder_dashboards':
      return onDashboards(snapshot, change.payload.workspaceId, (dashboards) => [
        ...change.payload.dashboardIds.flatMap((id) => dashboards.filter((one) => one.id === id)),
        // One the order never named, arrived since it was drawn: kept on the end rather than taken off the bar.
        ...dashboards.filter((one) => !change.payload.dashboardIds.includes(one.id)),
      ]);
    case 'add_panel':
      return panelAdded(snapshot, change.payload);
    case 'set_panel_settings': {
      const { name, neverPropose, columns, view, newSectionsAt, showCategories, groupedBy, cardSize } = change.payload;
      // One grouping, as the store keeps it (issue 2444): the choice where it came, else what the older switch says, and the switch to agree with it.
      const grouping = groupedBy ?? (showCategories === undefined ? undefined : showCategories ? 'category' : 'none');
      // A whiteboard's card size moves no card: only the Panel changes, and every card is drawn at its width (issue 2302).
      const set = {
        name,
        neverPropose,
        columns,
        view,
        newSectionsAt,
        showCategories: grouping === undefined ? undefined : grouping === 'category',
        groupedBy: grouping,
        cardSize,
      };
      return onPanel(snapshot, change.payload, Object.fromEntries(Object.entries(set).filter(([, value]) => value !== undefined)));
    }
    case 'set_panel_filter':
      return onPanel(snapshot, change.payload, { filter: { sets: change.payload.sets, groupBy: change.payload.groupBy } });
    case 'set_panel_colour':
      return onPanel(snapshot, change.payload, { colour: change.payload.colour });
    case 'set_panel_sort':
      return onPanel(snapshot, change.payload, { sort: change.payload.sort });
    case 'move_panel_to_dashboard':
      // Under its own name: the server renames it where the target holds one of that name, and says so with the next read.
      return onPanel(snapshot, change.payload, { dashboardId: change.payload.dashboardId });
    case 'delete_panel':
      return change.payload.workspaceId !== snapshot.workspace.id
        ? snapshot
        : {
            ...snapshot,
            panels: snapshot.panels.filter((panel) => panel.id !== change.payload.panelId),
            filings: snapshot.filings.filter((filing) => filing.panelId !== change.payload.panelId),
          };
    case 'save_layout':
      return layoutSaved(snapshot, change.payload);
    case 'create_workspace':
      // A Workspace arrives with its first Dashboard and that Dashboard's Panel,
      // which `noSnapshotYet` below holds. **Only over a Workspace with no
      // Dashboard**: a read of a real one holds them already, and one the tab
      // deleted since must not come back until the list is read.
      return snapshot.dashboards.length > 0
        ? snapshot
        : dashboardAdded(snapshot, {
            workspaceId: change.payload.workspaceId,
            dashboardId: firstDashboardId(change.payload.workspaceId),
            panelId: change.payload.panelId,
            name: FIRST_DASHBOARD_NAME,
          });
    default:
      // A whiteboard's own changes and a Panel's stages, drawn by their chunks once fetched (`drawInChunkWith`).
      return [...inChunks].reduce((drawn, draw) => draw(drawn, change), snapshot);
  }
}

/**
 * How the changes a lazy chunk makes are drawn ahead, set by that chunk when it
 * is fetched: a whiteboard's own (placing, moving and taking off cards;
 * drawing, moving and changing boxes, `whiteboard/boardDrawn.ts`) and a
 * Panel's stages (`stagesDrawn.ts`, Panel settings'). None is made before
 * then. Each returns a change it does not draw as it found it.
 */
const inChunks = new Set<(snapshot: WorkspaceSnapshot, change: Drawn) => WorkspaceSnapshot>();
export function drawInChunkWith(drawer: (snapshot: WorkspaceSnapshot, change: Drawn) => WorkspaceSnapshot): void {
  inChunks.add(drawer);
}

/**
 * The Workspace as the tab has it before the server has ever sent it: what the
 * add makes and nothing else ("Open a new Workspace the moment you add it",
 * issue 1366). Held in place of a read that would find nothing, and read for
 * properly once the add is answered. **The first Dashboard and Panel are in the
 * held copy itself**, because the list read that ends drawing the add can land
 * before the Workspace's own read does.
 */
export function noSnapshotYet(added: CommandArgs): WorkspaceSnapshot {
  const { workspaceId } = added.payload;
  return drawnAhead(heldBlank(workspaceId), added);
}

function heldBlank(workspaceId: string): WorkspaceSnapshot {
  return {
    workspace: { id: workspaceId, tenantId: '', name: '', color: '', bar: '', ground: '', header: '' },
    items: [],
    dashboards: [],
    panels: [],
    layouts: [],
    filings: [],
    associations: [],
    attachments: [],
    itemFormPresentation: DEFAULT_ITEM_FORM_PRESENTATION,
    followUpDays: FOLLOW_UP_DAYS,
    replyDays: REPLY_DAYS,
    duplicates: [],
    agentRuns: [],
    generatedAt: new Date().toISOString(),
  };
}

/**
 * A captured note as an Inbox row, named as the server names it from the note
 * (`textsOfNewCapture`): its words for the title, the note itself as the
 * description where those differ, or with no words its first file's name. What Cockpit makes of it later - a better
 * title, the readings - arrives with a read. **In the Workspace it names, or in every
 * one while it belongs to none**, and not at all where the read holds the row.
 */
function capturedAhead(snapshot: WorkspaceSnapshot, note: CommandPayload<'capture_item'>): WorkspaceSnapshot {
  const decided = note.workspaceDecided !== false;
  if ((decided && note.workspaceId !== snapshot.workspace.id) || snapshot.items.some((item) => item.id === note.itemId)) {
    return snapshot;
  }
  // Inside an Item or under a heading ("Panels: a new Item can't be added straight inside another Item or under a category
  // heading", issue 2088), as the store will make it: a parent that is not there is skipped, and a stage is kept only
  // where a Panel the note is filed on follows its list.
  const holder = note.parentId
    ? snapshot.items.find((one) => one.id === note.parentId && one.workspaceDecided && one.workspaceId === note.workspaceId)
    : undefined;
  const named = (note.panelIds ?? []).flatMap((id) => snapshot.panels.filter((panel) => panel.id === id && panelTakesFilings(panel)));
  const filedOn = named.filter(panelTakesItems);
  // A whiteboard it names files it by a card, each placed under the last as the store places it (issue 2283).
  const boardsNamed = named.filter(panelIsAWhiteboard);
  const stageIsKept =
    note.stageId !== undefined &&
    !holder &&
    filedOn.some((panel) =>
      (snapshot.stageLists ?? []).some((list) => list.id === panel.stageListId && list.stages.some((stage) => stage.id === note.stageId && !stage.deleted)),
    );
  const started = !holder && (note.stageId !== undefined ? stageIsKept : note.started === true);
  // Named as the server names it: by its words, or with none by its first file (issue 2148).
  const texts = textsOfNewCapture(note);
  const item = {
    // Nothing is read, proposed or settled yet: every field the note does not fill is null.
    ...Object.fromEntries(Object.keys(itemSchema.shape).map((field) => [field, null])),
    id: note.itemId,
    tenantId: snapshot.workspace.tenantId,
    workspaceId: note.workspaceId,
    workspaceDecided: decided || holder !== undefined,
    category: note.category ?? null,
    startedAt: started ? note.issuedAt : null,
    stageId: stageIsKept ? (note.stageId ?? null) : null,
    capturedMessage: texts.capturedMessage,
    source: 'internal',
    title: texts.title,
    description: texts.description,
    priority: note.priority ?? null,
    dueDate: note.dueDate ?? null,
    unseen: false,
    // A note just captured holds nothing ("Brainstorming: an Item can't hold other Items", issue 1825).
    childrenCount: 0,
    childrenDone: 0,
    createdAt: note.issuedAt,
    updatedAt: note.issuedAt,
  } as Item;
  const made: WorkspaceSnapshot = { ...snapshot, items: [...snapshot.items, item] };
  // At the top of each Panel it names, the rest kept below, as the store files it.
  const filed = filedOn.reduce<WorkspaceSnapshot>((drawn, panel) => {
    const held = drawn.filings.filter((filing) => filing.panelId === panel.id).sort((a, b) => a.position - b.position);
    return {
      ...drawn,
      filings: [
        ...drawn.filings.filter((filing) => filing.panelId !== panel.id),
        ...[note.itemId, ...held.map((filing) => filing.itemId)].map((itemId, position) => ({ panelId: panel.id, itemId, position })),
      ],
    };
  }, made);
  const carded = boardsNamed.reduce<WorkspaceSnapshot>((drawn, panel) => {
    const card: BoardCard = { id: cardIdFor(note.commandId, panel.id), panelId: panel.id, itemId: note.itemId, boxId: null, ...placeNextCardAhead(drawn, panel.id) };
    return { ...drawn, whiteboards: { layouts: [], boxes: [], lineKinds: [], links: [], lines: [], linkEnds: [], ...drawn.whiteboards, cards: [...(drawn.whiteboards?.cards ?? []), card] } };
  }, filed);
  if (!holder) return carded;
  // The parent's last child, and its counts grown by it; unfolded by the form that kept the note.
  const rows = carded.children ?? [];
  const last = Math.max(-1, ...rows.filter((row) => row.parentId === holder.id).map((row) => row.position));
  return withItem(
    { ...carded, children: [...rows, { parentId: holder.id, childId: note.itemId, position: last + 1 }] },
    holder.id,
    { childrenCount: (holder.childrenCount ?? 0) + 1 },
  );
}

/**
 * A note added to an Item ("Capture append: add to the Item you just captured
 * with an Add to this button", issue 1640): one more addition on its *Details*
 * tab, at the time Capture was pressed, with the priority and due date the strip
 * picked for it, if any. **Wherever the Item is drawn**, and once, whether or not
 * a read already holds it. It comes from the outbox, as a capture does, or from
 * the queue where the outbox could not keep it.
 */
function appendedAhead(snapshot: WorkspaceSnapshot, added: CommandPayload<'append_to_item'>): WorkspaceSnapshot {
  const held = snapshot.additions ?? [];
  if (!snapshot.items.some((item) => item.id === added.itemId) || held.some((one) => one.id === added.additionId)) {
    return snapshot;
  }
  const addition = {
    id: added.additionId,
    tenantId: snapshot.workspace.tenantId,
    itemId: added.itemId,
    message: added.message,
    createdAt: added.issuedAt,
  };
  const picked = {
    ...(added.priority ? { priority: added.priority } : {}),
    ...(added.dueDate ? { dueDate: added.dueDate } : {}),
  };
  return withItem({ ...snapshot, additions: [...held, addition] }, added.itemId, picked);
}

/**
 * A Claude run ended, and brought back by its Undo (issue 1770): the Item's open
 * run - or the one the change names - off the Workspace's runs, so its chip leaves
 * the row at once. **An Undo draws the run back from the one this tab ended**
 * (`endedRuns.ts`, filled by `endCommand`), since the held copy no longer holds it
 * once the end's read has landed.
 */
function runEndedAhead(
  snapshot: WorkspaceSnapshot,
  change: CommandPayload<'end_claude_run'>,
): WorkspaceSnapshot {
  const runs = snapshot.agentRuns ?? [];
  if (change.reopen) {
    const run = change.runId ? endedRun(change.runId) : undefined;
    if (!run || runs.some((one) => one.itemId === run.itemId) || !snapshot.items.some((item) => item.id === run.itemId)) {
      return snapshot;
    }
    return { ...snapshot, agentRuns: [...runs, run] };
  }
  const gone = runs.filter((run) => run.itemId === change.itemId && (change.runId === undefined || run.id === change.runId));
  if (gone.length === 0) return snapshot;
  return { ...snapshot, agentRuns: runs.filter((run) => !gone.includes(run)) };
}

/**
 * *Follow an email…* ("Mail follow-up: an existing Item can't follow an email", issue 2073): the Item follows the conversation at
 * once, with the status the server will give it - waiting, due the Follow-ups delay on, for an email you wrote, To do and not waiting, due
 * the reply delay on, for one received - and every other Item's follow of it is gone, an open one's wait ended. The mailbox's
 * connector is read off the Workspace's mailboxes; without it the line is left to the read that follows.
 */
function followEmailDrawn(
  snapshot: WorkspaceSnapshot,
  change: Omit<CommandPayload<'follow_email'>, 'commandId'>,
  /** A capture whose due date the person chose keeps it (issue 2075). */
  keepsItsDueDate = false,
): WorkspaceSnapshot {
  const { itemId, issuedAt, byYou } = change;
  const item = snapshot.items.find((one) => one.id === itemId);
  if (!item) return snapshot;
  const source = snapshot.mailboxes?.find((one) => one.sourceAccountId === change.sourceAccountId)?.connectorId;
  const conversations = snapshot.conversations ?? [];
  const taken = source === undefined ? [] : conversations.filter((one) => one.itemId !== itemId && one.source === source && one.conversationId === change.conversationId);
  const takenFrom = new Set(taken.map((one) => one.itemId));
  let drawn: WorkspaceSnapshot = {
    ...snapshot,
    items: snapshot.items.map((one) => (takenFrom.has(one.id) && one.waitingSince !== null && one.completedAt === null ? { ...one, waitingSince: null } : one)),
    conversations: [
      ...conversations.filter((one) => one.itemId !== itemId && !taken.includes(one)),
      ...(source === undefined
        ? []
        : [
            {
              itemId,
              source,
              conversationId: change.conversationId,
              link: change.link,
              lastBy: byYou ? ('you' as const) : ('them' as const),
              lastFrom: byYou ? null : change.person,
              lastAt: change.at,
              lastExcerpt: change.excerpt,
              messageCount: 1,
              startedAt: change.at,
              withWhom: change.person,
            },
          ]),
    ],
  };
  drawn = withItem(drawn, itemId, {
    waitingSince: byYou ? (item.waitingSince ?? issuedAt) : null,
    // A received email makes the Item To do, whatever it was; one you wrote leaves the status.
    ...(byYou ? {} : { startedAt: null, stageId: null }),
    ...(keepsItsDueDate ? {} : { dueDate: daysOnFrom(dayOf(new Date(issuedAt)), byYou ? snapshot.followUpDays : snapshot.replyDays) }),
  });
  return drawn;
}

/**
 * A wait for a reply as the server will hold it ("Set an Item Waiting for reply,
 * and wait again after chasing", issue 1463): waiting since the change, or since
 * the day it first started waiting, and due `days` after the day the change was
 * made on, on this device's calendar.
 */
function waitDrawn(snapshot: WorkspaceSnapshot, change: CommandPayload<'wait_for_reply'>): WorkspaceSnapshot {
  const item = snapshot.items.find((one) => one.id === change.itemId);
  if (!item) return snapshot;
  return withItem(snapshot, item.id, {
    waitingSince: item.waitingSince ?? change.issuedAt,
    dueDate: daysOnFrom(dayOf(new Date(change.issuedAt)), change.days),
  });
}

/**
 * A pair settled as not a duplicate is gone from the Workspace's pairs, and one
 * taken back is among them again ("Show a *Not a duplicate* the moment you say
 * it, and its Undo", issue 1355) - **only while both Items are still in the copy**,
 * since the server leaves out a pair it could no longer act on. A pair is one
 * whichever Item is named first, so a row flagged against two others has two to
 * settle, and the change names one.
 */
function pairSettled(snapshot: WorkspaceSnapshot, pair: CommandPayload<'set_duplicate_settled'>): WorkspaceSnapshot {
  const { workspaceId, itemId, otherItemId, settled } = pair;
  if (workspaceId !== snapshot.workspace.id) return snapshot;
  const duplicates = snapshot.duplicates.filter(
    (held) => ![[itemId, otherItemId], [otherItemId, itemId]].some(([a, b]) => held.itemId === a && held.otherItemId === b),
  );
  const bothHere = [itemId, otherItemId].every((id) => snapshot.items.some((item) => item.id === id));
  if (settled || !bothHere) return { ...snapshot, duplicates };
  return { ...snapshot, duplicates: [...duplicates, { itemId, otherItemId }] };
}

/** One Panel rewritten, in the Workspace the change names and no other. */
function onPanel(
  snapshot: WorkspaceSnapshot,
  change: { workspaceId: string; panelId: string },
  fields: Partial<Panel>,
): WorkspaceSnapshot {
  if (change.workspaceId !== snapshot.workspace.id) return snapshot;
  return { ...snapshot, panels: snapshot.panels.map((panel) => (panel.id === change.panelId ? { ...panel, ...fields } : panel)) };
}

/**
 * A Panel at the foot of its Dashboard. **Not placed in the Layout**: the board
 * draws a Panel its Layout has never heard of on a row of its own at the foot,
 * which is where the server puts it (`drawnRows`).
 */
function panelAdded(
  snapshot: WorkspaceSnapshot,
  added: { workspaceId: string; dashboardId: string; panelId: string; name: string; kind: PanelKind },
): WorkspaceSnapshot {
  if (added.workspaceId !== snapshot.workspace.id) return snapshot;
  if (snapshot.panels.some((panel) => panel.id === added.panelId)) return snapshot;
  const { tenantId } = snapshot.workspace;
  const { dashboardId, name, kind } = added;
  const panel: Panel = {
    id: added.panelId,
    tenantId,
    dashboardId,
    name,
    kind,
    neverPropose: false,
    filter: kind === 'filter' ? NO_CONDITIONS : null,
    sort: null,
    columns: null,
  };
  return { ...snapshot, panels: [...snapshot.panels, panel] };
}

/** A Dashboard's arrangement as saved: its one Layout, made where it has none. */
function layoutSaved(snapshot: WorkspaceSnapshot, saved: SaveLayoutCommand): WorkspaceSnapshot {
  if (saved.workspaceId !== snapshot.workspace.id) return snapshot;
  const own = snapshot.layouts.find((layout) => layout.dashboardId === saved.dashboardId);
  const layouts = own
    ? snapshot.layouts.map((layout) => (layout === own ? { ...layout, rows: saved.rows } : layout))
    : [...snapshot.layouts, { id: saved.layoutId, tenantId: snapshot.workspace.tenantId, dashboardId: saved.dashboardId, rows: saved.rows }];
  return { ...snapshot, layouts };
}

/** The Workspace's Dashboards rewritten, in the Workspace the change names and no other. */
function onDashboards(
  snapshot: WorkspaceSnapshot,
  workspaceId: string,
  rewrite: (dashboards: Dashboard[]) => Dashboard[],
): WorkspaceSnapshot {
  if (workspaceId !== snapshot.workspace.id) return snapshot;
  return { ...snapshot, dashboards: rewrite(snapshot.dashboards) };
}

/** A Dashboard at the end of the bar, with the one Panel of items every Dashboard arrives with. */
function dashboardAdded(
  snapshot: WorkspaceSnapshot,
  added: { workspaceId: string; dashboardId: string; panelId: string; name: string },
): WorkspaceSnapshot {
  if (added.workspaceId !== snapshot.workspace.id) return snapshot;
  if (snapshot.dashboards.some((one) => one.id === added.dashboardId)) return snapshot;
  const { tenantId } = snapshot.workspace;
  return {
    ...snapshot,
    dashboards: [...snapshot.dashboards, { id: added.dashboardId, tenantId, workspaceId: added.workspaceId, name: added.name }],
    panels: [
      ...snapshot.panels,
      {
        id: added.panelId,
        tenantId,
        dashboardId: added.dashboardId,
        name: FIRST_PANEL_NAME,
        kind: 'items',
        neverPropose: false,
        filter: null,
        sort: null,
        columns: null,
      },
    ],
  };
}

/**
 * A Dashboard gone, and its Panels, Layout and filings with it. **Not the last
 * one**: a Workspace without a Dashboard has no view, so the server refuses that
 * delete and nothing is drawn for it.
 */
function dashboardDeleted(
  snapshot: WorkspaceSnapshot,
  deleted: { workspaceId: string; dashboardId: string },
): WorkspaceSnapshot {
  if (deleted.workspaceId !== snapshot.workspace.id) return snapshot;
  if (snapshot.dashboards.length < 2 || !snapshot.dashboards.some((one) => one.id === deleted.dashboardId)) return snapshot;
  const gone = new Set(snapshot.panels.filter((panel) => panel.dashboardId === deleted.dashboardId).map((panel) => panel.id));
  return {
    ...snapshot,
    dashboards: snapshot.dashboards.filter((one) => one.id !== deleted.dashboardId),
    panels: snapshot.panels.filter((panel) => !gone.has(panel.id)),
    layouts: snapshot.layouts.filter((layout) => layout.dashboardId !== deleted.dashboardId),
    filings: snapshot.filings.filter((filing) => !gone.has(filing.panelId)),
  };
}

/**
 * An Item filed on a Panel, or - with no Panel - back in the Inbox.
 *
 * **Only in the Workspace the filing names**: an Item that belongs to none is
 * drawn in every Workspace's Inbox, and the others catch up with the read.
 */
function filedAhead(
  snapshot: WorkspaceSnapshot,
  filing: { commandId: string; workspaceId: string; itemId: string; panelId: string | null; order: string[]; fromPanelIds?: string[] | undefined; card?: FilingCard | undefined },
  how: 'move' | 'add',
): WorkspaceSnapshot {
  if (filing.workspaceId !== snapshot.workspace.id) return snapshot;
  const item = snapshot.items.find((one) => one.id === filing.itemId);
  if (!item) return snapshot;
  // Onto a whiteboard the card is the filing, as the server writes it (issue 2282): drawn in place of a Panel row.
  if (filing.panelId !== null && snapshot.panels.find((one) => one.id === filing.panelId)?.kind === 'whiteboard') return filedOnABoardAhead(snapshot, item, filing, how);
  const named = filing.panelId === null ? [] : (filing.fromPanelIds ?? []);
  const takenOff = (panelId: string) => how === 'move' && (named.length === 0 || named.includes(panelId));
  // A finished Item the order leaves out keeps its place, as the server keeps one finished more than a day ago
  // ("Open a Workspace without its finished Items", issue 1435): only a copy with the finished read merged in holds one.
  const inTheOrder = new Set(filing.order);
  const finished = new Set(snapshot.items.filter((one) => !stillOpen(one)).map((one) => one.id));
  const keptOnTheTarget = (held: { itemId: string }) => !inTheOrder.has(held.itemId) && finished.has(held.itemId);
  const kept = snapshot.filings.filter(
    (held) =>
      !(held.itemId === filing.itemId && takenOff(held.panelId)) &&
      (filing.panelId === null || held.panelId !== filing.panelId || keptOnTheTarget(held)),
  );
  const landed =
    filing.panelId === null
      ? []
      : filing.order.map((itemId, position) => ({ panelId: filing.panelId!, itemId, position }));
  // A move off a whiteboard takes the card off, as the server does: the card is the filing there (issue 2282).
  const cardsKept = how === 'move' && snapshot.whiteboards?.cards ? snapshot.whiteboards.cards.filter((card) => !(card.itemId === filing.itemId && named.includes(card.panelId))) : null;
  const filed = {
    ...snapshot,
    filings: [...kept, ...landed],
    ...(cardsKept && snapshot.whiteboards ? { whiteboards: { ...snapshot.whiteboards, cards: cardsKept } } : {}),
  };
  // Filing is what settles which Workspace an Item belongs to.
  return item.workspaceDecided === false
    ? withItem(filed, item.id, { workspaceDecided: true, workspaceId: filing.workspaceId })
    : filed;
}

/** Where the rule `nextCardPlace` puts the next card on one board of the copy, as the store works it out from that board's rows and card size (issue 2302). */
function placeNextCardAhead(snapshot: WorkspaceSnapshot, board: string): { x: number; y: number } {
  const boards = snapshot.whiteboards;
  return nextCardPlace(
    {
      cards: (boards?.cards ?? []).filter((card) => card.panelId === board),
      boxes: (boards?.boxes ?? []).filter((box) => box.panelId === board),
      lines: (boards?.lines ?? []).filter((line) => line.panelId === board),
    },
    cardWidthFor(snapshot.panels.find((panel) => panel.id === board)?.cardSize),
  );
}

/**
 * A filing onto a whiteboard, drawn as the server makes it ("Whiteboard Panels: a drop on a whiteboard always adds a card where
 * other Panels ask Move or Add", issue 2282): the card at the point named, unless the Item has one on that board already, which
 * keeps it and changes nothing at all; and, for a move, the Panels it names taken off, and the cards it has on the whiteboards among them.
 */
function filedOnABoardAhead(
  snapshot: WorkspaceSnapshot,
  item: Item,
  filing: { commandId: string; itemId: string; panelId: string | null; fromPanelIds?: string[] | undefined; card?: FilingCard | undefined },
  how: 'move' | 'add',
): WorkspaceSnapshot {
  const boards = snapshot.whiteboards;
  const board = filing.panelId!;
  if (boards?.cards.some((card) => card.panelId === board && card.itemId === filing.itemId)) return snapshot;
  const from = how === 'move' ? (filing.fromPanelIds ?? []) : [];
  // A move naming none takes it off every Panel, which is the Panels it has rows on: its cards are named by their board, never taken that way.
  const takenOff = (panelId: string) => how === 'move' && (from.length === 0 || from.includes(panelId));
  // A filing with no card of its own is named and placed as the store does, by the rule it shares (issue 2283); its point wins on the next read.
  const { cardId, boxId, x, y } = filing.card ?? {
    cardId: cardIdFor(filing.commandId, board),
    boxId: null,
    ...placeNextCardAhead(snapshot, board),
  };
  const filings = snapshot.filings.filter((held) => !(held.itemId === filing.itemId && takenOff(held.panelId)));
  const placed: BoardCard = { id: cardId, panelId: board, itemId: filing.itemId, boxId, x, y };
  const cards = [...(boards?.cards ?? []).filter((card) => !(card.itemId === filing.itemId && from.includes(card.panelId))), placed];
  const filed = { ...snapshot, filings, whiteboards: { layouts: [], boxes: [], lineKinds: [], links: [], lines: [], linkEnds: [], ...boards, cards } };
  // Filing is what settles which Workspace an Item belongs to.
  return item.workspaceDecided === false ? withItem(filed, item.id, { workspaceDecided: true, workspaceId: snapshot.workspace.id }) : filed;
}

/**
 * The changes to the list of Workspaces, drawn over it rather than over a
 * Workspace ("Show a Workspace rename, colour, delete or reorder the moment
 * you make it", issue 1365): kept drawn until a read of *the list* that began
 * after their answer lands, whichever Workspace's own read lands first. An add
 * is one of them ("Open a new Workspace the moment you add it", issue 1366).
 */
export const WORKSPACE_LIST_CHANGES: ReadonlySet<Drawn['name']> = new Set([
  'create_workspace',
  'rename_workspace',
  'set_workspace_theme',
  'delete_workspace',
  'reorder_workspaces',
]);

/**
 * The list of Workspaces as the server will have it after one more change.
 * **A colour the palette does not have is not drawn**, since the server refuses
 * it; one it has brings its other three colours, which the palette decides.
 * A rename the name rule would refuse is drawn all the same until the refusal
 * puts the old name back. **A new Workspace goes at the end in the first colour
 * no other wears**, as the server makes it; its `tenantId` is the account's, which
 * nothing here reads.
 */
function workspacesDrawnAhead(list: WorkspaceList, change: Drawn): WorkspaceList {
  const { workspaces } = list;
  const rewrite = (id: string, fields: Partial<Workspace>) => ({
    workspaces: workspaces.map((one) => (one.id === id ? { ...one, ...fields } : one)),
  });
  switch (change.name) {
    case 'create_workspace': {
      const { workspaceId: id, name } = change.payload;
      if (workspaces.some((one) => one.id === id)) return list;
      const { tint: color, bar, ground, header } = themeOf(nextColor(workspaces.map((one) => one.color)));
      return { workspaces: [...workspaces, { id, tenantId: workspaces[0]?.tenantId ?? '', name, color, bar, ground, header }] };
    }
    case 'rename_workspace':
      return rewrite(change.payload.workspaceId, { name: change.payload.name });
    case 'set_workspace_theme': {
      const { tint, bar, ground, header } = themeOf(change.payload.color);
      return tint === change.payload.color ? rewrite(change.payload.workspaceId, { color: tint, bar, ground, header }) : list;
    }
    case 'delete_workspace':
      return { workspaces: workspaces.filter((one) => one.id !== change.payload.workspaceId) };
    case 'reorder_workspaces': {
      const named = change.payload.workspaceIds;
      return {
        // One the order never named, arrived since it was drawn: kept on the end rather than taken off the strip.
        workspaces: [...named.flatMap((id) => workspaces.filter((one) => one.id === id)), ...workspaces.filter((one) => !named.includes(one.id))],
      };
    }
    default:
      return list;
  }
}

/**
 * The changes `drawnAhead` draws something for, which are the ones kept drawn
 * after their answer until a read covers them. A capture is drawn as well, but
 * the outbox sends it and the queue only holds it (`changeQueue.ts`).
 */
export const DRAWN_AHEAD: ReadonlySet<Drawn['name']> = new Set([
  ...WORKSPACE_LIST_CHANGES,
  'move_item_to_panel',
  'add_item_to_panel',
  'remove_item_from_panel',
  'add_children',
  'put_inside',
  'combine_under_new_parent',
  // A Merge into an Item and its Undo ("Merge: an Item merged into another…", issue 2090).
  'merge_items',
  'unmerge_items',
  'remove_child',
  'remove_attachment',
  'set_thumbnail',
  // An addition the outbox could not keep, sent by the queue instead (issue 1640).
  'append_to_item',
  'set_done',
  'set_started',
  'wait_for_reply',
  'stop_waiting',
  'stop_following',
  'follow_email',
  'set_follow_up_days',
  'set_reply_days',
  'settle_guide',
  'set_priority',
  'set_due_date',
  'set_item_category',
  'set_item_colour',
  'set_repeat',
  'set_title',
  'set_description',
  'set_next_action',
  'set_dismissed',
  'rate_story',
  'end_claude_run',
  'set_duplicate_settled',
  'add_dashboard',
  'rename_dashboard',
  'delete_dashboard',
  'reorder_dashboards',
  'add_panel',
  'set_panel_settings',
  'set_panel_filter',
  'set_panel_sort',
  'set_panel_colour',
  'set_panel_stages',
  'move_panel_to_dashboard',
  'delete_panel',
  'save_layout',
  'place_card',
  'move_card',
  'take_card_off',
  'draw_box',
  'move_box',
  'resize_box',
  'rename_box',
  'set_box_colour',
  'set_box_collapsed',
  'delete_box',
  // A selection removed from a board and brought back with it (issue 2058).
  'remove_from_board',
  'restore_to_board',
  // Links, line kinds and free lines ("Brainstorming: the whiteboard can't show how Items connect", issue 1831).
  'link_items',
  'set_link_kind',
  'set_link_label',
  'unlink_items',
  'add_line_kind',
  'edit_line_kind',
  'delete_line_kind',
  'draw_line',
  // A free line's end moved by its grip, and the sides its ends keep after a drag (issue 2066).
  'move_line_end',
  'hold_ends',
  // A link's end moved by its grip ("Whiteboard lines: a link ignores the dots it was drawn between…", issue 2067).
  'move_link_end',
  'set_line_label',
  'delete_line',
]);

/** The changes in the order they were made, each drawn over the one before. */
export function drawnOver(snapshot: WorkspaceSnapshot, changes: readonly Drawn[]): WorkspaceSnapshot {
  return changes.reduce(drawnAhead, snapshot);
}

/** The list of Workspaces with the changes drawn over it, in the order they were made. */
export function listDrawnOver(list: WorkspaceList, changes: readonly Drawn[]): WorkspaceList {
  return changes.reduce(workspacesDrawnAhead, list);
}

/**
 * How a change to Items held by Items is drawn ahead ("Brainstorming: an Item
 * can't hold other Items", issue 1825), set by `childrenDrawnAhead.ts` once it
 * is fetched, which a Workspace holding any such Item does on its first draw
 * (`ItemList`). Until then those changes wait for the read after them, and
 * finishing or dismissing an Item is drawn as it was before Items held Items.
 */
export interface ChildrenDrawn {
  combined: (snapshot: WorkspaceSnapshot, combine: CommandPayload<'combine_under_new_parent'>) => WorkspaceSnapshot;
  put: (snapshot: WorkspaceSnapshot, put: CommandPayload<'add_children'>) => WorkspaceSnapshot;
  putInsideInOrder: (snapshot: WorkspaceSnapshot, put: CommandPayload<'put_inside'>) => WorkspaceSnapshot;
  takenOut: (snapshot: WorkspaceSnapshot, out: CommandPayload<'remove_child'>) => WorkspaceSnapshot;
  /** `finished` is the copy with the Item already finished or reopened. */
  done: (was: WorkspaceSnapshot, finished: WorkspaceSnapshot, done: CommandPayload<'set_done'>) => WorkspaceSnapshot;
  dismissed: (snapshot: WorkspaceSnapshot, itemId: string) => WorkspaceSnapshot;
}
let children: ChildrenDrawn | null = null;
export function drawChildrenWith(drawers: ChildrenDrawn): void {
  children = drawers;
}

export function withItem(snapshot: WorkspaceSnapshot, itemId: string, fields: Partial<Item>): WorkspaceSnapshot {
  if (!snapshot.items.some((item) => item.id === itemId)) return snapshot;
  return {
    ...snapshot,
    items: snapshot.items.map((item) => (item.id === itemId ? { ...item, ...fields } : item)),
  };
}

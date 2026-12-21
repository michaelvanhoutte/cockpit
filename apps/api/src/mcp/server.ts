import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js';
import {
  CallToolRequestSchema,
  ErrorCode,
  ListToolsRequestSchema,
  McpError,
} from '@modelcontextprotocol/sdk/types.js';
import { ACCOUNT_WIDE, UNTITLED, stageChoicesOf, textsFromCapture, uuidv7, type CommandResult, type Item } from '@cockpit/shared';
import { ConflictInAccountError, NotFoundInAccountError, RefusedByAccountError, openAccount, putAttachment, type Account } from '../accounts/index.js';
import type { Env } from '../env.js';
import { enqueueCleanUp, enqueueReadingItsMeaning, enqueueRepropose, enqueueMergeRewrite } from '../jobs/enrichment.js';
import { imagesToRead } from '../jobs/capture-images.js';
import { REPORT_RUN, readReport, reportRunTool } from './report-run.js';
import { FIND_ITEMS, describeFound, findItemsTool } from './find-items.js';
import { searchItems } from './search-items.js';
import {
  DELETE_ITEM,
  NO_SUCH_ITEM,
  RESTORE_ITEM,
  deleteItemTool,
  readItemId,
  restoreItemTool,
} from './delete-item.js';
import {
  UPDATE_ITEM,
  describeUpdate,
  findStage,
  planUpdate,
  readUpdate,
  resolveUpdatePanels,
  updateItemTool,
  waitTimeZone,
  type StageFound,
} from './update-item.js';
import {
  CREATE_ITEM,
  SERVER_INSTRUCTIONS,
  createItemTool,
  readCapture,
  senderFrom,
  stepsAfterCapture,
  type ToolDefinition,
} from './create-item.js';
import {
  CREATE_WHITEBOARD,
  READ_WHITEBOARD,
  createWhiteboardTool,
  describeWhiteboard,
  describeWhiteboards,
  findDashboard,
  findWhiteboard,
  placeOf,
  readBoardName,
  readCreateWhiteboard,
  readWhiteboardTool,
} from './whiteboards.js';
import { READ_STRUCTURE, describeStructureNames, describeStructurePlace, readStructureScope, readStructureTool } from './structure.js';
import { EDIT_WORKSPACES, describeEdited as describeWorkspacesEdited, describeRefused as describeWorkspacesRefused, editWorkspacesTool, planEdit as planWorkspaceEdit, readEdit as readWorkspaceEdit } from './edit-workspaces.js';
import { EDIT_DASHBOARDS, describeEdited as describeDashboardsEdited, describeRefused as describeDashboardsRefused, editDashboardsTool, planEdit as planDashboardEdit, readEdit as readDashboardEdit } from './edit-dashboards.js';
import { EDIT_PANELS, describeEdited as describePanelsEdited, describeRefused as describePanelsRefused, editPanelsTool, planEdit as planPanelEdit, readEdit as readPanelEdit } from './edit-panels.js';
import { EDIT_WHITEBOARD, describeEdited, describeRefused, editWhiteboardTool, planEdit, readEdit } from './edit-whiteboard.js';
import { MOST_BODY_BYTES, bytesOf, describeAdded, recordFile, resolveRemovals, type FileStored, type FileToAdd } from './files.js';
import { noteCapture } from './connected-apps.js';
import { grantHolder } from './grant.js';
import { deletesOfLayout } from './layout-deletes.js';
import { MCP_PATH } from '../auth/mcp-paths.js';
import { attachmentLinkAddress, attachmentLinkKey } from '../auth/attachment-link.js';
import type { FoundPage } from '../domain/item-search.js';
import type { Trigger } from '../gateway/attempts.js';

/**
 * `/mcp`, once the OAuth library has accepted an access token made for it
 * ("Connect Claude to Cockpit, and capture an item from it", issue 599).
 *
 * **Built for every request and holding nothing between them.** The
 * Streamable HTTP transport runs stateless - no session id, plain JSON
 * answers - so any instance answers any call, and the tool list is read from
 * the account as it is now: a workspace renamed a moment ago is listed by its
 * new name on the next `tools/list`, with nothing to invalidate.
 *
 * Thirteen tools, `create_item`, `report_run` (issue 1160), `find_items`
 * (issue 1242, which reads Items), `update_item` (issue 1811, which
 * changes an Item's texts, priority, due date and status), `delete_item`
 * with `restore_item` (issue 1810, which dismiss and bring back), and
 * `read_whiteboard` with `create_whiteboard` (issue 2298, which read the
 * whiteboards and add one to a Dashboard), `edit_whiteboard` (issue 2299, which
 * arranges one, all or none), `read_structure` (issue 2312, which reads how
 * Workspaces, Dashboards and Panels are arranged), `edit_workspaces` (issue 2313, which
 * makes, renames, recolours and orders Workspaces, all or none), `edit_dashboards`
 * (issue 2314, which adds, renames and orders Dashboards and arranges their
 * Sections, all or none), `edit_panels` (issue 2315, which adds, renames, moves, sets up,
 * colours, sorts and places Panels, all or none), and no
 * resources or prompts: the server declares the tools capability alone, so a
 * client never asks for the others.
 */

/** What the library hands a protected handler, narrowed to what is read here. */
export interface ProtectedContext {
  readonly props: unknown;
  readonly auth?: { readonly token: string; readonly clientId?: string };
  waitUntil(work: Promise<unknown>): void;
}

export async function answerMcp(request: Request, env: Env, ctx: ProtectedContext): Promise<Response> {
  // **POST only.** Stateless, there is no stream to hold open for a `GET` and
  // no session for a `DELETE` to end, and the transport would otherwise answer
  // a `GET` with a stream that never closes - so both are refused here, as the
  // SDK's own stateless example refuses them.
  if (request.method !== 'POST') {
    return new Response(null, { status: 405, headers: { allow: 'POST' } });
  }

  // **Asked again on every call**, never trusted from the grant (`grant.ts`):
  // somebody deleted or disabled since they consented is nobody now. The app
  // is answered the way the library answers a token that is no good, and its
  // next refresh is refused and the grant revoked (`oauth.ts`), so it cannot
  // get access back without somebody consenting again.
  let holder: Awaited<ReturnType<typeof grantHolder>>;
  let account: Account;
  try {
    holder = await grantHolder(env, ctx.props);
    if (!holder) return tokenRefused(env);
    account = await openAccount(env, holder.accountName);
  } catch (error) {
    // The register or the account could not be read: the same logged,
    // plain answer a broken tool call gets, rather than the runtime's own.
    logged(error);
    return Response.json(
      { jsonrpc: '2.0', error: { code: ErrorCode.InternalError, message: SOMETHING_BROKE }, id: null },
      { status: 500 },
    );
  }
  const tools = cockpitTools(env, ctx, account, holder.accountName, {
    clientId: ctx.auth?.clientId ?? 'unknown',
    clientName: holder.clientName,
    grantId: grantIdOf(ctx.auth?.token),
    trigger: 'mcp',
    listed: true,
    deletesLayout: true,
  });

  const server = new Server(
    { name: 'cockpit', version: '1.0.0' },
    { capabilities: { tools: {} }, instructions: SERVER_INSTRUCTIONS },
  );
  server.setRequestHandler(ListToolsRequestSchema, async () => {
    try {
      return { tools: await tools.list() };
    } catch (error) {
      logged(error);
      throw new McpError(ErrorCode.InternalError, SOMETHING_BROKE);
    }
  });
  server.setRequestHandler(CallToolRequestSchema, async ({ params }) => {
    try {
      const said = await tools.call(params.name, params.arguments);
      return 'refusal' in said ? toolError(said.refusal) : { content: [{ type: 'text', text: said.reply }] };
    } catch (error) {
      logged(error);
      return toolError(SOMETHING_BROKE);
    }
  });

  // No `sessionIdGenerator`, which is what makes the transport stateless.
  const transport = new WebStandardStreamableHTTPServerTransport({
    enableJsonResponse: true,
    // Files ride in the call as base64, so the body may be well over the transport's 4 MiB default.
    maxRequestBodySize: MOST_BODY_BYTES,
  });
  await server.connect(transport);
  return transport.handleRequest(request);
}

/**
 * Who a tool call is from: an app connected through OAuth, or Cockpit's own
 * assistant ("Assistant: it can talk about your Items but not change them",
 * issue 2409), which calls the same tools inside the Worker.
 */
export interface ToolCaller {
  clientId: string;
  /** Shown as the sender of an Item it adds. */
  clientName: string;
  /** What the calls of a minute are counted by. */
  grantId: string;
  /** What the Claude calls an Item it adds starts are recorded under. */
  trigger: Trigger;
  /** An app the Connected apps list shows, which notes when it last added an Item. */
  listed: boolean;
  /** Whether it may delete Workspaces, Dashboards, Sections, Panels and whiteboard boxes. A connected app may; the assistant never does (`mcp/layout-deletes.ts`). */
  deletesLayout: boolean;
}

/** What a tool call comes to: its answer, or what was refused, with the Item it added where it added one. */
export type ToolSaid = { reply: string; itemId?: string } | { refusal: string; itemId?: string };

/**
 * The tools without the protocol round them, so `/mcp` and the assistant run
 * one command per change and no second path. `call` throws where something on
 * Cockpit's side broke; each caller says so in its own way.
 */
export function cockpitTools(
  env: Env,
  ctx: Pick<ProtectedContext, 'waitUntil'>,
  account: Account,
  accountName: string,
  caller: ToolCaller,
) {
  return {
    async list(): Promise<ToolDefinition[]> {
      // The Workspaces with their Panels: what each write tool names them from.
      const catalogue = await account.panelCatalogue();
      const workspaces = catalogue.map((one) => one.workspace);
      return [
        createItemTool(catalogue),
        reportRunTool(),
        findItemsTool(workspaces),
        updateItemTool(catalogue),
        deleteItemTool(),
        restoreItemTool(),
        readWhiteboardTool(),
        createWhiteboardTool(catalogue),
        editWhiteboardTool(),
        readStructureTool(),
        editWorkspacesTool(),
        editDashboardsTool(),
        editPanelsTool(),
      ];
    },
    async call(name: string, args: unknown): Promise<ToolSaid> {
      // Refused before anything is read or made, so no path of the assistant's reaches a delete.
      const deleting = caller.deletesLayout ? null : deletesOfLayout(name, args);
      if (deleting) return { refusal: deleting.told };
      switch (name) {
        case CREATE_ITEM:
          return capture(env, ctx, account, accountName, caller, args);
        case REPORT_RUN:
          return reportRun(account, caller, args);
        case FIND_ITEMS:
          return find(env, account, accountName, caller, args);
        case UPDATE_ITEM:
          return update(env, ctx, account, accountName, caller, args);
        case DELETE_ITEM:
        case RESTORE_ITEM:
          return dismiss(account, caller, name === DELETE_ITEM, args);
        case READ_WHITEBOARD:
          return readBoard(account, caller, args);
        case CREATE_WHITEBOARD:
          return createBoard(account, caller, args);
        case EDIT_WHITEBOARD:
          return editBoard(env, ctx, account, accountName, caller, args);
        case READ_STRUCTURE:
          return readStructure(account, caller, args);
        case EDIT_WORKSPACES:
          return editWorkspaces(account, caller, args);
        case EDIT_DASHBOARDS:
          return editDashboards(env, ctx, account, accountName, caller, args);
        case EDIT_PANELS:
          return editPanels(env, ctx, account, accountName, caller, args);
        default:
          return { refusal: `There is no tool called ${name}.` };
      }
    },
  };
}

/**
 * One `create_item` call: admitted, read against the account as it is now,
 * written through `capture_item` exactly as the capture page writes one, and
 * the same two jobs queued after it.
 *
 * **No idempotency, deliberately**: an app that lost the reply and asks again
 * gets a second Item, which the duplicate check flags ("Flag a captured note
 * that says what another one already said", issue 407). The only id a call
 * could be keyed on is one client's own private metadata, so ids here are
 * fresh every time.
 */
async function capture(
  env: Env,
  ctx: Pick<ProtectedContext, 'waitUntil'>,
  account: Account,
  accountName: string,
  app: ToolCaller,
  args: unknown,
): Promise<ToolSaid> {
  // Asked together: the count is the store's memory and the two reads are its
  // tables, and a call refused for being one too many has simply read for
  // nothing. Every call is counted, refused ones included.
  const [admitted, catalogue] = await Promise.all([
    account.appCaptureArrived(app.grantId, new Date().toISOString()),
    account.panelCatalogue(),
  ]);
  if (admitted === 'too-many') {
    return { refusal: 'Too many calls in the last minute. Wait a minute and try again.' };
  }

  const read = readCapture(args, catalogue);
  if (!read.ok) return { refusal: read.refusal };
  const workspaces = catalogue.map((one) => one.workspace);

  const itemId = uuidv7();
  const sender = senderFrom(app.clientName);
  // A wait counts its days on the calendar of the account's latest capture.
  const timeZone = read.wait !== undefined ? waitTimeZone(await account.recentCapturedTimeZones(), new Date()) : 'UTC';
  // Every read is behind us, so the files are put just before the store call and not before; `now` is taken after, so the commands are stamped when they are sent and not before an upload that takes seconds.
  const stored = await putFiles(env, accountName, itemId, read.files);
  const now = new Date();
  // The capture, then the steps to its status, in one call to the store: a tab
  // hears of the new item once, and what follows the capture cannot be seen
  // without it.
  const afterStatus = stepsAfterCapture(read, itemId, now.toISOString(), timeZone);
  const applied = await account.applyChanges([
    {
      name: 'capture_item',
      payload: {
        commandId: uuidv7(),
        issuedAt: now.toISOString(),
        workspaceId: read.workspaceId,
        itemId,
        message: read.message,
        ...(read.decided ? {} : { workspaceDecided: false }),
        // A title the app gave is kept: its texts start settled, so the reading proposes none (issue 1984).
        ...(read.title ? { title: read.title, titleKept: true } : {}),
        ...(read.nextAction ? { nextAction: read.nextAction } : {}),
        ...(read.priority ? { priority: read.priority } : {}),
        ...(read.dueDate ? { dueDate: read.dueDate } : {}),
        ...(read.panels.length ? { panelIds: read.panels.map((panel) => panel.id) } : {}),
        // Said by this route and by no client: the app's registered name is the
        // sender a row shows ("Show which app captured an item", issue 598), and
        // which app it was is the source's own id for it.
        capturedFrom: {
          source: 'mcp',
          sourceId: app.clientId.slice(0, 500),
          ...(sender ? { sender } : {}),
        },
      },
    },
    ...afterStatus,
    ...stored.map((file) => recordFile(file, itemId, read.workspaceId, now.toISOString())),
  ]);
  // Nothing was captured: a workspace deleted between the read above and the
  // write is the same refusal a name that matched nothing gets, so the model can retry.
  if (applied.stopped?.at === 0) {
    return {
      refusal:
        applied.stopped.because === 'missing'
          ? 'That workspace was just removed. List the tools again for the current names.'
          : applied.stopped.what,
    };
  }
  // The screenshots it attached are read with its words, unless the app gave a title, which is kept as it was (issue 2149).
  ctx.waitUntil(enqueueCleanUp(env, accountName, itemId, app.trigger, read.title ? [] : imagesToRead(stored.map((file) => ({ id: file.attachmentId, type: file.contentType })))));
  ctx.waitUntil(enqueueReadingItsMeaning(env, accountName, itemId, app.trigger));
  // What the Connected apps list says this app last did (issue 600).
  if (app.listed) ctx.waitUntil(noteCapture(env, app.grantId, new Date().toISOString()));

  // **The Item is written by now**, so nothing after this may answer as if it
  // were not: a failure would have the app try again and capture it twice.
  // The title it was written with is the message's mechanical one
  // (`textsFromCapture`), so that is the answer where the read back fails.
  const title = await account.item(itemId).then(
    (item) => item?.title ?? read.title ?? textsFromCapture(read.message).title,
    (error: unknown) => {
      logged(error);
      return read.title ?? textsFromCapture(read.message).title;
    },
  );
  const workspaceName = workspaces.find((w) => w.id === read.workspaceId)?.name ?? '';
  const where = read.panels.length
    ? `on top of ${read.panels.map((panel) => panel.place).join(' and ')} in ${workspaceName}`
    : read.decided
      ? `in the ${workspaceName} Inbox`
      : 'in every Inbox, until a workspace is chosen for it';
  const link = new URL(`/w/${encodeURIComponent(read.workspaceId)}`, env.APP_ORIGIN);
  link.searchParams.set('item', itemId);
  if (applied.stopped) {
    const filesFrom = 1 + afterStatus.length;
    const attached = applied.results.slice(filesFrom).filter((result) => result.applied).length;
    return {
      refusal: `Captured "${title}" ${where}, but ${applied.stopped.at >= filesFrom ? 'a file could not be attached' : 'a change after the capture could not be applied'}: ${applied.stopped.what}.${stored.length ? ` ${attached} of ${stored.length} files were attached.` : ''} Open it: ${link.href}`,
      itemId,
    };
  }
  return { reply: `Captured "${title}" ${where}${stored.length ? `, with ${describeAdded(stored)}` : ''}. Open it: ${link.href}`, itemId };
}

/**
 * One `find_items` call ("Find items in Cockpit by text and condition, over
 * MCP", issue 1242): admitted at its own limits, apart from capture's, read
 * against the workspaces as they are now, and answered from the account's
 * Items - the account of the grant's person and no other.
 *
 * **The count is asked before anything is read**, and a call refused for being
 * one too many reads nothing.
 */
async function find(
  env: Env,
  account: Account,
  accountName: string,
  app: { grantId: string },
  args: unknown,
): Promise<{ reply: string } | { refusal: string }> {
  const now = new Date();
  const admitted = await account.appFindArrived(app.grantId, now.toISOString());
  if (admitted === 'too-many-this-minute') {
    return { refusal: 'Too many searches in the last minute (10 a minute). Wait a minute and try again.' };
  }
  if (admitted === 'too-many-today') {
    return { refusal: 'Too many searches today (500 a day). Try again tomorrow.' };
  }

  const search = await searchItems(account, args, now);
  if ('refusal' in search) return search;
  const { found, workspaces } = search;
  return { reply: describeFound(found, workspaces, env.APP_ORIGIN, await linksToFilesOf(env, accountName, found, now)) };
}

/**
 * The links that open the files of a page's Items for an hour without signing
 * in ("Give attachment links with found items, over MCP", issue 1244): the same
 * sealed links the send to Cowork or Claude Code mints (`auth/attachment-link.ts`),
 * by file id. **None where the environment has no sealing key**, which leaves
 * the reply naming files only. The files are those just read from this account
 * for this page, so none needs checking again.
 */
async function linksToFilesOf(
  env: Env,
  accountName: string,
  page: FoundPage,
  now: Date,
): Promise<Record<string, string>> {
  const key = await attachmentLinkKey(env.CONNECTOR_CREDENTIAL_KEY);
  if (!key) return {};
  const links: Record<string, string> = {};
  for (const { attachments } of page.items) {
    for (const { id } of attachments) {
      links[id] = await attachmentLinkAddress(key, { accountName, attachmentId: id }, now, env.APP_ORIGIN);
    }
  }
  return links;
}

/**
 * One `report_run` call (issue 1160): admitted at the rate capture is, read,
 * and written through `report_claude_run`, which finds the Run and refuses one
 * that is unknown, another account's (this account's store cannot see it) or
 * ended, in the same words for each.
 */
async function reportRun(
  account: Account,
  app: { grantId: string },
  args: unknown,
): Promise<{ reply: string } | { refusal: string }> {
  if ((await account.appCaptureArrived(app.grantId, new Date().toISOString())) === 'too-many') {
    return { refusal: 'Too many calls in the last minute. Wait a minute and try again.' };
  }
  const read = readReport(args);
  if (!read.ok) return { refusal: read.refusal };
  try {
    await account.applyChange('report_claude_run', {
      commandId: uuidv7(),
      issuedAt: new Date().toISOString(),
      // Replaced by the Run's own Workspace where it is written.
      workspaceId: ACCOUNT_WIDE,
      ...(read.runId ? { runId: read.runId } : {}),
      ...(read.conversationId ? { conversationId: read.conversationId } : {}),
      stage: read.stage,
      ...(read.outcome ? { outcome: read.outcome } : {}),
      ...(read.ending ? { ending: read.ending } : {}),
      ...(read.folder ? { folder: read.folder } : {}),
      ...(read.sessionUrl ? { sessionUrl: read.sessionUrl } : {}),
      ...(read.resultUrl ? { resultUrl: read.resultUrl } : {}),
      ...(read.note ? { note: read.note } : {}),
    });
  } catch (error) {
    if (error instanceof NotFoundInAccountError) {
      // A later report names the conversation alone, so it is the conversation that is unknown or ended.
      return {
        refusal: read.runId
          ? 'There is no open run with that id. It may have ended, or the id may be wrong; check the prompt.'
          : 'Cockpit knows no run for this conversation. It may have ended; the first report names run as well as session.',
      };
    }
    // A refusal the report earned, in words Claude can act on: the kinds of Done to pick from, or what a Needs you lacks.
    if (error instanceof RefusedByAccountError || error instanceof ConflictInAccountError) return { refusal: error.message };
    throw error;
  }
  return { reply: 'Reported. Cockpit now shows this on the item.' };
}

/**
 * Said for a dismissed Item, which the form could not be opened on either: the
 * model brings it back first rather than changing what nobody can see.
 */
const DISMISSED_ITEM = 'That item is dismissed. Restore it with restore_item first, then change it.';

/**
 * One `update_item` call ("MCP changes and deletes: add update_item", issue
 * 1811): admitted at the rate capture is - the count shared with `create_item`,
 * `report_run`, `delete_item` and `restore_item` - and every argument read
 * before the Item is looked at, so a call refused for what it says writes
 * nothing.
 *
 * **One call to the account's store runs the commands** (`applyChanges`), each
 * the command the form sends for its field, so a tab hears of the change once
 * and nothing else runs between them. A command refused partway keeps what
 * applied before it, and the reply names which fields changed and which did
 * not. **One refusal for an id nobody has and for another account's**: the
 * store opened is this account's alone (see `dismiss`).
 */
async function update(
  env: Env,
  ctx: Pick<ProtectedContext, 'waitUntil'>,
  account: Account,
  accountName: string,
  app: { grantId: string },
  args: unknown,
): Promise<{ reply: string } | { refusal: string }> {
  if ((await account.appCaptureArrived(app.grantId, new Date().toISOString())) === 'too-many') {
    return { refusal: 'Too many calls in the last minute. Wait a minute and try again.' };
  }
  const read = readUpdate(args);
  if (!read.ok) return { refusal: read.refusal };

  const item = await account.item(read.itemId);
  if (!item) return { refusal: NO_SUCH_ITEM };
  if (item.deletedAt !== null) {
    const into = await account.mergedInto(item.id);
    return {
      refusal:
        into === null
          ? DISMISSED_ITEM
          : `That item was merged into "${into}" and is dismissed. Restore it with restore_item first, then change it.`,
    };
  }

  // The Panels are read only where the call names them, and found in the Item's
  // Workspace as it is now (every Workspace, for an Item none has been chosen for).
  let panels: ReturnType<typeof resolveUpdatePanels> | null = null;
  if (read.fields.panels) {
    panels = resolveUpdatePanels(item, await account.panelCatalogue(), read.fields.panels);
    if (!panels.ok) return { refusal: panels.refusal };
  }

  // A stage is found by its name among the stage choices the Item's own Panels offer, as its row's Status reads them,
  // before anything is stored: a name that is none of them, or that two lists of its Panels share, writes nothing.
  let stage: { id: string; name: string } | null = null;
  if (read.fields.stage !== undefined) {
    const found = await findStageOf(account, item, read.fields.stage);
    if (!found.ok) return { refusal: found.refusal };
    stage = found.stage;
  }

  // Files to take off are found by name among the Item's own, before anything is stored.
  let removals: { id: string; filename: string }[] = [];
  if (read.fields.files?.remove.length) {
    const found = resolveRemovals(read.fields.files.remove, await account.attachmentsOfItem(item.id));
    if (!found.ok) return { refusal: found.refusal };
    removals = found.remove;
  }

  // A wait, and the end of one, count their days on the calendar of the
  // account's latest capture, so the zones are read only where either is asked
  // for; ending one reads the account's reply delay too (issue 1952).
  const countsDays = read.fields.wait !== undefined || read.fields.stopWaiting === true;
  const timeZone = countsDays ? waitTimeZone(await account.recentCapturedTimeZones(), new Date()) : 'UTC';
  const replyDays = read.fields.stopWaiting ? await account.replyDays() : undefined;
  // Every check is behind us: the bytes go into R2 now, and are recorded in the store call below. `now` is taken after, so the commands are stamped when they are sent and not before an upload that takes seconds.
  const stored = await putFiles(env, accountName, item.id, read.fields.files?.add ?? []);
  const now = new Date();
  const plan = planUpdate(
    item,
    read.fields,
    now,
    timeZone,
    panels?.ok ? panels.panels : null,
    {
      remove: removals,
      add: stored,
    },
    stage,
    replyDays,
  );

  const title = item.title.trim() || UNTITLED;
  const linkTo = (workspaceId: string) => {
    const link = new URL(`/w/${encodeURIComponent(workspaceId)}`, env.APP_ORIGIN);
    link.searchParams.set('item', item.id);
    return link.href;
  };
  if (!plan.steps.length) return describeUpdate(title, read.fields, plan, null, linkTo(item.workspaceId));

  const applied = await account.applyChanges(plan.steps.map((step) => step.change));
  // What a change asks Claude to write, as the app's own route asks it (`change`, http/app.ts).
  for (const result of applied.results) {
    for (const itemId of result.mergeRewriteOf ?? []) ctx.waitUntil(enqueueMergeRewrite(env, accountName, itemId));
  }
  readStoriesMoved(env, ctx, accountName, applied.results);
  // A text written here is queued for the same follow-up work the form's edit
  // queues (duplicate mark, meaning, Claude's proposal), once it was applied.
  const wroteTexts = plan.steps.some(
    (step, i) => (step.field === 'title' || step.field === 'description') && applied.results[i]?.applied,
  );
  if (wroteTexts) {
    ctx.waitUntil(enqueueReadingItsMeaning(env, accountName, item.id));
  }
  // A filing queues what the Panel routes' filings do ("Re-propose the rest of
  // the inbox the moment you file one", issue 300): the rest of the Inbox
  // where it settled a routing, and Claude's proposal, made from the Panel the
  // Item sits on, once for any change to it.
  const filed = plan.steps.flatMap((step, i) => (step.field === 'panels' && applied.results[i]?.applied ? [i] : []));
  for (const i of filed) {
    if (applied.results[i]?.settledRouting) {
      ctx.waitUntil(enqueueRepropose(env, accountName, plan.steps[i]!.change.payload.workspaceId));
    }
  }
  // An Item no Workspace had been chosen for is in the Workspace of the Panel it was filed on now.
  const settledIn = item.workspaceDecided ? undefined : filed.map((i) => plan.steps[i]!.change.payload.workspaceId)[0];
  return describeUpdate(title, read.fields, plan, applied, linkTo(settledIn ?? item.workspaceId));
}

/**
 * The stage a call names, found among the choices the Item's Panels offer: its Workspace's Panels, filings and stage
 * lists, read from the Workspace's own snapshot (an existing read, which this call pays whole), and a finished Item's
 * filings from the finished Items' read where the snapshot does not carry them. The Item's stage choices are those of
 * the Panels it is filed on, never of any Panel it is looked at on (`stageChoicesOf`).
 */
async function findStageOf(account: Account, item: Item, name: string): Promise<StageFound> {
  try {
    const snapshot = await account.snapshot(item.workspaceId);
    const carried = snapshot.items.some((one) => one.id === item.id);
    const filings = carried ? snapshot.filings : [...snapshot.filings, ...(await account.finishedItems(item.workspaceId)).filings];
    return findStage(name, stageChoicesOf(item.id, filings, snapshot.panels, snapshot.stageLists ?? []));
  } catch (error) {
    if (error instanceof NotFoundInAccountError) return { ok: false, refusal: 'That item\'s workspace was removed, so its stages cannot be read.' };
    throw error;
  }
}

/**
 * Puts each file of a call into the attachments bucket under the Item's key,
 * one at a time so only one is decoded at once, and answers what R2 says it
 * stored. **Called only once every argument has been checked**, and before the
 * store call: a store call refused after it leaves the objects orphaned, the
 * cost the upload route already accepts ("MCP changes and deletes: add and remove files in create_item and update_item", issue 1813).
 */
async function putFiles(env: Env, accountName: string, itemId: string, files: readonly FileToAdd[]): Promise<FileStored[]> {
  const stored: FileStored[] = [];
  const first = Date.now();
  for (const [index, file] of files.entries()) {
    // One millisecond apart, so the files list in the order they were sent.
    const attachmentId = uuidv7(first + index);
    const size = await putAttachment(env, { accountName, itemId, attachmentId }, bytesOf(file.base64), file.contentType);
    stored.push({ attachmentId, name: file.name, contentType: file.contentType, size });
  }
  return stored;
}

/**
 * One `delete_item` or `restore_item` call (issue 1810): admitted at the rate
 * capture is - the count shared with `create_item` and `report_run` - and
 * written through `set_dismissed` by `applyChange`, which is what a swipe
 * sends, so the pulled check that takes a Gmail or Outlook label off is
 * brought forward by the same code and open tabs hear of it the same way.
 *
 * **One refusal for an id nobody has and for another account's**: the store
 * opened is this account's alone, so an Item of another account is simply not
 * there. An Item already in the state asked for is answered as done and
 * nothing is written, since `set_dismissed` would otherwise stamp it again.
 */
async function dismiss(
  account: Account,
  app: { grantId: string },
  dismissed: boolean,
  args: unknown,
): Promise<{ reply: string } | { refusal: string }> {
  if ((await account.appCaptureArrived(app.grantId, new Date().toISOString())) === 'too-many') {
    return { refusal: 'Too many calls in the last minute. Wait a minute and try again.' };
  }
  const read = readItemId(args);
  if (!read.ok) return { refusal: read.refusal };

  const item = await account.item(read.itemId);
  if (!item) return { refusal: NO_SUCH_ITEM };
  const title = item.title.trim() || UNTITLED;
  const already = (item.deletedAt !== null) === dismissed;
  // A dismissed original says where it went: *Merged into …* ("Brainstorming: related loose notes can't be brought together", issue 1826).
  const into = item.deletedAt !== null ? await account.mergedInto(item.id) : null;
  const mergedNote = into === null ? '' : ` It was merged into "${into}", which stays.`;
  if (!already) {
    try {
      const result = await account.applyChange('set_dismissed', {
        commandId: uuidv7(),
        issuedAt: new Date().toISOString(),
        // The Item's own, where open tabs listen for it; an Item no workspace
        // has been chosen for is told to every one of them where it is written.
        workspaceId: item.workspaceId,
        itemId: item.id,
        dismissed,
      });
      // Logged but not applied: the Item changed after this call read it, so
      // it must not be reported as done.
      if (!result.applied) {
        return { refusal: 'Cockpit could not change that item just now because it was changed a moment ago. Try again.' };
      }
    } catch (error) {
      // Gone between the read and the write.
      if (error instanceof NotFoundInAccountError) return { refusal: NO_SUCH_ITEM };
      throw error;
    }
  }
  return {
    reply: dismissed
      ? `${already ? 'Already dismissed' : 'Dismissed'} "${title}" (id ${item.id}).${mergedNote} Bring it back with restore_item.`
      : `${already ? 'Already open' : 'Restored'} "${title}" (id ${item.id}).${mergedNote}`,
  };
}

/**
 * One `read_whiteboard` call ("Whiteboard Panels over MCP", issue 2298): admitted
 * at the rate capture is, then the Panels read to list the whiteboards or to find
 * the one named, and only for a named one the board itself, which is one read
 * bounded by that board (`accounts/whiteboard-read.ts`). **A whiteboard of
 * another account is never named**: the Panels are this account's alone, so an id
 * or name of another's is simply not there.
 */
async function readBoard(
  account: Account,
  app: { grantId: string },
  args: unknown,
): Promise<{ reply: string } | { refusal: string }> {
  if ((await account.appCaptureArrived(app.grantId, new Date().toISOString())) === 'too-many') {
    return { refusal: 'Too many calls in the last minute. Wait a minute and try again.' };
  }
  const read = readBoardName(args);
  if (!read.ok) return { refusal: read.refusal };

  const catalogue = await account.panelCatalogue();
  if (read.whiteboard === null) return { reply: describeWhiteboards(catalogue) };
  const found = findWhiteboard(catalogue, read.whiteboard);
  if (!found.ok) return { refusal: found.refusal };
  try {
    const board = await account.whiteboard(found.panel.id);
    return { reply: describeWhiteboard(board, placeOf(found.panel), UNTITLED) };
  } catch (error) {
    // Deleted between the list and the read.
    if (error instanceof NotFoundInAccountError) return { refusal: 'That whiteboard was just removed. Read the list of whiteboards again.' };
    throw error;
  }
}

/**
 * One `read_structure` call ("MCP structure tools", issue 2312): admitted at the
 * rate capture is, then one store read, which is the account's Workspaces and
 * Dashboards by name alone with no scope, or the one place a scope names, read
 * whole and bounded by that place. **The scope is matched exactly** and a scope
 * that matches none or several is refused with the names there are; the store is
 * this account's alone, so an id of another account's matches nothing.
 */
async function readStructure(
  account: Account,
  app: { grantId: string },
  args: unknown,
): Promise<{ reply: string } | { refusal: string }> {
  if ((await account.appCaptureArrived(app.grantId, new Date().toISOString())) === 'too-many') {
    return { refusal: 'Too many calls in the last minute. Wait a minute and try again.' };
  }
  const read = readStructureScope(args);
  if (!read.ok) return { refusal: read.refusal };
  const answer = await account.structure(read.scope);
  if (answer.shown === 'refused') return { refusal: answer.refusal };
  if (answer.shown === 'names') return { reply: describeStructureNames(answer.workspaces) };
  return { reply: describeStructurePlace(answer.workspace, answer.stageLists, answer.dashboardId) };
}

/**
 * One `create_whiteboard` call (issue 2298): admitted at the rate capture is, the
 * Dashboard found among the account's as it is now, and the one command *Add
 * Panel* sends written by `applyChange`, so the Panel is placed in the Layout
 * where Add Panel places it and open tabs hear of it as of any change. A name the
 * Dashboard already has is that command's own refusal, told as it is.
 */
async function createBoard(
  account: Account,
  app: { grantId: string },
  args: unknown,
): Promise<{ reply: string } | { refusal: string }> {
  if ((await account.appCaptureArrived(app.grantId, new Date().toISOString())) === 'too-many') {
    return { refusal: 'Too many calls in the last minute. Wait a minute and try again.' };
  }
  const read = readCreateWhiteboard(args);
  if (!read.ok) return { refusal: read.refusal };
  const dashboard = findDashboard(await account.panelCatalogue(), read.dashboard);
  if (!dashboard.ok) return { refusal: dashboard.refusal };

  const panelId = uuidv7();
  try {
    await account.applyChange('add_panel', {
      commandId: uuidv7(),
      issuedAt: new Date().toISOString(),
      workspaceId: dashboard.workspaceId,
      dashboardId: dashboard.dashboardId,
      panelId,
      name: read.name,
      kind: 'whiteboard',
    });
  } catch (error) {
    // Deleted between the read and the write.
    if (error instanceof NotFoundInAccountError) return { refusal: 'That Dashboard was just removed. List the tools again for the current names.' };
    if (error instanceof RefusedByAccountError || error instanceof ConflictInAccountError) return { refusal: error.message };
    throw error;
  }
  return { reply: `Added the whiteboard ${JSON.stringify(read.name)} to ${dashboard.place} (id ${panelId}). Read it with ${READ_WHITEBOARD}.` };
}

/** A reading digest story a call moved off the Panel the digest put it on is read for what it means, as the app's own move is ("Reading digest: unread stories pile up…", issue 2448). */
function readStoriesMoved(env: Env, ctx: Pick<ProtectedContext, 'waitUntil'>, accountName: string, results: readonly Pick<CommandResult, 'storiesMoved'>[]): void {
  for (const result of results) for (const itemId of result.storiesMoved ?? []) ctx.waitUntil(enqueueReadingItsMeaning(env, accountName, itemId, 'item-changed'));
}

/**
 * One `edit_whiteboard` call (issue 2299): admitted at the rate capture is (once,
 * whatever it holds), its arguments read, the whiteboard found and read whole, the
 * changes planned into commands against that read, and the commands sent to the
 * account's store in one call, which applies all of them or none (`applyAllOrNone`).
 * **Everything that can be refused is refused before the store is asked**; what only
 * the store knows (an Item dismissed a moment ago, a box a person deleted since the
 * read) it refuses as it applies, rolling the rest back, and the refusal names the
 * change.
 */
async function editBoard(
  env: Env,
  ctx: Pick<ProtectedContext, 'waitUntil'>,
  account: Account,
  accountName: string,
  app: { grantId: string },
  args: unknown,
): Promise<{ reply: string } | { refusal: string }> {
  if ((await account.appCaptureArrived(app.grantId, new Date().toISOString())) === 'too-many') {
    return { refusal: 'Too many calls in the last minute. Wait a minute and try again.' };
  }
  const read = readEdit(args);
  if (!read.ok) return { refusal: read.refusal };

  const found = findWhiteboard(await account.panelCatalogue(), read.whiteboard);
  if (!found.ok) return { refusal: found.refusal };
  let board: Awaited<ReturnType<Account['whiteboard']>>;
  try {
    board = await account.whiteboard(found.panel.id);
  } catch (error) {
    if (error instanceof NotFoundInAccountError) return { refusal: 'That whiteboard was just removed. Read the list of whiteboards again.' };
    throw error;
  }
  const planned = planEdit(read.changes, board, { newId: uuidv7, at: new Date().toISOString(), untitled: UNTITLED });
  if (!planned.ok) return { refusal: planned.refusal };
  const { plan } = planned;

  const done = await account.applyAllOrNone(plan.steps.map((step) => step.command), plan.watch);
  if (!done.applied) return { refusal: describeRefused(plan, done.stopped, read.changes) };
  readStoriesMoved(env, ctx, accountName, done.results);
  const titles = new Map(board.cards.map((card) => [card.itemId, card.title.trim() || UNTITLED]));
  return { reply: describeEdited(plan, placeOf(found.panel), done.results, done.inInbox, (itemId) => titles.get(itemId) ?? itemId) };
}

/**
 * One `edit_workspaces` call (issue 2313): admitted at the rate capture is (once,
 * whatever it holds), its arguments read, the account's Workspaces read by name
 * alone, the changes planned into the commands the app's menu sends, and those
 * sent to the account's store in one call, which applies all of them or none. The
 * names are read from this account's store alone, so a Workspace of another
 * account matches nothing.
 */
async function editWorkspaces(
  account: Account,
  app: { grantId: string },
  args: unknown,
): Promise<{ reply: string } | { refusal: string }> {
  if ((await account.appCaptureArrived(app.grantId, new Date().toISOString())) === 'too-many') {
    return { refusal: 'Too many calls in the last minute. Wait a minute and try again.' };
  }
  const read = readWorkspaceEdit(args);
  if (!read.ok) return { refusal: read.refusal };
  const names = await account.structure(null);
  if (names.shown !== 'names') return { refusal: SOMETHING_BROKE };
  const planned = planWorkspaceEdit(read.changes, names.workspaces, { newId: uuidv7, at: new Date().toISOString() });
  if (!planned.ok) return { refusal: planned.refusal };
  const { plan } = planned;
  const done = await account.applyAllOrNone(plan.steps.map((step) => step.command), []);
  if (!done.applied) return { refusal: describeWorkspacesRefused(plan, done.stopped, read.changes) };
  return { reply: describeWorkspacesEdited(plan) };
}

/**
 * One `edit_dashboards` call (issue 2314): admitted at the rate capture is (once,
 * whatever it holds), its arguments read, the account's Workspaces, Dashboards and
 * Panels read, the changes planned into the commands the app sends and, for a
 * Section's place, the edit the store builds the Layout from, and those sent to the
 * account's store in one call, which applies all of them or none. **The Layout of a
 * Section's place is never built here**: the store works it out from the Layout as it
 * stands where it applies it. The names are read from this account's store alone, so
 * a Dashboard of another account matches nothing.
 */
async function editDashboards(
  env: Env,
  ctx: Pick<ProtectedContext, 'waitUntil'>,
  account: Account,
  accountName: string,
  app: { grantId: string },
  args: unknown,
): Promise<{ reply: string } | { refusal: string }> {
  if ((await account.appCaptureArrived(app.grantId, new Date().toISOString())) === 'too-many') {
    return { refusal: 'Too many calls in the last minute. Wait a minute and try again.' };
  }
  const read = readDashboardEdit(args);
  if (!read.ok) return { refusal: read.refusal };
  const planned = planDashboardEdit(read.changes, await account.panelCatalogue(), { newId: uuidv7, at: new Date().toISOString() });
  if (!planned.ok) return { refusal: planned.refusal };
  const { plan } = planned;
  const done = await account.applyAllOrNone(plan.steps.map((step) => step.command), []);
  if (!done.applied) return { refusal: describeDashboardsRefused(plan, done.stopped, read.changes) };
  readStoriesMoved(env, ctx, accountName, done.results);
  return { reply: describeDashboardsEdited(plan, done.results) };
}

/**
 * One `edit_panels` call (issue 2315), the way `editDashboards` is: admitted once,
 * read, planned against the account's Workspaces, Dashboards and Panels, and sent to
 * the account's store in one call that applies all of it or none. **A Panel's place
 * is never built here**: the store works it out from the Layout as it stands where it
 * applies it.
 */
async function editPanels(
  env: Env,
  ctx: Pick<ProtectedContext, 'waitUntil'>,
  account: Account,
  accountName: string,
  app: { grantId: string },
  args: unknown,
): Promise<{ reply: string } | { refusal: string }> {
  if ((await account.appCaptureArrived(app.grantId, new Date().toISOString())) === 'too-many') {
    return { refusal: 'Too many calls in the last minute. Wait a minute and try again.' };
  }
  const read = readPanelEdit(args);
  if (!read.ok) return { refusal: read.refusal };
  const planned = planPanelEdit(read.changes, await account.panelCatalogueWithStages(), { newId: uuidv7, at: new Date().toISOString() });
  if (!planned.ok) return { refusal: planned.refusal };
  const { plan } = planned;
  const done = await account.applyAllOrNone(plan.steps.map((step) => step.command), []);
  if (!done.applied) return { refusal: describePanelsRefused(plan, done.stopped, read.changes) };
  readStoriesMoved(env, ctx, accountName, done.results);
  return { reply: describePanelsEdited(plan, done.results) };
}

/**
 * What an app is told when something on Cockpit's side broke: never the
 * error's own message, which can name an account, a table or a cause nobody
 * outside should read - the same rule the application's `onError` keeps
 * (`http/app.ts`). The detail goes to the log instead.
 */
export const SOMETHING_BROKE = 'Something went wrong in Cockpit. Try again in a moment.';

export function logged(error: unknown): void {
  const { message, stack } = error instanceof Error ? error : { message: String(error), stack: undefined };
  console.error(JSON.stringify({ level: 'error', message, stack }));
}

function toolError(text: string) {
  return { content: [{ type: 'text' as const, text }], isError: true };
}

/**
 * The grant a token belongs to, which is the middle of the three parts the
 * library writes every token as (`userId:grantId:secret`). What the capture
 * limit counts by, so two apps one person connected each get their own minute.
 */
export function grantIdOf(token: string | undefined): string {
  return token?.split(':')[1] ?? 'unknown';
}

/** The library's own answer to a token that is no good, for a person who no longer is. */
export function tokenRefused(env: Env, resourcePath: string = MCP_PATH): Response {
  const origin = new URL(env.APP_ORIGIN).origin;
  const metadata = `${origin}/.well-known/oauth-protected-resource${resourcePath}`;
  return new Response(JSON.stringify({ error: 'invalid_token', error_description: 'This grant no longer acts for anybody' }), {
    status: 401,
    headers: {
      'content-type': 'application/json',
      'cache-control': 'no-store',
      'www-authenticate': `Bearer realm="OAuth", error="invalid_token", error_description="This grant no longer acts for anybody", resource_metadata="${metadata}"`,
    },
  });
}

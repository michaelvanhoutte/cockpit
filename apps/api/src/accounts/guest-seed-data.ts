import {
  type ClaudeDestination,
  type ClaudeProposal,
  type PanelFilter,
  type Priority,
  type RepeatFrequency,
  type WorkspaceTint,
} from '@cockpit/shared';
import type { Swatch } from '@cockpit/shared/board';
import type { GuestDemoImageName } from './guest-demo-images.js';

/**
 * What the shared guest account holds when a visitor opens it: a contractor's
 * week, written out once ("Seed the guest account with a full demo dataset",
 * issue 355). `guestDemoSeed` in changes.ts turns this into the statements that
 * put it there, and nothing else reads it.
 *
 * **Data, not schema, which is why it is a structure rather than SQL.**
 * changes.ts writes its DDL out statement by statement for a reason its own
 * header gives - there is no migration tool to generate it against - and that
 * reason says nothing about three hundred rows of demonstration content. What a
 * reviewer has to check here is whether the *content* tells the right story, so
 * the content is the thing on the page and the SQL is derived from it.
 *
 * **Dates are days from the day it is written, not dates.** A Filter showing
 * what is due this week only demonstrates anything if something is, and the
 * guest account is written again every night (`resetGuest`, store.ts), so an
 * offset keeps the story the same on every day it is opened: the overdue Item
 * is two days overdue and the one due today is due today.
 *
 * **Uneven on purpose.** Somebody's real Panels run from one Item to more than
 * they can see at once, most Items have no due date and no priority, and the
 * Inbox is never empty - a demonstration that is tidy looks invented.
 *
 * **Invented people and companies, on purpose.** Nothing here is Cockpit's own
 * development content or anybody's real customer, so nothing a visitor reads
 * can be mistaken for leaked data.
 *
 * **Edited in place.** The guest account is dropped and rebuilt from this file
 * every night, so an edit reaches it at the next reset (or `pnpm guest:reset`),
 * and every other account applies this change with no statements at all.
 */

/** One Item. `title` is all that is required; the rest is what makes a row worth looking at. */
export interface SeedItem {
  readonly title: string;
  readonly description?: string;
  /** A Note rather than a Task - the account's two standard types, and nothing else is created. */
  readonly note?: true;
  readonly priority?: Priority;
  /** Days after the day it is written that it is due: `0` is today, `-2` two days overdue. */
  readonly due?: number;
  /** Days before the day it is written that it was started, which makes it In progress. */
  readonly started?: number;
  /** Person associations on this Item. */
  readonly people?: readonly string[];
  /** Topic associations on this Item. */
  readonly topics?: readonly string[];
  /**
   * That this Item came in from Gmail or Teams, and from whom ("Seed Gmail and
   * Teams in the guest demo", issue 773): the row then reads "Gmail · Els
   * Maes", and its *Open ↗* is the reserved demo address of that source
   * (`demoAddress`, `@cockpit/shared`), which the app opens as its own page.
   */
  readonly via?: { readonly source: 'gmail' | 'teams'; readonly sender: string };
  /**
   * That this Item was sent to Cowork or Claude Code with *Send to Claude…*,
   * and where Claude stands with it ("Retire the agents' dock and routines,
   * keeping what each agent knew", issue 1165): only *Sent* so far, *on it*,
   * *Ready* with what it made, or *Needs you* with its question - the row's
   * chip, as Claude's own reports would leave it.
   */
  readonly sent?: {
    readonly to: ClaudeDestination;
    readonly stage: 'sent' | 'on_it' | 'ready' | 'needs_you';
    /** What Claude said with its last report: the answer, or the question it needs answered. */
    readonly note?: string;
    /** The folder it was sent to open in. */
    readonly folder?: string;
  };
  /**
   * What Cockpit proposes doing with it - Cowork, Claude Code, or nothing - which
   * *Send to Claude…* opens on ("Propose what to do with each item before you
   * look", issue 1161). Written here so the demo opens with proposals before any of the day's calls is spent;
   * an Item with none opens on the plain prompt, as one not yet proposed does.
   */
  readonly forClaude?: readonly ClaudeProposal[];
  /**
   * A description in sections ("Description notebook: today's notes need a
   * heading typed by hand", issue 1959): each is a level-two heading and the
   * lines under it, written after `description` where it has one.
   */
  readonly sections?: readonly { readonly heading: string; readonly body: string }[];
  /**
   * That this Item is Waiting for reply, and open: it started waiting the day
   * before the day it is written, and is due `days` after the day it started
   * (`applyWaitForReply`'s own reckoning), so `days: 3` is due two days after the
   * day it is written.
   */
  readonly waiting?: { readonly days: number };
  /** Days before the day it is written that it was finished, at noon of that day, which makes it Done. At least 1: the reset runs after the day began. Not with `sent`: a Done Item has no open run. */
  readonly finished?: number;
  /**
   * That this Item is the one occurrence of a repeating Item that exists: it
   * names a series made from its own title, description and priority, filed on
   * the Panel it is, which comes back `next` days after the day it is written (1 or more: the account's alarm brings back a series due the day it is written, a second copy straight after the reset).
   */
  readonly repeats?: { readonly frequency: RepeatFrequency; readonly next: number; readonly dueAfter?: number };
  /**
   * The name of the stage of its Panel this started Item is in. Only an Item
   * with `started` has one, and only on a Panel with `stages` that holds the name.
   */
  readonly stage?: string;
  /** The Items inside this one, in order, which are not filed on any Panel of their own. */
  readonly inside?: readonly SeedChildItem[];
  /**
   * The parent's story ("Keep its story up to date", issue 1827): what it says
   * in its description, kept up to date by Claude as Items join or leave it. Only
   * a parent has one, and it replaces `description`.
   */
  readonly story?: string;
  /** A picture attached to this Item, which also stands for it (its thumbnail). */
  readonly image?: { readonly file: GuestDemoImageName; readonly filename: string };
}

/** An Item inside another: one level, so it holds nothing, repeats nothing and is in no stage of its own. */
export type SeedChildItem = Omit<SeedItem, 'inside' | 'story' | 'stage' | 'repeats'>;

/**
 * The connections every demo Workspace shows as connected, under Settings ›
 * Connections ("Seed Gmail and Teams in the guest demo", issue 773).
 *
 * **Rows nothing outside Cockpit ever reads.** The credential is a placeholder
 * that opens nothing, and every path that would use a connection skips the
 * guest account by identity (`schedulePulledChecks`, accounts/pulled.ts), so
 * neither is checked against Google or Microsoft and neither can show as
 * failing. A seeded row is also never a way to connect for real: the guest's
 * connection changes are refused at the route (auth/guest-connections.ts).
 */
export const GUEST_DEMO_CONNECTIONS: readonly {
  readonly connectorId: string;
  readonly externalAccountKey: string;
  readonly displayName: string;
}[] = [
  { connectorId: 'gmail', externalAccountKey: 'alex@contractor.example', displayName: 'alex@contractor.example' },
  { connectorId: 'teams', externalAccountKey: 'demo-tenant/alex', displayName: 'Alex Contractor' },
];

/** The credential every demo connection carries: not sealed, and not a secret, so nothing can open it. */
export const GUEST_DEMO_PLACEHOLDER_CREDENTIAL = 'demo-placeholder-not-a-credential';

/** An Item still in its Workspace's Inbox, filed on no Panel. */
export interface SeedInboxItem extends SeedItem {
  /** The Panel of this Workspace Cockpit suggests filing it on, and why - the row's one-click chip. */
  readonly suggest?: { readonly panel: string; readonly why: string };
  /** Not yet put in a Workspace, so it shows in every Workspace's Inbox. */
  readonly anyWorkspace?: true;
}

/**
 * A row on a Panel for an Item written on another Panel of the same Workspace,
 * named by its exact title: one Item shown on two Panels. It sits in the list
 * where its row should, and writes only the second filing.
 */
export interface SeedAlsoOn {
  readonly also: string;
}

/** A Panel of the Items filed onto it. */
export interface SeedItemsPanel {
  readonly name: string;
  /** Its rows in order: an Item written here, or `{ also }` for one written on another Panel. */
  readonly items: readonly (SeedItem | SeedAlsoOn)[];
  /**
   * The names of its stages, in board order, which make it a Panel shown as a
   * board ("Board view: a Panel has no stages of its own", issue 1894): a list
   * of its own, in its Workspace. None leaves the Panel a list.
   */
  readonly stages?: readonly string[];
}

/** A box on a whiteboard, by the label its cards name it with; `x` and `y` are on the board. None inside another; no colour unless it names one. */
export interface SeedBox {
  readonly label: string;
  readonly colour?: Swatch;
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
}

/** An Item placed on a whiteboard, by title, `x` and `y` relative to its box where it has one. The Item is filed on some Panel of the Workspace. */
export interface SeedCard {
  readonly item: string;
  readonly box?: string;
  readonly x: number;
  readonly y: number;
}

/** A link between two Items of one Workspace, by title, of *Leads to* or *Related* (the kinds every Workspace has). */
export interface SeedLink {
  readonly from: string;
  readonly to: string;
  readonly kind: 'leads_to' | 'related';
  readonly label?: string;
}

/** A whiteboard Panel: boxes, cards and the links between its cards' Items. */
export interface SeedWhiteboardPanel {
  readonly name: string;
  readonly whiteboard: {
    readonly boxes: readonly SeedBox[];
    readonly cards: readonly SeedCard[];
    readonly links?: readonly SeedLink[];
  };
}

/** A Filter: a Panel showing every filed Item of its Workspace that meets its conditions. */
export interface SeedFilterPanel {
  readonly name: string;
  readonly filter: PanelFilter;
}

export type SeedPanel = SeedItemsPanel | SeedFilterPanel | SeedWhiteboardPanel;

/**
 * One row of a Dashboard's layout. The Panels of a row divide it in proportion
 * to their spans, so the generator gives each an equal share of the grid rather
 * than this file carrying numbers that must add up.
 *
 * **No height, which is a decision rather than an omission.** Every seeded row
 * is as tall as what is in it, so a Panel shows every Item it holds on
 * whatever screen the demonstration is opened on; a fixed height cropped the
 * last row of each Panel at 1280px, and a number that has to be retuned per
 * screen is the opposite of what a demonstration wants.
 */
export interface SeedRow {
  readonly panels: readonly SeedPanel[];
}

export interface SeedDashboard {
  readonly name: string;
  /** A Project association written onto every Item of this Dashboard, where it has one. */
  readonly project?: string;
  readonly rows: readonly SeedRow[];
}

export interface SeedWorkspace {
  readonly name: string;
  /**
   * The tint of one of the palette's themes; the other three surfaces are read
   * off it (`themeOf`). Typed as the palette rather than as a string, because
   * `themeOf` answers a tint it does not know with the default theme - so a
   * mistyped hex here would paint a demonstration Workspace like a brand-new
   * one, with nothing anywhere failing.
   */
  readonly tint: WorkspaceTint;
  readonly inbox: readonly SeedInboxItem[];
  readonly dashboards: readonly SeedDashboard[];
}

export function isFilter(panel: SeedPanel): panel is SeedFilterPanel {
  return 'filter' in panel;
}

export function isWhiteboard(panel: SeedPanel): panel is SeedWhiteboardPanel {
  return 'whiteboard' in panel;
}

export function isAlsoOn(row: SeedItem | SeedAlsoOn): row is SeedAlsoOn {
  return 'also' in row;
}

/**
 * The Items written on a Panel, each Item once: the ones a row of `{ also }`
 * shows are written on the Panel that holds them. None for a Filter, which
 * gathers them, and for a whiteboard, which places them.
 */
export function itemsFiledOn(panel: SeedPanel): readonly SeedItem[] {
  return isFilter(panel) || isWhiteboard(panel) ? [] : panel.items.filter((row): row is SeedItem => !isAlsoOn(row));
}

/** The rows a Panel shows, `{ also }` ones included: what its cap of 4 counts. */
export function rowsOn(panel: SeedPanel): readonly (SeedItem | SeedAlsoOn)[] {
  return isFilter(panel) || isWhiteboard(panel) ? [] : panel.items;
}

/** The titles of the Items a Panel shows that are written on another Panel. */
export function titlesAlsoOn(panel: SeedPanel): readonly string[] {
  return rowsOn(panel).filter(isAlsoOn).map((row) => row.also);
}

/**
 * Two Workspaces ("Guest demo: 94 Items over three Workspaces land on a list of
 * errands: cut to 40 over two and land on the cutover storyline", issue 1974):
 * the customer the contractor is with, which a guest lands on, and their own
 * life. At most 40 Items and 4 Dashboards between them, each Inbox at most 3
 * Items (the one shown in every Workspace counts in each) and each Panel at most
 * 4, so that the whole demonstration reads at a glance.
 *
 * **The landing, Halcyon Health > Platform migration, tells one story**: a
 * cutover storyline on a whiteboard, the week's priorities as a board under it,
 * and the four workstreams below, two to a row, every Item of it part of that
 * story. Each Item of the storyline or the priorities is also a row on its
 * workstream (`{ also }`), one Item filed twice. **Every other
 * Dashboard shows what the landing does not**, so that between the three the
 * demonstration holds a whiteboard, a board with stages, Items inside an Item
 * with a story, Waiting for reply, finished Items, a repeating Item, a picture
 * attached, a description in sections, and Items from Gmail and Teams and sent
 * to Claude.
 */
export const GUEST_DEMO: readonly SeedWorkspace[] = [
  {
    name: 'Halcyon Health',
    tint: '#c06a45',
    inbox: [
      {
        title: "Sara: can we move Thursday's sync to Friday?",
        people: ['Sara Okafor'],
        via: { source: 'teams', sender: 'Sara Okafor' },
        suggest: { panel: 'Rollout & communications', why: 'A question about the week of the switch.' },
        forClaude: [
          {
            destination: 'cowork',
            label: 'Draft the reply to Sara',
            folder: '',
            prompt:
              "Draft a short Teams reply to Sara Okafor, who asks to move Thursday's sync to Friday. Look at my calendar for Friday and offer two times that are free. Leave it for me to send.",
          },
        ],
      },
      {
        title: 'Clinic in Ghent reports slow logins since Monday',
        priority: 'high',
        via: { source: 'gmail', sender: 'Els Maes' },
        suggest: { panel: 'Rollout & communications', why: 'A clinic is asking before the switch.' },
        forClaude: [
          {
            destination: 'code',
            label: 'Find why Ghent logins are slow',
            folder: 'C:\\Code\\halcyon-booking',
            prompt:
              'In the Halcyon booking service, find why logging in has been slow at the clinic in Ghent since Monday. Check what changed around then and where the time goes during a login, and propose a fix with tests. Hand back what you found and the fix on a branch.',
          },
          {
            destination: 'cowork',
            label: 'Draft the reply to Els',
            folder: '',
            prompt:
              'Draft a short reply to Els Maes at Halcyon Health, who reports slow logins at the Ghent clinic since Monday: we are looking into it and will come back with the cause. Ask me when she can expect an update before you write that part. Leave it for me to send.',
          },
        ],
      },
    ],
    dashboards: [
      {
        // The landing: the storyline across the top, the week's priorities as a board, then the workstreams.
        name: 'Platform migration',
        project: 'Platform migration',
        rows: [
          {
            panels: [
              {
                name: 'Cutover storyline',
                whiteboard: {
                  boxes: [
                    { label: 'Prepare', colour: 'sky', x: 0, y: 0, w: 300, h: 240 },
                    { label: 'Move the data', colour: 'teal', x: 360, y: 0, w: 300, h: 330 },
                    { label: 'Switch traffic', colour: 'amber', x: 720, y: 0, w: 300, h: 330 },
                    { label: 'Go live', colour: 'green', x: 1080, y: 0, w: 300, h: 240 },
                  ],
                  cards: [
                    { item: 'Write the Terraform module for the new network', box: 'Prepare', x: 20, y: 44 },
                    { item: 'Set up the private link to the on-premise network', box: 'Prepare', x: 20, y: 134 },
                    { item: 'Map the legacy patient identifiers onto the new schema', box: 'Move the data', x: 20, y: 44 },
                    { item: "Dry-run the bulk export against last month's snapshot", box: 'Move the data', x: 20, y: 134 },
                    { item: 'Row counts differ by 412 between the two systems', box: 'Move the data', x: 20, y: 224 },
                    { item: 'Feature flag for routing traffic to the new service', box: 'Switch traffic', x: 20, y: 44 },
                    { item: 'Contract tests against the new booking API', box: 'Switch traffic', x: 20, y: 134 },
                    { item: 'Rollback plan for the first cutover window', box: 'Switch traffic', x: 20, y: 224 },
                    { item: 'Cutover runbook, hour by hour', box: 'Go live', x: 20, y: 44 },
                    { item: 'Tell the clinics two weeks before the switch', box: 'Go live', x: 20, y: 134 },
                  ],
                  links: [
                    { from: 'Write the Terraform module for the new network', to: 'Set up the private link to the on-premise network', kind: 'leads_to' },
                    { from: 'Set up the private link to the on-premise network', to: 'Map the legacy patient identifiers onto the new schema', kind: 'leads_to' },
                    { from: 'Map the legacy patient identifiers onto the new schema', to: "Dry-run the bulk export against last month's snapshot", kind: 'leads_to' },
                    { from: "Dry-run the bulk export against last month's snapshot", to: 'Feature flag for routing traffic to the new service', kind: 'leads_to' },
                    { from: 'Feature flag for routing traffic to the new service', to: 'Rollback plan for the first cutover window', kind: 'leads_to' },
                    { from: 'Contract tests against the new booking API', to: 'Rollback plan for the first cutover window', kind: 'leads_to' },
                    { from: 'Rollback plan for the first cutover window', to: 'Cutover runbook, hour by hour', kind: 'leads_to' },
                    { from: 'Cutover runbook, hour by hour', to: 'Tell the clinics two weeks before the switch', kind: 'leads_to' },
                  ],
                },
              },
            ],
          },
          {
            panels: [
              {
                name: "This week's priorities",
                stages: ['Building', 'In review'],
                items: [
                  {
                    title: 'Map the legacy patient identifiers onto the new schema',
                    description:
                      'Blocking the first dry run - nothing else in the migration can move until the mapping is agreed.',
                    due: -3,
                    priority: 'high',
                    people: ['Sara Okafor'],
                    started: 6,
                    stage: 'Building',
                  },
                  { title: "Dry-run the bulk export against last month's snapshot", due: 4, priority: 'normal' },
                  {
                    title: 'Feature flag for routing traffic to the new service',
                    due: 6,
                    started: 2,
                    stage: 'Building',
                  },
                  {
                    title: 'Rollback plan for the first cutover window',
                    due: 0,
                    priority: 'high',
                    started: 1,
                    stage: 'In review',
                    sent: { to: 'cowork', stage: 'needs_you', note: 'Is the first cutover window Saturday night or Sunday morning?' },
                  },
                ],
              },
            ],
          },
          {
            panels: [
              {
                name: 'Infrastructure & cloud',
                items: [
                  { title: 'Write the Terraform module for the new network' },
                  { title: 'Set up the private link to the on-premise network', due: 15 },
                ],
              },
              {
                name: 'Data migration',
                items: [
                  { also: 'Map the legacy patient identifiers onto the new schema' },
                  {
                    title: 'Sign-off from the data protection officer on the mapping',
                    via: { source: 'gmail', sender: 'Hanne Claes' },
                    waiting: { days: 3 },
                  },
                  { also: "Dry-run the bulk export against last month's snapshot" },
                  { title: 'Row counts differ by 412 between the two systems', note: true },
                ],
              },
            ],
          },
          {
            panels: [
              {
                name: 'API & service cutover',
                items: [
                  { also: 'Feature flag for routing traffic to the new service' },
                  {
                    title: 'Contract tests against the new booking API',
                    people: ['Tom Delrue'],
                    via: { source: 'teams', sender: 'Tom Delrue' },
                  },
                  { also: 'Rollback plan for the first cutover window' },
                ],
              },
              {
                name: 'Rollout & communications',
                items: [
                  {
                    title: 'Cutover runbook, hour by hour',
                    due: 12,
                    priority: 'high',
                    story:
                      'Two things are left before the runbook can be read out loud: the status-page notice for the window, and who is on standby over the weekend of the cutover.',
                    inside: [
                      { title: 'Draft the status-page notice for the window' },
                      { title: 'Standby rota for the weekend of the cutover', people: ['Sara Okafor'] },
                    ],
                  },
                  {
                    title: 'Tell the clinics two weeks before the switch',
                    due: -1,
                    priority: 'normal',
                    via: { source: 'gmail', sender: 'Els Maes' },
                  },
                ],
              },
            ],
          },
        ],
      },
      {
        name: 'ISO 27001 certification',
        project: 'ISO 27001 certification',
        rows: [
          {
            panels: [
              {
                name: 'Risk assessment',
                items: [
                  {
                    title: 'Finish the risk register for the clinical systems',
                    description: 'Ines needs it before she can start the readiness review.',
                    sections: [
                      { heading: 'Scope', body: 'The booking service, the patient portal and the imaging link.' },
                      { heading: 'Still open', body: 'The impact analysis is missing two departments.' },
                    ],
                    due: 1,
                    priority: 'high',
                    people: ['Ines Verbeek'],
                    started: 5,
                    via: { source: 'teams', sender: 'Ines Verbeek' },
                  },
                  { title: 'Agree the risk appetite statement with the board', due: 18 },
                  { title: 'Threat model for the patient portal', topics: ['Security'] },
                ],
              },
              {
                name: 'Access control & security',
                items: [
                  {
                    title: 'Quarterly access review for the production systems',
                    due: 3,
                    priority: 'normal',
                    topics: ['Security'],
                    repeats: { frequency: 'quarterly', next: 20, dueAfter: 14 },
                  },
                  {
                    title: 'Remove the shared service account from the database',
                    priority: 'high',
                    sent: { to: 'code', stage: 'needs_you', note: 'Two nightly jobs still sign in with it. Move them first?', folder: 'C:\\Code\\platform' },
                  },
                  { title: "Turn off the VPN accounts of last year's contractors", finished: 2 },
                ],
              },
              {
                name: 'Internal audit',
                items: [
                  {
                    title: 'Book the internal audit for next month',
                    due: 10,
                    via: { source: 'gmail', sender: 'Vantage Audit' },
                  },
                  {
                    title: 'Evidence pack for the change-management control',
                    due: 5,
                    priority: 'normal',
                    sent: { to: 'cowork', stage: 'ready', note: 'The pack is assembled from the last three changes, ready for you to read.' },
                  },
                ],
              },
            ],
          },
        ],
      },
    ],
  },
  {
    name: 'Personal',
    tint: '#3a72c8',
    inbox: [
      {
        title: "Mum's birthday on the 24th - present?",
        suggest: { panel: 'Errands', why: 'Something to buy, like the other errands.' },
        forClaude: [
          {
            destination: 'cowork',
            label: 'Find present ideas for Mum',
            folder: '',
            prompt:
              "Suggest five birthday present ideas for my mum, whose birthday is on the 24th, each with a rough price and where to buy it. Ask me first what she is into and what I want to spend - the note does not say.",
          },
        ],
      },
      {
        title: 'Look into a cheaper energy tariff',
        via: { source: 'gmail', sender: 'Voltra Energy' },
        suggest: { panel: 'Admin & money', why: 'A bill to compare, like the insurance quote.' },
        forClaude: [
          {
            destination: 'cowork',
            label: 'Compare energy tariffs',
            folder: '',
            prompt:
              'Voltra Energy mailed me about my energy tariff. Compare their offer with the three cheapest fixed tariffs for a household in Belgium, in a short table with the yearly cost of each, and say which you would pick and why. Ask me for my yearly usage if you need it.',
          },
        ],
      },
      {
        title: 'Call the accountant back about the invoice numbering',
        description: 'Could be the business or the personal account - not decided which.',
        anyWorkspace: true,
        forClaude: [{ destination: 'nothing', why: 'A call only you can make.' }],
      },
    ],
    dashboards: [
      {
        name: 'Day to day',
        rows: [
          {
            panels: [
              {
                name: 'Due this week',
                filter: { groupBy: 'none', sets: [[[{ field: 'dueDate', window: 'week', orOverdue: true }]]] },
              },
              {
                name: 'Errands',
                items: [
                  { title: 'Book the car in for its service', due: 3, priority: 'normal' },
                  {
                    title: 'Reply to Mum about the weekend',
                    via: { source: 'gmail', sender: 'Mum' },
                    sent: { to: 'cowork', stage: 'needs_you', note: 'Shall I say yes to Sunday lunch, or only to Saturday?' },
                  },
                  {
                    title: 'Pick up the parcel from the collection point',
                    description: 'Closes at six, and they only hold it for a week.',
                    due: -1,
                    via: { source: 'gmail', sender: 'ParcelPoint' },
                    image: { file: 'parcel-slip', filename: 'parcel-slip.png' },
                  },
                  { title: 'Ask the dentist about a night guard', note: true },
                ],
              },
            ],
          },
          {
            panels: [
              {
                name: 'Admin & money',
                items: [
                  {
                    title: 'Move the savings across to the higher-rate account',
                    description: 'The introductory rate on the current one has ended.',
                    due: 9,
                    priority: 'high',
                  },
                  { title: 'File the quarterly VAT return', due: 2, priority: 'high', started: 1 },
                  {
                    title: 'Insurance renewal quote came in - worth comparing',
                    note: true,
                    via: { source: 'gmail', sender: 'Ardent Insurance' },
                    sent: { to: 'cowork', stage: 'on_it' },
                  },
                ],
              },
              {
                name: 'Volleyball committee',
                items: [
                  {
                    title: 'Draw up the agenda for the committee meeting',
                    people: ['Bram Willems'],
                    sent: { to: 'cowork', stage: 'sent' },
                  },
                  {
                    title: 'Ask Bram to sign off the referee expenses',
                    people: ['Bram Willems'],
                    via: { source: 'teams', sender: 'Bram Willems' },
                  },
                ],
              },
            ],
          },
        ],
      },
    ],
  },
];

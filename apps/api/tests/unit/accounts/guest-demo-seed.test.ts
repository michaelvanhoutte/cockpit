import { afterEach, describe, expect, it, vi } from 'vitest';
import { BOX_PADDING_TOP, CARD_HEIGHT, GRID_COLUMNS, MIN_ROW_HEIGHT, cardWidthFor, demoAddress, demoPageOf, panelFilterFrom, type FilterCondition, type PanelFilter } from '@cockpit/shared';
import {
  accountChanges,
  checkedGuestDemo,
  guestDemoPlan,
  guestDemoStatements,
  noteTypeId,
  taskTypeId,
} from '../../../src/accounts/changes.js';
import {
  GUEST_DEMO,
  isFilter,
  isAlsoOn,
  isWhiteboard,
  itemsFiledOn,
  rowsOn,
  type SeedInboxItem,
  type SeedItem,
  type SeedPanel,
  type SeedWhiteboardPanel,
  type SeedWorkspace,
} from '../../../src/accounts/guest-seed-data.js';
import { GUEST_DEMO_IMAGES, GUEST_DEMO_IMAGES_AT_MOST } from '../../../src/accounts/guest-demo-images.js';
import { GUEST_ACCOUNT_NAME } from '../../../src/accounts/new-user.js';
import { CAPABILITIES, CAPABILITIES_DAY, OTHER_WORKSPACE_NAME, WORKSPACE_NAME } from '../../guest-capabilities.js';
import type { Statement } from '../../../src/accounts/up-to-date.js';

/**
 * L1: which account gets the demonstration, and whether what is built for it
 * says what the content says, are both decisions about a list of values - no
 * storage and no account to open, and the day it is written is handed in
 * rather than read off a clock. Whether those statements actually land is
 * asked of a real store in tests/integration/accounts/guest-demo.test.ts.
 */

const SEED = '0026-guest-demo-seed';
/** The day these statements are written on: a Wednesday, so a week runs either side of it. */
const DAY = '2026-10-07';
const MIDNIGHT = Date.parse(`${DAY}T00:00:00.000Z`);

function seedFor(accountId: string): Statement[] {
  const change = accountChanges(accountId).find((one) => one.name === SEED);
  expect(change, `${SEED} is not in the list`).toBeDefined();
  // The seed writes rows and rebuilds nothing.
  return change!.statements.filter((step): step is Statement => 'sql' in step);
}

const guestSeed = () => [...guestDemoStatements(GUEST_ACCOUNT_NAME, DAY)];

/** Everything bound by the statements that write into `table`, flattened. */
function boundBy(statements: readonly Statement[], table: string): unknown[] {
  return statements
    .filter((statement) => statement.sql.includes(`INSERT INTO ${table} `))
    .flatMap((statement) => [...(statement.params ?? [])]);
}

/** What one written Item was bound with, by name rather than by position. */
interface WrittenItem {
  id: string;
  source: unknown;
  sourceConnector: unknown;
  sourceLink: unknown;
  sender: unknown;
  title: string;
  dueDate: unknown;
  startedAt: unknown;
  createdAt: string;
}

function itemsWritten(statements: readonly Statement[]): WrittenItem[] {
  return statements
    .filter((one) => one.sql.includes('INSERT INTO items '))
    .map((one) => {
      const p = one.params!;
      return {
        id: String(p[0]),
        source: p[4],
        sourceConnector: p[5],
        sourceLink: p[6],
        sender: p[7],
        title: String(p[9]),
        dueDate: p[13],
        startedAt: p[14],
        createdAt: String(p[18]),
      };
    });
}

const panelsOf = (workspace: SeedWorkspace): SeedPanel[] =>
  workspace.dashboards.flatMap((dashboard) => dashboard.rows.flatMap((row) => row.panels));

/** Every Item written beside a Panel's own: the Items inside them are in no Panel and are written all the same. */
const filedItems: SeedItem[] = GUEST_DEMO.flatMap((workspace) =>
  panelsOf(workspace).flatMap((panel) => itemsFiledOn(panel)),
);
const insideItems = filedItems.flatMap((item) => item.inside ?? []);
const inboxItems: SeedInboxItem[] = GUEST_DEMO.flatMap((workspace) => workspace.inbox);

const dayIn = (days: number) => new Date(MIDNIGHT + days * 86_400_000).toISOString().slice(0, 10);

describe('Accounts', () => {
  describe('only the guest account opens on work somebody has already done', () => {
    it('leaves every other account nothing to apply', () => {
      expect(seedFor('tenant-default')).toEqual([]);
      expect(seedFor('tenant-ada')).toEqual([]);
    });

    it('is written last, into every column the changes before it leave', () => {
      expect(accountChanges(GUEST_ACCOUNT_NAME).at(-1)?.name).toBe(SEED);
    });

    it('gives the guest account every workspace, dashboard and panel it opens on', () => {
      const statements = guestSeed();

      const workspaces = boundBy(statements, 'workspaces');
      const dashboards = boundBy(statements, 'dashboards');
      const panels = boundBy(statements, 'panels');
      for (const workspace of GUEST_DEMO) {
        expect(workspaces, `${workspace.name} is not seeded`).toContain(workspace.name);
        for (const dashboard of workspace.dashboards) {
          expect(dashboards, `${dashboard.name} is not seeded`).toContain(dashboard.name);
          for (const row of dashboard.rows) {
            for (const panel of row.panels) {
              expect(panels, `${panel.name} is not seeded`).toContain(panel.name);
            }
          }
        }
      }
    });

    it('files every item written on a panel onto it, leaves every inbox item on none, and gives each a type the account already has', () => {
      const statements = guestSeed();
      // Every check below finds an Item by its title.
      const titles = [...filedItems, ...inboxItems].map((item) => item.title);
      expect(new Set(titles).size, 'two seeded items share a title').toBe(titles.length);

      const written = itemsWritten(statements);
      const filed = new Set(boundBy(statements, 'panel_items'));

      expect(written).toHaveLength(filedItems.length + insideItems.length + inboxItems.length);
      for (const item of filedItems) {
        const one = written.find((w) => w.title === item.title)!;
        expect(filed.has(one.id), `${item.title} is not filed`).toBe(true);
      }
      for (const item of inboxItems) {
        const one = written.find((w) => w.title === item.title)!;
        expect(filed.has(one.id), `${item.title} is filed`).toBe(false);
      }
      // The two standard types every account is given (`0008-item-types`,
      // renamed by `0012-standard-types`), and no third one invented here.
      expect(
        new Set(
          boundBy(statements, 'items').filter(
            (bound) => typeof bound === 'string' && bound.startsWith(`${GUEST_ACCOUNT_NAME}-type-`),
          ),
        ),
      ).toEqual(new Set([taskTypeId(GUEST_ACCOUNT_NAME), noteTypeId(GUEST_ACCOUNT_NAME)]));
    });

    it('leaves every seeded panel, item and association one a guest can go on to change', () => {
      const statements = guestSeed();
      // Renaming, deleting and filing all take their subject's id as a uuid
      // (`packages/shared`'s commands.ts), so a readable id here would be a
      // seeded row a guest could look at and never touch.
      const isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u;

      // `layouts` is in this list because `save_layout` takes its `layoutId`
      // as a uuid too: a readable one here is a seeded Dashboard whose panels
      // cannot be dragged, refused before the handler ever runs.
      for (const table of ['layouts', 'panels', 'items', 'associations']) {
        const ids = statements
          .filter((one) => one.sql.includes(`INSERT INTO ${table} `))
          .map((one) => one.params?.[0]);
        expect(ids.length, table).toBeGreaterThan(0);
        for (const id of ids) expect(String(id), `${table} ${String(id)}`).toMatch(isUuid);
      }
    });

    it('puts its workspaces ahead of the empty starter every account is given', () => {
      const positions = guestSeed()
        .filter((one) => one.sql.includes('INSERT INTO workspaces '))
        .map((one) => one.params?.[5]);

      // `0015-first-workspace` holds 0 and anything a guest makes for
      // themselves goes above it, so the demonstration counts down from below
      // both - in the order it is written in, which is the order the tabs come
      // back in and therefore which one a guest lands on.
      expect(positions).toEqual(GUEST_DEMO.map((_, index) => index - GUEST_DEMO.length));
    });

    it('gives every panel of a row an equal share of a grid the row fits inside', () => {
      const placements = guestSeed().filter((one) => one.sql.includes('INSERT INTO panel_placements '));
      const shares = GUEST_DEMO.flatMap((workspace) =>
        workspace.dashboards.flatMap((dashboard) =>
          dashboard.rows.flatMap((row) =>
            row.panels.map(() => Math.floor(GRID_COLUMNS / row.panels.length)),
          ),
        ),
      );

      expect(placements.map((one) => one.params?.[5])).toEqual(shares);
      // What `panel_placements_span_fits_the_grid` refuses, and a refusal here
      // takes the whole change with it.
      for (const span of shares) expect(span).toBeGreaterThanOrEqual(1);
      for (const span of shares) expect(span).toBeLessThanOrEqual(GRID_COLUMNS);
    });

    /** What made the first version read as invented: every Panel the same length. Kept short, below. */
    it('fills its panels as unevenly as a real list is', () => {
      const sizes = GUEST_DEMO.flatMap(panelsOf).flatMap((panel) =>
        isFilter(panel) || isWhiteboard(panel) ? [] : [panel.items.length],
      );

      expect(Math.min(...sizes)).toBeLessThanOrEqual(2);
      // 2 to 4 rows each since the landing's workstreams were filled out (issue 2024), so three lengths is as uneven as the cap of 4 leaves room for.
      expect(new Set(sizes).size).toBeGreaterThanOrEqual(3);
    });
  });

  /**
   * "Seed Gmail and Teams in the guest demo, with fewer items" (issue 773): the
   * demonstration is for reading at a glance, and a Panel of thirteen is not.
   */
  describe('the demo stays readable: no panel holds more than four items, and every dashboard has one from Gmail or Teams or sent to Claude', () => {
    const MOST_ITEMS = 4;

    /**
     * Whether a Filter could show this Item on some day the demo is opened -
     * the widest reading of each window, so a Filter passes only if it holds on
     * every day. Throws on a Filter shape it was not written for, so a new one
     * cannot slip past unchecked.
     */
    function mightShow(filter: PanelFilter, item: SeedItem): boolean {
      const holds = (condition: FilterCondition) => {
        if (condition.field === 'dueDate') {
          if (item.due === undefined) return false;
          if (condition.window === 'today') return item.due <= 0;
          if (condition.window === 'week') return item.due <= 6;
          throw new Error(`the check does not know the window ${condition.window}`);
        }
        if (condition.field === 'priority') {
          return item.priority !== undefined && condition.values.includes(item.priority);
        }
        if (condition.field === 'status') return item.started !== undefined;
        throw new Error('the check does not know this Filter condition');
      };
      return filter.sets.some((set) => set.every((row) => row.some(holds)));
    }

    it('shows four items or fewer on every panel of every workspace, filters included', () => {
      for (const workspace of GUEST_DEMO) {
        const everyItem = panelsOf(workspace).flatMap((panel) => (itemsFiledOn(panel)));
        for (const panel of panelsOf(workspace)) {
          const shown = isFilter(panel)
            ? everyItem.filter((item) => mightShow(panel.filter, item)).length
            : rowsOn(panel).length;
          expect(shown, `${workspace.name} / ${panel.name}`).toBeLessThanOrEqual(MOST_ITEMS);
        }
      }
    });

    it('puts at least one item from Gmail or Teams, or one sent to Claude, on every dashboard', () => {
      for (const workspace of GUEST_DEMO) {
        for (const dashboard of workspace.dashboards) {
          const items = dashboard.rows.flatMap((row) =>
            row.panels.flatMap((panel) => (itemsFiledOn(panel))),
          );
          expect(
            items.filter((item) => item.via || item.sent).length,
            `${workspace.name} / ${dashboard.name}`,
          ).toBeGreaterThanOrEqual(1);
        }
      }
    });

  });

  /**
   * "Guest demo: 94 Items over three Workspaces land on a list of errands: cut
   * to 40 over two and land on the cutover storyline" (issue 1974): the limits
   * are a property of the seed's data alone.
   */
  describe('the demo stays within its limits, and lands on the storyline', () => {
    const everyItem = (workspace: SeedWorkspace): SeedItem[] =>
      panelsOf(workspace).flatMap((panel) => itemsFiledOn(panel).flatMap((item) => [item, ...(item.inside ?? [])]));
    /** An Inbox as it shows: its Workspace's own Items and the ones shown in every Workspace. */
    const inboxShownIn = (workspace: SeedWorkspace) => [
      ...workspace.inbox,
      ...GUEST_DEMO.filter((other) => other !== workspace).flatMap((other) => other.inbox.filter((item) => item.anyWorkspace)),
    ];

    it('holds at most 40 Items, 4 Dashboards and 2 Workspaces, Halcyon Health first and Personal after it', () => {
      const items = GUEST_DEMO.reduce((sum, workspace) => sum + workspace.inbox.length + everyItem(workspace).length, 0);

      expect(items).toBeLessThanOrEqual(40);
      expect(GUEST_DEMO.flatMap((workspace) => workspace.dashboards).length).toBeLessThanOrEqual(4);
      expect(GUEST_DEMO.map((workspace) => workspace.name)).toEqual(['Halcyon Health', 'Personal']);
    });

    it('shows at most 3 Items in each Inbox, and at most 4 in each Panel of Items', () => {
      for (const workspace of GUEST_DEMO) {
        expect(inboxShownIn(workspace).length, `${workspace.name}'s Inbox`).toBeLessThanOrEqual(3);
        for (const panel of panelsOf(workspace)) {
          expect(rowsOn(panel).length, `${workspace.name} / ${panel.name}`).toBeLessThanOrEqual(4);
        }
      }
    });

    it('puts every started Item of a Panel with stages in one of them, so no Unsupported column shows', () => {
      const staged = GUEST_DEMO.flatMap(panelsOf).filter((panel) => !isFilter(panel) && !isWhiteboard(panel) && panel.stages);
      expect(staged.length).toBeGreaterThan(0);

      for (const panel of staged) {
        const stages = (panel as { stages: readonly string[] }).stages;
        for (const item of itemsFiledOn(panel).filter((one) => one.started !== undefined)) {
          expect(stages, `${panel.name} / ${item.title}`).toContain(item.stage);
        }
      }
    });

    it('lands on Halcyon Health’s Platform migration: the storyline across the top, the priorities as a board under it, then the workstreams two to a row, 10 to 14 Items in all', () => {
      const landing = GUEST_DEMO[0]!.dashboards[0]!;
      const [storyline, priorities, ...workstreams] = landing.rows;

      expect(landing.name).toBe('Platform migration');
      expect(landing.rows.map((row) => row.panels.map((panel) => panel.name))).toEqual([
        ['Cutover storyline'],
        ["This week's priorities"],
        ['Infrastructure & cloud', 'Data migration'],
        ['API & service cutover', 'Rollout & communications'],
      ]);
      const rowsOf = (name: string) =>
        rowsOn(workstreams.flatMap((row) => row.panels).find((panel) => panel.name === name)!).map((row) => (isAlsoOn(row) ? row.also : row.title));
      expect(rowsOf('Data migration')).toEqual([
        'Map the legacy patient identifiers onto the new schema',
        'Sign-off from the data protection officer on the mapping',
        "Dry-run the bulk export against last month's snapshot",
        'Row counts differ by 412 between the two systems',
      ]);
      expect(rowsOf('API & service cutover')).toEqual([
        'Feature flag for routing traffic to the new service',
        'Contract tests against the new booking API',
        'Rollback plan for the first cutover window',
      ]);
      expect(storyline!.panels.map((panel) => panel.name)).toEqual(['Cutover storyline']);
      const whiteboard = storyline!.panels[0] as SeedWhiteboardPanel;
      expect(isWhiteboard(whiteboard)).toBe(true);
      expect(whiteboard.whiteboard.boxes.map((box) => box.label)).toEqual(['Prepare', 'Move the data', 'Switch traffic', 'Go live']);
      expect(whiteboard.whiteboard.links!.every((link) => link.kind === 'leads_to')).toBe(true);
      expect(priorities!.panels.map((panel) => panel.name)).toEqual(["This week's priorities"]);
      expect((priorities!.panels[0] as unknown as { stages: string[] }).stages).toEqual(['Building', 'In review']);
      expect(workstreams.length).toBeGreaterThan(0);
      const held = landing.rows.flatMap((row) => row.panels.flatMap((panel) => itemsFiledOn(panel).flatMap((item) => [item, ...(item.inside ?? [])])));
      expect(held.length).toBeGreaterThanOrEqual(10);
      expect(held.length).toBeLessThanOrEqual(14);
    });

    it('lays Personal’s Day to day out two Panels to a row', () => {
      const personal = GUEST_DEMO.find((workspace) => workspace.name === 'Personal')!;
      const dayToDay = personal.dashboards.find((dashboard) => dashboard.name === 'Day to day')!;

      expect(dayToDay.rows.map((row) => row.panels.map((panel) => panel.name))).toEqual([
        ['Due this week', 'Errands'],
        ['Admin & money', 'Volleyball committee'],
      ]);
    });

    it('files every Item of the landing’s storyline or priorities board on one of its workstream Panels', () => {
      const landing = GUEST_DEMO[0]!.dashboards[0]!;
      const [storyline, priorities, ...workstreams] = landing.rows;
      const onAWorkstream = new Set(
        workstreams.flatMap((row) => row.panels.flatMap((panel) => rowsOn(panel).map((one) => (isAlsoOn(one) ? one.also : one.title)))),
      );
      const storylineCards = (storyline!.panels[0] as SeedWhiteboardPanel).whiteboard.cards.map((card) => card.item);
      const priorityItems = itemsFiledOn(priorities!.panels[0]!).map((item) => item.title);

      expect(storylineCards).toHaveLength(10);
      expect(priorityItems).toHaveLength(4);
      for (const title of [...storylineCards, ...priorityItems]) expect(onAWorkstream, title).toContain(title);
    });

    it('shows on every Dashboard other than the landing something the landing does not', () => {
      const shows = (items: SeedItem[], panels: SeedPanel[]) =>
        new Set([
          ...panels.flatMap((panel) => (isWhiteboard(panel) ? ['whiteboard'] : isFilter(panel) ? ['filter'] : (panel.stages ? ['stages'] : []))),
          ...(items.some((item) => item.inside) ? ['nesting'] : []),
          ...(items.some((item) => item.waiting) ? ['waiting'] : []),
          ...(items.some((item) => item.finished) ? ['finished'] : []),
          ...(items.some((item) => item.repeats) ? ['repeating'] : []),
          ...(items.some((item) => item.image) ? ['attachment'] : []),
          ...(items.some((item) => item.sections) ? ['sections'] : []),
        ]);
      const dashboards = GUEST_DEMO.flatMap((workspace) => workspace.dashboards);
      const showing = (dashboard: (typeof dashboards)[number]) => {
        const panels = dashboard.rows.flatMap((row) => row.panels);
        return shows(panels.flatMap((panel) => itemsFiledOn(panel)), panels);
      };
      const [landing, ...others] = dashboards;

      for (const dashboard of others) {
        expect([...showing(dashboard)].filter((one) => !showing(landing!).has(one)).length, dashboard.name).toBeGreaterThan(0);
      }
    });
  });

  describe('on every whiteboard of the demo, no card covers another and each card is inside its box', () => {
    const whiteboards = GUEST_DEMO.flatMap((workspace) => workspace.dashboards.flatMap((dashboard) => dashboard.rows.flatMap((row) => row.panels.filter(isWhiteboard))));
    /** Every card as a rectangle on the board, by the product's own card size; a card in a box is placed from the box's corner. */
    const placed = (whiteboard: SeedWhiteboardPanel['whiteboard']) =>
      whiteboard.cards.map((card) => {
        const box = whiteboard.boxes.find((one) => one.label === card.box);
        return { title: card.item, box, x: (box?.x ?? 0) + card.x, y: (box?.y ?? 0) + card.y, w: cardWidthFor(null), h: CARD_HEIGHT };
      });

    it('has a whiteboard to check', () => {
      expect(whiteboards.length).toBeGreaterThan(0);
    });

    it.each(whiteboards.map((one) => [one.name, one.whiteboard] as const))('does not draw one card over another on "%s"', (_name, whiteboard) => {
      const cards = placed(whiteboard);
      for (const [index, one] of cards.entries()) {
        for (const other of cards.slice(index + 1)) {
          const apart = one.x + one.w <= other.x || other.x + other.w <= one.x || one.y + one.h <= other.y || other.y + other.h <= one.y;
          expect(apart, `"${one.title}" and "${other.title}" overlap`).toBe(true);
        }
      }
    });

    it.each(whiteboards.map((one) => [one.name, one.whiteboard] as const))('keeps each card of "%s" below its box\'s header and inside its other edges', (_name, whiteboard) => {
      for (const card of placed(whiteboard)) {
        if (!card.box) continue;
        const inside = card.x >= card.box.x && card.y - card.box.y >= BOX_PADDING_TOP && card.x + card.w <= card.box.x + card.box.w && card.y + card.h <= card.box.y + card.box.h;
        expect(inside, `"${card.title}" does not fit "${card.box.label}"`).toBe(true);
      }
    });
  });

  /** An Item from Gmail or Teams names who it is from and opens at an address the app turns into its own page. */
  describe('a seeded item from Gmail or Teams is written with its source, its sender and a demo address', () => {
    it.each([
      // Each under its connector, the way every connector's Item is stored (issue 993).
      { situation: 'Gmail', source: 'gmail', stored: ['internal', 'gmail'] },
      { situation: 'Microsoft Teams', source: 'teams', stored: ['internal', 'teams'] },
    ] as const)('$situation', ({ source, stored }) => {
      const seeded = [...filedItems, ...inboxItems].filter((item) => item.via?.source === source);
      expect(seeded.length).toBeGreaterThan(0);
      const written = itemsWritten(guestSeed());

      for (const item of seeded) {
        const one = written.find((w) => w.title === item.title)!;
        expect([one.source, one.sourceConnector], item.title).toEqual(stored);
        expect(one.sender, item.title).toBe(item.via!.sender);
        expect(one.sourceLink, item.title).toBe(demoAddress(source));
        expect(demoPageOf(String(one.sourceLink)), item.title).toBe(source);
      }
    });

    it('leaves an item with no source stored as one captured inside Cockpit', () => {
      const written = itemsWritten(guestSeed());
      for (const item of [...filedItems, ...inboxItems].filter((one) => !one.via)) {
        const one = written.find((w) => w.title === item.title)!;
        expect([one.source, one.sourceConnector, one.sourceLink, one.sender], item.title).toEqual([
          'internal',
          null,
          null,
          null,
        ]);
      }
    });
  });

  /**
   * Nothing proposes what to do with an Item any more ("Send to Claude: the prompt adds instructions nobody asked for…", issue 2143), so
   * the demo seeds no proposal: the column stays in the store, unused.
   */
  describe('a seeded item carries no proposal for Claude', () => {
    it('writes none', () => {
      const inserts = guestSeed().filter((one) => one.sql.includes('INSERT INTO items '));
      expect(inserts.length).toBeGreaterThan(0);
      for (const one of inserts) expect(one.sql).not.toContain('claude_proposals');
    });
  });

  /** Every workspace shows Gmail and Teams connected, on rows nothing outside Cockpit reads. */
  describe('every workspace is seeded with Gmail and Teams connected, and no Claude Code routine', () => {
    it('writes a Gmail and a Teams row for each workspace, each with a placeholder credential', () => {
      const rows = guestSeed().filter((one) => one.sql.includes('INSERT INTO connector_accounts '));

      expect(rows.map((one) => one.params![3])).toEqual(GUEST_DEMO.flatMap(() => ['gmail', 'teams']));
      for (const row of rows) {
        // Sealed with no key and opened by nothing: the same text in both columns.
        expect(row.params![6]).toBe(row.params![7]);
        expect(String(row.params![6])).toContain('placeholder');
      }
    });
  });

  /**
   * "Retire the agents' dock and routines, keeping what each agent knew"
   * (issue 1165): the guest opens on Items sent to Cowork or Claude Code at
   * every stage Claude reports, and on no Agent.
   */
  describe('the guest shows Items sent to Claude, and no Agent', () => {
    it('writes no Agent', () => {
      expect(guestSeed().filter((one) => one.sql.includes('INSERT INTO agents '))).toEqual([]);
    });

    it('writes one Run per Item sent, naming no Agent, at every stage, to Cowork and to Code', () => {
      const sent = [...filedItems, ...inboxItems].filter((item) => item.sent);
      const runs = guestSeed().filter((one) => one.sql.includes('INSERT INTO agent_runs '));

      expect(runs).toHaveLength(sent.length);
      expect(new Set(runs.map((one) => one.params![3])).size, 'two runs on one item').toBe(runs.length);
      expect(new Set(sent.map((item) => item.sent!.stage))).toEqual(new Set(['sent', 'on_it', 'ready', 'needs_you']));
      expect(new Set(sent.map((item) => item.sent!.to))).toEqual(new Set(['cowork', 'code']));
    });

    it('gives a Run Claude reported on a demo session address ending in its own id, and one only sent none', () => {
      for (const run of guestSeed().filter((one) => one.sql.includes('INSERT INTO agent_runs '))) {
        const [runId, , , , session, , , , stage] = run.params!;
        if (stage === 'sent') expect(session, String(runId)).toBeNull();
        else {
          expect(session, String(runId)).toBe(demoAddress('session', String(runId)));
          expect(demoPageOf(String(session))).toBe('session');
        }
      }
    });
  });

  /**
   * The guest account is rebuilt every night, so these hold on whatever day a
   * visitor opens it - which is what lets a Filter on this week have something
   * to show.
   */
  describe('the demonstration is dated from the day it is written', () => {
    afterEach(() => {
      vi.useRealTimers();
    });

    it('puts every due date that many days from that day', () => {
      const written = itemsWritten(guestSeed());

      for (const item of [...filedItems, ...inboxItems]) {
        const one = written.find((w) => w.title === item.title)!;
        // A waiting Item is due the days its wait gives, counted from the day before this one.
        const due = item.waiting ? dayIn(item.waiting.days - 1) : item.due === undefined ? null : dayIn(item.due);
        expect(one.dueDate, item.title).toBe(due);
      }
    });

    it('makes and starts every item before that day begins, and starts none before it was made', () => {
      const written = itemsWritten(guestSeed());

      for (const one of written) {
        expect(Date.parse(one.createdAt), one.title).toBeLessThan(MIDNIGHT);
        if (one.startedAt === null) continue;
        expect(Date.parse(String(one.startedAt)), one.title).toBeLessThan(MIDNIGHT);
        expect(Date.parse(String(one.startedAt)), one.title).toBeGreaterThan(Date.parse(one.createdAt));
      }
      // Spread back over weeks, so how long each has waited differs.
      expect(new Set(written.map((one) => one.createdAt.slice(0, 10))).size).toBeGreaterThan(20);
    });

    it('writes the next day with that day’s dates rather than the day before’s', () => {
      const dueDates = () =>
        itemsWritten(seedFor(GUEST_ACCOUNT_NAME)).flatMap((one) => (one.dueDate ? [one.dueDate] : []));

      vi.useFakeTimers({ toFake: ['Date'] });
      vi.setSystemTime(new Date(`${DAY}T03:00:00.000Z`));
      const first = dueDates();
      vi.setSystemTime(new Date(`${dayIn(1)}T03:00:00.000Z`));
      const second = dueDates();

      expect(second).toEqual(
        first.map((date) => new Date(Date.parse(String(date)) + 86_400_000).toISOString().slice(0, 10)),
      );
    });
  });

  /**
   * What a later edit to guest-seed-data.ts may not do. Each of these is a
   * constraint the store enforces, and the change's statements commit as one
   * transaction - so an edit that broke one would not cost a Panel, it would
   * leave every guest unable to open the account at all.
   */
  describe('a demonstration the store would refuse is refused before it is turned into rows', () => {
    const panel = (name: string): SeedPanel => ({ name, items: [] });
    const workspace = (
      name: string,
      panels: SeedPanel[][],
      inbox: SeedInboxItem[] = [],
    ): SeedWorkspace => ({
      name,
      tint: '#3a72c8',
      inbox,
      dashboards: [{ name: 'Day to day', rows: panels.map((row) => ({ panels: row })) }],
    });
    const filter = (name: string, rows: unknown[][], groupBy = 'none'): SeedPanel =>
      ({ name, filter: { groupBy, sets: rows.length === 0 ? [] : [rows] } }) as SeedPanel;
    const DUE_SOON = { field: 'dueDate', window: 'week', orOverdue: true };

    it.each([
      {
        why: 'two panels of one dashboard share a name',
        // `panels_dashboard_live_folded_name` is unique on the folded name, so
        // a difference of case is not a difference.
        demo: [workspace('Personal', [[panel('This week'), panel('THIS WEEK')]])],
        says: 'two panels called',
      },
      {
        why: 'two workspace names fold to one id',
        demo: [workspace('Halcyon Health', [[panel('Today')]]), workspace('halcyon health!', [[panel('Today')]])],
        says: 'share the id',
      },
      {
        why: 'a row holds more panels than a row may hold',
        demo: [
          workspace('Personal', [
            [panel('One'), panel('Two'), panel('Three'), panel('Four'), panel('Five')],
          ]),
        ],
        says: 'holds 5 panels',
      },
      {
        why: 'a row holds no panel at all',
        demo: [workspace('Personal', [[]])],
        says: 'holds 0 panels',
      },
      {
        why: 'a row is given a height under the least a row may be',
        demo: [{ ...workspace('Personal', [[panel('Errands')]]), dashboards: [{ name: 'Day to day', rows: [{ height: MIN_ROW_HEIGHT - 1, panels: [panel('Errands')] }] }] }],
        says: 'has the height',
      },
      {
        why: 'a row is given a height that is not a whole number',
        demo: [{ ...workspace('Personal', [[panel('Errands')]]), dashboards: [{ name: 'Day to day', rows: [{ height: 380.5, panels: [panel('Errands')] }] }] }],
        says: 'has the height',
      },
      {
        why: 'an inbox item suggests a panel its workspace does not have',
        demo: [workspace('Personal', [[panel('Errands')]], [{ title: 'x', suggest: { panel: 'Chores', why: 'y' } }])],
        says: 'suggests "Chores"',
      },
      {
        why: 'an inbox item suggests a filter, which nothing can be filed on',
        demo: [
          workspace(
            'Personal',
            [[filter('Due soon', [[DUE_SOON]])]],
            [{ title: 'x', suggest: { panel: 'Due soon', why: 'y' } }],
          ),
        ],
        says: 'suggests "Due soon"',
      },
      {
        why: 'a filter has no rows',
        demo: [workspace('Personal', [[filter('Everything', [])]])],
        says: 'the Filter "Everything"',
      },
      {
        why: 'a filter has an empty set',
        demo: [
          workspace('Personal', [
            [{ name: 'Hollow', filter: { groupBy: 'none', sets: [[[DUE_SOON]], []] } } as unknown as SeedPanel],
          ]),
        ],
        says: 'the Filter "Hollow"',
      },
      {
        why: 'a filter has an empty row',
        demo: [workspace('Personal', [[filter('Gap', [[DUE_SOON], []])]])],
        says: 'the Filter "Gap"',
      },
      {
        why: 'a filter is written as flat conditions rather than rows',
        demo: [
          workspace('Personal', [
            [{ name: 'Flat', filter: { match: 'all', groupBy: 'none', conditions: [DUE_SOON] } } as unknown as SeedPanel],
          ]),
        ],
        says: 'the Filter "Flat"',
      },
      {
        why: 'a filter has a condition the app cannot read',
        demo: [workspace('Personal', [[filter('Soon', [[{ field: 'dueDate', window: 'fortnight' }]])]])],
        says: 'the Filter "Soon"',
      },
      {
        why: 'a filter has one field twice in a row, which the app reads as its first',
        demo: [workspace('Personal', [[filter('Twice', [[DUE_SOON, { field: 'dueDate', window: 'today', orOverdue: true }]])]])],
        says: 'the Filter "Twice"',
      },
      {
        why: 'a filter is grouped in a way the app would read as None',
        demo: [workspace('Personal', [[filter('Grouped', [[DUE_SOON]], 'panels')]])],
        says: 'the Filter "Grouped"',
      },
    ])('refuses a dataset where $why', ({ demo, says }) => {
      expect(() => checkedGuestDemo(demo)).toThrow(says);
    });

    it('accepts the demonstration that is actually shipped', () => {
      expect(() => checkedGuestDemo(GUEST_DEMO)).not.toThrow();
    });

    it('files an Item at most once on a Panel and on at most one Panel with stages, so none can follow two stage lists', () => {
      // "One flow per Item: existing children hold stages…" (issue 1996): an Item can be shown on a second Panel, but only on one with no stages.
      const statements = guestSeed();
      const staged = new Set(statements.filter((one) => one.sql.includes('SET stage_list_id')).map((one) => one.params![1]));
      const filings = statements.filter((one) => one.sql.includes('INSERT INTO panel_items ')).map((one) => ({ panel: one.params![1], item: one.params![2] }));

      expect(filings.length).toBeGreaterThan(0);
      expect(new Set(filings.map((one) => `${String(one.panel)}/${String(one.item)}`)).size).toBe(filings.length);
      const onStaged = filings.filter((one) => staged.has(one.panel)).map((one) => one.item);
      expect(new Set(onStaged).size).toBe(onStaged.length);
    });

    it('stores every Filter of the demonstration as rows', () => {
      // The demonstration is written by this release, never migrated
      // ("Store every Filter as rows, and save the All / Any choice as rows",
      // issue 1081), so what it stores has to be what the app reads.
      const panels = guestSeed().filter((one) => one.sql.includes('INSERT INTO panels '));
      const filters = panels
        .map((one) => one.params![6])
        .filter((stored): stored is string => stored !== null);

      expect(filters).toHaveLength(GUEST_DEMO.flatMap(panelsOf).filter(isFilter).length);
      // Given kind `filter` straight after, which is what the read takes a
      // Filter's kind from; inserted as `items` so a restore's replay over an
      // older `panels` still runs.
      const madeFilters = guestSeed().filter((one) => one.sql.includes("SET kind = 'filter'"));
      expect(madeFilters.map((one) => one.params![0]).sort()).toEqual(
        panels.filter((one) => one.params![6] !== null).map((one) => one.params![0]).sort(),
      );
      for (const stored of filters) {
        expect(Object.keys(JSON.parse(stored)).sort(), stored).toEqual(['groupBy', 'sets']);
        expect(panelFilterFrom(stored)?.sets.length, stored).toBeGreaterThan(0);
      }
    });
  });

  /**
   * "Guest demo: the seed can't hold whiteboards, stages, nesting, waits,
   * finished or repeating Items, sections or attachments" (issue 1972): a
   * dataset naming what is not there is refused whole, before the reset drops
   * anything, rather than written with a card or a stage that points nowhere.
   */
  describe('a demonstration that places, links or stages what is not there is refused before anything is dropped', () => {
    /** The dataset with every `readonly` off, so a case can break a copy of it. */
    type Mutable<T> = { -readonly [K in keyof T]: Mutable<T[K]> };
    type Demo = Mutable<SeedWorkspace>[];
    type Edit = (demo: Demo) => void;
    const studio = (demo: Demo) => demo.find((one) => one.name === WORKSPACE_NAME)!;
    const panelsOfStudio = (demo: Demo) => panelsOf(studio(demo) as SeedWorkspace) as Mutable<SeedPanel>[];
    const board = (demo: Demo) => (panelsOfStudio(demo).find((one) => isWhiteboard(one as SeedPanel))! as Mutable<SeedWhiteboardPanel>).whiteboard;
    const itemsOfStudio = (demo: Demo) => panelsOfStudio(demo).flatMap((one) => itemsFiledOn(one as SeedPanel)) as Mutable<SeedItem>[];
    /** A Panel of items of the Studio, whose rows a case can add to. */
    const rowsOfPanel = (demo: Demo, name: string) => (panelsOfStudio(demo).find((one) => one.name === name) as unknown as { items: unknown[] }).items;
    const build = (edit: Edit): SeedWorkspace[] => {
      const demo = structuredClone(CAPABILITIES) as unknown as Demo;
      edit(demo);
      return demo as SeedWorkspace[];
    };

    it('accepts the dataset that holds every capability', () => {
      expect(() => checkedGuestDemo(CAPABILITIES)).not.toThrow();
    });

    it.each<{ why: string; edit: Edit; says: string }>([
      {
        why: 'a card names an Item that is on no Panel, because it is still in the Inbox',
        edit: (demo) => board(demo).cards.push({ item: 'A loose thought', x: 0, y: 0 }),
        says: 'the card for "A loose thought" on "Ideas" names an Item that is not on any Panel of "Studio"',
      },
      {
        why: 'a card names an Item that does not exist',
        edit: (demo) => board(demo).cards.push({ item: 'Nothing like it', x: 0, y: 0 }),
        says: '"Nothing like it" on "Ideas" names an Item that is not on any Panel',
      },
      {
        why: 'a card names an Item of another Workspace',
        edit: (demo) => board(demo).cards.push({ item: 'Somebody else’s Item', x: 0, y: 0 }),
        says: 'not on any Panel of "Studio"',
      },
      {
        why: 'a card is in a box its board does not have',
        edit: (demo) => board(demo).cards.push({ item: 'Write the brief', box: 'Never', x: 0, y: 0 }),
        says: 'in the box "Never"',
      },
      {
        why: 'an Item has two cards on one board',
        edit: (demo) => board(demo).cards.push({ item: 'Wire the form', x: 0, y: 0 }),
        says: '"Wire the form" has two cards on "Ideas"',
      },
      {
        why: 'two boxes of one board share a label',
        edit: (demo) => board(demo).boxes.push({ label: 'NOW', x: 0, y: 0, w: 10, h: 10 }),
        says: 'two called "NOW"',
      },
      {
        why: 'a started Item names a stage its Panel does not have',
        edit: (demo) => {
          panelsOfStudio(demo)
            .filter((one) => 'stages' in one)
            .flatMap((one) => itemsFiledOn(one as SeedPanel) as Mutable<SeedItem>[])[0]!.stage = 'Shipping';
        },
        says: '"Wire the form" is in the stage "Shipping", which "Build" does not have',
      },
      {
        why: 'an Item names a stage on a Panel that is a list, with no stages at all',
        edit: (demo) => {
          Object.assign(itemsOfStudio(demo).find((one) => one.title === 'Write the brief')!, { started: 1, stage: 'Building' });
        },
        says: '"Write the brief" is in the stage "Building", which "Tasks" does not have',
      },
      {
        why: 'an Item in a stage has not been started',
        edit: (demo) => {
          delete (itemsOfStudio(demo).find((one) => one.title === 'Wire the form') as { started?: number }).started;
        },
        says: '"Wire the form" is in the stage "Building" and is not started',
      },
      {
        why: 'an Item inside another is in a stage, which a child never is',
        edit: (demo) => {
          Object.assign(itemsOfStudio(demo).find((one) => one.title === 'Plan the launch')!.inside![0]!, { started: 1, stage: 'Building' });
        },
        says: '"Book the venue" is inside "Plan the launch", and an Item inside another has no stage',
      },
      {
        why: 'a Filter has stages, which a Filter never takes',
        edit: (demo) => {
          studio(demo).dashboards[0]!.rows.push({
            panels: [{ name: 'Due soon', filter: { groupBy: 'none', sets: [[[{ field: 'dueDate', window: 'week', orOverdue: true }]]] }, stages: ['Building'] } as never],
          });
        },
        says: 'the Filter "Due soon" has stages, and a Filter takes none',
      },
      {
        why: 'an Item of the Inbox is in a stage',
        edit: (demo) => {
          Object.assign(studio(demo).inbox[0]!, { started: 1, stage: 'Building' });
        },
        says: '"A loose thought" is in the Inbox, which has no stages',
      },
      {
        why: 'a link joins Items of two Workspaces',
        edit: (demo) => board(demo).links!.push({ from: 'Wire the form', to: 'Somebody else’s Item', kind: 'related' }),
        says: 'joins Items of two Workspaces',
      },
      {
        why: 'a link names an Item that is on no Panel',
        edit: (demo) => board(demo).links!.push({ from: 'Wire the form', to: 'A loose thought', kind: 'related' }),
        says: 'names "A loose thought", which is not on any Panel of "Studio"',
      },
      {
        why: 'an Item is linked to itself',
        edit: (demo) => board(demo).links!.push({ from: 'Wire the form', to: 'Wire the form', kind: 'related' }),
        says: '"Wire the form" is linked to itself',
      },
      {
        why: 'a story has no Item inside to tell it of',
        edit: (demo) => {
          delete (itemsOfStudio(demo).find((one) => one.title === 'Plan the launch') as { inside?: unknown }).inside;
        },
        says: 'has a story and holds no Item',
      },
      {
        why: 'an Item that is finished is also waiting',
        edit: (demo) => {
          Object.assign(itemsOfStudio(demo).find((one) => one.title === 'Archive last year')!, { waiting: { days: 2 } });
        },
        says: 'a finished Item is not waiting',
      },
      {
        why: 'an Item is waiting and has a due date of its own, when the wait gives it',
        edit: (demo) => {
          Object.assign(itemsOfStudio(demo).find((one) => one.title === 'Ask Sam for the quote')!, { due: 5 });
        },
        says: 'the wait gives its due date',
      },
      {
        why: 'a repeating Item is finished, which no next Item would ever follow, since only finishing makes one',
        edit: (demo) => {
          Object.assign(itemsOfStudio(demo).find((one) => one.title === 'Water the plants')!, { repeats: { frequency: 'weekly' }, finished: 1 });
        },
        says: 'repeats and is finished',
      },
      {
        why: 'an Item is finished and sent to Claude, which would leave a run open on a Done Item',
        edit: (demo) => {
          Object.assign(itemsOfStudio(demo).find((one) => one.title === 'Archive last year')!, { sent: { to: 'cowork', stage: 'sent' } });
        },
        says: 'would leave a run open on a Done Item',
      },
      {
        why: 'a second link joins the same two Items by the same kind, the other way round',
        edit: (demo) => board(demo).links!.push({ from: 'Check the copy', to: 'Wire the form', kind: 'leads_to' }),
        says: 'are linked twice by one kind',
      },
      {
        why: 'a link label has spaces around it',
        edit: (demo) => board(demo).links!.push({ from: 'Wire the form', to: 'Plan the launch', kind: 'related', label: ' Soon ' }),
        says: 'or would store differently',
      },
      {
        why: 'a link label is only spaces',
        edit: (demo) => board(demo).links!.push({ from: 'Wire the form', to: 'Plan the launch', kind: 'related', label: '  ' }),
        says: 'or would store differently',
      },
      {
        why: 'a picture’s file name is one the app would change on the way in',
        edit: (demo) => {
          Object.assign(itemsOfStudio(demo).find((one) => one.title === 'Collect the parcel')!, { image: { file: 'parcel-slip', filename: ' slip.png ' } });
        },
        says: 'whose file name the app would not keep as it is',
      },
      {
        why: 'an Inbox Item suggests a whiteboard, which nothing can be filed on',
        edit: (demo) => {
          Object.assign(studio(demo).inbox[0]!, { suggest: { panel: 'Ideas', why: 'x' } });
        },
        says: 'suggests "Ideas"',
      },
      {
        why: 'an Inbox Item holds Items inside it',
        edit: (demo) => {
          Object.assign(studio(demo).inbox[0]!, { inside: [{ title: 'Inner' }] });
        },
        says: 'holds nothing inside an Item',
      },
      {
        why: 'an Inbox Item has a story',
        edit: (demo) => {
          Object.assign(studio(demo).inbox[0]!, { story: 'x', inside: [{ title: 'Inner' }] });
        },
        says: 'no story',
      },
      {
        why: 'a stage name has spaces around it, which the app trims',
        edit: (demo) => {
          (panelsOfStudio(demo).find((one) => 'stages' in one) as { stages: string[] }).stages[0] = ' Building';
        },
        says: 'are not each a name the app reads',
      },
      {
        why: 'a stage name runs past the longest the app takes',
        edit: (demo) => {
          (panelsOfStudio(demo).find((one) => 'stages' in one) as { stages: string[] }).stages.push('x'.repeat(41));
        },
        says: 'are not each a name the app reads',
      },
      {
        why: 'a box label has spaces around it',
        edit: (demo) => board(demo).boxes.push({ label: ' Soon ', x: 0, y: 0, w: 10, h: 10 }),
        says: 'a box whose label the app cannot read',
      },
      {
        why: 'a box is drawn off the board',
        edit: (demo) => board(demo).boxes.push({ label: 'Far', x: 5_000_000, y: 0, w: 10, h: 10 }),
        says: 'no size or place the app can draw',
      },
      {
        why: 'a card is placed off the board',
        edit: (demo) => board(demo).cards.push({ item: 'Write the brief', x: 0, y: -5_000_000 }),
        says: 'no place the app can draw',
      },
      {
        why: 'a link has a label longer than the app takes',
        edit: (demo) => board(demo).links!.push({ from: 'Wire the form', to: 'Plan the launch', kind: 'related', label: 'x'.repeat(201) }),
        says: 'a label the app cannot read',
      },
      {
        why: 'a link joins an Item that has no card on the board that draws it',
        edit: (demo) => board(demo).links!.push({ from: 'Wire the form', to: 'Write the brief', kind: 'related' }),
        says: 'has no card for "Write the brief"',
      },
      {
        why: 'a second filing names an Item that is written nowhere',
        edit: (demo) => rowsOfPanel(demo, 'Build').push({ also: 'Nothing like it' }),
        says: '"Build" shows "Nothing like it", which names no Item written on a Panel of "Studio"',
      },
      {
        why: 'a second filing names an Item of the other Workspace only',
        edit: (demo) => rowsOfPanel(demo, 'Build').push({ also: 'Somebody else’s Item' }),
        says: '"Build" shows "Somebody else’s Item", an Item of another Workspace',
      },
      {
        why: 'a second filing names an Item inside another Item',
        edit: (demo) => rowsOfPanel(demo, 'Build').push({ also: 'Book the venue' }),
        says: '"Build" shows "Book the venue", which is inside another Item',
      },
      {
        why: 'one title is written as two separate Items in one Workspace, so a second filing could not say which',
        edit: (demo) => {
          rowsOfPanel(demo, 'Build').push({ title: 'Write the brief' });
          rowsOfPanel(demo, 'Tasks').push({ also: 'Write the brief' });
        },
        says: 'a title two Items of "Studio" share',
      },
      {
        why: 'a second filing names an Item already written on the same Panel',
        edit: (demo) => rowsOfPanel(demo, 'Build').push({ also: 'Check the copy' }),
        says: '"Build" shows "Check the copy" and also writes it',
      },
      {
        why: 'a Panel shows one Item twice',
        edit: (demo) => rowsOfPanel(demo, 'Build').push({ also: 'Write the brief' }, { also: 'Write the brief' }),
        says: '"Build" shows "Write the brief" twice',
      },
      {
        why: 'a Panel with stages shows an Item written on another Panel, which would put it on a second stage list or in Unsupported',
        edit: (demo) => rowsOfPanel(demo, 'Build').push({ also: 'Collect the parcel' }),
        says: '"Build" has stages, and shows an Item written on another Panel',
      },
      {
        why: 'a section has no heading',
        edit: (demo) => {
          Object.assign(itemsOfStudio(demo).find((one) => one.title === 'Write the brief')!, { sections: [{ heading: ' ', body: 'x' }] });
        },
        says: 'a section with no one-line heading',
      },
      {
        why: 'an Item is given a picture that does not ship',
        edit: (demo) => {
          Object.assign(itemsOfStudio(demo).find((one) => one.title === 'Collect the parcel')!, { image: { file: 'not-there', filename: 'x.png' } });
        },
        says: 'the picture "not-there", which does not ship',
      },
    ])('refuses a dataset where $why', ({ edit, says }) => {
      expect(() => checkedGuestDemo(build(edit))).toThrow(says);
    });

    it('writes a second filing as one more row on its Panel and no second Item, even where the Item sits on a later Panel', () => {
      const before = guestDemoPlan(GUEST_ACCOUNT_NAME, CAPABILITIES_DAY, CAPABILITIES).statements;
      const demo = build((one) => rowsOfPanel(one, 'Tasks').splice(1, 0, { also: 'Wire the form' }));
      const after = guestDemoPlan(GUEST_ACCOUNT_NAME, CAPABILITIES_DAY, demo).statements;

      expect(itemsWritten(after)).toHaveLength(itemsWritten(before).length);
      const wired = itemsWritten(after).find((one) => one.title === 'Wire the form')!;
      const filedOn = after.filter((one) => one.sql.includes('INSERT INTO panel_items ') && one.params![2] === wired.id);
      expect(filedOn.map((one) => one.params![3]).sort()).toEqual([0, 1]);
      expect(new Set(filedOn.map((one) => one.params![1])).size).toBe(2);
      expect(after.filter((one) => one.sql.includes('INSERT INTO panel_items '))).toHaveLength(
        before.filter((one) => one.sql.includes('INSERT INTO panel_items ')).length + 1,
      );
    });

    it('is refused when the plan is made, which is before the reset opens its transaction', () => {
      const demo = build((one) => board(one).cards.push({ item: 'A loose thought', x: 0, y: 0 }));

      expect(() => guestDemoPlan(GUEST_ACCOUNT_NAME, CAPABILITIES_DAY, demo)).toThrow('A loose thought');
    });

    it('names the Workspace it was asked about in a refusal about the other one', () => {
      expect(OTHER_WORKSPACE_NAME).not.toBe(WORKSPACE_NAME);
      const demo = build((one) => board(one).cards.push({ item: 'Somebody else’s Item', x: 0, y: 0 }));

      expect(() => checkedGuestDemo(demo)).toThrow(`"${WORKSPACE_NAME}"`);
    });
  });

  /** The pictures travel in every deploy of the Worker, and what is copied is what the rows name. */
  describe('the demo’s pictures stay small, and the files copied into storage are the ones its attachments name', () => {
    it('weigh under a hundred kilobytes together, thumbnails included', () => {
      const bytes = Object.values(GUEST_DEMO_IMAGES).reduce((sum, one) => sum + one.file.byteLength + one.thumbnail.byteLength, 0);

      expect(bytes).toBeGreaterThan(0);
      expect(bytes).toBeLessThanOrEqual(GUEST_DEMO_IMAGES_AT_MOST);
    });

    it('copies each attached file and its thumbnail under the key its attachment row names', () => {
      const plan = guestDemoPlan(GUEST_ACCOUNT_NAME, CAPABILITIES_DAY, CAPABILITIES);
      const rows = plan.statements.filter((one) => one.sql.includes('INSERT INTO attachments '));

      expect(plan.files.map((one) => one.key)).toEqual(rows.map((one) => String(one.params![3])));
      expect(plan.files.map((one) => one.thumbnailKey)).toEqual(rows.map((one) => `${String(one.params![3])}.thumbnail`));
      for (const [index, file] of plan.files.entries()) {
        expect(rows[index]!.params![5], file.key).toBe(file.bytes.byteLength);
        expect(rows[index]!.params![6], file.key).toBe(file.contentType);
        // A real picture: the signature of a PNG, in both copies.
        expect([...file.bytes.slice(0, 4)]).toEqual([137, 80, 78, 71]);
        expect([...file.thumbnail.slice(0, 4)]).toEqual([137, 80, 78, 71]);
      }
    });

    it('puts the Items inside a parent in the order seeded, each after the parent was made', () => {
      const plan = guestDemoPlan(GUEST_ACCOUNT_NAME, CAPABILITIES_DAY, CAPABILITIES);
      const parent = itemsWritten(plan.statements).find((one) => one.title === 'Plan the launch')!;
      const rows = plan.statements.filter((one) => one.sql.includes('INSERT INTO item_children '));

      expect(rows.map((one) => one.params![3])).toEqual([0, 1]);
      const putInside = rows.map((one) => Date.parse(String(one.params![4])));
      const children = ['Book the venue', 'Send the invitations'].map((title) => itemsWritten(plan.statements).find((one) => one.title === title)!);
      expect(putInside[0]!).toBeGreaterThan(Date.parse(parent.createdAt));
      // And after each child's own making, however much later than the parent that was.
      children.forEach((child, index) => expect(putInside[index]!).toBeGreaterThan(Date.parse(child.createdAt)));
      expect(putInside[1]!).toBeGreaterThan(putInside[0]!);
    });

    it('flags every statement, so a restore’s replay over an older shape can skip what that shape cannot take', () => {
      for (const day of [DAY, CAPABILITIES_DAY]) {
        const { statements } = guestDemoPlan(GUEST_ACCOUNT_NAME, day, day === DAY ? undefined : CAPABILITIES);
        expect(statements.length).toBeGreaterThan(0);
        expect(statements.filter((one) => !one.replayTolerant)).toEqual([]);
      }
    });

    it('ships a picture with the demonstration a guest opens on, so a reset has a file to copy', () => {
      expect(guestDemoPlan(GUEST_ACCOUNT_NAME, DAY).files.length).toBeGreaterThan(0);
    });
  });
});

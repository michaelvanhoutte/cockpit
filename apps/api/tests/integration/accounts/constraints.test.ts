import { beforeEach, describe, expect, inject, it } from 'vitest';
import { applyD1Migrations, env } from 'cloudflare:test';
import { MAX_ROW_HEIGHT, MIN_ROW_HEIGHT, NAME_MAX_LENGTH, WORKSPACE_THEMES } from '@cockpit/shared';
import {
  ACCOUNT_NAME,
  DASHBOARD_ID,
  WORKSPACE_ID,
  inTheStore,
  seedRegister,
  startFromEmpty,
} from '../seed.js';

const ITEM_TYPE_COLORS = WORKSPACE_THEMES.map((theme) => theme.tint);

/**
 * Integration level, and deliberately not through `SELF.fetch`. The rules below
 * are the store's own refusals, and nothing invalid can be driven at them
 * through the HTTP layer: the command handlers shape-validate with Zod and
 * check that what a change names actually exists. The whole point of these
 * constraints is to be the lock behind that one. An account's store is this
 * service's real infrastructure and this is what entering it directly looks
 * like.
 *
 * Where a handler's own refusal is the observable behaviour - an unknown
 * workspace is a 404, not a foreign-key error - that belongs at the HTTP tier
 * and lives in tests/integration/http/item-changes.test.ts. These cases are
 * only about what the store does when something gets past the handlers.
 *
 * They also stand in for a check the tooling cannot do. The statements that
 * create these tables are written out by hand in src/accounts/changes.ts, and
 * src/db/schema.ts's counterpart is only what queries are written against, so
 * nothing but this file would notice the two drifting apart.
 */

const AT = '2026-08-12T10:00:00.000Z';

const AN_ITEM: Record<string, unknown> = {
  id: 'placeholder',
  tenant_id: ACCOUNT_NAME,
  workspace_id: WORKSPACE_ID,
  source: 'internal',
  title: 'Make appointment with Novy',
  status: 'to_process',
  unseen: 0,
  created_at: AT,
  updated_at: AT,
};

let seq = 0;
function nextId(): string {
  seq += 1;
  return `018f0000-0000-7000-8000-${String(seq).padStart(12, '0')}`;
}

/** Writes an item, valid except for whatever the case overrides. */
async function fileItem(overrides: Record<string, unknown> = {}): Promise<void> {
  const row = { ...AN_ITEM, ...overrides, id: overrides.id ?? nextId() };
  const columns = Object.keys(row);
  await inTheStore((sql) => {
    sql.exec(
      `INSERT INTO items (${columns.join(', ')}) VALUES (${columns.map(() => '?').join(', ')})`,
      ...Object.values(row),
    );
  });
}

/**
 * A type written straight into the store, past the handlers that would have
 * checked it - which is what the constraints are there for (architecture, "The
 * database is the second lock").
 */
async function makeType(overrides: Record<string, unknown> = {}): Promise<void> {
  const row = {
    id: nextId(),
    tenant_id: ACCOUNT_NAME,
    name: 'Question',
    folded_name: 'question',
    color: ITEM_TYPE_COLORS[2],
    position: 0,
    created_at: AT,
    ...overrides,
  };
  const columns = Object.keys(row);
  await inTheStore((sql) => {
    sql.exec(
      `INSERT INTO item_types (${columns.join(', ')}) VALUES (${columns.map(() => '?').join(', ')})`,
      ...Object.values(row),
    );
  });
}

async function linkItem(overrides: Record<string, unknown> = {}): Promise<void> {
  const row = {
    id: nextId(),
    tenant_id: ACCOUNT_NAME,
    item_id: 'placeholder',
    kind: 'person',
    label: 'Anna',
    created_at: AT,
    ...overrides,
  };
  const columns = Object.keys(row);
  await inTheStore((sql) => {
    sql.exec(
      `INSERT INTO associations (${columns.join(', ')}) VALUES (${columns.map(() => '?').join(', ')})`,
      ...Object.values(row),
    );
  });
}

async function attachFile(overrides: Record<string, unknown> = {}): Promise<void> {
  const row = {
    id: nextId(),
    tenant_id: ACCOUNT_NAME,
    item_id: 'placeholder',
    r2_key: 'placeholder-key',
    filename: 'photo.png',
    size: 100,
    content_type: 'image/png',
    created_at: AT,
    ...overrides,
  };
  const columns = Object.keys(row);
  await inTheStore((sql) => {
    sql.exec(
      `INSERT INTO attachments (${columns.join(', ')}) VALUES (${columns.map(() => '?').join(', ')})`,
      ...Object.values(row),
    );
  });
}

beforeEach(async () => {
  await applyD1Migrations(env.DB, inject('migrations'));
  await startFromEmpty();
  await seedRegister();
  seq = 0;
});

describe('Capture', () => {
  describe('a captured thought is always filed in a workspace that exists', () => {
    it('is stored when the workspace is one the person has', async () => {
      await expect(fileItem()).resolves.toBeUndefined();
    });

    it('is refused against a workspace that was never created', async () => {
      await expect(fileItem({ workspace_id: 'ws-nope' })).rejects.toThrow();
    });
  });

  describe('what the product stores is what comes back', () => {
    it('refuses a value it would have to reshape to store', async () => {
      // No CHECK covers `title`, so STRICT is the only thing that can refuse
      // this - which is what makes it the case that fails if STRICT is lost.
      await expect(
        inTheStore((sql) => {
          sql.exec(
            `INSERT INTO items (id, tenant_id, workspace_id, source, title, status, unseen, created_at, updated_at)
             VALUES (?, ?, ?, 'internal', x'deadbeef', 'to_process', 0, ?, ?)`,
            nextId(),
            ACCOUNT_NAME,
            WORKSPACE_ID,
            AT,
            AT,
          );
        }),
      ).rejects.toThrow();
    });

    it('holds every table to it, so a rewritten schema cannot quietly drop it', async () => {
      // STRICT is a keyword no tool emits for us, so every statement in
      // changes.ts carries it by hand and a rewritten one silently would not.
      // This is that guard.
      const tables = await inTheStore((sql) =>
        sql
          .exec<{ name: string; strict: number }>(
            `SELECT name, strict FROM pragma_table_list
              WHERE schema = 'main'
                AND name IN ('workspaces', 'dashboards', 'panels', 'layouts',
                             'layout_rows', 'panel_placements', 'panel_items',
                             'items', 'item_types',
                             'associations', 'commands', 'decision_history',
                             'text_corrections',
                             'duplicate_settlements', 'series_panels')
              ORDER BY name`,
          )
          .toArray(),
      );

      expect(tables.map((t) => t.name)).toEqual([
        'associations',
        'commands',
        'dashboards',
        'decision_history',
        'duplicate_settlements',
        'item_types',
        'items',
        'layout_rows',
        'layouts',
        'panel_items',
        'panel_placements',
        'panels',
        'series_panels',
        'text_corrections',
        'workspaces',
      ]);
      expect(tables.filter((t) => t.strict !== 1)).toEqual([]);
    });

    it('points every link at a real table', async () => {
      // SQLite accepts a FOREIGN KEY naming a table that does not exist and
      // only complains on the first write, so a typo in the hand-written DDL
      // would otherwise sit there until somebody captured something.
      // One query per table, gathered here rather than UNIONed in SQL: SQLite
      // caps a compound SELECT at a handful of terms and answers "too many
      // terms in compound SELECT" once there are more tables than that - which
      // there now are.
      const targets = await inTheStore((sql) => {
        const found = new Set<string>();
        for (const table of [
          'items',
          'associations',
          'dashboards',
          'panels',
          'layouts',
          'layout_rows',
          'panel_placements',
          'panel_items',
          'decision_history',
          'text_corrections',
          'duplicate_settlements',
          'series_panels',
        ]) {
          for (const row of sql
            .exec<{ target: string }>(`SELECT "table" AS target FROM pragma_foreign_key_list(?)`, table)
            .toArray()) {
            found.add(row.target);
          }
        }
        return [...found].sort();
      });

      expect(targets).toEqual([
        'dashboards',
        'item_types',
        'items',
        'layouts',
        'panels',
        'series',
        'workspaces',
      ]);
    });
  });
});

describe('Triage', () => {
  describe('a type only ever holds values the product defines', () => {
    it.each([
      {
        situation: 'a colour that is not one the palette offers',
        override: { color: '#123456', folded_name: 'one' },
      },
      { situation: 'a place in the list that is not an order', override: { position: -1, folded_name: 'two' } },
      { situation: 'a made time that is not a moment', override: { created_at: 'yesterday', folded_name: 'three' } },
      { situation: 'a deleted time that is not a moment', override: { deleted_at: 'later', folded_name: 'four' } },
    ])('refuses $situation', async ({ override }) => {
      await expect(makeType(override)).rejects.toThrow();
    });

    it('accepts a type wearing one of the palette’s colours', async () => {
      await expect(
        makeType({ color: ITEM_TYPE_COLORS[5], folded_name: 'five' }),
      ).resolves.toBeUndefined();
    });
  });

  describe('an item only ever holds values the product defines', () => {
    it.each([
      { situation: 'a status that is not one of the triage outcomes', override: { status: 'banana' } },
      { situation: 'a priority that is not low, normal or high', override: { priority: 'urgent' } },
      { situation: 'a focus horizon that is not one of the horizons', override: { focus_horizon: 'someday' } },
      { situation: 'a source no connector produces', override: { source: 'carrier-pigeon' } },
      { situation: 'a seen-or-unseen flag that is neither', override: { unseen: 7 } },
      { situation: 'a due date that is not a calendar date', override: { due_date: '31-08-2026' } },
      { situation: 'a due date no calendar has', override: { due_date: '2026-02-31' } },
      { situation: 'a captured time that is not a moment', override: { created_at: 'yesterday' } },
      // The wire contract is UTC-only (z.iso.datetime()). Both of these were
      // once let through: the day check converts an offset to UTC before
      // comparing, so it only caught the offsets that happened to land on
      // another day, and a string with no zone at all passed on length alone.
      { situation: 'a time told in somebody else’s clock', override: { source_timestamp: '2026-08-12T13:00:00.000+02:00' } },
      { situation: 'a time that never says which clock', override: { source_timestamp: '2026-08-12T01:00:00.000' } },
    ])('refuses $situation', async ({ override }) => {
      await expect(fileItem(override)).rejects.toThrow();
    });

    it.each([
      { how: 'guessed', stored: false },
      { how: 'suggestion', stored: true },
      { how: null, stored: true },
    ])('holds how a first filing was made to the three kinds, or none: $how', async ({ how, stored }) => {
      const itemId = nextId();
      await fileItem({ id: itemId });
      const panelId = nextId();
      await inTheStore((sql) => {
        sql.exec(
          `INSERT INTO panels (id, tenant_id, dashboard_id, name, folded_name, created_at) VALUES (?, ?, ?, 'Falcon', 'falcon', ?)`,
          panelId,
          ACCOUNT_NAME,
          DASHBOARD_ID,
          AT,
        );
      });
      const filed = inTheStore((sql) => {
        sql.exec(
          `INSERT INTO filing_decisions (id, tenant_id, workspace_id, item_id, kind, chosen_panel_id, decided_at, how) VALUES (?, ?, ?, ?, 'panel', ?, ?, ?)`,
          nextId(),
          ACCOUNT_NAME,
          WORKSPACE_ID,
          itemId,
          panelId,
          AT,
          how,
        );
      });
      if (stored) await filed;
      else await expect(filed).rejects.toThrow();
    });

    it('still accepts a moment on the far side of the day from UTC', async () => {
      // Late-evening UTC is the case a day-boundary bug shows up on first.
      await expect(
        fileItem({ source_timestamp: '2026-08-31T23:30:00.000Z' }),
      ).resolves.toBeUndefined();
    });

    it('still accepts the dates and times it is given nothing for', async () => {
      await expect(
        fileItem({ due_date: null, snoozed_until: null, deleted_at: null }),
      ).resolves.toBeUndefined();
    });
  });
});

describe('Workspace management', () => {
  describe('two workspaces never go by the same name', () => {
    async function makeWorkspaceRow(id: string, name: string): Promise<void> {
      await inTheStore((sql) => {
        sql.exec(
          'INSERT INTO workspaces (id, tenant_id, name, folded_name, color, created_at) VALUES (?, ?, ?, ?, ?, ?)',
          id,
          ACCOUNT_NAME,
          name,
          name.toLowerCase(),
          '#3f8f78',
          AT,
        );
      });
    }

    it.each([
      { situation: 'the same name', name: 'Workspace 1' },
      { situation: 'the same name in another case', name: 'workspace 1' },
    ])('is refused $situation', async ({ name }) => {
      // The workspace an account starts with is called Workspace 1. The handlers ask
      // first and answer with a message, so nothing invalid reaches here
      // through the interface - which is exactly why this rule is checked
      // against the store itself ("The database is the second lock"). It is
      // what still holds when two creates race past that check, and it has to
      // *refuse* rather than quietly drop the row, or the second one reports
      // success having written nothing.
      await expect(makeWorkspaceRow(nextId(), name)).rejects.toThrow();
    });

    it('is allowed once the workspace holding the name is gone', async () => {
      await inTheStore((sql) => {
        sql.exec('UPDATE workspaces SET deleted_at = ? WHERE id = ?', AT, WORKSPACE_ID);
      });

      await expect(makeWorkspaceRow(nextId(), 'Workspace 1')).resolves.toBeUndefined();
    });
  });
});

describe('Associations', () => {
  describe('a link always points at an item that exists', () => {
    it('is stored when the item was captured', async () => {
      const itemId = nextId();
      await fileItem({ id: itemId });
      await expect(linkItem({ item_id: itemId })).resolves.toBeUndefined();
    });

    it('is refused when the item was never captured', async () => {
      await expect(linkItem({ item_id: nextId() })).rejects.toThrow();
    });

    it('is refused when the link is not to a person, project or topic', async () => {
      const itemId = nextId();
      await fileItem({ id: itemId });
      await expect(linkItem({ item_id: itemId, kind: 'sandwich' })).rejects.toThrow();
    });
  });
});

describe('Item editing', () => {
  describe('an attachment always points at an item that exists', () => {
    it('is stored when the item was captured', async () => {
      const itemId = nextId();
      await fileItem({ id: itemId });
      await expect(attachFile({ item_id: itemId })).resolves.toBeUndefined();
    });

    it('is refused when the item was never captured', async () => {
      await expect(attachFile({ item_id: nextId() })).rejects.toThrow();
    });
  });

  describe('a stored file always has a positive size', () => {
    it('is stored at a positive size', async () => {
      const itemId = nextId();
      await fileItem({ id: itemId });
      await expect(attachFile({ item_id: itemId, size: 1 })).resolves.toBeUndefined();
    });

    it('is refused at zero', async () => {
      const itemId = nextId();
      await fileItem({ id: itemId });
      await expect(attachFile({ item_id: itemId, size: 0 })).rejects.toThrow();
    });

    it('is refused negative', async () => {
      const itemId = nextId();
      await fileItem({ id: itemId });
      await expect(attachFile({ item_id: itemId, size: -1 })).rejects.toThrow();
    });
  });
});

describe('Panels', () => {
  /** The dashboard every workspace is created with, which is what panels hang off. */

  async function putPanel(overrides: Record<string, unknown> = {}): Promise<void> {
    const row = {
      id: nextId(),
      tenant_id: ACCOUNT_NAME,
      dashboard_id: DASHBOARD_ID,
      name: 'Project Falcon',
      folded_name: 'project falcon',
      created_at: AT,
      ...overrides,
    };
    const columns = Object.keys(row);
    await inTheStore((sql) => {
      sql.exec(
        `INSERT INTO panels (${columns.join(', ')}) VALUES (${columns.map(() => '?').join(', ')})`,
        ...Object.values(row),
      );
    });
  }

  async function putLayout(overrides: Record<string, unknown> = {}): Promise<void> {
    const row = {
      id: nextId(),
      tenant_id: ACCOUNT_NAME,
      dashboard_id: DASHBOARD_ID,
      created_at: AT,
      ...overrides,
    };
    const columns = Object.keys(row);
    await inTheStore((sql) => {
      sql.exec(
        `INSERT INTO layouts (${columns.join(', ')}) VALUES (${columns.map(() => '?').join(', ')})`,
        ...Object.values(row),
      );
    });
  }

  async function putFiling(overrides: Record<string, unknown> = {}): Promise<void> {
    const row = {
      tenant_id: ACCOUNT_NAME,
      panel_id: 'placeholder',
      item_id: 'placeholder',
      position: 0,
      created_at: AT,
      ...overrides,
    };
    const columns = Object.keys(row);
    await inTheStore((sql) => {
      sql.exec(
        `INSERT INTO panel_items (${columns.join(', ')}) VALUES (${columns.map(() => '?').join(', ')})`,
        ...Object.values(row),
      );
    });
  }

  async function putPlacement(overrides: Record<string, unknown> = {}): Promise<void> {
    const row = {
      tenant_id: ACCOUNT_NAME,
      layout_id: 'placeholder',
      panel_id: 'placeholder',
      row_index: 0,
      position: 0,
      span: 4,
      ...overrides,
    };
    const columns = Object.keys(row);
    await inTheStore((sql) => {
      sql.exec(
        `INSERT INTO panel_placements (${columns.join(', ')}) VALUES (${columns.map(() => '?').join(', ')})`,
        ...Object.values(row),
      );
    });
  }

  describe('two panels of one dashboard never go by the same name', () => {
    it.each([
      { situation: 'the same name', folded: 'project falcon' },
      { situation: 'the same name in another case', folded: 'project falcon' },
    ])('is refused $situation', async ({ folded }) => {
      // The handlers ask first and answer with a message, so nothing invalid
      // reaches here through the interface - which is exactly why this is
      // checked against the store itself ("The database is the second lock").
      // It has to *refuse* rather than quietly drop the row, or two adds racing
      // past the check would both report success having written one panel.
      await putPanel();
      await expect(putPanel({ folded_name: folded })).rejects.toThrow();
    });

    it('is allowed on another dashboard, which is what makes the scope the dashboard', async () => {
      const elsewhere = nextId();
      await inTheStore((sql) => {
        sql.exec(
          `INSERT INTO dashboards (id, tenant_id, workspace_id, name, folded_name, created_at)
           VALUES (?, ?, ?, 'Research', 'research', ?)`,
          elsewhere,
          ACCOUNT_NAME,
          WORKSPACE_ID,
          AT,
        );
      });
      await putPanel();

      await expect(putPanel({ dashboard_id: elsewhere })).resolves.toBeUndefined();
    });

    it('is allowed once the panel holding the name is gone', async () => {
      const doomed = nextId();
      await putPanel({ id: doomed });
      await inTheStore((sql) => {
        sql.exec('UPDATE panels SET deleted_at = ? WHERE id = ?', AT, doomed);
      });

      await expect(putPanel()).resolves.toBeUndefined();
    });
  });

  describe('a panel always sits on a dashboard that exists', () => {
    it('is refused against a dashboard that was never created', async () => {
      await expect(putPanel({ dashboard_id: 'db-nope' })).rejects.toThrow();
    });
  });

  describe('which kinds a Panel may have is the product’s, not the store’s', () => {
    it('stores a kind no release makes yet', async () => {
      await expect(putPanel({ kind: 'timeline', folded_name: 'kind' })).resolves.toBeUndefined();
    });

    it.each([
      { situation: 'a made time that is not a moment', override: { created_at: 'yesterday' } },
      { situation: 'a deleted time that is not a moment', override: { deleted_at: 'later' } },
      { situation: 'a read-only flag that is neither', override: { read_only: 2 } },
      { situation: 'a never-propose flag that is neither', override: { never_propose: 2 } },
    ])('still refuses $situation', async ({ override }) => {
      await expect(putPanel(override)).rejects.toThrow();
    });
  });

  describe('an arrangement only ever holds a place the grid can draw', () => {
    it.each([
      { situation: 'a share bigger than a whole row', override: { span: 13 } },
      { situation: 'a share of nothing at all', override: { span: 0 } },
      { situation: 'a place before the first one in its row', override: { position: -1 } },
      { situation: 'a row before the first one', override: { row_index: -1 } },
    ])('refuses $situation', async ({ override }) => {
      const layoutId = nextId();
      const panelId = nextId();
      await putLayout({ id: layoutId });
      await putPanel({ id: panelId });

      await expect(
        putPlacement({ layout_id: layoutId, panel_id: panelId, ...override }),
      ).rejects.toThrow();
    });

    it('is stored when the panel and the layout are both real', async () => {
      const layoutId = nextId();
      const panelId = nextId();
      await putLayout({ id: layoutId });
      await putPanel({ id: panelId });

      await expect(
        putPlacement({ layout_id: layoutId, panel_id: panelId }),
      ).resolves.toBeUndefined();
    });

    it.each([
      { situation: 'the layout was never made', which: 'layout' },
      { situation: 'the panel was never added', which: 'panel' },
    ])('is refused when $situation', async ({ which }) => {
      const layoutId = nextId();
      const panelId = nextId();
      if (which !== 'layout') await putLayout({ id: layoutId });
      if (which !== 'panel') await putPanel({ id: panelId });

      await expect(putPlacement({ layout_id: layoutId, panel_id: panelId })).rejects.toThrow();
    });

    it('refuses to put one panel in two places in the same layout', async () => {
      const layoutId = nextId();
      const panelId = nextId();
      await putLayout({ id: layoutId });
      await putPanel({ id: panelId });
      await putPlacement({ layout_id: layoutId, panel_id: panelId });

      await expect(
        putPlacement({ layout_id: layoutId, panel_id: panelId, position: 1 }),
      ).rejects.toThrow();
    });
  });

  describe('a row of a layout only ever holds a height a screen could draw', () => {
    async function putRow(overrides: Record<string, unknown> = {}): Promise<void> {
      const row = {
        tenant_id: ACCOUNT_NAME,
        layout_id: 'placeholder',
        row_index: 0,
        height: 240,
        ...overrides,
      };
      const columns = Object.keys(row);
      await inTheStore((sql) => {
        sql.exec(
          `INSERT INTO layout_rows (${columns.join(', ')}) VALUES (${columns.map(() => '?').join(', ')})`,
          ...Object.values(row),
        );
      });
    }

    // A pixel past each end, from the constants themselves: the floor has moved
    // once already, and a literal one below where it used to be goes on passing
    // while testing nothing.
    it.each([
      {
        situation: 'a row taller than any screen could show',
        override: { height: MAX_ROW_HEIGHT + 1 },
      },
      {
        situation: 'a row too short to see what is in it',
        override: { height: MIN_ROW_HEIGHT - 1 },
      },
      { situation: 'a row before the first one', override: { row_index: -1 } },
      // A Section's title, from the same constant the contract refuses it by.
      { situation: 'a Section with an empty title', override: { title: '' } },
      {
        situation: 'a Section titled past the longest a title may be',
        override: { title: 'x'.repeat(NAME_MAX_LENGTH + 1) },
      },
    ])('refuses $situation', async ({ override }) => {
      const layoutId = nextId();
      await putLayout({ id: layoutId });

      await expect(putRow({ layout_id: layoutId, ...override })).rejects.toThrow();
    });

    it('keeps a row with no height of its own, which is one as tall as what is in it', async () => {
      const layoutId = nextId();
      await putLayout({ id: layoutId });

      await expect(putRow({ layout_id: layoutId, height: null })).resolves.toBeUndefined();
    });

    it('refuses a row of a layout that was never made', async () => {
      await expect(putRow({ layout_id: nextId() })).rejects.toThrow();
    });

    it('refuses two rows at the same place in one layout', async () => {
      const layoutId = nextId();
      await putLayout({ id: layoutId });
      await putRow({ layout_id: layoutId, row_index: 0 });

      await expect(putRow({ layout_id: layoutId, row_index: 0, height: 300 })).rejects.toThrow();
    });
  });

  describe('a filing only ever names a real panel and a real item, in a real place', () => {
    it.each([
      { situation: 'a place before the first one', override: { position: -1 } },
      { situation: 'a filing time that is not a moment', override: { created_at: 'yesterday' } },
    ])('refuses $situation', async ({ override }) => {
      const panelId = nextId();
      const itemId = nextId();
      await putPanel({ id: panelId });
      await fileItem({ id: itemId });

      await expect(
        putFiling({ panel_id: panelId, item_id: itemId, ...override }),
      ).rejects.toThrow();
    });

    it.each([
      { situation: 'the panel was never added', which: 'panel' },
      { situation: 'the item was never captured', which: 'item' },
    ])('is refused when $situation', async ({ which }) => {
      const panelId = nextId();
      const itemId = nextId();
      if (which !== 'panel') await putPanel({ id: panelId });
      if (which !== 'item') await fileItem({ id: itemId });

      await expect(putFiling({ panel_id: panelId, item_id: itemId })).rejects.toThrow();
    });

    it('refuses to file one item onto the same panel twice', async () => {
      const panelId = nextId();
      const itemId = nextId();
      await putPanel({ id: panelId });
      await fileItem({ id: itemId });
      await putFiling({ panel_id: panelId, item_id: itemId });

      await expect(putFiling({ panel_id: panelId, item_id: itemId, position: 1 })).rejects.toThrow();
    });

    it('files one item onto as many panels as there are, which is what the table is for', async () => {
      // The shape the whole change rests on: nothing constrains `item_id`, so
      // an item has a row per panel it is filed on. A unique index on it — the
      // table the one command that ships would have needed — would fail here.
      const first = nextId();
      const second = nextId();
      const itemId = nextId();
      await putPanel({ id: first });
      await putPanel({ id: second, name: 'Anna', folded_name: 'anna' });
      await fileItem({ id: itemId });

      await putFiling({ panel_id: first, item_id: itemId });

      await expect(putFiling({ panel_id: second, item_id: itemId })).resolves.toBeUndefined();
    });
  });
});

describe('Layouts', () => {
  /**
   * A layout written straight into the store, past `save_layout`, which
   * arranges a dashboard's own layout rather than making a second - so no
   * request can reach the rule below, and the store's own refusal is the
   * whole of what is asked.
   */
  async function putLayoutOn(dashboardId: string): Promise<void> {
    await inTheStore((sql) => {
      sql.exec(
        'INSERT INTO layouts (id, tenant_id, dashboard_id, created_at) VALUES (?, ?, ?, ?)',
        nextId(),
        ACCOUNT_NAME,
        dashboardId,
        AT,
      );
    });
  }

  describe('a dashboard holds at most one layout', () => {
    it('refuses a second layout for one dashboard', async () => {
      await putLayoutOn(DASHBOARD_ID);

      await expect(putLayoutOn(DASHBOARD_ID)).rejects.toThrow();
    });

    it('allows one on each of two dashboards', async () => {
      const other = nextId();
      await inTheStore((sql) => {
        sql.exec(
          `INSERT INTO dashboards (id, tenant_id, workspace_id, name, folded_name, created_at)
           VALUES (?, ?, ?, 'Research', 'research', ?)`,
          other,
          ACCOUNT_NAME,
          WORKSPACE_ID,
          AT,
        );
      });
      await putLayoutOn(DASHBOARD_ID);

      await expect(putLayoutOn(other)).resolves.toBeUndefined();
    });

    it('keeps no list of screen sizes at all', async () => {
      const tables = await inTheStore((sql) =>
        sql
          .exec<{ name: string }>("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'screen_sizes'")
          .toArray(),
      );

      expect(tables).toEqual([]);
    });
  });
});

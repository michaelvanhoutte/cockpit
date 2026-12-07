import { QueryClient } from '@tanstack/react-query';
import {
  dashboardSchema,
  filingSchema,
  itemSchema,
  paintedWorkspace,
  panelSchema,
  workspaceSchema,
  workspaceSnapshotSchema,
  WORKSPACE_THEMES,
  type Filing,
  type Item,
  type WorkspaceSnapshot,
} from '@cockpit/shared';

/**
 * The example Cockpit *Show me* opens, as made-up content and the reads built
 * from it.
 *
 * **Fixed content, made on the device**: nothing here is read from the
 * account, so the example is the same for an account with nothing in it and for
 * one with a thousand Items, and it shows none of the person's own names. One
 * life runs through it (Work and Private; in Private the Dashboards Admin,
 * Volleyball club and Podcast; in the podcast the Panels Guests, Topics and
 * Locations) so each level is seen where it earns its place.
 *
 * **Complete objects, parsed through the shared schemas**, so a field the app
 * grows is filled by its default or fails the test that builds the example,
 * rather than being a gap the real Inbox and Panels meet on screen.
 */

/** A colour the palette has, by its name, so the example is dressed as a real Workspace is. */
const tintOf = (name: (typeof WORKSPACE_THEMES)[number]['name']) => WORKSPACE_THEMES.find((theme) => theme.name === name)!.tint;

/** The Workspaces of the example, in tab order. */
export interface ExampleLife {
  id: string;
  name: string;
  /** Its accent: one the palette has. */
  color: string;
  /** Mail waiting in its Inbox. */
  mail: string[];
  dashboards: { name: string; panels: { name: string; items: string[] }[] }[];
}

/** Filed in both Guests and Locations: one Item, two Panels. */
export const SHARED_ITEM = 'Episode 12 with Sarah, at the old station';

export const WORK: ExampleLife = {
  id: 'example-work',
  name: 'Work',
  color: tintOf('Teal'),
  mail: [
    'Steering committee moved to Thursday',
    'Falcon budget: final numbers',
    'Candidate for the data role',
    'Re: supplier contract',
  ],
  dashboards: [
    {
      name: 'Project Falcon',
      panels: [
        { name: 'Waiting on others', items: ['Budget sign-off from Finance', 'Test results from the supplier'] },
        { name: 'Decisions', items: ['Go or no-go for the pilot', 'Which region first'] },
        { name: 'Next steering meeting', items: ['Show the new timeline', 'Ask for two more testers'] },
      ],
    },
    {
      name: 'Hiring',
      panels: [
        { name: 'Open roles', items: ['Data engineer', 'Project lead'] },
        { name: 'To interview', items: ['Anna, Tuesday', 'Kofi, Thursday'] },
        { name: 'Onboarding', items: ['Laptop for Lena'] },
      ],
    },
  ],
};

export const PRIVATE: ExampleLife = {
  id: 'example-private',
  name: 'Private',
  color: tintOf('Violet'),
  mail: ['Who drives on Saturday?', 'Your tax return is ready to file', 'Happy to be on the show!', 'Car insurance renewal'],
  dashboards: [
    {
      name: 'Admin',
      panels: [
        { name: 'Bills to pay', items: ['Water bill', 'School trip'] },
        { name: 'Taxes', items: ['File the tax return', 'Find last year’s receipts'] },
        { name: 'House', items: ['Book the boiler service', 'Fix the gate'] },
      ],
    },
    {
      name: 'Volleyball club',
      panels: [
        { name: 'Matches', items: ['Saturday away game: drivers', 'Book the hall for the cup'] },
        { name: 'Volunteers', items: ['Bar shift on Sunday', 'Ask Jan to referee'] },
        { name: 'Kit and gear', items: ['Hand out the new kit'] },
      ],
    },
    {
      name: 'Podcast',
      panels: [
        { name: 'Guests', items: [SHARED_ITEM, 'Ask the mayor', 'Thank Omar for episode 11'] },
        { name: 'Topics', items: ['Why clubs need volunteers', 'Local food markets'] },
        { name: 'Locations', items: [SHARED_ITEM, 'Library meeting room'] },
      ],
    },
  ],
};

/** The example's Workspaces, in tab order. */
export const LIVES: readonly ExampleLife[] = [WORK, PRIVATE];

/** The tenant every row of the example names: nobody's. */
const NOBODY = 'example';

/** A stable id of the shape Items carry, so the same example is built every time. */
const exampleItemId = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

/** One life as a Workspace's read, complete as the screen expects it, with nothing of anyone's in it. */
export function snapshotOf(life: ExampleLife, now: Date): WorkspaceSnapshot {
  const stamp = now.toISOString();
  const itemsByTitle = new Map<string, Item>();
  const itemFor = (title: string): Item => {
    const held = itemsByTitle.get(title);
    if (held) return held;
    const item = itemSchema.parse({
      // Numbered from the life's position, so two Workspaces never share an Item id.
      id: exampleItemId(LIVES.indexOf(life) * 1000 + itemsByTitle.size + 1),
      tenantId: NOBODY,
      workspaceId: life.id,
      workspaceDecided: true,
      capturedMessage: null,
      capturedTimeZone: null,
      source: 'internal',
      sourceId: null,
      sourceLink: null,
      sender: null,
      sourceTimestamp: null,
      sourceResolvedAt: null,
      title,
      description: null,
      textsSettledAt: null,
      textsProposedAt: null,
      readings: null,
      proposedPanelId: null,
      proposedPanelReason: null,
      proposedPanelFit: null,
      nextAction: null,
      completedAt: null,
      startedAt: null,
      priority: null,
      prioritySetAt: null,
      dueDate: null,
      dueDateSetAt: null,
      dueDateChosenAt: null,
      unseen: false,
      deletedAt: null,
      createdAt: stamp,
      updatedAt: stamp,
    });
    itemsByTitle.set(title, item);
    return item;
  };

  // The mail first, so it is what the Inbox lists; everything filed comes after.
  life.mail.forEach(itemFor);
  const dashboards: WorkspaceSnapshot['dashboards'] = [];
  const panels: WorkspaceSnapshot['panels'] = [];
  const filings: Filing[] = [];
  life.dashboards.forEach((one, d) => {
    const dashboardId = `${life.id}-d${d}`;
    dashboards.push(dashboardSchema.parse({ id: dashboardId, tenantId: NOBODY, workspaceId: life.id, name: one.name }));
    one.panels.forEach((panel, p) => {
      const panelId = `${dashboardId}-p${p}`;
      panels.push(panelSchema.parse({ id: panelId, tenantId: NOBODY, dashboardId, name: panel.name, kind: 'items' }));
      panel.items.forEach((title, position) =>
        filings.push(filingSchema.parse({ panelId, itemId: itemFor(title).id, position })),
      );
    });
  });

  const painted = paintedWorkspace({ color: life.color });
  return workspaceSnapshotSchema.parse({
    workspace: workspaceSchema.parse({
      id: life.id,
      tenantId: NOBODY,
      name: life.name,
      color: painted.color,
      bar: painted.bar,
      ground: painted.ground,
      header: painted.header,
    }),
    items: [...itemsByTitle.values()],
    dashboards,
    panels,
    layouts: [],
    filings,
    associations: [],
    generatedAt: stamp,
  });
}

/**
 * A cache of its own holding the example's reads, so the real Inbox and Panels
 * draw it without a call to the server.
 *
 * **It never reads, and is never saved.** Nothing in it is ever out of date or
 * refetched, and a read it does not hold stays waiting instead of going out; it
 * is not the app's cache, so what saves the app's reads to the device
 * (`persistence.tsx`) never sees it. The example drops it when it closes.
 */
export function exampleCache(now: Date): QueryClient {
  const cache = new QueryClient({
    defaultOptions: {
      queries: {
        enabled: false,
        retry: false,
        staleTime: Infinity,
        gcTime: Infinity,
        refetchOnMount: false,
        refetchOnWindowFocus: false,
        refetchOnReconnect: false,
      },
    },
  });
  for (const life of LIVES) cache.setQueryData(['snapshot', life.id], snapshotOf(life, now));
  return cache;
}

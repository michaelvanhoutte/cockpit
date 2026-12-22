import { afterEach, beforeEach, describe, expect, inject, it } from 'vitest';
import { env, applyD1Migrations } from 'cloudflare:test';
import { workspaceSnapshotSchema } from '@cockpit/shared';
import type { Item } from '@cockpit/shared';
import type { Connector } from '@cockpit/connector-sdk';
import {
  TASK_TYPE_ID,
  WORKSPACE_ID,
  asUser,
  inTheStore,
  seedRegister,
  startFromEmpty,
} from '../seed.js';

/**
 * Integration level, through the real Worker: that a browser cannot say where
 * a capture came from is a property of the route, not of any function under it.
 */
beforeEach(async () => {
  await applyD1Migrations(env.DB, inject('migrations'));
  await startFromEmpty();
  await seedRegister();
});

describe('Capture', () => {
  describe('only an app connection can say an Item came from an app', () => {
    it('drops the source a browser names, and the Item is Own', async () => {
      const itemId = '018f0000-0000-7000-8000-000000000001';
      const response = await asUser('http://cockpit.test/v1/commands/capture_item', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          commandId: '018f0000-0000-7000-8000-000000000002',
          issuedAt: '2026-09-30T10:00:00.000Z',
          workspaceId: WORKSPACE_ID,
          itemId,
          message: 'Ring the plumber',
          capturedFrom: { source: 'mcp', sourceId: 'claude-1', sender: 'Claude' },
        }),
      });
      expect(response.status).toBe(200);

      const snapshot = await asUser(`http://cockpit.test/v1/workspaces/${WORKSPACE_ID}/snapshot`);
      const held = ((await snapshot.json()) as { items: Item[] }).items.find(
        (item) => item.id === itemId,
      )!;
      expect([held.source, held.sender]).toEqual(['internal', null]);
    });
  });

  /**
   * The wire's source is the connector id the store names, whatever it is
   * ("Read a connector id as an Item's source", issue 925), Gmail's included
   * ("Take source names out of the shared contract", issue 927). Nothing
   * writes `outlook`, and nothing can name a connector on an Item captured
   * inside Cockpit, so the store is arranged directly: the one case where the
   * interface cannot reach the behaviour.
   */
  describe('an Item whose connector the store names is served under that connector', () => {
    it.each([
      { situation: 'Gmail, under its own id', connector: 'gmail', served: 'gmail' },
      { situation: 'a connector nothing in Cockpit names', connector: 'outlook', served: 'outlook' },
    ])('$situation', async ({ connector, served }) => {
      const itemId = '018f0000-0000-7000-8000-000000000011';
      const captured = await asUser('http://cockpit.test/v1/commands/capture_item', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          commandId: '018f0000-0000-7000-8000-000000000012',
          issuedAt: '2026-09-30T10:00:00.000Z',
          workspaceId: WORKSPACE_ID,
          itemId,
          message: 'Reply to Anna',
        }),
      });
      expect(captured.status).toBe(200);
      await inTheStore((sql) => {
        sql.exec('UPDATE items SET source_connector = ? WHERE id = ?', connector, itemId);
      });

      const snapshot = await asUser(`http://cockpit.test/v1/workspaces/${WORKSPACE_ID}/snapshot`);
      expect(snapshot.status).toBe(200);
      // Parsed the way the web client parses it, so a source the contract refuses fails here.
      const held = workspaceSnapshotSchema.parse(await snapshot.json()).items.find((item) => item.id === itemId)!;
      expect(held.source).toBe(served);
    });
  });
});

/** A connector the registry holds in this test alone, so its name can only have come from its manifest. */
const OUTLOOK: Connector = {
  manifest: {
    id: 'outlook',
    displayName: 'Outlook',
    cardText: 'A mailbox.',
    supportsPush: false,
    auth: { kind: 'none' },
  },
  async sync() {},
};

const settings = env as unknown as Record<string, string | undefined>;

/**
 * "Take source names out of the shared contract" (issue 927): what a source is
 * called comes with the Workspace, so the app draws it from the copy it keeps
 * with no request of its own. Integration because the names are the
 * environment's registry, read on the way out of the real route.
 */
describe('Connector management', () => {
  describe('a source is called what its connector calls itself, configured here or not, and a source nothing names by its id', () => {
    afterEach(() => {
      delete env.TEST_CONNECTORS;
    });

    it.each([
      { situation: 'Teams, by its manifest', unset: null, id: 'teams', called: 'Microsoft Teams' },
      { situation: 'a connector registered here alone, by its manifest', unset: null, id: 'outlook', called: 'Outlook' },
      { situation: 'Gmail, by its manifest', unset: null, id: 'gmail', called: 'Gmail' },
      { situation: 'Claude Code, by the name the core still gives it', unset: null, id: 'claude-code', called: 'Claude Code' },
      { situation: 'Teams where its bot is not configured, by its manifest still', unset: 'MS_BOT_APP_ID', id: 'teams', called: 'Microsoft Teams' },
      { situation: 'Gmail where its Google client is not configured, by its manifest still', unset: 'GMAIL_CLIENT_ID', id: 'gmail', called: 'Gmail' },
      { situation: 'an app connected to Cockpit: never named here', unset: null, id: 'mcp', called: undefined },
    ])('$situation', async ({ unset, id, called }) => {
      env.TEST_CONNECTORS = [OUTLOOK];
      const kept = unset ? settings[unset] : undefined;
      if (unset) delete settings[unset];
      try {
        const snapshot = await asUser(`http://cockpit.test/v1/workspaces/${WORKSPACE_ID}/snapshot`);
        expect(snapshot.status).toBe(200);
        const { sourceNames } = workspaceSnapshotSchema.parse(await snapshot.json());
        expect(sourceNames?.[id]).toBe(called);
      } finally {
        if (unset) settings[unset] = kept;
      }
    });
  });

  /** "Open Items captured with a pasted Teams message link in Teams" (issue 1738): the registry's declarations travel beside the names. */
  describe('the Workspace carries the message links connectors declare, by connector id', () => {
    it('Teams declares its three hosts, and a connector declaring none is absent', async () => {
      env.TEST_CONNECTORS = [OUTLOOK];
      try {
        const snapshot = await asUser(`http://cockpit.test/v1/workspaces/${WORKSPACE_ID}/snapshot`);
        const { messageLinks } = workspaceSnapshotSchema.parse(await snapshot.json());
        expect(messageLinks?.teams?.map((one) => one.host).sort()).toEqual([
          'teams.cloud.microsoft',
          'teams.live.com',
          'teams.microsoft.com',
        ]);
        expect(messageLinks?.teams?.every((one) => one.pathStart === '/l/message/')).toBe(true);
        expect(messageLinks?.outlook).toBeUndefined();
      } finally {
        delete env.TEST_CONNECTORS;
      }
    });
  });

  /** "Open a Gmail Item at its email on a phone" (issue 1837): the declaration travels beside the message links, Gmail configured here or not. */
  describe('the Workspace carries how a source’s own website wants an address on a phone, by connector id', () => {
    it.each([
      { situation: 'Gmail configured here', unset: null },
      { situation: 'Gmail where its Google client is not configured', unset: 'GMAIL_CLIENT_ID' },
    ])('$situation names Gmail’s phone address, and a source declaring none is absent', async ({ unset }) => {
      env.TEST_CONNECTORS = [OUTLOOK];
      const kept = unset ? settings[unset] : undefined;
      if (unset) delete settings[unset];
      try {
        const snapshot = await asUser(`http://cockpit.test/v1/workspaces/${WORKSPACE_ID}/snapshot`);
        const { phoneLinks, mailSources } = workspaceSnapshotSchema.parse(await snapshot.json());
        expect(phoneLinks?.gmail).toMatchObject({ host: 'mail.google.com', path: '/mail/mu/mp/', mailboxParam: 'authuser' });
        expect(phoneLinks?.outlook).toBeUndefined();
        expect(phoneLinks?.teams).toBeUndefined();
        expect([...(mailSources ?? [])].sort()).toEqual(['gmail', 'outlook']);
      } finally {
        delete env.TEST_CONNECTORS;
        if (unset) settings[unset] = kept;
      }
    });
  });
});

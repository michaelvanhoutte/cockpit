import { beforeEach, describe, expect, it } from 'vitest';
import { env } from 'cloudflare:test';
import { ACCOUNT_NAME, WORKSPACE_ID, alsoWorkspaces, inStoreAsItIs, storeNamed } from '../seed.js';
import { EMBEDDING_MODEL } from '../../../src/embeddings/index.js';
import { NOTES_COMPARED } from '../../../src/domain/filing-suggestions.js';
import { ADDRESSES_SHOWN, NOTES_INSIDE_READ } from '../../../src/domain/addresses.js';
import { aModelThatReads, aPanel, captureANote, moveOnto, neverPropose, nextId, postChange } from './note-cleanup.support.js';

/**
 * Integration level, because where notes sharing an email's addresses sit is
 * the store's own queries ("Inbox filing suggestions: a Gmail email's addresses
 * are dropped when it is brought in…", issue 2168): the read the suggestion job
 * makes (`filingContext`), against a real store. How Claude is shown it is
 * `tests/unit/ai/prompts/suggest-a-filing.v3.test.ts`; what the company part of
 * an address is, `tests/unit/domain/addresses.test.ts`.
 *
 * Addresses are written straight into the store: the read is what is asked
 * about here, and keeping them is item-addresses.test.ts's.
 */

aModelThatReads();

/** An Item holding these addresses, as a check would leave it. */
async function holding(itemId: string, addresses: string[]): Promise<void> {
  await inStoreAsItIs(ACCOUNT_NAME, (sql) => sql.exec('UPDATE items SET addresses = ? WHERE id = ? AND tenant_id = ?', JSON.stringify(addresses), itemId, ACCOUNT_NAME));
}

/** A note holding `addresses`, placed on `panelId`. */
async function anEmailOn(panelId: string, addresses: string[]): Promise<string> {
  const itemId = await captureANote({ message: `an earlier email from ${addresses.join(', ')}` });
  await holding(itemId, addresses);
  await moveOnto(itemId, panelId);
  return itemId;
}

/** What the suggestion job reads beside the note: where notes sharing its addresses sit. */
async function seenFor(noteId: string) {
  const answer = await storeNamed(ACCOUNT_NAME).filingContext(ACCOUNT_NAME, noteId, WORKSPACE_ID, EMBEDDING_MODEL);
  if (answer.status !== 'ok') throw new Error(`the store did not answer: ${answer.status}`);
  return { addresses: answer.value.addresses, companies: answer.value.companies };
}

/** A mailbox of the account signed in as this address, connected after the notes below kept it. */
async function connectedAs(displayName: string): Promise<void> {
  await inStoreAsItIs(ACCOUNT_NAME, (sql) =>
    sql.exec(
      `INSERT INTO connector_accounts (id, tenant_id, workspace_id, connector_id, external_account_key, display_name,
         encrypted_credential, credential_nonce, connected_at, updated_at)
       VALUES (?, ?, ?, 'outlook', ?, ?, 'sealed', 'nonce', '2026-09-09T10:00:00.000Z', '2026-09-09T10:00:00.000Z')`,
      `mailbox-${nextId()}`,
      ACCOUNT_NAME,
      WORKSPACE_ID,
      `object-${nextId()}`,
      displayName,
    ),
  );
}

const change = async (name: Parameters<typeof postChange>[0], payload: Record<string, unknown>) => {
  const response = await postChange(name, { commandId: nextId(), issuedAt: '2026-09-09T10:00:05.000Z', workspaceId: WORKSPACE_ID, ...payload } as never);
  expect(response.status, await response.clone().text()).toBe(200);
};

describe('Triage', () => {
  describe('a suggestion is shown the Panels where notes sharing an address or company part with the email sit now', () => {
    let cubigo: string;
    let note: string;

    beforeEach(async () => {
      env.ANTHROPIC_API_KEY = '';
      cubigo = await aPanel('Cubigo');
      note = await captureANote({ message: 'the waiting email' });
      await holding(note, ['bart@cubigo.com']);
    });

    it('shows the Panel an earlier email with the same address sits on, for that address and its company part', async () => {
      await anEmailOn(cubigo, ['bart@cubigo.com']);

      expect(await seenFor(note)).toEqual({
        addresses: [{ address: 'bart@cubigo.com', company: 'cubigo.com', panelIds: [cubigo] }],
        companies: [{ company: 'cubigo.com', panelIds: [cubigo] }],
      });
    });

    it('shows the Panel an earlier email from a colleague at the same domain sits on, for the company part and not the address', async () => {
      await anEmailOn(cubigo, ['lien@cubigo.com']);

      expect(await seenFor(note)).toEqual({
        addresses: [{ address: 'bart@cubigo.com', company: 'cubigo.com', panelIds: [] }],
        companies: [{ company: 'cubigo.com', panelIds: [cubigo] }],
      });
    });

    it('shows nothing where the only shared part is a public mail domain', async () => {
      await holding(note, ['bart@gmail.com']);
      await anEmailOn(cubigo, ['somebody@gmail.com']);

      expect(await seenFor(note)).toEqual({ addresses: [{ address: 'bart@gmail.com', company: null, panelIds: [] }], companies: [] });
    });

    it('counts no older note for an address of yours: one holding only it decides nothing for the company part', async () => {
      await anEmailOn(cubigo, ['anna@cubigo.com']);
      await connectedAs('Anna@Cubigo.com');

      expect(await seenFor(note)).toEqual({
        addresses: [{ address: 'bart@cubigo.com', company: 'cubigo.com', panelIds: [] }],
        companies: [{ company: 'cubigo.com', panelIds: [] }],
      });
    });

    it('leaves yours out before the cut to ten, so the eleventh address is shown', async () => {
      env.ANTHROPIC_API_KEY = '';
      const note = await captureANote({ message: 'the waiting email' });
      const others = Array.from({ length: ADDRESSES_SHOWN }, (_, n) => `person${n}@gmail.com`);
      await holding(note, ['anna@gmail.com', ...others]);
      await connectedAs('anna@gmail.com');

      expect((await seenFor(note)).addresses.map((one) => one.address)).toEqual(others);
    });

    it('shows the Panel an Item sits on that an earlier email is inside', async () => {
      const parent = await captureANote({ message: 'Cubigo contract' });
      await moveOnto(parent, cubigo);
      const inside = await captureANote({ message: 'an earlier email' });
      await holding(inside, ['bart@cubigo.com']);
      await change('put_inside', { parentId: parent, childIds: [inside], order: [inside], leaves: [] });

      expect((await seenFor(note)).addresses[0]!.panelIds).toEqual([cubigo]);
    });

    it('shows nothing for an earlier email inside an Item that was dismissed, which puts it back in the Inbox', async () => {
      const parent = await captureANote({ message: 'Cubigo contract' });
      await moveOnto(parent, cubigo);
      const middle = await captureANote({ message: 'Cubigo pricing' });
      await change('put_inside', { parentId: parent, childIds: [middle], order: [middle], leaves: [] });
      const inside = await captureANote({ message: 'an earlier email' });
      await holding(inside, ['bart@cubigo.com']);
      await change('put_inside', { parentId: middle, childIds: [inside], order: [inside], leaves: [] });
      expect((await seenFor(note)).addresses[0]!.panelIds).toEqual([cubigo]);

      await change('set_dismissed', { itemId: middle, dismissed: true });

      expect((await seenFor(note)).addresses[0]!.panelIds).toEqual([]);
    });

    it('shows only the Panel an earlier email was moved to', async () => {
      const dayToDay = await aPanel('Day to day');
      const earlier = await anEmailOn(cubigo, ['bart@cubigo.com']);
      await moveOnto(earlier, dayToDay);

      expect((await seenFor(note)).addresses[0]!.panelIds).toEqual([dayToDay]);
    });

    it('shows both Panels an earlier email sits on', async () => {
      const dayToDay = await aPanel('Day to day');
      const earlier = await anEmailOn(cubigo, ['bart@cubigo.com']);
      await change('add_item_to_panel', { itemId: earlier, panelId: dayToDay, order: [earlier] });

      expect((await seenFor(note)).addresses[0]!.panelIds.sort()).toEqual([cubigo, dayToDay].sort());
    });

    it.each([
      {
        situation: 'dismissed',
        arrange: (earlier: string) => change('set_dismissed', { itemId: earlier, dismissed: true }),
        counted: false,
      },
      {
        // Inferred, as similar notes count finished ones.
        situation: 'finished',
        arrange: (earlier: string) => change('set_done', { itemId: earlier, done: true }),
        counted: true,
      },
    ])('counts an earlier email that was $situation: $counted', async ({ arrange, counted }) => {
      const earlier = await anEmailOn(cubigo, ['bart@cubigo.com']);
      await arrange(earlier);

      expect((await seenFor(note)).addresses[0]!.panelIds).toEqual(counted ? [cubigo] : []);
    });

    it('shows nothing for an email on a Panel set to Never propose', async () => {
      await anEmailOn(cubigo, ['bart@cubigo.com']);
      await neverPropose(cubigo, true);

      expect((await seenFor(note)).addresses[0]!.panelIds).toEqual([]);
    });

    it('shows nothing for an email on a Panel of another Workspace', async () => {
      await alsoWorkspaces();
      const elsewhere = await captureANote({ message: 'on a personal panel', workspaceId: 'ws-personal' });
      await holding(elsewhere, ['bart@cubigo.com']);
      // Filed straight into the store: the read is what is asked about, not how the filing got there.
      await inStoreAsItIs(ACCOUNT_NAME, (sql) =>
        sql.exec(
          'INSERT INTO panel_items (tenant_id, panel_id, item_id, position, created_at, filed_at) VALUES (?, ?, ?, 0, ?, ?)',
          ACCOUNT_NAME,
          'ws-personal-panel-1',
          elsewhere,
          '2026-09-09T10:00:01.000Z',
          '2026-09-09T10:00:01.000Z',
        ),
      );

      expect(await seenFor(note)).toEqual({
        addresses: [{ address: 'bart@cubigo.com', company: 'cubigo.com', panelIds: [] }],
        companies: [{ company: 'cubigo.com', panelIds: [] }],
      });
    });

    it('never counts the note itself, nor an Item inside it', async () => {
      await moveOnto(note, cubigo);
      const inside = await captureANote({ message: 'inside the waiting email' });
      await holding(inside, ['bart@cubigo.com']);
      await change('put_inside', { parentId: note, childIds: [inside], order: [inside], leaves: [] });

      expect((await seenFor(note)).addresses[0]!.panelIds).toEqual([]);
    });

    it('shows no address lines for a note with no addresses', async () => {
      await inStoreAsItIs(ACCOUNT_NAME, (sql) => sql.exec('UPDATE items SET addresses = NULL WHERE id = ?', note));
      await anEmailOn(cubigo, ['bart@cubigo.com']);

      expect(await seenFor(note)).toEqual({ addresses: [], companies: [] });
    });

    it("shows the note's addresses and company parts alone where nothing placed shares one", async () => {
      await anEmailOn(cubigo, ['someone@elsewhere.example']);

      expect(await seenFor(note)).toEqual({
        addresses: [{ address: 'bart@cubigo.com', company: 'cubigo.com', panelIds: [] }],
        companies: [{ company: 'cubigo.com', panelIds: [] }],
      });
    });

    it(`shows ${ADDRESSES_SHOWN} of a note carrying more`, async () => {
      const twelve = Array.from({ length: 12 }, (_, at) => `person${at}@cubigo.com`);
      await holding(note, twelve);

      const seen = await seenFor(note);

      expect(seen.addresses.map((one) => one.address)).toEqual(twelve.slice(0, ADDRESSES_SHOWN));
      expect(seen.companies).toHaveLength(1);
    });

    it(`does not count an email whose placement is older than the ${NOTES_COMPARED} most recent`, async () => {
      // Written straight into the store, since 501 filings through the Worker would be 501 round trips.
      await inStoreAsItIs(ACCOUNT_NAME, (sql) => {
        for (let n = 0; n <= NOTES_COMPARED; n += 1) {
          const itemId = nextId();
          const placedAt = new Date(Date.UTC(2026, 8, 1, 0, 0, n)).toISOString();
          sql.exec(
            `INSERT INTO items (id, tenant_id, workspace_id, source, title, status, unseen, created_at, updated_at, addresses) VALUES (?, ?, ?, 'internal', ?, 'to_process', 0, ?, ?, ?)`,
            itemId,
            ACCOUNT_NAME,
            WORKSPACE_ID,
            `placed ${n}`,
            placedAt,
            placedAt,
            n === 0 ? JSON.stringify(['bart@cubigo.com']) : null,
          );
          sql.exec('INSERT INTO panel_items (tenant_id, panel_id, item_id, position, created_at, filed_at) VALUES (?, ?, ?, ?, ?, ?)', ACCOUNT_NAME, cubigo, itemId, n, placedAt, placedAt);
        }
      });

      expect((await seenFor(note)).addresses[0]!.panelIds).toEqual([]);
    });

    it(`stops reading the notes inside at ${NOTES_INSIDE_READ}, and still answers`, async () => {
      const parent = await captureANote({ message: 'Cubigo, everything' });
      await moveOnto(parent, cubigo);
      // Written straight into the store: a thousand children through the Worker would be a thousand round trips.
      // The read walks a level whole before the next (SQLite's recursive query is first in, first out without an
      // ORDER BY), so the one note holding the address, a level below the first thousand, is the 1,001st read.
      await inStoreAsItIs(ACCOUNT_NAME, (sql) => {
        const at = '2026-09-09T10:00:00.000Z';
        const anItem = (title: string, addresses: string[] | null) => {
          const id = nextId();
          sql.exec(
            `INSERT INTO items (id, tenant_id, workspace_id, source, title, status, unseen, created_at, updated_at, addresses) VALUES (?, ?, ?, 'internal', ?, 'to_process', 0, ?, ?, ?)`,
            id,
            ACCOUNT_NAME,
            WORKSPACE_ID,
            title,
            at,
            at,
            addresses === null ? null : JSON.stringify(addresses),
          );
          return id;
        };
        const inside = (parentId: string, childId: string, position: number) =>
          sql.exec('INSERT INTO item_children (tenant_id, parent_id, child_id, position, created_at) VALUES (?, ?, ?, ?, ?)', ACCOUNT_NAME, parentId, childId, position, at);
        const children = Array.from({ length: NOTES_INSIDE_READ }, (_, n) => anItem(`inside ${n}`, null));
        children.forEach((childId, n) => inside(parent, childId, n));
        inside(children[0]!, anItem('the 1,001st', ['bart@cubigo.com']), 0);
      });

      expect(await seenFor(note)).toEqual({
        addresses: [{ address: 'bart@cubigo.com', company: 'cubigo.com', panelIds: [] }],
        companies: [{ company: 'cubigo.com', panelIds: [] }],
      });
    });
  });
  describe('the addresses of your connections are left out of the waiting note, as they are now', () => {
    it('shows no address of a mailbox connected after the note kept it, and no company part taken only from it', async () => {
      env.ANTHROPIC_API_KEY = '';
      const cubigo = await aPanel('Cubigo');
      const note = await captureANote({ message: 'the waiting email' });
      await holding(note, ['anna@cubigo.com', 'bart@gmail.com']);
      await anEmailOn(cubigo, ['anna@cubigo.com']);
      await connectedAs('Anna@Cubigo.com');

      expect(await seenFor(note)).toEqual({ addresses: [{ address: 'bart@gmail.com', company: null, panelIds: [] }], companies: [] });
    });
  });
});

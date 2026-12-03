import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { RegisteredUser } from '@cockpit/shared';
import { changes as theTabsChanges } from '../../../src/api/changes';
import ManageUsers, { lastSignedInLabel, signInBadge } from '../../../src/components/ManageUsers';
import { UndoWhatJustHappened } from '../../../src/undo';
import { deviceIsIn, deviceSpeaks } from '../support/timeZone';

/**
 * F1: what the page draws from what it is given. That only an admin may read it
 * is the server's rule and is proved against a real register at
 * apps/api/tests/integration/http/user-management.test.ts; what is asked here
 * is the half that lives in the browser - that every fact the register holds
 * reaches the screen, and that being refused reads as a refusal rather than as
 * an empty page. What a change shows while the server has yet to answer is
 * tests/unit/components/UsersAtOnce.test.tsx.
 */

const PEOPLE: RegisteredUser[] = [
  {
    id: 'user-michael',
    name: 'Michael',
    email: 'michael@example.com',
    role: 'admin',
    accountName: 'tenant-default',
    lastSignedInAt: '2026-09-01T00:00:00.000Z',
    disabled: false,
  },
  {
    id: 'user-ada',
    name: 'Ada',
    email: 'ada@example.com',
    role: 'user',
    accountName: 'tenant-ada',
    lastSignedInAt: null,
    disabled: false,
  },
];

const reads = vi.fn();
const adds = vi.fn();
const changes = vi.fn();
const access = vi.fn();
const deletes = vi.fn();
/** What the account of whoever is being deleted holds. */
const holds = vi.fn();
/** Who the page believes is asking, which one of the two role refusals is about. */
const iAm = vi.fn();

vi.mock('../../../src/api/queries', () => ({
  meQuery: { queryKey: ['me'], queryFn: () => iAm() },
  accountHoldingsQuery: (userId: string) => ({
    queryKey: ['accountHoldings', userId],
    queryFn: () => holds(userId),
  }),
}));

// The network edge: the register and each change answer what the case says, or
// throw what it says the server refused with. The window's own reads, requests and
// queue are the app's.
vi.mock('../../../src/api/client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../src/api/client')>()),
  api: {
    v1: {
      admin: {
        users: {
          $get: async () => Response.json(await reads()),
          $post: async ({ json }: { json: unknown }) => Response.json(await adds(json), { status: 201 }),
          ':userId': {
            $patch: async ({ param, json }: { param: { userId: string }; json: object }) =>
              Response.json(await changes({ userId: param.userId, ...json })),
            $delete: async ({ param }: { param: { userId: string } }) => {
              await deletes(param.userId);
              return Response.json({ deleted: true });
            },
            access: {
              $patch: async ({ param, json }: { param: { userId: string }; json: object }) =>
                Response.json(await access({ userId: param.userId, ...json })),
            },
          },
        },
      },
    },
  },
}));

// Signed in as the seeded admin unless a case says otherwise: React Query
// refuses an undefined answer, so a query left unanswered would fail in the
// background of every case that is not about who is asking.
beforeEach(() => {
  iAm.mockResolvedValue({ user: { id: 'user-michael', name: 'Michael', role: 'admin' } });
});

// Module-scope mocks, so what one case recorded must not reach the next.
afterEach(() => {
  reads.mockReset();
  adds.mockReset();
  changes.mockReset();
  access.mockReset();
  deletes.mockReset();
  holds.mockReset();
  iAm.mockReset();
  vi.restoreAllMocks();
  // What the tab drew over a list for a case is not for the next one.
  theTabsChanges.forgetAnswered();
});

/**
 * The client is handed back, because one case has to make the list change
 * underneath a form that is already open - which is a re-read, not a redraw.
 */
function drawn() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <UndoWhatJustHappened>
        <ManageUsers open onClose={() => {}} />
      </UndoWhatJustHappened>
    </QueryClientProvider>,
  );
  return client;
}

describe('User management', () => {
  describe('adding somebody asks for a name and the address they sign in with', () => {
    async function fillIn({ name, email }: { name: string; email: string }) {
      const user = userEvent.setup();
      reads.mockResolvedValue({ users: PEOPLE });
      drawn();

      await user.type(await screen.findByLabelText('Name'), name);
      await user.type(screen.getByLabelText('Signs in with'), email);
      return user;
    }

    it('sends what was typed, trimmed', async () => {
      adds.mockResolvedValue({ user: PEOPLE[1]!, accountReady: true });
      const user = await fillIn({ name: '  Anna  ', email: '  anna@example.com  ' });

      await user.click(screen.getByRole('button', { name: 'Add' }));

      // The first argument only: react-query hands the mutation a context of
      // its own as a second, which is its business rather than this page's.
      await waitFor(() => expect(adds).toHaveBeenCalled());
      // The last call rather than the first: these mocks live at module scope
      // and nothing clears them, so indexing from the front would make this
      // depend on being the first case in the file that presses Add.
      expect(adds.mock.lastCall?.[0]).toEqual({ name: 'Anna', email: 'anna@example.com' });
    });

    /**
     * The refusal is the server's own words, because they name what is wrong -
     * which address is already somebody's - and the page has nothing better to
     * say than the reason.
     */
    it('shows the refusal and keeps what was typed', async () => {
      adds.mockRejectedValue(new Error('ada@example.com is already how user-ada signs in'));
      const user = await fillIn({ name: 'Someone', email: 'ada@example.com' });

      await user.click(screen.getByRole('button', { name: 'Add' }));

      expect(await screen.findByRole('alert')).toHaveTextContent(/already how user-ada/);
      expect(screen.getByLabelText('Signs in with')).toHaveValue('ada@example.com');
    });

    it('clears the box once somebody is added', async () => {
      adds.mockResolvedValue({ user: PEOPLE[1]!, accountReady: true });
      const user = await fillIn({ name: 'Anna', email: 'anna@example.com' });

      await user.click(screen.getByRole('button', { name: 'Add' }));

      await waitFor(() => expect(screen.getByLabelText('Name')).toHaveValue(''));
    });

    /**
     * The person is added either way, so the one thing the page must not do is
     * stay silent: an admin who is not told would find out when that person
     * could not get in.
     */
    it('says so when somebody was added but their account was not ready', async () => {
      adds.mockResolvedValue({ user: PEOPLE[1]!, accountReady: false });
      const user = await fillIn({ name: 'Anna', email: 'anna@example.com' });

      await user.click(screen.getByRole('button', { name: 'Add' }));

      expect(await screen.findByRole('status')).toHaveTextContent(/could not be prepared/);
    });

    it.each([
      { situation: 'nothing typed', name: '', email: '' },
      { situation: 'only a name', name: 'Anna', email: '' },
      { situation: 'only an address', name: '', email: 'anna@example.com' },
    ])('does not offer to add on $situation', async ({ name, email }) => {
      await fillIn({ name: name || '{Escape}', email: email || '{Escape}' });

      expect(screen.getByRole('button', { name: 'Add' })).toBeDisabled();
    });
  });

  describe('the list says everything the register knows about a person', () => {
    it.each([
      {
        situation: 'an admin who has signed in',
        person: PEOPLE[0]!,
        role: 'Admin',
        // A literal, not a call to `lastSignedInLabel` - PEOPLE[0]'s
        // `lastSignedInAt` is 2026-09-01T00:00:00.000Z, and this is what that
        // reads as. Computing it via the function under test would make this
        // case pass however that function's own formatting broke.
        signedIn: 'Sep 1, 2026',
      },
      {
        situation: 'an ordinary user who never has',
        person: PEOPLE[1]!,
        role: 'User',
        signedIn: 'not yet',
      },
    ])('draws $situation', async ({ person, role, signedIn }) => {
      deviceIsIn('UTC');
      deviceSpeaks('en-US');
      reads.mockResolvedValue({ users: PEOPLE });
      drawn();

      const row = (await screen.findByText(person.name)).closest('li')!;
      // The role in the words the screen uses, not the word the register holds:
      // the form beside it offers "Admin", and a page that said both would be
      // saying they might be different things.
      for (const said of [person.email!, role, person.accountName, signedIn]) {
        expect(row).toHaveTextContent(said);
      }
    });

    /**
     * The register's address column is nullable, and a row without one is a
     * person nobody can sign in as - the address being how a sign-in finds its
     * row. Said on
     * the screen rather than left blank, because an empty cell reads as a page
     * that failed rather than as a fact about somebody.
     */
    it('says so when somebody has no address to sign in with', async () => {
      reads.mockResolvedValue({ users: [{ ...PEOPLE[1]!, email: null }] });
      drawn();

      expect(await screen.findByText(/no address/i)).toBeVisible();
    });

    /**
     * Stalest first, so the people a "hasn't signed in in three months"
     * question is about are the ones an admin sees without scrolling ("Show
     * when each person last signed in, on the admin page", issue 342). The
     * register hands the list back by name (`accounts/register.ts`), so this
     * is drawn out of name order on purpose - a page that merely preserved
     * the register's own order would pass this by accident.
     */
    it('sorts the list so whoever has gone longest without signing in - or never has - comes first', async () => {
      const recent = { ...PEOPLE[0]!, id: 'user-recent', name: 'Recent', lastSignedInAt: '2026-09-08T00:00:00.000Z' };
      const stale = { ...PEOPLE[0]!, id: 'user-stale', name: 'Stale', lastSignedInAt: '2026-01-01T00:00:00.000Z' };
      const never = { ...PEOPLE[1]!, id: 'user-never', name: 'Never', lastSignedInAt: null };
      reads.mockResolvedValue({ users: [recent, stale, never] });
      drawn();

      const rows = await screen.findAllByRole('listitem');
            const names = rows.map((row) => /Recent|Stale|Never/.exec(row.textContent ?? '')?.[0]);

      expect(names).toEqual(['Never', 'Stale', 'Recent']);
    });
  });

  describe('Last signed in is the day on the device’s own calendar, in the region’s order', () => {
    it.each([
      { situation: 'Brussels and nl-BE', zone: 'Europe/Brussels', languages: ['nl-BE'], reads: '23 Oct 2026' },
      { situation: 'Brussels and en-US', zone: 'Europe/Brussels', languages: ['en-US'], reads: 'Oct 23, 2026' },
      { situation: 'New York and en-US', zone: 'America/New_York', languages: ['en-US'], reads: 'Oct 22, 2026' },
    ])('reads a sign-in at 23:30 UTC on 22 Oct as $reads on a device in $situation', async ({ zone, languages, reads: said }) => {
      deviceIsIn(zone);
      deviceSpeaks(...languages);
      reads.mockResolvedValue({ users: [{ ...PEOPLE[0]!, lastSignedInAt: '2026-10-22T23:30:00.000Z' }] });
      drawn();

      const row = (await screen.findByText(PEOPLE[0]!.name)).closest('li')!;

      expect(row).toHaveTextContent(`· ${said}`);
    });
  });

  describe('the badge beside a person’s name says why they stand out, and never claims a duration that is not true', () => {
    /** Only the date is faked, so the page's own "now" is this one and the timers stay real. */
    const NOW = '2026-12-03T12:00:00.000Z';
    beforeEach(() => {
      vi.useFakeTimers({ toFake: ['Date'] });
      vi.setSystemTime(new Date(NOW));
    });
    afterEach(() => {
      vi.useRealTimers();
    });

    it.each([
      { situation: 'never signed in', lastSignedInAt: null, badge: 'Never signed in', shows: '“Never signed in”' },
      {
        situation: 'a last sign-in that is not a moment',
        lastSignedInAt: 'last tuesday',
        badge: 'Never signed in',
        shows: '“Never signed in”',
      },
      {
        situation: 'signed in four months ago',
        lastSignedInAt: '2026-08-03T12:00:00.000Z',
        badge: 'Inactive 3 months+',
        shows: '“Inactive 3 months+”',
      },
      {
        situation: 'signed in within three months',
        lastSignedInAt: '2026-09-10T12:00:00.000Z',
        badge: null,
        shows: 'no badge',
      },
    ])('$situation: the row shows $shows', async ({ lastSignedInAt, badge }) => {
      const person = { ...PEOPLE[1]!, lastSignedInAt };
      reads.mockResolvedValue({ users: [PEOPLE[0]!, person] });
      drawn();

      const row = (await screen.findByText(person.name)).closest('li')!;
      for (const word of ['Never signed in', 'Inactive 3 months+']) {
        if (word === badge) expect(within(row).getByText(word)).toBeVisible();
        else expect(within(row).queryByText(word)).toBeNull();
      }
    });
  });

  describe('the three-month line falls on the calendar, even at a month end', () => {
    it.each([
      { situation: 'on the day three months back', at: '2026-02-28T00:00:00.000Z', badge: 'Inactive 3 months+' },
      { situation: 'a day after it, though May 31 has no "Feb 31"', at: '2026-03-01T00:00:00.000Z', badge: null },
    ])('May 31: $situation', ({ at, badge }) => {
      deviceIsIn('UTC');

      expect(signInBadge(at, new Date('2026-05-31T12:00:00.000Z'))).toBe(badge);
    });
  });

  describe('the three months are counted on the device’s calendar, not on UTC’s', () => {
    it.each([
      {
        situation: 'it is already 1 Dec in Brussels, so three months back is 1 Sep',
        now: '2026-11-30T23:30:00.000Z',
        badge: 'Inactive 3 months+',
      },
      {
        situation: 'it is still 30 Nov in Brussels, so three months back is 30 Aug',
        now: '2026-11-30T22:30:00.000Z',
        badge: null,
      },
    ])('a sign-in on 31 Aug at 12:00 UTC: $situation', ({ now, badge }) => {
      deviceIsIn('Europe/Brussels');

      expect(signInBadge('2026-08-31T12:00:00.000Z', new Date(now))).toBe(badge);
    });

    it.each([
      { situation: 'never signed in', at: null },
      { situation: 'a value that is not a moment', at: 'last tuesday' },
    ])('is badged “Never signed in”, and reads “not yet”, for $situation', ({ at }) => {
      deviceIsIn('Europe/Brussels');

      expect([signInBadge(at), lastSignedInLabel(at)]).toEqual(['Never signed in', 'not yet']);
    });
  });

  describe('a person’s row opens a form carrying their name and their role', () => {
    /**
     * Opened from the row's own menu, which is the way a keyboard has - the
     * double-click the row also answers is `wasOnTheRow`'s, proved where it
     * lives (components/RowForm.tsx) and used by every other row in the app.
     */
    async function openFormOn(
      person: RegisteredUser,
      { people = PEOPLE, asWho = PEOPLE[0]! }: { people?: RegisteredUser[]; asWho?: RegisteredUser } = {},
    ) {
      const user = userEvent.setup();
      reads.mockResolvedValue({ users: people });
      iAm.mockResolvedValue({ user: { id: asWho.id, name: asWho.name, role: asWho.role } });
      const client = drawn();

      await user.click(await screen.findByRole('button', { name: `Actions for ${person.name}` }));
      await user.click(await screen.findByRole('menuitem', { name: 'Edit…' }));
      return Object.assign(user, { client });
    }

    it('opens on the name and role that person already has', async () => {
      await openFormOn(PEOPLE[1]!);

      expect(screen.getByLabelText(`Name of ${PEOPLE[1]!.name}`)).toHaveValue('Ada');
      expect(screen.getByRole('radio', { name: /^User/ })).toBeChecked();
    });

    it('sends the name and the role, trimmed', async () => {
      changes.mockResolvedValue({ user: PEOPLE[1]! });
      const user = await openFormOn(PEOPLE[1]!);

      const box = screen.getByLabelText(`Name of ${PEOPLE[1]!.name}`);
      await user.clear(box);
      await user.type(box, '  Ada Lovelace  ');
      await user.click(screen.getByRole('radio', { name: /^Admin/ }));
      await user.click(screen.getByRole('button', { name: 'Save' }));

      await waitFor(() => expect(changes).toHaveBeenCalled());
      expect(changes.mock.lastCall?.[0]).toEqual({
        userId: 'user-ada',
        name: 'Ada Lovelace',
        role: 'admin',
      });
    });

    it('closes once the change is made', async () => {
      changes.mockResolvedValue({ user: PEOPLE[1]! });
      const user = await openFormOn(PEOPLE[1]!);

      await user.click(screen.getByRole('button', { name: 'Save' }));

      await waitFor(() => expect(screen.queryByRole('dialog', { name: /^Edit / })).toBeNull());
    });

    /**
     * The server's own words, because they name which rule stopped it - and the
     * form stays open holding what was typed, which is the one case where
     * closing would throw work away.
     */
    it('shows the refusal and keeps the form open', async () => {
      changes.mockRejectedValue(new Error('you cannot take your own admin away'));
      const user = await openFormOn(PEOPLE[1]!);

      await user.click(screen.getByRole('button', { name: 'Save' }));

      expect(await screen.findByRole('alert')).toHaveTextContent(/your own admin/);
      expect(screen.getByRole('dialog', { name: /^Edit / })).toBeVisible();
    });

    it('does not offer to save a name of only spaces', async () => {
      const user = await openFormOn(PEOPLE[1]!);

      const box = screen.getByLabelText(`Name of ${PEOPLE[1]!.name}`);
      await user.clear(box);
      await user.type(box, '   ');

      expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();
    });

    /**
     * Present and unavailable with the reason on it, rather than gone: an
     * entry that vanishes leaves an admin looking for a choice that was there a
     * moment ago. Both reasons are drawn, because they are said differently -
     * "another admin can do it for you" is false when there is no other admin.
     */
    it.each([
      {
        situation: 'the person is the only admin',
        people: PEOPLE,
        asWho: PEOPLE[0]!,
        says: /only admin/i,
      },
      {
        situation: 'the person is the admin who is asking, and not the only one',
        people: [PEOPLE[0]!, { ...PEOPLE[1]!, role: 'admin' as const }],
        asWho: PEOPLE[0]!,
        says: /your own admin/i,
      },
    ])('says why the role cannot be given up when $situation', async ({ people, asWho, says }) => {
      await openFormOn(asWho, { people, asWho });

      const ordinary = screen.getByRole('radio', { name: /^User/ });
      expect(ordinary).toBeDisabled();
      expect(ordinary.closest('label')).toHaveTextContent(says);
    });

    /**
     * Two admins, and the one who is not looking wins the halves nobody
     * touched: a form that sent what the row held when it opened would put an
     * ordinary user back over somebody else's promotion, and neither refusal
     * would fire - the change is about a third person and there are admins
     * left - so nobody would be told.
     */
    it.each([
      {
        situation: 'the role, when the radio was never touched',
        elsewhere: { role: 'admin' as const },
        sends: { role: 'admin' },
      },
      {
        situation: 'the name, when the box was never typed in',
        elsewhere: { name: 'Ada Lovelace' },
        sends: { name: 'Ada Lovelace' },
      },
    ])('sends $situation as the row now holds it', async ({ elsewhere, sends }) => {
      changes.mockResolvedValue({ user: PEOPLE[1]! });
      const user = await openFormOn(PEOPLE[1]!);

      // Somebody else changes her while this form sits open, and the list is
      // re-read - which is what the page does on its own.
      reads.mockResolvedValue({ users: [PEOPLE[0]!, { ...PEOPLE[1]!, ...elsewhere }] });
      await user.client.invalidateQueries({ queryKey: ['registeredUsers'] });
      await waitFor(() =>
        expect(screen.getByRole('button', { name: 'Save' })).toBeEnabled(),
      );

      await user.click(screen.getByRole('button', { name: 'Save' }));

      await waitFor(() => expect(changes).toHaveBeenCalled());
      expect(changes.mock.lastCall?.[0]).toMatchObject(sends);
    });

    /**
     * The count includes the person being changed whatever their access, since
     * the rule subtracts them: leaving a disabled admin out of their own count
     * greys out demoting somebody who was disabled first, which is the ordinary
     * order to do those two things in.
     */
    it('offers the role to an admin who already has no access', async () => {
      const ada = { ...PEOPLE[1]!, role: 'admin' as const, disabled: true };

      await openFormOn(ada, { people: [PEOPLE[0]!, ada] });

      expect(screen.getByRole('radio', { name: /^User/ })).toBeEnabled();
    });

    it('offers the role to an admin who is neither the asker nor the last one', async () => {
      const ada = { ...PEOPLE[1]!, role: 'admin' as const };

      await openFormOn(ada, { people: [PEOPLE[0]!, ada] });

      expect(screen.getByRole('radio', { name: /^User/ })).toBeEnabled();
    });
  });

  describe('a person’s access is taken away and given back from their row', () => {
    async function menuOn(person: RegisteredUser, people: RegisteredUser[] = PEOPLE) {
      const user = userEvent.setup();
      reads.mockResolvedValue({ users: people });
      drawn();

      await user.click(await screen.findByRole('button', { name: `Actions for ${person.name}` }));
      return user;
    }

    it.each([
      { situation: 'somebody who has access', person: PEOPLE[1]!, entry: 'Disable', sends: true },
      {
        situation: 'somebody who has none',
        person: { ...PEOPLE[1]!, disabled: true },
        entry: 'Enable',
        sends: false,
      },
    ])('offers $entry on $situation, and sends that', async ({ person, entry, sends }) => {
      access.mockResolvedValue({ user: person });
      const user = await menuOn(person, [PEOPLE[0]!, person]);

      await user.click(await screen.findByRole('menuitem', { name: entry }));

      await waitFor(() => expect(access).toHaveBeenCalled());
      expect(access.mock.lastCall?.[0]).toEqual({ userId: person.id, disabled: sends });
    });

    /**
     * The row stays where it was and says what happened to it: somebody
     * disabled is still somebody this Cockpit holds, and an admin looking for
     * them would not find them in a list they had dropped out of.
     */
    it('marks the row of somebody with no access', async () => {
      const gone = { ...PEOPLE[1]!, disabled: true };
      reads.mockResolvedValue({ users: [PEOPLE[0]!, gone] });
      drawn();

      const row = (await screen.findByText(gone.name)).closest('li')!;
      expect(within(row).getByText(/no access/i)).toBeVisible();
    });

    /**
     * The same rule the role choice is refused by, asked of access - and drawn
     * the same way, present and unavailable with the reason on it.
     */
    it.each([
      {
        situation: 'the only admin',
        people: PEOPLE,
        says: /only admin/i,
      },
      {
        situation: 'the admin who is asking, and not the only one',
        people: [PEOPLE[0]!, { ...PEOPLE[1]!, role: 'admin' as const }],
        says: /your own access/i,
      },
    ])('will not take the access of $situation', async ({ people, says }) => {
      const user = await menuOn(PEOPLE[0]!, people);

      const entry = await screen.findByRole('menuitem', { name: /Disable/ });
      expect(entry).toHaveAccessibleName(says);

      await user.click(entry);
      expect(access).not.toHaveBeenCalled();
    });

    /**
     * A menu entry has nowhere of its own to be refused in - the menu is shut
     * by the time the server answers - so without this a refused Disable is a
     * row that simply did not change, which reads exactly like a slow one. The
     * page can be got past its own greyed-out entry: `me` may not have settled,
     * and the server refuses either way.
     */
    it('says what the server refused, rather than leaving the row unchanged in silence', async () => {
      access.mockRejectedValue(new Error('you cannot take your own access away'));
      const user = await menuOn(PEOPLE[1]!);

      await user.click(await screen.findByRole('menuitem', { name: 'Disable' }));

      expect(await screen.findByRole('alert')).toHaveTextContent(/your own access/);
    });

    it('offers it on an admin who is neither the asker nor the last one', async () => {
      const ada = { ...PEOPLE[1]!, role: 'admin' as const };

      await menuOn(ada, [PEOPLE[0]!, ada]);

      expect(await screen.findByRole('menuitem', { name: 'Disable' })).toBeVisible();
    });
  });

  describe('you cannot delete the last way in', () => {
    /**
     * Drawn the way the role and the access refuse, present and unavailable
     * with the reason on it - and the question is never asked.
     */
    it.each([
      { situation: 'the only admin', people: PEOPLE, says: /only admin/i },
      {
        situation: 'yourself, while another admin is there',
        people: [PEOPLE[0]!, { ...PEOPLE[1]!, role: 'admin' as const }],
        says: /cannot delete yourself/i,
      },
    ])('will not delete $situation', async ({ people, says }) => {
      const user = userEvent.setup();
      reads.mockResolvedValue({ users: people });
      drawn();

      await user.click(await screen.findByRole('button', { name: `Actions for ${PEOPLE[0]!.name}` }));
      await waitFor(() =>
        expect(screen.getByRole('menuitem', { name: /^Delete/ })).toHaveAccessibleName(says),
      );

      await user.click(screen.getByRole('menuitem', { name: /^Delete/ }));
      expect(screen.queryByRole('alertdialog')).toBeNull();
      expect(deletes).not.toHaveBeenCalled();
    });
  });

  describe('being refused the admin page says so rather than showing nothing', () => {
    /**
     * The one thing this page must not do with a refusal is draw an empty
     * table, which reads as "nobody can sign in to this Cockpit" - the most
     * alarming possible answer to the question the page exists to ask.
     */
    it('says it is for admins when the server refuses', async () => {
      reads.mockRejectedValue(new Error('users failed: 403'));
      drawn();

      expect(await screen.findByText(/for admins/i)).toBeVisible();
      expect(screen.queryByRole('list')).toBeNull();
    });

    /**
     * Everything that is not a refusal says a read failed, because the other
     * sentence would be a false and alarming statement about the person
     * reading it: an admin offline would be told they are not an admin.
     */
    it.each([
      { situation: 'the request never arrived', failure: new TypeError('Failed to fetch') },
      { situation: 'the server broke', failure: new Error('users failed: 500') },
    ])('says a read failed when $situation', async ({ failure }) => {
      reads.mockRejectedValue(failure);
      drawn();

      expect(await screen.findByText(/could not be read/i)).toBeVisible();
      expect(screen.queryByText(/for admins/i)).toBeNull();
    });
  });
});

describe('Deleting', () => {
  describe('the question about deleting somebody names what goes with them', () => {
    async function askAbout(person: RegisteredUser) {
      const user = userEvent.setup();
      reads.mockResolvedValue({ users: PEOPLE });
      drawn();

      await user.click(await screen.findByRole('button', { name: `Actions for ${person.name}` }));
      await user.click(await screen.findByRole('menuitem', { name: 'Delete' }));
      return user;
    }

    /** Only Ada's account answers with the count, so a question drawn from anybody else's cannot pass. */
    function adaHolds(held: { workspaces: number; empty: boolean }) {
      holds.mockImplementation((userId: string) =>
        Promise.resolve(userId === 'user-ada' ? held : { workspaces: 99, empty: false }),
      );
    }

    it.each([
      {
        situation: 'somebody with workspaces',
        held: { workspaces: 3, empty: false },
        says: /Delete Ada and the 3 workspaces in their account\?/,
      },
      {
        situation: 'somebody with one',
        held: { workspaces: 1, empty: false },
        says: /Delete Ada and the 1 workspace in their account\?/,
      },
      {
        situation: 'somebody whose account is empty',
        held: { workspaces: 0, empty: true },
        says: /There is nothing in their account/,
      },
      {
        // A deleted workspace keeps what was in it, so none left live is not
        // nothing held - and this is the sentence in front of destroying it.
        situation: 'somebody whose workspaces were all deleted, which keeps what was in them',
        held: { workspaces: 0, empty: false },
        says: /Delete Ada and everything in their account\?/,
      },
    ])('says what goes with $situation, and that only a backup brings it back', async ({ held, says }) => {
      adaHolds(held);
      await askAbout(PEOPLE[1]!);

      const question = await screen.findByRole('alertdialog');
      await waitFor(() => expect(question).toHaveTextContent(says));
      expect(question).toHaveTextContent(/backup taken beforehand/);
    });

    it('does not let it through before it knows what goes with them', async () => {
      holds.mockReturnValue(new Promise(() => {}));
      await askAbout(PEOPLE[1]!);

      expect(await screen.findByRole('button', { name: 'Yes, delete Ada' })).toBeDisabled();
    });

    it('lets it through when what their account holds cannot be read, rather than trapping you', async () => {
      holds.mockRejectedValue(new Error('what their account holds failed: 500'));
      deletes.mockResolvedValue(undefined);
      const user = await askAbout(PEOPLE[1]!);

      const yes = await screen.findByRole('button', { name: 'Yes, delete Ada' });
      await waitFor(() => expect(yes).toBeEnabled());
      await user.click(yes);

      await waitFor(() => expect(deletes).toHaveBeenCalled());
      expect(deletes.mock.lastCall?.[0]).toBe('user-ada');
      await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    });

    it.each([
      {
        situation: 'Cancel',
        answer: (user: ReturnType<typeof userEvent.setup>) =>
          user.click(screen.getByRole('button', { name: 'Cancel' })),
      },
      {
        situation: 'Escape',
        answer: (user: ReturnType<typeof userEvent.setup>) => user.keyboard('{Escape}'),
      },
    ])('sends nothing and leaves the row on $situation', async ({ answer }) => {
      adaHolds({ workspaces: 3, empty: false });
      const user = await askAbout(PEOPLE[1]!);
      await screen.findByRole('alertdialog');

      await answer(user);

      await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
      expect(deletes).not.toHaveBeenCalled();
      expect(screen.getByText('ada@example.com')).toBeVisible();
    });

    it('says what the server refused in the undo bar, the question having closed at the click', async () => {
      adaHolds({ workspaces: 3, empty: false });
      deletes.mockRejectedValue(new Error('user-grace uses the same account'));
      const user = await askAbout(PEOPLE[1]!);

      const yes = await screen.findByRole('button', { name: 'Yes, delete Ada' });
      await waitFor(() => expect(yes).toBeEnabled());
      await user.click(yes);

      expect(await screen.findByText(/“Ada” was not deleted\. user-grace uses the same account/)).toBeVisible();
      expect(screen.queryByRole('alertdialog')).toBeNull();
      expect(screen.getByText('ada@example.com')).toBeVisible();
    });
  });
});

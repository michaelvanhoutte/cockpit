import { useEffect, useMemo, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import {
  ADDRESS_LIMIT,
  ADMIN,
  NAME_LIMIT,
  ROLES,
  losingAdminIsRefused,
  type RegisteredUser,
  type Role,
} from '@cockpit/shared';
import { NotSignedIn, SIGN_IN_PATH } from '../api/client';
import { statusOf } from '../api/loadFailure';
import { accountHoldingsQuery, meQuery } from '../api/queries';
import { deviceCalendar, momentDateLabel } from '../dateFormat';
import {
  useAddUser,
  useChangeUser,
  useDeleteUser,
  useRegisteredUsers,
  useSetAccess,
} from '../api/registeredUsers';
import type { ShownUser } from '../registeredUsersDrawnAhead';
import { useUndo } from '../undo';
import { DeleteQuestion } from './DeleteQuestion';
import { CloseWindow, ManageWindow } from './ManageWindow';
import { RowMenu } from './Menu';
import { RowForm, wasOnTheRow } from './RowForm';

/**
 * Who can sign in to this Cockpit, in a window only an admin is offered ("See
 * who can sign in, on a page only an admin can open", issue 230).
 *
 * **A window over the workspace, like the rest of the account's settings**
 * (`ManageWindow.tsx`). It used to be a page of its own, because it manages the
 * environment - who exists at all, across every account - rather than an
 * Account; but a detour that leaves the workspace is worse than one that
 * returns to it, and the window needs no workspace of its own to keep.
 *
 * **It reads, it adds, it changes a person's name and role, it takes their
 * access away or gives it back, and it deletes them** with the account they
 * own ("Delete a user, and the account they owned with them", issue 234).
 *
 * **The server is what refuses**, not this window. The entry to it is hidden
 * from an ordinary user, and hiding is a courtesy: whoever reaches it anyway is
 * refused by the gate in `auth/admin.ts`, and what they see here is that
 * refusal drawn.
 *
 * **A change shows at the click** ("Show a connected app or user change the
 * moment you make it", issue 1371): a person added is in the list with the name
 * typed, a rename, a role, a block and an unblock are on the row, and a deleted
 * person is gone, with the server still to answer. A refusal puts it back and
 * says why where the change was made if that is still open - under the box that
 * added, back in the form that edited, above the list for access - and in the
 * undo bar where the question or the window closed at the click.
 */
export default function ManageUsers({
  open,
  onClose,
  returnFocusTo,
}: {
  open: boolean;
  onClose: () => void;
  returnFocusTo?: HTMLElement | null | undefined;
}) {
  // Read only while open: the register holds other people's addresses and is
  // never fetched for somebody who has not asked for it.
  const { data, error, isPending } = useRegisteredUsers(open);
  // Who is asking, which one of the two refusals is about. A read that has not
  // settled or has failed simply leaves that refusal to the server, which makes
  // it either way.
  const me = useQuery(meQuery);
  /**
   * The row being edited, and **only the halves somebody has actually
   * touched** - `null` meaning "as the row has it", the way a workspace's form
   * holds its theme.
   *
   * A half snapshotted when the form opened would carry that value over an edit
   * made somewhere else in the meantime: two admins, one opens Ada's form to
   * fix a typo, the other makes her an admin, and the first one's Save silently
   * puts her back to an ordinary user. Neither refusal fires - the change is
   * about somebody else and there are admins left - so nobody is told.
   */
  const [editing, setEditing] = useState<{
    id: string;
    name: string | null;
    role: Role | null;
  } | null>(null);
  const change = useChangeUser();
  const setAccess = useSetAccess();
  const offerToUndo = useUndo();
  /** Why the last change from the form did not happen, said in the form it comes back to. */
  const [refusal, setRefusal] = useState<string | null>(null);
  /** Why the last Disable or Enable did not happen: a menu entry has nowhere of its own to say it. */
  const [accessRefusal, setAccessRefusal] = useState<string | null>(null);
  /** Which row is being edited *now*, for a refusal that comes back after the person moved on. */
  const editingNow = useRef(editing);
  editingNow.current = editing;
  /** Whether the window is still here, since it may be closed before a refusal comes back. */
  const here = useRef(true);
  useEffect(() => {
    here.current = true;
    return () => {
      here.current = false;
    };
  }, []);
  /**
   * Whose deletion is being asked about ("Delete a user, and the account they
   * owned with them", issue 234), and what their account holds - read when the
   * question opens, because how much goes with somebody is part of what is
   * being asked.
   */
  const [deleting, setDeleting] = useState<string | null>(null);
  const holdings = useQuery({
    ...accountHoldingsQuery(deleting ?? ''),
    enabled: deleting !== null,
  });
  const remove = useDeleteUser();
  const askedFrom = useRef<HTMLElement | null>(null);
  /**
   * The admins a lockout rule counts, for a change about one particular
   * person: the ones who can actually sign in, and that person whatever their
   * access.
   *
   * One whose access was taken away can do nothing for anybody, so counting
   * them would tell the last admin left that somebody else could help. But the
   * rule subtracts the person it is about, so leaving a *disabled* admin out of
   * their own count makes the last one who can sign in look like the last admin
   * there is - which greys out demoting somebody who was disabled first, the
   * ordinary order to do those two things in.
   */
  const signedInAdmins = (data?.users ?? []).filter((user) => user.role === ADMIN && !user.disabled);
  const adminsCounting = (user: RegisteredUser) =>
    signedInAdmins.length + (user.role === ADMIN && user.disabled ? 1 : 0);

  /**
   * Read from the list rather than kept beside the draft, exactly as a
   * workspace's form does it: somebody deleted in another tab is gone from the
   * next list, and a form open on a row nothing holds would save into nothing.
   */
  const beingEdited = data?.users.find((user) => user.id === editing?.id);
  const beingDeleted = data?.users.find((user) => user.id === deleting);

  const startDeleting = (user: RegisteredUser, openedFrom: HTMLElement | null) => {
    askedFrom.current = openedFrom;
    setDeleting(user.id);
  };
  const stopDeleting = () => setDeleting(null);

  /** Deletes at the click: the question closes and the row is gone at once. Refused, the row comes back and the undo bar says why. */
  const deleteOne = (user: RegisteredUser) => {
    remove(user.id).catch((failure: unknown) => {
      offerToUndo({ what: `“${user.name}” was not deleted. ${whatItSaid(failure)}` });
    });
    setDeleting(null);
  };

  /**
   * Saves a rename or a role at the click: the form closes and the row has them at
   * once. Refused, the form comes back with what was typed and the reason, unless
   * the person has opened another row or closed the window meanwhile, and then the
   * undo bar says it.
   */
  const save = (user: RegisteredUser, name: string, role: Role) => {
    setRefusal(null);
    setEditing(null);
    change({ userId: user.id, name, role }).catch((failure: unknown) => {
      if (!here.current || editingNow.current !== null) {
        return offerToUndo({ what: `“${user.name}” was not changed. ${whatItSaid(failure)}` });
      }
      setEditing({ id: user.id, name, role });
      setRefusal(whatItSaid(failure));
    });
  };

  /** Takes access away or gives it back at the click. Refused, the row goes back and the reason is said above the list. */
  const changeAccess = (user: RegisteredUser, disabled: boolean) => {
    setAccessRefusal(null);
    setAccess({ userId: user.id, disabled }).catch((failure: unknown) => {
      const why = whatItSaid(failure);
      if (here.current) return setAccessRefusal(why);
      offerToUndo({ what: `Access was not ${disabled ? 'taken away from' : 'given back to'} “${user.name}”. ${why}` });
    });
  };

  /**
   * Stalest first, so the people a "hasn't signed in in three months" question
   * is about are the ones an admin sees without scrolling ("Show when each
   * person last signed in, on the admin page", issue 342). Sorted here rather
   * than by the register's own query, which orders by name for a different
   * reason of its own (`accounts/register.ts`) - this is what the screen shows,
   * not what the list *is*.
   */
  const byStaleness = useMemo(
    () => (data?.users ?? []).toSorted(compareByStaleness),
    [data?.users],
  );

  const startEditing = (user: RegisteredUser, openedFrom: HTMLElement | null) => {
    setRefusal(null);
    askedFrom.current = openedFrom;
    setEditing({ id: user.id, name: null, role: null });
  };
  const closeForm = () => {
    setEditing(null);
    setRefusal(null);
  };

  const close = () => {
    setEditing(null);
    setRefusal(null);
    stopDeleting();
    onClose();
  };

  return (
    <ManageWindow title="Manage users" wide open={open} onClose={close} returnFocusTo={returnFocusTo}>
      <p className="mt-2 text-sm text-ink-faint">
        Everyone this Cockpit knows. Add somebody and they can sign in straight away.
      </p>
      {isPending && <p className="mt-3 text-sm text-ink-faint">Reading who can sign in…</p>}
      {/*
        **Only a 403 is "you are not an admin".** Everything else - offline, a
        deploy in flight, a 500 - would be a false statement about the person
        reading it, and the alarming one: it tells an admin they have lost their
        role when what has happened is that a request failed.
      */}
      {error &&
        (statusOf(error) === '403' ? (
          <p className="mt-3 text-sm text-ink-faint">
            This is for admins, and Cockpit does not have you down as one.
          </p>
        ) : (
          <p className="mt-3 text-sm text-ink-faint">
            Who can sign in could not be read just now. Try again in a moment.
          </p>
        ))}
      {data && (
        <>
          <AddSomebody />
          {/* A menu entry has nowhere of its own to be refused in - the menu is
              shut by the time the server answers - so what it could not do is said
              above the list, where the row it was about is. Without this, a refused
              Disable is a row that simply did not change, which reads exactly like
              a slow one. */}
          {accessRefusal && (
            <p role="alert" className="mb-4 text-sm text-over-ink">
              {accessRefusal}
            </p>
          )}
          <section className="-mx-2 min-h-0 flex-1 overflow-y-auto">
            <ul>
                {byStaleness.map((user) => (
                  <Row
                    key={user.id}
                    user={user}
                    onEdit={startEditing}
                    onAccess={(disabled) => changeAccess(user, disabled)}
                    onDelete={startDeleting}
                    deleteStuck={whyDeletingIsStuck(user, {
                      me: me.data?.user.id,
                      admins: adminsCounting(user),
                    })}
                    // Only a disabling is ever refused, so only a row that still
                    // has its access has a reason to carry.
                    accessStuck={
                      user.disabled
                        ? null
                        : whyAccessIsStuck(user, { me: me.data?.user.id, admins: adminsCounting(user) })
                    }
                  />
                ))}
            </ul>
          </section>
        </>
      )}

      {/* One form for the window: at most one row is being edited, and it
          covers the window while it is. */}
      {beingEdited && editing && (
        <RowForm
          title={`Edit ${beingEdited.name}`}
          // An untouched half reads from the row as it stands now, so what Save
          // sends is what is on the screen and never what was on it when the
          // form opened.
          name={editing.name ?? beingEdited.name}
          nameLabel={`Name of ${beingEdited.name}`}
          onName={(named) => setEditing({ ...editing, name: named })}
          nameLimit={NAME_LIMIT}
          choicesHeading="Role"
          choicesLabel={`Role of ${beingEdited.name}`}
          choicesRole="radiogroup"
          choices={ROLES.map((role) => {
            const stuck = whyTheRoleIsStuck(beingEdited, role, {
              me: me.data?.user.id,
              admins: adminsCounting(beingEdited),
            });
            return (
              /* Present and unavailable with the reason on it, the way a
                 workspace's last dashboard refuses to be deleted: an entry that
                 vanishes leaves an admin looking for a choice that was there a
                 moment ago, and one that is offered and then refused makes
                 them find out by trying. The server refuses it as well - this
                 is the courtesy, not the rule. */
              <label
                key={role}
                className={`flex items-center gap-2 rounded-md border px-3 py-1.5 text-sm ${
                  stuck ? 'border-shade/5 text-ink-faint' : 'border-shade/10'
                }`}
              >
                <input
                  type="radio"
                  name="role"
                  value={role}
                  checked={(editing.role ?? beingEdited.role) === role}
                  disabled={Boolean(stuck)}
                  onChange={() => setEditing({ ...editing, role })}
                />
                <span>
                  {roleName(role)}
                  {/* Inside the label rather than beside it, so the reason is
                      part of what the choice is called. */}
                  {stuck && <span className="block text-xs">{stuck}</span>}
                </span>
              </label>
            );
          })}
          refusal={refusal}
          saving={false}
          onCancel={closeForm}
          onSave={() => save(beingEdited, (editing.name ?? beingEdited.name).trim(), editing.role ?? beingEdited.role)}
          returnFocusTo={askedFrom.current}
        />
      )}

      {beingDeleted && (
        <DeleteQuestion
          open
          question={deleteQuestion(beingDeleted.name, holdings.data)}
          confirmLabel={`Yes, delete ${beingDeleted.name}`}
          // Nothing goes before the question has an answer in it, and a count
          // that could not be read lets it through rather than trapping you -
          // the trade the workspace question makes.
          canConfirm={holdings.data !== undefined || holdings.isError}
          returnFocusTo={askedFrom.current}
          onCancel={stopDeleting}
          onConfirm={() => deleteOne(beingDeleted)}
        />
      )}
      <CloseWindow />
    </ManageWindow>
  );
}

/** What a role is called on the screen, rather than the word the register holds. */
function roleName(role: Role): string {
  return role === ADMIN ? 'Admin' : 'User';
}

/**
 * `lastSignedInAt` as something the sort and the label can both trust, or
 * `null` for "never" and for anything that isn't really an instant.
 *
 * **One place decides what counts as unusable**, so the sort and the label
 * cannot disagree about it: `last_signed_in_at` carries no CHECK, the same
 * reason `disabled_at` has none (`db/schema.ts`), and a restored backup does
 * not validate a column's shape beyond the ones a row must carry to insert at
 * all (`accounts/register.ts`'s `unusableRows`) - so a garbage value reaching
 * either function separately is a real path, not a hypothetical one. Treating
 * it there as "never" rather than crashing (`Intl.DateTimeFormat.format`
 * throws on an invalid date) and here as some arbitrary sort position would
 * show a row that reads "not yet" anywhere but at the top of "stalest first".
 */
function usableInstant(lastSignedInAt: string | null): string | null {
  if (lastSignedInAt === null) return null;
  return Number.isNaN(new Date(lastSignedInAt).getTime()) ? null : lastSignedInAt;
}

/**
 * Puts whoever has gone longest without signing in - or never has - ahead of
 * everybody else ("Show when each person last signed in, on the admin page",
 * issue 342). `null` sorts first: nobody has been waiting longer than somebody
 * who has never signed in at all. Coalesced to `''` rather than branched on,
 * since an empty string already sorts before every ISO instant this ever
 * compares against.
 */
function compareByStaleness(a: RegisteredUser, b: RegisteredUser): number {
  const av = usableInstant(a.lastSignedInAt) ?? '';
  const bv = usableInstant(b.lastSignedInAt) ?? '';
  return av < bv ? -1 : av > bv ? 1 : 0;
}

/**
 * What the register's exact instant reads as on the screen, or `'not yet'` for
 * somebody who has never signed in - the same words the boolean this replaced
 * used to say ("Show when each person last signed in, on the admin page",
 * issue 342).
 *
 * **A date, not a relative label.** "3 months ago" is the same fact dressed up,
 * and it goes stale the moment the page has been open a while.
 *
 * **The day on the reader's own calendar**, in the order of their region
 * (`dateFormat.ts`): a sign-in at 23:30 UTC is the next day in Brussels.
 */
export function lastSignedInLabel(lastSignedInAt: string | null): string {
  const at = usableInstant(lastSignedInAt);
  return at === null ? 'not yet' : momentDateLabel(at);
}

/**
 * Whether a usable last sign-in is three calendar months old or more.
 *
 * **Calendar months on the device's calendar**, matching the date the row
 * shows: three months back from 1 Dec 00:30 in Brussels is 1 Sep, though it is
 * still 30 Nov in UTC.
 */
function threeCalendarMonthsOld(at: string, now: Date): boolean {
  // Both as the device's calendar reads them (`deviceCalendar`), whose UTC
  // fields are the device's. Day 1 first, then the day put back clamped: May 31
  // minus three months is "Feb 31", which `setUTCMonth` alone rolls into March.
  const cutoff = deviceCalendar(now);
  const day = cutoff.getUTCDate();
  cutoff.setUTCDate(1);
  cutoff.setUTCMonth(cutoff.getUTCMonth() - 3);
  const daysThen = new Date(Date.UTC(cutoff.getUTCFullYear(), cutoff.getUTCMonth() + 1, 0)).getUTCDate();
  cutoff.setUTCDate(Math.min(day, daysThen));
  return deviceCalendar(new Date(at)).getTime() <= cutoff.getTime();
}

/**
 * The badge beside a person's name, or `null` for none. Only the words are
 * decided here; the row draws them.
 *
 * - `'Never signed in'` for somebody who has never signed in, and for a last
 *   sign-in that is not a usable moment, which the row reads "not yet" for.
 * - `'Inactive 3 months+'` for a last sign-in three calendar months old or more.
 * - `null` for anybody who signed in more recently.
 *
 * The two words are not interchangeable: a person added a minute ago has not
 * been inactive for any duration, so a badge that says so would be false.
 */
export function signInBadge(lastSignedInAt: string | null, now: Date = new Date()): string | null {
  const at = usableInstant(lastSignedInAt);
  if (at === null) return 'Never signed in';
  return threeCalendarMonthsOld(at, now) ? 'Inactive 3 months+' : null;
}

/**
 * Why this role cannot be chosen for this person, or `null` when it can.
 *
 * **Both reasons are about the same danger and are said differently**, because
 * "another admin can do it for you" is false when there is no other admin. Only
 * losing the role is ever refused: making somebody an admin cannot lock anybody
 * out.
 *
 * Its own words rather than the server's, exactly as a workspace's last
 * dashboard has its own: this is a short label inside a choice, and the
 * server's sentence is what appears under the form if somebody gets past it.
 */
function whyTheRoleIsStuck(
  user: RegisteredUser,
  role: Role,
  { me, admins }: { me: string | undefined; admins: number },
): string | null {
  // The rule is the server's, shared so the two cannot come apart; only the
  // wording is this page's, a label inside a choice being no place for a
  // sentence.
  const losing = losingAdminIsRefused({
    who: user,
    stillAnAdmin: role === ADMIN,
    askedBy: me,
    admins,
  });
  if (losing === 'the last admin') return 'The only admin, so make somebody else one first';
  if (losing === 'your own') return 'You cannot take your own admin away';
  return null;
}

/**
 * Why this person's access cannot be taken away, or `null` when it can.
 *
 * The same rule the role choice is refused by, asked of access: an admin who
 * cannot sign in is no more use than one who is not an admin, so disabling the
 * last one - or yourself - leaves the admin pages reachable by nobody.
 */
function whyAccessIsStuck(
  user: RegisteredUser,
  { me, admins }: { me: string | undefined; admins: number },
): string | null {
  const losing = losingAdminIsRefused({ who: user, stillAnAdmin: false, askedBy: me, admins });
  if (losing === 'the last admin') return 'The only admin, so make somebody else one first';
  if (losing === 'your own') return 'You cannot take your own access away';
  return null;
}

/**
 * Why this person cannot be deleted, or `null` when they can: the same rule
 * again, asked of somebody who will not exist afterwards ("Delete a user, and
 * the account they owned with them", issue 234).
 */
function whyDeletingIsStuck(
  user: RegisteredUser,
  { me, admins }: { me: string | undefined; admins: number },
): string | null {
  const losing = losingAdminIsRefused({ who: user, stillAnAdmin: false, askedBy: me, admins });
  if (losing === 'the last admin') return 'The only admin, so make somebody else one first';
  if (losing === 'your own') return 'You cannot delete yourself';
  return null;
}

/**
 * The question asked before somebody is deleted: who, what goes with them, and
 * that nothing but a backup brings it back. Without a count until one is read,
 * the same way when it cannot be - and the same way again when no workspace is
 * live but the account still holds something, since a deleted workspace keeps
 * what was in it and "nothing" would be false in front of destroying it.
 */
function deleteQuestion(
  name: string,
  held: { workspaces: number; empty: boolean } | undefined,
): string {
  const back = 'A backup taken beforehand is the only way back.';
  if (held?.empty) return `Delete ${name}? There is nothing in their account. ${back}`;
  if (!held || held.workspaces === 0) {
    return `Delete ${name} and everything in their account? ${back}`;
  }
  const counted = `${held.workspaces} workspace${held.workspaces === 1 ? '' : 's'}`;
  return `Delete ${name} and the ${counted} in their account? ${back}`;
}

/**
 * What to put under the form when a change did not happen.
 *
 * A lapsed sign-in is not a refusal of what was typed, and saying "401" would
 * leave an admin retrying a request that cannot work - the same reason the box
 * above says it, and the same sentence.
 */
function whatItSaid(failure: unknown): string {
  if (failure instanceof NotSignedIn) return 'Your sign-in has ended, so nothing was changed. Sign in again to continue.';
  return failure instanceof Error ? failure.message : 'That could not be done.';
}

/** What is said of somebody who was added when their account could not be prepared, after their name. */
const NOT_READY = 'was added, but their account could not be prepared. It will be made when they first sign in.';

/**
 * The box that adds somebody, above the list rather than on a page of its own:
 * adding is the thing an admin comes here to do, and the list is what says
 * whether it worked ("Add a user on the admin page, so a second person no
 * longer needs SQL", issue 231).
 *
 * **What is typed is a name and an address, and nothing else.** Everybody
 * arrives ordinary and is made an admin afterwards on their own row, where the
 * rules protecting that role live; the account is made with the person rather
 * than chosen. So a field for either would be asking for something this box
 * does not decide.
 *
 * **The boxes are cleared at the click**, because the person is in the list with
 * the name typed. A refusal puts what was typed back, so fixing an address is an
 * edit rather than typing it all again - unless something else has been typed
 * since - and says why under the box; with the window closed by then, the undo
 * bar says it.
 */
function AddSomebody() {
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  /** Why the last add did not happen. */
  const [refused, setRefused] = useState<unknown>(null);
  /** Somebody added whose account could not be prepared, which is said rather than swallowed. */
  const [notReady, setNotReady] = useState<string | null>(null);
  const add = useAddUser();
  const offerToUndo = useUndo();
  /** What is in the boxes *now*, for an answer that comes back after the person typed on. */
  const typed = useRef({ name, email });
  typed.current = { name, email };
  const here = useRef(true);
  useEffect(() => {
    here.current = true;
    return () => {
      here.current = false;
    };
  }, []);

  return (
    <form
      className="mb-6 flex flex-wrap items-end gap-3"
      onSubmit={(event) => {
        event.preventDefault();
        const sent = { name: name.trim(), email: email.trim() };
        setName('');
        setEmail('');
        setRefused(null);
        setNotReady(null);
        add(sent).then(
          (added) => {
            if (added.accountReady) return;
            if (here.current) setNotReady(added.user.name);
            else offerToUndo({ what: `${added.user.name} ${NOT_READY}` });
          },
          (failure: unknown) => {
            if (!here.current) return offerToUndo({ what: `“${sent.name}” was not added. ${whatItSaid(failure)}` });
            if (typed.current.name === '' && typed.current.email === '') {
              setName(sent.name);
              setEmail(sent.email);
            }
            setRefused(failure);
          },
        );
      }}
    >
      {/* Bounded at what the contract allows, so the one refusal the server
          cannot put in its own words - "validation failed", which is all a
          shape check has to say - cannot be reached by typing. */}
      <label className="flex flex-col gap-1 text-xs text-ink-faint">
        Name
        <input
          className="rounded border border-shade/15 px-2 py-1 text-sm text-ink"
          value={name}
          maxLength={NAME_LIMIT}
          onChange={(event) => setName(event.target.value)}
        />
      </label>
      <label className="flex flex-col gap-1 text-xs text-ink-faint">
        Signs in with
        <input
          className="rounded border border-shade/15 px-2 py-1 text-sm text-ink"
          value={email}
          maxLength={ADDRESS_LIMIT}
          onChange={(event) => setEmail(event.target.value)}
        />
      </label>
      <button
        type="submit"
        className="rounded bg-scrim/80 px-3 py-1.5 text-sm text-white disabled:opacity-40"
        disabled={name.trim() === '' || email.trim() === ''}
      >
        Add
      </button>
      {/* The server's own words, because they name which address is already
          somebody's and what a name left nothing of. */}
      {refused !== null && (
        <p role="alert" className="w-full text-sm text-ink-faint">
          {/* A sign-in that lapsed while the page sat open is not a refusal of
              what was typed, and saying "401" under the box would leave an
              admin retrying a request that cannot work. Everywhere else in the
              app a lost sign-in offers the way back in; so does this. */}
          {refused instanceof NotSignedIn ? (
            <>
              Your sign-in has ended, so nobody was added.{' '}
              <a className="underline" href={SIGN_IN_PATH}>
                Sign in again
              </a>
              .
            </>
          ) : (
            whatItSaid(refused)
          )}
        </p>
      )}
      {/* Said rather than swallowed: the person is added either way, and an
          admin who is not told would find out when that person could not get
          in. */}
      {notReady !== null && (
        <p role="status" className="w-full text-sm text-ink-faint">
          {notReady} {NOT_READY}
        </p>
      )}
    </form>
  );
}

/**
 * One person, and the two ways their form opens - a double-click on the row and
 * **Edit…** in its own menu, which is the only way a keyboard has and the
 * comfortable one on a phone, where a double-tap is a gesture the browser has
 * already spent on zooming (`components/RowForm.tsx`).
 *
 * **Somebody just added has neither** until the list is read: the id the server
 * decides is not known yet, so there is nothing to change them by.
 */
function Row({
  user,
  onEdit,
  onAccess,
  accessStuck,
  onDelete,
  deleteStuck,
}: {
  user: ShownUser;
  onEdit: (user: RegisteredUser, openedFrom: HTMLElement | null) => void;
  onAccess: (disabled: boolean) => void;
  /** Why this person's access cannot be taken away, when it cannot. */
  accessStuck: string | null;
  onDelete: (user: RegisteredUser, openedFrom: HTMLElement | null) => void;
  /** Why this person cannot be deleted, when they cannot. */
  deleteStuck: string | null;
}) {
  const badge = signInBadge(user.lastSignedInAt);
  return (
    <li
      className="border-b border-shade/5 px-4 py-2 last:border-b-0"
      onDoubleClick={(event) => {
        if (!user.pending && wasOnTheRow(event)) onEdit(user, null);
      }}
    >
      <div className="flex items-center gap-3">
        <div className="min-w-0 flex-1">
          <p className="truncate text-sm">
            {user.name}
            {/* The row stays where it was and says what happened to it, rather
                than leaving the list: somebody disabled is still somebody this
                Cockpit holds, and an admin looking for them would not find them
                in a list they had dropped out of. */}
            {user.disabled && (
              <span className="ml-2 rounded bg-shade/5 px-1.5 py-0.5 text-xs text-ink-faint">
                No access
              </span>
            )}
            {/* Said in words beside the name, since colour alone says nothing
                to a screen reader. The row stays where it is: this only marks
                it, and deleting is the row's own menu. */}
            {badge !== null && (
              <span className="ml-2 rounded bg-due-soft px-1.5 py-0.5 text-xs text-due-ink">
                {badge}
              </span>
            )}
          </p>
          {/* A person with no address is one nobody can sign in as, since the
              address is how a sign-in finds its row. Said rather than left
              blank, because a blank line reads as a window that failed to
              draw. */}
          <p className="truncate text-sm text-ink-faint">
            {user.email ?? 'no address — cannot sign in'}
          </p>
          <p className="text-sm text-ink-faint">
            {roleName(user.role)} · {user.accountName} · {lastSignedInLabel(user.lastSignedInAt)}
          </p>
        </div>
        {!user.pending && (
          <RowMenu
            label={`Actions for ${user.name}`}
            entries={[
              { label: 'Edit…', onSelect: (openedFrom) => onEdit(user, openedFrom) },
              {
                // One entry that says which way it goes, rather than two with one
                // of them always meaningless.
                label: user.disabled ? 'Enable' : 'Disable',
                keepsFocus: true,
                // Present and unavailable with the reason on it, the way the role
                // it repeats refuses - and the server refuses it as well.
                unavailable: accessStuck ?? undefined,
                destructive: !user.disabled,
                onSelect: () => onAccess(!user.disabled),
              },
              {
                // Opens the question rather than acting, so the focus goes to it
                // and back to this menu's button afterwards.
                label: 'Delete',
                unavailable: deleteStuck ?? undefined,
                destructive: true,
                onSelect: (openedFrom) => onDelete(user, openedFrom),
              },
            ]}
          />
        )}
      </div>
    </li>
  );
}

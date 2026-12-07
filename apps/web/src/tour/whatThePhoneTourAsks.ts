import {
  READ_WAIT_MS,
  inbox,
  rowOf,
  whatItRead,
  type Look,
  type Step,
} from './whatTheTourAsks';

/**
 * The first run on a phone ("Getting started on a phone: mail cannot be connected
 * there and nothing explains Capture or the Inbox…", issue 2193): what each step
 * asks and how it can tell the person has done it, reproducing the approved proof
 * of concept (branch `poc/tour-walkthrough`, `PhoneTour.tsx`).
 *
 * **The same guide as the tour on a computer**, so it starts where the account has
 * not settled the core guide and finishing or skipping it counts on every device.
 * Only the steps and their words are its own; what a step noticed (`Ctx`), the
 * saved place and the start rule are `whatTheTourAsks.ts` and `theStart.ts`.
 * Every check is a question put to the Workspace the tab holds, so each is tested
 * on a copy and a clock (`tests/unit/tour/thePhoneTour.test.ts`).
 */

export const PHONE_STEP_NAMES = ['welcome', 'mail', 'arriving', 'capture', 'reading', 'sense', 'swipe', 'end'] as const;
export type PhoneStepName = (typeof PHONE_STEP_NAMES)[number];

export interface PhoneStep extends Omit<Step, 'name'> {
  name: PhoneStepName;
  /** The page the step happens on, gone to when it opens. */
  page?: (workspaceId: string) => string;
  /** The step is a form of its own (`PhoneMailCard.tsx`): its buttons, in place of Next. */
  form?: boolean;
}

/** The mail connectors the card offers, and what each follows without being asked: the star in Gmail, the flag in Outlook, as the card's own words say. */
export const MAIL_FOLLOWS: Record<string, string> = { gmail: 'star', outlook: 'flag' };

const MAILBOX: Record<string, string> = { gmail: 'Gmail', outlook: 'Outlook' };
/** What to do in the mailbox for a mail to turn up, and what that does to the mail, by what the connection follows. */
const MARKS: Record<string, { how: string; mark: string }> = {
  'gmail:star': { how: 'Star a mail in Gmail', mark: 'star' },
  'gmail:label': { how: 'Label a mail Cockpit in Gmail', mark: 'label' },
  'outlook:flag': { how: 'Flag a mail in Outlook', mark: 'flag' },
  'outlook:category': { how: 'Give a mail the category Cockpit in Outlook', mark: 'category' },
};

/** The name a mail connector goes by on the card. */
export const mailboxName = (connectorId: string): string => MAILBOX[connectorId] ?? connectorId;

/** What the step after connecting says: the connection, what to mark, and that finishing it here takes the mark off. */
export function whatToMark(connectorId: string | null, follows: string | null): string {
  if (!connectorId) return '';
  const name = mailboxName(connectorId);
  const { how, mark } = MARKS[`${connectorId}:${follows}`] ?? { how: `Mark a mail in ${name}`, mark: 'mark' };
  return `${name} is connected. ${how} and it turns up here within a few minutes. Finish it here and the ${mark} comes off there.`;
}

export const stepNumber = (name: PhoneStepName): number => PHONE_STEP_NAMES.indexOf(name);

export const PHONE: PhoneStep[] = [
  {
    name: 'welcome',
    at: () => null,
    title: 'Welcome to Cockpit',
    icon: '👋',
    body: () =>
      'Your mail, your chats, your head: what you have to do is everywhere, and something slips. Cockpit puts it in one list and sorts it for you.\n\nTwo minutes: bring your mail in, write down one thing, and clear it.',
  },
  {
    name: 'mail',
    at: () => null,
    title: 'Bring your mail in',
    icon: '📬',
    body: () =>
      'Connect Gmail or Outlook. Every mail you star in Gmail or flag in Outlook turns up here as something to do, and no other mail does. Finish it here and the star or flag comes off there.',
    form: true,
    // Connected here, or found connected and carried on with Next.
    done: ({ ctx }) => ctx.mailConnector !== null,
  },
  {
    name: 'arriving',
    at: ({ ctx }) => rowOf(ctx.mailIds[0] ?? null),
    page: (ws) => `/w/${ws}/inbox`,
    // Left out where there is no connection to say anything of.
    skip: ({ ctx }) => ctx.mailConnector === null,
    title: 'Your mail, in Cockpit',
    icon: '📥',
    // Next is there at once: mail that has not come is not waited for, and the text changes if it does.
    body: ({ ctx }) =>
      ctx.mailIds.length
        ? `${ctx.mailIds.length === 1 ? 'This came' : `These ${ctx.mailIds.length} came`} from your mail. From now on, every mail you mark turns up here by itself. Finish one here and the mark comes off in your mailbox.`
        : whatToMark(ctx.mailConnector, ctx.mailMark),
  },
  {
    name: 'capture',
    at: () => 'textarea',
    page: () => '/capture',
    title: 'Write down one thing',
    icon: '✍️',
    body: () => 'This is where anything in your head goes, the moment you think of it. Write it the way you’d text yourself.',
    action: () => 'Type “dinner w steven fri, confirm, urgent” and press Capture.',
    // Mail that arrives meanwhile is no note of the person's own.
    done: ({ ctx }) => ctx.newItemId !== null,
  },
  {
    name: 'reading',
    at: ({ ctx }) => rowOf(ctx.newItemId),
    page: (ws) => `/w/${ws}/inbox`,
    title: 'Cockpit is reading it',
    icon: '✨',
    body: () => 'It’s in your Inbox. Cockpit is reading what you wrote and rewriting it so it still makes sense in two weeks.',
    done: ({ ctx, snap, now }) => {
      if (snap?.items.find((it) => it.id === ctx.newItemId)?.textsProposedAt) return true;
      if (now - ctx.since > READ_WAIT_MS) {
        ctx.readTimedOut = true;
        return true;
      }
      return false;
    },
  },
  {
    name: 'sense',
    at: ({ ctx }) => rowOf(ctx.newItemId),
    title: 'It makes sense of it',
    icon: '💡',
    body: ({ ctx, snap }) =>
      ctx.readTimedOut
        ? 'The reading is taking longer than usual. The row updates by itself when it lands: a clear title, the next step, the day and the priority you mentioned.'
        : `${whatItRead(snap?.items.find((it) => it.id === ctx.newItemId))}\n\nIt only uses what you wrote: it never makes up a date or a step.`,
  },
  {
    name: 'swipe',
    at: ({ ctx }) => rowOf(ctx.newItemId),
    title: 'Clear it',
    icon: '👉',
    body: () => 'Everything waits in the Inbox until you decide what it is, your mail included.',
    // A new account has no Panel to put it on ("Getting started: a new account opens on an empty Panel 1 it did not make…",
    // issue 2206), and a swipe right would open a File window with nothing in it.
    action: ({ snap }) =>
      snap?.panels.some((panel) => panel.kind === 'items')
        ? 'Swipe the row right to put it somewhere, or left if it’s not for you.'
        : 'Swipe the row left if it’s not for you. Swiping right puts it on a Panel, once you have one.',
    // Left the Inbox either way: dismissed, or filed.
    done: ({ ctx, snap }) => ctx.newItemId !== null && snap !== undefined && !inbox(snap).some((item) => item.id === ctx.newItemId),
  },
  {
    name: 'end',
    at: () => null,
    title: 'More on a computer',
    icon: '💻',
    body: () =>
      'Open Cockpit on a computer with the same account and you also get boards, whiteboards, merging two items, dragging things around, and sending an item to Claude.\n\nEverything you do here is already there.',
  },
];

/** The step to be on after `from`, passing over a step that says it is passed. */
export function stepAfter(from: PhoneStepName, look: Look): PhoneStepName {
  let index = stepNumber(from) + 1;
  while (index < PHONE.length - 1 && PHONE[index]!.skip?.(look)) index += 1;
  return PHONE_STEP_NAMES[Math.min(index, PHONE.length - 1)]!;
}

/**
 * Whether the card shows only its instruction: the box the step asks for has the keyboard, or holds text not yet captured. The
 * keyboard takes the lower half of a phone's screen, so the card keeps to what is left to do, at the top. **Held through a
 * blur while text is in the box**: a finger going down on Capture ends the focus, and a card that changed then would move
 * under the finger.
 */
export function showsOnlyItsInstruction(input: { focused: boolean; at: string | null; typed: string }): boolean {
  return input.at === 'textarea' && (input.focused || input.typed !== '');
}

/**
 * Where the card sits: at the foot of the screen, clear of the Undo bar, unless what it points at is down there or text is being
 * typed, when it goes to the top.
 */
export function whereTheCardSits(input: { pointsAtTop: number | null; pointsAtHeight: number; typing: boolean; viewport: number }): 'top' | 'foot' {
  if (input.typing) return 'top';
  if (input.pointsAtTop !== null && input.pointsAtTop + input.pointsAtHeight / 2 > input.viewport * 0.45) return 'top';
  return 'foot';
}

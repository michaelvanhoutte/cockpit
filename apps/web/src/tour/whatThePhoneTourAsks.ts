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

/** How long mail is given to arrive before the step moves on. */
export const PHONE_MAIL_WAIT_MS = 15_000;

export const PHONE_STEP_NAMES = ['welcome', 'mail', 'arriving', 'capture', 'reading', 'sense', 'swipe', 'end'] as const;
export type PhoneStepName = (typeof PHONE_STEP_NAMES)[number];

export interface PhoneStep extends Omit<Step, 'name'> {
  name: PhoneStepName;
  /** The page the step happens on, gone to when it opens. */
  page?: (workspaceId: string) => string;
  /** Once done, wait for Next rather than moving on: there is something to look at. */
  then?: boolean;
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
      'Star a mail in Gmail, or flag it in Outlook, and it turns up in Cockpit as something to do. Finish it here and the star comes off there.\n\nYou only do this once.',
    cta: 'Connect Gmail or Outlook',
    // Counted as seen only once Settings is on screen, which is fetched the first time it opens.
    done: ({ ctx, screen }) => ctx.settingsSeen && !screen.settingsOpen,
  },
  {
    name: 'arriving',
    at: ({ ctx }) => rowOf(ctx.mailIds[0] ?? null),
    page: (ws) => `/w/${ws}/inbox`,
    // Left out where there is nothing to show: no mail was asked for.
    skip: ({ ctx }) => ctx.skipMail || !ctx.settingsSeen,
    title: 'Your mail, in Cockpit',
    icon: '📥',
    body: ({ ctx }) =>
      ctx.mailIds.length
        ? `${ctx.mailIds.length === 1 ? 'This came' : `These ${ctx.mailIds.length} came`} from your mail. From now on, every mail you mark turns up here by itself. Finish one here and the mark comes off in your mailbox.`
        : 'Your marked mail is on its way. It turns up here within a few minutes, by itself, from now on.',
    done: ({ ctx, now }) => ctx.mailIds.length > 0 || now - ctx.since > PHONE_MAIL_WAIT_MS,
    then: true,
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
    action: () => 'Swipe the row right to put it somewhere, or left if it’s not for you.',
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
 * Whether the card shows only its instruction: text typed in the box the step asks for. The keyboard takes the lower half of
 * a phone's screen, so the card keeps to what is left to do, at the top.
 */
export function showsOnlyItsInstruction(input: { focused: boolean; at: string | null; typed: string }): boolean {
  return input.focused && input.at === 'textarea' && input.typed !== '';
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

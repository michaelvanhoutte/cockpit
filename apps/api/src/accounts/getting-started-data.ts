/**
 * The written guide an account nobody had used was given to explain Cockpit
 * ("Guide a new account through Cockpit from a Getting started panel, instead
 * of asking it to name a workspace", issue 767): a Panel of steps, each an
 * ordinary Task, and one Task in the Inbox. `gettingStarted` in changes.ts
 * turns this into rows, and `guidesSettledForExisting` there reads it to
 * recognise a guide nobody touched, which it marks deleted so the tour replaces
 * it ("Getting started: nothing remembers which tours an account has
 * finished…", issue 2190). So an account made today holds the guide only
 * inside its first bring-up, already deleted when anybody sees it.
 *
 * **Data, not schema**, for the reason guest-seed-data.ts gives: what a
 * reviewer checks here is the words, so the words are what is on the page.
 *
 * **Every description is Markdown, stored as written.** A Task's description is
 * drawn as Markdown, so the bold, the lists and the code span reach the person
 * as formatting.
 *
 * **Leave these words as they are.** No account sees them any more: one made
 * today has them marked deleted in the same bring-up, and one that kept its
 * guide holds its own Tasks. `guidesSettledForExisting` recognises an untouched
 * guide by them, so rewording one reads an account opened and never used as
 * used. Nor grow `EARLIER_STEPS` or `EARLIER_INBOX_TASKS`: each wording is two
 * of the at most 100 values one statement of that change may bind, and every
 * new account runs it.
 */

/** One Task of the guide: its title, and its description as Markdown. */
export interface GuideTask {
  readonly title: string;
  readonly description: string;
}

/** The Panel the steps are filed on, placed before *Panel 1*. */
export const GETTING_STARTED_PANEL_NAME = 'Getting started';

/** The one Task in the Inbox, saying what the Inbox is for. */
export const INBOX_TASK: GuideTask = {
  title: 'This is your Inbox — start here',
  description: `This is an item, and it is in your **Inbox**. Everything lands here first: what you capture, the Gmail conversations you label, the Teams messages you save. The Inbox holds what you have not dealt with yet, so the aim is to keep it short.

Deal with each item in one of three ways:

- **File it** onto a panel, where it waits beside things like it. Drag it there, or choose **Move to…** from its own menu (the three dots).
- **Mark it done** from its menu (**Status ▸ Done**), if it was already handled.
- **Dismiss it** from its menu, if it never needed doing.

Try it now: work down **Getting started**, the panel beside the Inbox, then mark this item done from its menu (**Status ▸ Done**).`,
};

/** The steps, in the order the Panel holds them. */
export const GETTING_STARTED_TASKS: readonly GuideTask[] = [
  {
    title: 'Welcome to Cockpit — start here',
    description: `Cockpit is for the things you cannot handle right away and do not want to forget to handle later. Everything like that goes in one place, and you decide where each one belongs.

This panel is your way in. Work down it from the top: each row is one thing to try, and opening it (double-click) says how.

Each row is an ordinary task, like the ones you will make yourself. When you have done one, point at its row and press the **✓** beside its dots to tick it off — try it on this one now.`,
  },
  {
    title: 'See how Cockpit is organised',
    description: `Everything you have to deal with arrives in the **Inbox**, on the left — what you capture, and what comes in from Gmail and Teams. From there you file it into the place it belongs:
- A **workspace** is one part of your life — Work, Personal. Each has its own Inbox and its own connected Gmail and Teams, and nothing crosses between them. They are the tabs at the very top.
- A **dashboard** is a view inside a workspace — one per project or per customer, say. They are the tabs in the coloured band.
- A **panel** is a box on a dashboard. This list is one. There are two kinds, chosen when you add one with **+ Panel**:
  - **Items** holds what you file into it — your one-on-ones, what is waiting on somebody else.
  - **Filter** gathers everything matching a rule, such as all that is due this week, without you filing it.

  **+ Panel** also adds a **Section**, a heading over the row below it.

So: Work › Project Falcon › Waiting on others. You start with one of each, and add more only once you feel the need.`,
  },
  {
    title: 'Capture something',
    description: `Everything you have to deal with starts in the **Inbox**, on the left. Type a to-do or a thought into the box at the top of it and press Enter.

On a phone, Cockpit opens on Capture. Claude can capture for you too, once you connect it.`,
  },
  {
    title: 'File it onto a panel',
    description: `The Inbox holds what you have not dealt with yet. Dealing with something means filing it: drag it from the Inbox onto **Panel 1**, or choose **Move to…** from its own menu (the three dots).

A **panel** is a box for one kind of thing — your one-on-ones, what is waiting on somebody else, what the next board meeting needs. Add more with **+ Panel**.`,
  },
  {
    title: 'Connect your Gmail',
    description: `Cockpit is for the things you cannot handle right away and do not want to forget to handle later — and many of them start as a mail. Connect Gmail, and the mails you pick land in your Inbox beside everything else you still have to do. Finish one here and it is tidied away in Gmail too.

Open **Settings › Connections** from the circle at the top right, and connect Gmail. Then label a conversation \`Cockpit\` in Gmail, by hand or with a Gmail filter, and it arrives in your Inbox within a few minutes. Mark it done here and the label comes off there.`,
  },
  {
    title: 'Connect your Teams',
    description: `Cockpit is for the things you cannot handle right away and do not want to forget to handle later — and in Teams those are a question in a chat or a request in a channel, gone from view once the conversation moves on. Connect Teams, and the messages you save land in your Inbox beside everything else you still have to do.

Open **Settings › Connections** from the circle at the top right, and connect Microsoft Teams. Then save a message in Teams and it arrives in your Inbox.`,
  },
  {
    title: 'Hand an item to Claude',
    description: `Some items are work Claude can do for you — draft the reply, research the question, plan the steps, make the change in your code. Cockpit hands such an item over with the task already typed.

Choose **Send to Claude…** from an item's own menu (the three dots). A window opens, and once Cockpit has read the item it holds:
- **Code** or **Cowork** — which of Claude's desktop apps does it. Code is for work in a folder of code, such as a repository.
- The **prompt** it is given: your item's words, said more clearly, with nothing added. It is yours to change. The line beside the buttons says where it opens: in the repository Claude last worked in when you sent this way, or, where none is known yet, Claude asks you to choose it under the prompt.

Press **Open in Code ↗** (or Cowork), and Claude's desktop app opens with that prompt typed. Press send there.

Connect Claude under **Settings › Connected apps** too, and the item's row follows the work: *Sent*, then *on it*, then *Ready* or *Needs you*.`,
  },
  {
    title: 'Name your workspace',
    description: `A **workspace** is one part of your life — Work, Personal. Each has its own Inbox and its own connected Gmail and Teams, and nothing crosses between them.

This one is called *Workspace 1*. Rename it from its tab: right-click it, or press the **…** at the right of the header and choose **Edit…**. Make another with the **+** beside the tabs.`,
  },
  {
    title: 'Delete this panel when you are done',
    description: `Once these are ticked off, delete **Getting started** from its own menu (the dots on its header). Nothing else goes with it.`,
  },
];

/** A step as an earlier release wrote it, and where on the Panel it stood (0 is the first). */
export interface EarlierStep extends GuideTask {
  readonly position: number;
}

/**
 * **Every wording of a step that an earlier release wrote and this file no
 * longer holds**, so that `0145-guides-settled-for-existing` (changes.ts) can
 * tell a guide exactly as some release seeded it from one somebody changed
 * ("Getting started: nothing remembers which tours an account has finished…",
 * issue 2190). An account opened under an older release and never used holds
 * the words of that release. Taken from this file's own history, oldest first.
 * **Rewording a step above means adding the words it replaces here**, or an
 * untouched account holding them is read as used and keeps its guide.
 */
export const EARLIER_STEPS: readonly EarlierStep[] = [
  // As first written ("Give a new account a Getting started panel and an Inbox item that explain Cockpit", pull request 777); "Panels of text" removed (issue 1940) replaced it.
  {
    position: 1,
    title: 'See how Cockpit is organised',
    description: `Everything you have to deal with arrives in the **Inbox**, on the left — what you capture, and what comes in from Gmail and Teams. From there you file it into the place it belongs:
- A **workspace** is one part of your life — Work, Personal. Each has its own Inbox and its own connected Gmail and Teams, and nothing crosses between them. They are the tabs at the very top.
- A **dashboard** is a view inside a workspace — one per project or per customer, say. They are the tabs in the coloured band.
- A **panel** is a box on a dashboard. This list is one. There are three kinds, chosen when you add one with **+ Panel**:
  - **Items** holds what you file into it — your one-on-ones, what is waiting on somebody else.
  - **Text** is a box you write in — notes, an agenda.
  - **Filter** gathers everything matching a rule, such as all that is due this week, without you filing it.

So: Work › Project Falcon › Waiting on others. You start with one of each, and add more only once you feel the need.`,
  },
  // As first written; retiring the Agents (issue 1165) replaced it.
  {
    position: 6,
    title: 'Create a Cockpit Agent',
    description: `An **agent** hands an item to Claude to work on, with instructions you write once and reuse. For example:
- **Draft a reply** — write an answer to this mail for me to check.
- **Research** — find out what I need to know about this and summarise it.
- **Plan it** — break this into the steps it takes.
- **Fix it** — make the change this bug report describes, in our code.
- **Scope it** — work out what this feature idea would take, before anybody builds it.
- **Build it** — take this feature from idea to working code: scope it, design it, build it.
- **Log a bug** — file this as a bug report, with what goes wrong and how to see it happen.

Agents live in the dock at the bottom of the screen. Make one with **+ New agent**, connect Claude Code to this workspace under **Settings › Agent settings**, then drag the agent onto any item to start it. The item shows how it is getting on.`,
  },
  // Retiring the Agents (issue 1165).
  {
    position: 6,
    title: 'Hand an item to Claude',
    description: `Some items are work Claude can do for you — draft the reply, research the question, plan the steps, make the change in your code. Cockpit hands such an item over with the task already typed.

Choose **Send to Claude…** from an item's own menu (the three dots). A window opens with what Cockpit proposes:
- **Cowork** or **Code** — which of Claude's desktop apps does it. Code is for work in a folder of code, such as a repository.
- The **folder** it opens in, and the **prompt** it is given, both yours to change.

Press **Open in Cowork ↗** (or Code), and Claude's desktop app opens with that prompt typed. Press send there. Where you changed the proposal, Cockpit offers to remember how you like it done, and you find what it remembers under **Settings › What Cockpit remembers**.

Connect Claude under **Settings › MCP** too, and the item's row follows the work: *Sent*, then *on it*, then *Ready* or *Needs you*.`,
  },
  // Settings › MCP renamed Connected apps (issue 1445).
  {
    position: 6,
    title: 'Hand an item to Claude',
    description: `Some items are work Claude can do for you — draft the reply, research the question, plan the steps, make the change in your code. Cockpit hands such an item over with the task already typed.

Choose **Send to Claude…** from an item's own menu (the three dots). A window opens with what Cockpit proposes:
- **Cowork** or **Code** — which of Claude's desktop apps does it. Code is for work in a folder of code, such as a repository.
- The **folder** it opens in, and the **prompt** it is given, both yours to change.

Press **Open in Cowork ↗** (or Code), and Claude's desktop app opens with that prompt typed. Press send there. Where you changed the proposal, Cockpit offers to remember how you like it done, and you find what it remembers under **Settings › What Cockpit remembers**.

Connect Claude under **Settings › Connected apps** too, and the item's row follows the work: *Sent*, then *on it*, then *Ready* or *Needs you*.`,
  },
  // The window opening on the Item restated (issue 2143); dropping the Folder field (issue 2146) replaced it.
  {
    position: 6,
    title: 'Hand an item to Claude',
    description: `Some items are work Claude can do for you — draft the reply, research the question, plan the steps, make the change in your code. Cockpit hands such an item over with the task already typed.

Choose **Send to Claude…** from an item's own menu (the three dots). A window opens, and once Cockpit has read the item it holds:
- **Code** or **Cowork** — which of Claude's desktop apps does it. Code is for work in a folder of code, such as a repository.
- The **folder** it opens in, and the **prompt** it is given: your item's words, said more clearly, with nothing added. Both are yours to change.

Press **Open in Code ↗** (or Cowork), and Claude's desktop app opens with that prompt typed. Press send there.

Connect Claude under **Settings › Connected apps** too, and the item's row follows the work: *Sent*, then *on it*, then *Ready* or *Needs you*.`,
  },
];

/** The Inbox Task's earlier wordings, for the same reason as `EARLIER_STEPS`. */
export const EARLIER_INBOX_TASKS: readonly GuideTask[] = [
  // As first written; taking the ✓ off Inbox rows (issue 880) replaced it.
  {
    title: 'This is your Inbox — start here',
    description: `This is an item, and it is in your **Inbox**. Everything lands here first: what you capture, the Gmail conversations you label, the Teams messages you save. The Inbox holds what you have not dealt with yet, so the aim is to keep it short.

Deal with each item in one of three ways:

- **File it** onto a panel, where it waits beside things like it. Drag it there, or choose **Move to…** from its own menu (the three dots).
- **Mark it done** once it is handled.
- **Dismiss it** from its menu, if it never needed doing.

Try it now: work down **Getting started**, the panel beside the Inbox, then mark this item done.`,
  },
];

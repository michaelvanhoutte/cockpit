# Unified Inbox & Dashboards: Functional Definition

Why Cockpit exists, the problems every design is checked against, and what is decided or still open. What each area does is in the files under "Where the rest lives".

## Purpose

One application that brings together what lands in many separate apps, so none of them has to be checked on its own. It does two jobs:

1. **Overview:** Dashboards of Panels showing everything flagged for follow-up.
2. **Process:** an Inbox where each new thing is dealt with or filed for follow-up.

The goal is to replace a manual Notion setup with something faster to scan and triage, structured around *your* contexts (work, home, each customer, each project) rather than around which app a message came from.

## Problems this product must solve

Check every design choice against these.

1. **No single overview of everything to follow up on.** The main problem: items needing a reply are spread over many tools. *Today:* mail you mark in Gmail or Outlook and messages you save from Teams come in. Other sources do not.
2. **Capturing a simple idea takes too much time**, so it does not get written down. *Today:* Capture, dictation, the Car view, sharing from an Android phone, and connected apps such as Claude.
3. **Categorizing is too much work, so it doesn't happen**, and the result is one long mixed pile where items get lost. Structure is wanted, but structuring must cost almost no effort. *Today:* Cockpit suggests where an Item goes and you confirm.
4. **"Today / this week" markers silently rot.** Days later, things are still marked "today" with a deadline in the past. Markers must be tied to a date and escalate on their own. *Today:* due dates, which turn red once passed. The Focus horizons once planned for this are not built.
5. **The overview must not become a mess: some items group, others must stay individual.** Several Notion comments on one project probably belong together; five actions from one meeting, each about a different project, must stay separate. *Today:* one Item per mail conversation, Items inside an Item, and Merge. What else should drive grouping is open decision 14.
6. **Automated notification email drowns out the mail that matters.** Turning it off at the source loses information the app may want as a signal, so it must stay out of the way and still be available. *Today:* only mail you mark comes in, so the noise stays out, but nothing reads it as a signal. Open decision 15.
7. **No overview of payments still to make.** One overview should list each payment found in mail, with its amount and due date, and drop it once paid. *Not built.* Open decision 16.
8. **Technology and research email is unreadable at its volume, so none of it gets read.** Reading it item by item is the wrong model: it needs a short daily selection on the topics you care about. Unlike notification noise, this mail is content to consume. *Not built.* Open decision 17.
9. **A local copy is needed for speed and offline use, but it can drift out of sync.** A Dashboard cannot query every source on each refresh. The hard part is staleness: showing work that no longer exists destroys trust in the overview faster than missing items do, so a change at the source must flow back without double bookkeeping. *Today:* a mark taken off in the mailbox finishes the Item, and the other way round.

## Decisions already made

- **Built for one person first, ready to be a service for many.** Several Users exist, each with an Account of their own. Never hard-code how many Accounts exist into the schema.
- **The Inbox is a triage queue**, not a permanent mirror of every message. **What decides is filing:** an Item filed on a Panel has left the Inbox and is visible on every Panel holding it.
- **The sources built are Gmail, Outlook and Microsoft Teams.** Slack and Notion, planned for the first version, are not built. Nor are Linear, Google Calendar, Chrome and YouTube, planned for later.
- **Offline is for reading and capturing.** What was saved can be read, a capture waits for the connection, and every other change is refused ([offline.md](product/offline.md)).

### The original plan: two iterations

Forgetting what you already decided on hurts more than reading messages in separate apps. So iteration 1 was follow-up tracking, where only what you marked at the source comes in, and iteration 2 a unified inbox, where all mail is read and answered. What was built does not follow that split. Still not built:

- **From iteration 1:** Slack and Notion, Focus horizons, Highlights, and Panels for a Project, Person or Topic.
- **From iteration 2:** all mail coming in rather than marked mail, notification-class email, Payments due, and the Reading digest.

Whether each is still wanted has not been decided, so treat none of them as dropped or as next.

## Non-functional requirements

- **Responsive UI.** A desk uses the full width, with Panels side by side; a phone gets a single column made for touch.
- **The app fits the screen it is on.** On a phone with a notch the page runs edge to edge, and nothing readable or pressable is left under the status bar, the home indicator or the rounded corners.
- **Installable as a PWA**, for offline use and a place on the home screen. Only the Android widget is native ([home-screen-widget.md](product/home-screen-widget.md)).
- **Ready for more than one customer.** Every row is scoped to an Account, and sign-in and source connections use OAuth.
- **Security and privacy.** Source credentials are encrypted, a Workspace's boundary is enforced by the server and not only in the UI, and what message content goes to an AI service is written down (`docs/architecture.md`, "Security").
- **Performance.** The app opens and captures fast enough to be reached for first. The limits are in `docs/architecture.md`, "Performance budgets".

## Open decisions

The numbers are cited elsewhere, so they never change.

| # | Open | Recommendation so far |
|---|---|---|
| 1 | **Should marking done here change the source?** Settled for Gmail and Outlook: yes ([workspaces.md](product/workspaces.md)). Open for every other source. | Read-only, with two-way chosen per connector later. |
| 2 | **Do new items go to the Inbox or straight to a Panel?** Settled for Gmail and Outlook: the Inbox, unless a label or category names a Panel ([workspaces.md](product/workspaces.md)). Open for every other source. | The Inbox by default, with rules per source for the obvious cases and a mark on cards that skipped it. |
| 9 | **How do reminders reach you?** Push, email or both. Nothing is built. | None yet. |
| 14 | **What groups Items (problem 5)?** The source conversation, a shared project, a suggestion, or a merge by hand. Partly answered by what is built; whether that closes it is undecided. | Individual Items by default. Suggest a group when open Items share both source and project, and let a person group and ungroup. A group is one card with a count that opens in place. |
| 15 | **What happens to notification-class email (problem 6)?** | Classify it on arrival and keep it in a feed of its own. Let it update an Item it concerns. Only something addressed to you that needs an action reaches the Inbox. |
| 16 | **How is "paid" detected (problem 7)?** | Marked by hand first, with confirmation emails as a suggested match, never an automatic one. Bank or accounting data later. |
| 17 | **How does the Reading digest choose its topics, and what happens to what you don't read (problem 8)?** | Topics chosen by hand per Workspace. One selection a day, so it is not another growing feed. Unread highlights age out; the emails stay searchable. |

**Settled, and where each rule lives:**

- [inbox.md](product/inbox.md): swipe-right (3), and how far Cockpit's guesses are trusted (5): where an Item goes is suggested.
- [items.md](product/items.md): a task is an Item with a Status (4), the AI runs on the server and its result is stored (6), one Workspace per Item (7), reply detection (10), and the text beside what was captured (11). Text clean-up, the other half of (5), is applied and can be put back.
- [dashboards.md](product/dashboards.md): boards (8), and Filter panels, which never show an Item still in the Inbox (12).
- [workspaces.md](product/workspaces.md): Workspace colours (13), and what happens when something disappears at the source (18).

## Where the rest lives

- [Accounts](product/accounts.md)
- [Workspaces](product/workspaces.md)
- [Items](product/items.md)
- [Inbox](product/inbox.md)
- [Dashboards](product/dashboards.md)
- [Across the app](product/across-the-app.md)
- [Offline](product/offline.md)
- [Assistant](product/assistant.md)
- [Reading digest](product/reading-digest.md)
- [Home-screen widget](product/home-screen-widget.md)
- [Glossary](product/glossary.md)

How the app looks is in [design-system.md](design-system.md). Learning where notes go and how you write is in [routing-learning.md](routing-learning.md) and [text-learning.md](text-learning.md).

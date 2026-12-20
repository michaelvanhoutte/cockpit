# Workspaces

## Container hierarchy

**Workspace → Dashboard → Panel.** The full path to any box:

```
Workspace: "Work"
├── Dashboard: "Today"       ← the first one, where a desk opens
│   ├── Panel: "Focus Today"
│   └── Panel: "Project Falcon"
└── Dashboard: "Research"
    └── Panel: "To read"
```

**A Workspace is everything you want in front of you while you work in one context, and the privacy boundary.** It decides which source accounts are connected and visible, so private email is invisible while in *Work*: scoping, not filtering after the fact.

**What decides between a Workspace and a Dashboard is whether the whole context changes.** A contractor working for two customers wants a Workspace each: different accounts, different mail, nothing shared. Somebody at one company serving two customers wants one Workspace and a Dashboard per customer, because only the view changes. The obvious advice, *one per customer*, gets the second case wrong, so the app says this where a second mailbox is connected.

## Making, changing and deleting one

- **Ask up front only what has to be decided up front, and teach the rest at first use.** Nobody knows when they want a second Workspace or Dashboard until they have used the first for a while, so nothing is asked at sign-in and each is explained where it is made.
- **A new account holds *Workspace 1* with *Dashboard 1* and no Panel**, so nothing on screen is a box the person did not make; the empty screens say what to do first ([inbox.md](inbox.md), [dashboards.md](dashboards.md)). A Workspace made later arrives with a Dashboard and a Panel.
- **A Workspace is made, changed and deleted from the menu on its tab**, not on a settings page. *Edit…* changes the name and colour together and sends nothing until *Save*, so a colour is looked at before it is chosen.
- **A name is unique among live Workspaces**, whatever the capitalization. Deleting one frees its name.
- **Each Workspace has a colour**, from a fixed palette. It marks which Workspace you are in and never washes the page, which is the same neutral in all of them. Where it shows and the palette are in `docs/design-system.md`.
- **Deleting a Workspace keeps its Items, filed where they were**, because the router learns from the decisions filed there ([routing-learning.md](../routing-learning.md)). Its connections go with it, since they are credentials. The last Workspace can be deleted; the app then offers to make one.
- **The Workspaces are in the order you put them in, left to right**, a new one last. A tab is moved by dragging it with a mouse; a finger and the keyboard have no way to.

**Keys:** none of its own. The keyboard's menu key opens a tab's menu, as it opens any menu.

## Connections

**A Workspace connects its sources in Settings › Connections**, on a phone as on a computer, since a phone can be someone's only device. The sources are Gmail, Outlook and Microsoft Teams. Slack, Notion and the rest are not built. The same mailbox connected to two Workspaces gives each its own Items.

How each source is read, with its quirks and limits, is in its package: [Gmail](../../packages/connectors/gmail/README.md), [Outlook](../../packages/connectors/outlook/README.md), [Teams](../../packages/connectors/teams/README.md). What follows is what holds whatever the code does.

### Mail: the mark and the Item follow each other

**You choose which mail is for Cockpit by marking it in your mailbox**, and a connection follows one of two marks:

| | Gmail | Outlook (work or school accounts only) |
|---|---|---|
| **Mark it** (picked to start) | a star | a flag for follow-up |
| **Name the Panel** | a label named like a Panel, or `Cockpit` for the Inbox | a category named like a Panel, or `Cockpit` for the Inbox |

Gmail has the star because Outlook, its phone app included, cannot label Gmail mail, and its flag is stored by Gmail as a star.

- **One Item per conversation**, however many of its messages are marked.
- **The mark is the Item's open state, both ways.** Taking the mark off, or binning the mail, marks the Item done; putting it back reopens the same Item. Marking the Item done or dismissing it takes the mark off the whole conversation in the mailbox. Reopening it puts a label or category back, but not a star or flag, since that would mark messages nobody chose: the Item then stays open and stops following until you mark one again.
- **Archiving or moving a mail, or replying to it, closes nothing.** Only the mark does.
- **Cockpit changes the followed marks, writes the drafts you ask for, and touches nothing else in the mailbox, except that in Gmail a Reading digest takes the unread mark off the emails it went through ([reading-digest.md](reading-digest.md)).** The permission would allow more, because neither Google nor Microsoft offers a narrower one.
- **A change made in Cockpit wins over the mailbox's** until it has been passed on, since Gmail does not say when a label changed.
- **A mark counts from the moment of connecting.** Gmail says an email is starred but never when, so mail already starred, flagged or named after a Panel does not come in. The one exception is Gmail's `Cockpit` label, which is Cockpit's own, so everything already carrying it does.
- **What a connection follows can be changed without connecting again**, and that counts from its own moment too. Items that came in under the other mark stay as they are, and are not kept in step until the connection follows that mark again.
- **Disconnecting keeps the Items as they are** and forgets the sign-in. Microsoft offers no revoke for one application, so ending the grant itself is done at Microsoft.

A conversation followed by star, flag or category, though not by a Gmail label, also sets its Item's status: see "An Item following a conversation sets its own status by who wrote last" in [items.md](items.md).

**Outlook can be told your Cockpit alias**, the address you mail or copy to capture something. A conversation with nobody on it but you and the alias is a note to yourself, so it arrives to do and not waiting for a reply.

### Mail: filing by name

**A label or category named like a Panel of the Workspace files the Item there and skips the Inbox**, whichever mark the connection follows, since naming it was already a decision. Following the star or flag, a name files only mail that is marked; it brings nothing in alone.

- **A name that could mean more than one Panel files nothing**, and the connection's history says so. `Cubico-Tasks` picks *Tasks* on the Dashboard *Cubico*. Cockpit never makes a Panel from a name.
- **A name files, and never unfiles.** Taking it off leaves the Item on its Panel (done, where it was the last mark the connection follows), and moving the Item in Cockpit never changes the mail.
- **It teaches the router nothing and ignores *Never propose***, being your decision and not a guess.

### Mail: a due date on arrival

**A connection can give every Item it brings in a due date some days out**, so mail you marked and never answered turns amber and then red like any other deadline.

- **The days count from arrival in Cockpit**, not from when the mail was sent, so a conversation marked months later is not overdue when it lands.
- **It fills an empty date and nothing else.** A day the message names replaces it, and a date you set or cleared is never touched. It is not listed in *Suggestions*, being the connection's rule and not a reading.
- **Turning it on, or changing the days, changes no Item already in.**
- **An Outlook flag's own day wins over the connection's days**, and the Item follows it when it changes, until you set the date yourself.

### Teams

***Save to Cockpit* on a message works whatever Microsoft granted.** Reading the links you paste to chats and channel posts needs more permission, so connecting asks for that first and settles for less where an administrator would have to approve it. A note typed when saving is read with the message, and your words win ([items.md](items.md)).

### When it goes wrong

**A connection that fails says why on its own card, with the way to fix it beside it.** Gmail and Outlook keep a history of their checks, so you can see when the mailbox was last read, what a check did, and why a label or category filed nothing.

Title: Getting started: a new account is lost with the written guide panel, on a computer and on a phone: replace it with a hands-on tour, help where each choice is made, and mail connection on the phone

## Problem

A new person given Cockpit did not know what Capture or the Inbox were for, and the written **Getting started** panel and Inbox item ("Guide a new account through Cockpit from a Getting started panel…", issue 767) did not help: reading steps is not the same as doing them. She started on a phone, where Settings holds only Appearance, so she could not connect her mail at all. What Cockpit was built for, and what Notion, Google Tasks or OneNote never gave its builder, is hidden from a newcomer: everything to do from several tools in one place and kept in sync, mail sorted onto Panels for you, a scribbled note read into a title, a day, a priority and a place, and one Item on several Panels without managing it twice. Its boards also work unlike any other kanban tool (fixed *To do* and *Done*, your own steps between them, endings as kinds of *Done*). This rests on one person's first run, plus what the builder knows is unusual.

## What to build

Three layers, each kept where its upkeep is lowest. The POC on branch `poc/tour-walkthrough` shows the first two rows working; its source is posted below and is the spec for the core tour and the phone first run.

| Layer | What it covers |
|---|---|
| Core tour, hands-on, about 3 minutes | the power: capture, the reading, filing by saying where, one Item on two Panels, mail sorted for you |
| Help at the moment of choice | how to organise: the kinds of Panel, board steps and endings, a second Workspace or Dashboard |
| One-time hints and empty states | what a newcomer meets later: the whiteboard, "How did it end?", a crowded Dashboard |

**The core tour, on a computer.** It starts by itself on a new account and replaces the Getting started panel and Inbox item for new accounts. It opens on the problem, not the product: *"A reply you owe is in your mail. Something you promised is in a chat. An idea is only in your head. Nothing shows them together, so something slips."* Then, each step finished by doing it, not by pressing Next: make a Panel called Home; capture a note written the way you'd text yourself; watch Cockpit read it; capture a second ending "for Home" and watch it file itself (drag it there yourself if the reading is slow); put it on a second Panel with *Also show on…*; connect your mail, or *Not now*; see the mail grouped in the Inbox by the Panel Cockpit proposes and press *File all* on a group (drag one yourself if the reading is slow). The practice notes and their Undo go at the end or on Skip; the mail stays where it was filed. When a step opens a window (Capture, + Panel, *Also show on…*), its instruction moves beside or above that window and keeps only what is left to do. The tour keeps its place across the trip to Google's or Microsoft's sign-in and back.

**The first run on a phone.** Bring your mail in, see it arrive, write one thing on Capture, swipe it away, then what a computer adds. **Connections is in Settings on a phone**, since a phone can be someone's first and only device.

**Who gets it.** A new account: the tour starts once, and finishing or skipping it on one device counts on all of them. An existing account: nothing starts; the ? button offers *Getting started*. The guest demo: tours as for a new account, remembered per browser, since its account is shared.

**Capture during the tour**: the window stays open until Esc, Enter adds a line, Ctrl+Enter captures.

**Help at the moment of choice.**
- The **+ Panel** window shows each kind (Items, Filter, Whiteboard, Section) with a small picture and a real example, e.g. "Filter: everything due this week, from every Panel".
- **The first time a Panel becomes a board**, it offers examples to start from instead of questions: *Simple* (To do → Doing → Done), *Hiring* (Applied → Interview → Offer, ending as Hired or Rejected), *Waiting on others*, or empty. On the board, a fixed column says why ("Your steps go between To do and Done") and offers + Add step in place. *Same as* and endings stay out of sight unless the chosen example uses them. This picker gets a POC before it is built, to answer one doubt: does picking *Hiring* teach what an ending is without a word of explanation? The + Panel pictures need none, being an existing window.
- **A second Workspace** is offered when you connect a second mailbox; **a new Dashboard** when one gets crowded.

**One-time hints**: the first whiteboard opened, the first "How did it end?", the first crowded Dashboard. Each shows once per account.

## Out of scope / open questions

- The guest demo's video and logon page: "Guest demo reads as a to-do list…" (issue 1967), "Guest demo: the logon page says nothing about Cockpit…" (issue 1973), "Guest demo: there is no video saying what Cockpit is for…" (issue 1975).
- **No other tours.** Short practice tours (Merge, and the like) were tried and dropped: each needs its own step detection for every window and screen size, which breaks as the app changes. What they taught moves to the two lower layers.
- Simplifying the concepts a newcomer must tell apart, separately from this ticket: Gmail label vs star and Outlook flag vs category, and whether stage lists shared between Panels (*Same as*) earn their place.
- The board examples name endings, which "Item status: an Item closed as Cancelled reads Done almost everywhere…" (issue 2134) reworks; build them on its model.
- Not checked in the POC: a real phone (its keyboard, returning from Google's sign-in in the installed app), real Gmail or Outlook, and the real reading, since the POC ran without a Claude key and only its slow-reading fallback was seen.
- Where tour progress and the one-time hints are remembered is for `engineering-plan`.

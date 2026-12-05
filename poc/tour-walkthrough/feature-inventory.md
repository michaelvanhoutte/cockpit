# What Cockpit does for its user, by how you find it today

Drawn from `docs/product/` and `docs/functional-definition.md` on 2026-12-05, built features only. One agent's reading of the docs; not checked line by line against the running app. 196 lines in six groups:

| Group | Lines | How you find it today |
|---|---|---|
| 1. Happens by itself | 47 | only by doing the thing that triggers it |
| 2. Gestures and shortcuts | 34 | a control exists, nothing on screen shows it |
| 3. In a menu or window | 50 | reachable, if you go looking |
| 4. Visible on screen | 34 | seen |
| 5. Connections | 15 | Settings › Connections, setup steps outside Cockpit |
| 6. Phone only | 16 | only on a phone |

## 1. Happens by itself

- Note tidy-up: a clipped note gets a short title and a description that still makes sense later
- Priority read from the note ("urgent", "no rush")
- Due date read from the note ("tomorrow", "Friday", "the 24th"), on your calendar
- Place read from the note ("for Home"): filed straight onto that Panel
- Next action proposed where the note states a next step
- Other readings offered for a note that could mean two things
- Duplicate detection: *Duplicate?* chip, *Looks like "…"* in Capture
- Link summarised: first 3 web or PDF links get a gist and bullets
- Video or audio link named by its title (*Watch:*, *Listen:*)
- Unreadable link named by its site
- Chat screenshot becomes a task (*Send Els the March invoice*, *WhatsApp · Els Maes*)
- Files-only capture titled by the file name
- Pasted Teams link read from Teams
- Filing suggestions (Sure, Likely, Guess chips) for a Panel, a parent Item or a merge
- Suggestions learn from what you accept or override
- Inbox groups itself by suggestion
- Suggestions record on each Item, with *See suggestions*
- Deadline pills warm from amber to red
- Items due more than 30 days out hidden from Panels, back by themselves
- Recurring copies appear on their day, one open at a time
- A followed mail conversation sets Waiting for reply and ends it by who wrote last
- Done or Dismiss takes the Gmail label, star, Outlook flag or category off at the source
- Removing the mark in the mailbox finishes the Item; marking again reopens it
- Outlook flag date becomes the due date
- Phone signatures stripped from mail
- Sending a draft started from an Item sets Waiting for reply
- Claude run chip moves through Sent, on it, Ready, Needs you
- Send to Claude picks and learns its starts
- Live updates across tabs and devices
- Changes drawn at once, with Undo
- Automatic update to a new version, keeping an unsaved Capture note
- Offline: saved copy drawn, captures queued and sent later
- Failed dictation kept with Retry
- Dates in your own zone and format; theme follows the device
- A reopened Item returns to its old place
- Shortcut tips after a mouse click on Capture, the Inbox collapse or Go to panel

## 2. Gestures and shortcuts

- C capture, I collapse the Inbox, G / Shift+G Go to panel, F / Shift+F Find item
- J / K and arrows through the Inbox; Enter files as suggested, M File…, D done, X dismiss, Z undo, O open
- Shift+Enter files a whole suggestion group; Alt+double-click files at once
- Click, Ctrl-click, Shift-click, Shift+J/K to pick rows; Enter files each on its own suggestion
- Right-click or Shift+F10 opens a row's or tab's menu; right-click the ✓ for Status
- Ctrl+Enter captures; Ctrl-click a link in a description opens it
- Drop or paste files anywhere on Capture or the form; paste an image into a description
- Drag a row to reorder, onto another Panel to file (Shift moves, Ctrl adds), onto a Dashboard tab
- Rest a dragged row on another for half a second: Child of or Merge into
- Drag a child out of its parent
- Drag tabs, Panel headers, row and divider lines, column edges
- Drag a card between board columns to set its stage, or onto an ending to close it
- Drag under another category heading to change category
- Whiteboard: drag a row in, select a rectangle, pan, zoom, F2 rename, drag a dot to link
- Split window: move cuts and paragraphs with keys

## 3. In a menu or window

- Settings: Appearance, Connections, Connected apps, Follow-ups, Email to Cockpit
- Keyboard shortcuts window; Work offline; Sign out
- Workspace menu: Edit, All items tab, Recurring items, Delete
- Dashboard menu: Edit, Delete, Select all, Collapse panels
- Panel menu and settings: board or list, categories, later items, columns, sort, colour, stages and endings, Never propose, Notes
- Filter panel conditions and grouping
- Row menu: Move to…, Also show on…, Remove from this panel, Add a child item…, Split…, Send to Claude…, Email ▸, Wait for reply…, Status ▸, Colour ▸, Dismiss
- File… window: suggested, On a Panel, Child of an Item, Merge into an Item (with Claude rewrite)
- Split… window; Send to Claude… window; Write… and Reply… with a Claude draft; Follow an email…
- Item form: fields, rich description with sections, Rewrite and Put back, Attachments and thumbnail, Details, Relations, Suggestions tabs, Readings, Copy link, dock or centre
- Selection bar for two or more Items
- Opened whiteboard: boxes, lines, line kinds, labels, grid, full screen
- Install as an app

## 4. Visible on screen

Workspace and Dashboard tabs with +, + Panel (Items, Filter, Whiteboard, Section), Inbox count and ↻, Capture window (Where, File on, most-used Panels, priority and due chips, files, Aa, mic, Follow up row, Captured line, Add to this), row ✓, row signals, Waiting since pill, Open at source, suggestion chips and File all, Undo bar with Show and Also show on…, list/board and categories toggles, later count, sort mark and filter funnel, Dashboard filter bar, Go to panel and Find item column, live whiteboard Panel, logon page.

## 5. Connections

Gmail by label or by star; Outlook by flag or category, with a Cockpit alias; filing by label or category name; automatic due date for mail; connection cards and 30-day history; Teams Save to Cockpit with a note; text messages to a Cockpit number; LinkedIn via starred Gmail notifications; Claude over MCP; Send to Claude Code or Cowork; Claude-drafted replies; Android home-screen widget.

## 6. Phone only

Opens on Capture; Car view (hands-free voice); Android share sheet; app icon shortcuts; + Photo; swipe left dismisses, swipe right files; long press picks; double-tap a header collapses Panels; Item form as a read-first page; filter as a bottom sheet; boards one column at a time; whiteboard as a still picture; Gmail Items open in Gmail's phone site.

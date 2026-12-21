# Glossary

**This glossary is binding on anything written to be read as a description of the product, test names included** ("Name it after the product, not the mechanism" in `.claude/skills/testing/SKILL.md`). Each entry says what a word means and how it differs from its neighbours. How the thing behaves is in the file for its area.

**Words that live only in `docs/architecture.md` are implementation and stay there**: command, envelope, tombstone, idempotency, last-write-wins, snapshot.

**Menu**, **Deleting**, **Ordering**, **Live updates**, **Selection**, **Updating**, **Dates** and **Appearance** are behaviour shared by every area. They are defined in [across-the-app.md](across-the-app.md), because a shared behaviour with no word is one nobody can say is tested.

## The structure

- **Account**: the person or organization Cockpit holds work for, and the outermost boundary: everything belongs to exactly one, and nothing is shared between two. Each User has one. Not a source account. The **register** is the list of which Accounts exist, who the Users are and who is signed in.
- **Workspace**: one context inside an Account (Work, Personal, a customer), and the privacy boundary. It decides which sources are connected.
- **Dashboard**: a named view inside a Workspace, holding a layout of Panels.
- **Panel**: a titled box on a Dashboard, its title unique there. It holds the Items filed onto it, shows what a rule gathers (a **Filter panel**), or is a **whiteboard**. Which of these is settled when the Panel is made and never after.
- **Panel of items**: a Panel that holds the Items filed onto it, as against a Filter panel or a whiteboard.
- **Filter panel**: a Panel that shows every open Item filed on a Panel of its Workspace, a whiteboard aside, that meets its conditions. Nothing is filed onto it. It never shows an Item still in the Inbox, which is what keeps triaging worth doing.
- **Condition**: one rule a Filter panel's Items can meet, such as a due date window or a priority. Conditions sit in rows and rows in **sets**: an Item shows when it meets every row of any one set, and it meets a row by meeting any one of its conditions.
- **Dashboard filter**: conditions that narrow, in this browser, what the Panels of one Dashboard show, and never the Inbox. Not a Filter panel, which is a Panel of its own and gathers from the whole Workspace.
- **Layout**: how one Dashboard arranges its Panels: which row each is on, in what order, and its share of the row. A Dashboard has at most one.
- **Section**: a titled band heading the rows of a Dashboard under it. Not a Panel: nothing is filed onto it and nothing counts it.
- **All items**: a tab listing every Item of a Workspace in one table, finished ones included. Not a Dashboard.
- **Inbox**: every open Item of a Workspace that is filed on no Panel, has no card on a whiteboard and is inside no open Item. Not a Panel, so it is never renamed or deleted: it is what is left when nothing holds an Item.
- **Phone shell**: how Cockpit is laid out on a screen too narrow for the Inbox beside the Dashboard: a bar at the foot (Capture, Inbox, Dashboard, Find), the **Dashboards sheet** for switching Dashboard and Workspace, and **Find** as a whole screen.

## The Item

- **Item**: the single object everything is stored as, whether it arrived from a source or was created in the app.
- **Note**: an Item created in the app, with no source behind it.
- **Captured message**: what arrived, or what you said, as it stood when the Item was made. It is never edited, so there is always a way back to what was captured. The two exceptions, each written again once, are a note holding a pasted Teams link and a chat screenshot: both become the other person's message, with your words kept as the note.
- **Addition**: a note added to an Item after it was captured. It is kept beside the captured message, not written into it.
- **Title**: the short name an Item goes by. It is not required; an Item without one is called *Untitled*.
- **Description**: what you have to say about an Item, in formatted text as long as it needs to be.
- **Next action**: one line saying what happens next on an Item. It is never what the Item is called, and it is not an Item itself.
- **Category**: one word or short phrase an Item is filed under, or none. Panels can show it as a heading; it is not a Panel and not something to sort by.
- **Item colour**: one of eight colours, or none, that an Item carries as a mark of your own. Cockpit gives it no meaning.
- **Priority**: low, normal or high importance, or none.
- **Due date**: the calendar day an Item is due by, or none. It has no time of day.
- **Attachment**: a file added to an Item. A link in its description is not one.
- **Thumbnail**: the one image Attachment an Item has chosen to stand for it.
- **Parent** and **child**: an Item can hold other Items, its children, and an Item can have several parents. A Panel is not an Item, so it is no parent. A parent never finishes by itself, however many of its children are done.
- **Relations**: the part of an Item's form listing its parents and children.
- **Filing**: putting an Item on a Panel. An Item can be filed on several Panels at once and has its own place in the order of each.
- **Possible duplicate**: a note Cockpit judges may say what another already said. Cockpit asks which to keep and dismisses neither by itself.
- **Merge**: adding one Item's words, files and children to another. The Item merged into stays itself, and the other is dismissed. Not putting an Item inside a parent, where both stay.
- **Split**: cutting one Item's note into parts, each a new Item except the first, which stays the original.
- **Repeats**: an Item's own schedule, from daily to yearly.
- **Recurring item**: an Item that repeats. The next one is made when this one is finished or dismissed, never because a day has come.

## Status, stages and endings

- **Status**: which of *To do*, *In progress* or *Done* an Item is. Screens name it by its most specific step: its stage while in progress, its ending once done. Waiting for reply is not a status.
- **Stage**: a named step inside *In progress* (*Applied*, *Interview*, *Offer*). An Item is in at most one.
- **Ending**: a kind of *Done* (*Rejected*, *Withdrew*), saying how an Item closed.
- **Stage list**: the stages and endings a Panel of items uses, in order. It belongs to the Workspace, so several Panels can share one, and a change made from any of them is a change for all.
- **Finished**: an Item that is Done, with an ending or without. It keeps the Panels it was filed on, and All items lists it. An Item that is neither finished nor dismissed is **open**.
- **Dismiss**: putting an Item away without doing it. A dismissed Item is kept, not erased, but no list shows it, All items included. Not Done, which says the work was finished.
- **Waiting for reply**: a flag beside the Status of an open Item whose next move is someone else's. Any open Item can have it.

## How a Panel draws its Items

- **Sort**: the fields a Panel orders its rows by, the next breaking the ties of the one before. **Manual** is having none: the order you drag the rows into.
- **Board**: a Panel of items or a Filter panel drawn as columns instead of a list, either **by step** (a column per status or stage) or **by due date**. A choice of view, not a kind of Panel. Not a whiteboard.
- **Whiteboard**: a kind of Panel where Items are laid out freely, as cards, boxes and lines.
- **Card**: one Item placed on one whiteboard, at most once per whiteboard. A card files its Item as a row on a Panel does, so an Item can live on a whiteboard alone. An Item in a board's column is called a card too; where both could be meant, say whiteboard card or board card.
- **Box**: a named frame on a whiteboard, holding cards and other boxes. Neither a Panel nor an Item.
- **Link**: a line from one Item to another of the same Workspace, with a line kind. It belongs to the two Items, so every whiteboard holding both shows it. Not a web link, nor the link to an Item's source.
- **Line kind**: one of a Workspace's ways of drawing a link: a name, a style, a colour and an arrowhead or none.
- **Free line**: a line drawn on one whiteboard that joins nothing.

## Capturing and triaging

- **Capture**: making an Item by writing, dictating or sharing it, or by a connected app doing so for you, instead of a source bringing it in.
- **Triage**, or processing: dealing with what is in the Inbox: filing an Item, putting it inside another, finishing it or dismissing it.
- **Proposed**: written for you by Cockpit, and replaceable by Cockpit until you edit it. From your first edit it is yours. This holds wherever Cockpit proposes something: it may replace what it proposed and never what you settled.
- **Reading**: one other way a captured note could genuinely be meant, offered beside the one Cockpit proposed, and only where the difference would change what you do about it.
- **Suggested Panel**: the Panel Cockpit proposes filing a waiting note on. A filed Item never has one.
- **Sure**, **Likely** and **Guess**: how sure Claude is of a suggestion for filing a note. It is Claude's own judgement, not a measured accuracy.
- **Never propose**: a setting on a Panel of items that keeps Cockpit from suggesting that Panel and from learning from what is filed there.
- **Suggestions**: the part of an Item's form listing each time Cockpit changed the Item by itself, and what it changed. Despite the name, nothing in it waits to be accepted.
- **Rewrite**: Claude writing an Item's description again from the same facts, when you ask. It never changes the title. Not the first reading of a captured note, which nobody asks for.

## Sources and conversations

- **Source**: where an Item came from: Gmail, Outlook, Microsoft Teams, a connected app, or Cockpit itself.
- **Source account**: your account at a source, such as one Gmail mailbox.
- **Connection**: a source account connected to one Workspace, with its sign-in and what it brings in. The code keeps the two as one record: the same mailbox connected to two Workspaces is two connections. Say connection for what Settings lists and Cockpit checks.
- **Follow**: said of a connection and of an Item. A connection follows a **mark** in the mailbox (a star, flag, label or category) and brings in what carries it. An Item follows a conversation, and keeps up with who wrote last in it.
- **Conversation**: a mail thread an Item follows, or the LinkedIn conversation a LinkedIn notification tells of.
- **Turn**: a message in a followed conversation, yours or theirs. Whose turn came last decides whether the Item is waiting for a reply.
- **Draft**: an email Cockpit made in your own mailbox, from an Item, for you to finish and send there. Cockpit never sends one. A capture not yet sent is not a draft: it is waiting.
- **Cockpit alias**: an address of your own on an Outlook mailbox that you send or copy mail to so that it reaches Cockpit. Mail from it counts as yours.

## Claude and other apps

- **Reading digest**: at most one per Workspace, which picks stories from the places and newsletters you add and files them as Items on a Panel of items you choose ([reading-digest.md](reading-digest.md)). Not the Inbox, and not a Filter panel.
- **Story**: one piece of news in a newsletter's email or a site's post, which a Reading digest picks or passes over. A picked story becomes an Item.
- **Place**: a site you add to a Reading digest by pasting its address, read through its news feed.
- **Newsletter**: a sender whose mail carries an unsubscribe header, told apart by name as well as address. Only the ones you add are read.
- **Assistant**: the chat beside the Dashboard in which Claude answers questions about your Items ([assistant.md](assistant.md)). A **conversation** there is yours with Claude, not one an Item follows.
- **Connected app**: an app somebody signed in with Google has allowed into their Cockpit, as Claude is: either to work in it, or only to read its Panels. The **consent page** says which. It belongs to that person, not to a Workspace.
- **Send to Claude**: handing one Item to Claude, in Cowork or Claude Code, with its prompt shown to you first.
- **Run**: one Item handed to Claude, from the sending until it ends. An Item has at most one open Run. It is Cockpit's record of the work, not the session in Claude, which Cockpit can neither see nor close.
- **Agent**: retired. A name and message that started a Claude Code routine on an Item; Runs it started still name it.
- **Home-screen widget**: one Panel drawn on an Android home screen by the small app *Cockpit widget*, which can only read your Panels.

## On screen

- **Form**: where more than one field is edited at once, opened over what you were doing and at an address of its own.
- **Docked**: an Item's form open beside the Dashboard at a desk, where each field is written as you finish it. **Centered** is the same form over the page, written on Save.
- **Undo**: putting back what the last change took away, offered briefly after it. One step, not a stack: what an accident needs is a way back, offered where you are looking.
- **Undo bar**: the bar that says what just happened and offers Undo. It also says why, when the server refused a change.
- **Offline**: working from the copy on the device when there is no connection. A capture made then is **waiting** until one gets through.
- **Saving sign**: the small cloud in the header, shown while a change made in this tab is taking a while to be saved. Not the sign for offline.
- **Guide**: a one-time hint that shows by itself once, such as the one on a first whiteboard. It is **settled** when it is finished, skipped or seen.
  - A settled guide never shows by itself again, on any device of the Account. If settling it could not be saved, it shows once more.
  - Nothing else starts by itself: a new Account opens with nothing laid over it.
  - An Account in use before guides existed is shown none.
  - A guest's are remembered in the browser and never on the Account, since every guest shares it and one would settle them for all.

## People and access

The rules of all of these are in [accounts.md](accounts.md).

- **User**: a person who uses this Cockpit. Each owns one Account, which is what keeps two people's work separate.
- **Role**: *user* or *admin*. It decides who may manage the Cockpit, not what anybody sees of another's work.
- **Disabled**: a User whose access was taken away and whose work was kept. The reversible half of removing somebody; deleting a User takes the Account too.
- **Sign in**: proving which User you are, with your Google account, on the **logon page**.
- **Sign out**: ending a sign-in deliberately, after which the browser holds nothing of yours.
- **Google account**: the account somebody signs in with. It need not be one they have connected as a source.
- **Guest**: somebody who pressed *Continue as guest* instead of signing in. There is one guest Account and every guest shares it, so guests see each other's work until it is put back to its demonstration each night.
- **Platform settings**: where an admin manages the Cockpit and its Users. **Settings** is where anybody manages their own Account.
- **Usage**: the part of Platform settings showing who signed in and how many guests came. Not AI usage.
- **AI usage**: the record Cockpit keeps of each call it makes to a model, and what it cost. No screen of Cockpit shows it.
- **Backup**: a copy of everything an environment holds, written to local files by an operator. It holds no sign-ins, since putting an old one back would revive a sign-in somebody ended. See "Migrations and rollback" in `docs/deployment.md`.
- **Restore**: putting a Backup back. It replaces an Account and does not merge into it, so one that already holds anything is refused unless replacing it was asked for. See the same section.

## Words without a feature

- **Association**: a link from an Item to a person, project or topic. Stored, but no screen shows or makes one. It is not why an Item is on several Panels; filing is.
- **Focus horizon**: today, this week, this month or this quarter, as a mark on an Item. Not built.
- **Task**: an Item representing something to do. Not a separate kind of object, and not used on screen: write Item.

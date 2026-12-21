# Inbox

## What the Inbox is

**The Inbox is every open Item of the Workspace that is filed on no Panel, has no card on a whiteboard and is inside no open Item.** It is not a Panel with rows of its own but the absence of all three, and the rest follows from that:

- **Filing an Item, or putting it inside another, is what takes it out**, besides finishing or dismissing it.
- **Moving an Item to the Inbox takes it off every Panel and whiteboard, and out of every Item holding it.**
- **An Item comes back** when its last Panel is deleted, or its last parent is finished or dismissed.

Reading mail inside Cockpit is not built, and nothing shows the Associations the schema holds.

## Where it sits

- **At a desk it is a column beside the Dashboards, not one of them**, on every screen inside a Workspace. Everything flows out of it and it is read while working on a Dashboard, so it is not one more view to switch to.
- **The column can be collapsed to a narrow strip.** A row held over the strip opens the Inbox so it can be dropped there; dropping on the strip itself does nothing.
- **On a phone it is a screen of its own.** That address works at every width, so a link made on a phone opens on a desk.

### The ↻: checking mail now

**The ↻ in the heading checks every Gmail and Outlook connection of the Workspace at once**, so mail you just marked need not wait for the next check. It is not drawn where there is none, so the guest never sees it, and it is refused offline. A press survives leaving the screen or collapsing the column, and a connection that failed stays named until you dismiss it.

### When it is empty

- **An empty Inbox says what lands here every time it is empty**, not only for a new account. It offers connecting mail or Teams only while the Workspace has no connection, and never to the guest, who cannot connect one.
- **After a new account's first filing it says *Filed* instead, once**. Capturing two notes and filing one does not show it, since the Inbox is not empty then.

## Capture

**Capture, by its button or `C`, is how a note is made; the Inbox has no note box of its own.** At a desk Capture is a window over the screen you are on, so you are back where you were when it closes. On a phone it is a page, and its Capture button is in the header so the keyboard never covers it.

- **A phone opens on Capture**, because jotting something down is what it is opened for. A desk opens on the first Workspace. A link still goes where it says, an account with no Workspace goes to the screen that makes one, and deleting the Workspace you are on lands on one that is left, never on Capture.
- **Capturing never waits on the connection.** The note is kept on the device and drawn in the Inbox at once ([offline.md](offline.md)).
- **A capture carries the time zone it was made in**, so "tomorrow" means tomorrow on your calendar at that moment, even for a note sent later from elsewhere.
- **`/capture` can name a Workspace and a Panel of items**, and then behaves as that Panel's **+**. Those addresses are kept outside Cockpit, so they must keep working as written. A Panel or Workspace that is gone is left out, and Capture still opens.

### Where the note goes

- **It starts on the Workspace you are in**, and on *Any workspace* only when Capture is opened from outside one. A Workspace you choose holds for the next notes too, until the window closes, so several notes for one customer cost one choice.
- **A note on *Any workspace* waits in every Workspace's Inbox** until somebody says where it belongs.
- ***File on* puts the note on Panels as it is captured and skips the Inbox.** It offers Panels of items and never a Filter panel. Under *Any workspace* the first Panel picked settles the Workspace.
- **It counts as your own filing**: it is in the decision history, and no Panel is suggested for that note afterwards.
- **A capture is never refused because its Panel is gone.** A deleted Panel is skipped, and with none left the note lands in the Inbox. Two Panels with different stage lists are stopped before Capture instead ([dashboards.md](dashboards.md)).
- **A Panel can be made from *File on***. That needs a connection, because the Panel is made when you choose it and not when the note is captured. It stays if the capture is undone.
- **The buttons for your most-used Panels count only what a person filed**, by any route: the last 24 hours first, then the last 7 days. A filing made by a connection or by a repeating Item counts nothing. An Item moved off a Panel, or dismissed, stops counting.

### Priority, due date and formatting

- **Priority and due date can be set with the note.** Left unset, they are read from its words ([items.md](items.md)). Both go back to none after a capture, while the Workspace carries over.
- **The note is plain until you press Aa.** The formatting editor is downloaded only then, so a plain note never pays for it. Switching back and forth changes none of the text you did not edit there, and if the editor cannot load the note stays, plain.

### After a capture

The line by the Capture button names what was just captured and where it went. It lives in the window's memory alone, so it goes when the window closes.

- **The line opens the Item**, in whichever Workspace it went to, without leaving the one on screen.
- **Undo takes the Item back and puts everything in the box again**: the words, priority, due date, files, Panels and followed email. An Item already on the server is dismissed and not erased, and its entry in the decision history stays. The box is filled only once the Item is taken back, so a failed Undo loses nothing.
- ***Add to this* makes the next capture an Addition to that Item**, for that one capture. It never changes the title or description; a priority or due date set with it does change the Item's. What it shows of the Item is the copy the tab already holds, so it works offline.

### Following and writing email

- **An email picked in Capture is a field of the note**, so the note and the email make one Item and not two. With no words, the Item takes the email's subject. An email another Item followed moves to this one, and Undo frees it.
- **The email is sent with the capture or not at all.** A version of Cockpit too old to know the email leaves that capture waiting, since sending it would lose the email.
- **You can also start writing an email from the note.** Picking one and starting one both need a connection and a mailbox in the Workspace.

### Files and sharing

- **A file can be dropped, pasted or chosen, and is sent with the note.** Files with no words are enough: they make one Item, titled by the first file's name.
- **On Android the installed app is in the share sheet**; iOS gives a web app no way to be. What is shared opens in Capture on *Any workspace* for you to add to, and is never captured by itself. Several shares made first land on one note.
- **A share is kept on the device until somebody is signed in**, and signing out empties it. A share that could not be kept is said, not passed over. A kind of file Cockpit refuses when dropped is refused here too.

### Dictation

**Speech is transcribed by Whisper on Cloudflare's Workers AI, through Cockpit's own Worker.** The browser's own speech recognition is used nowhere.

- **The server never stores a recording.** It holds it in memory for the call.
- **Words are never lost.** A recording that could not be transcribed is kept on the device, through a closed page, until its words are in the note. A locked phone ends a recording as a tap would, and keeps what was said. Where the device cannot keep it, the app says so.
- **The words land in the note to be edited**, and nothing is an Item until you press Capture. What you typed meanwhile stays.
- **Whisper hears the language by itself.** The EN/NL choice is for someone who still gets the wrong one, and a recording keeps the language it was made under, however late it is transcribed.
- **An account has a limit per minute, with refused tries counted.** The guest is shared by every visitor, and a loop there would use up the allowance everybody draws on.

### Car view

**The Car view captures by voice without looking**, so it asks nothing and shows nothing to review. One tap starts, the next captures at once, always to *Any workspace* with no priority or due date of your choosing.

- **It captures with no connection too.** The recording waits as a capture does and becomes an Item once it is transcribed. Where no words were heard, nothing is captured.
- **The screen stays on while the view is open**, where the browser can, and the view says when it cannot.
- **Its dark switch is its own**, one choice per device. It is hidden while the whole app is dark, since it would change nothing.

## Triage at a desk

**One key decides about the focused row, and the focus moves to the next one.** The Item form follows the focus, docked beside the list even for an account that opens it centred; that choice itself is not changed.

| Key | What it does |
|---|---|
| J / K, ↓ / ↑ | move the focus; with Shift, extend the selection |
| Enter | file the row the way its chip says, or the whole selection |
| Shift+Enter | file every row of the row's group |
| M | open *File…* |
| D | mark it done |
| X | dismiss it |
| O | open it |
| Z | undo the last of these, and focus that Item |
| Escape, in a field of the docked form | go back to the Item's row, form open and text written; again closes the form |
| Ctrl+Enter, in Capture | capture |

- **They act only while the keyboard is on a row**: not in a field, with a menu or window open, or with another key held. A phone has none of them.
- **With two or more rows picked, only Enter files**, and the keys for one row do nothing ([across-the-app.md](across-the-app.md) has selection).
- **Enter files on an Inbox row and opens on a Panel's row.** With nothing suggested, Enter and Shift+Enter file nothing and say so.
- **An Inbox row has no ✓**, because the Inbox is for deciding where an Item belongs and a ✓ made finishing it the easiest thing to do there. Marking it done is a key and a menu entry.
- **Dismissing keeps the Item**, so it can be brought back. At the source it takes off the mark the connection follows and nothing else ([workspaces.md](workspaces.md)). Whether other sources should archive or delete too is open: "Should marking done here change the source?" under Open decisions in [functional-definition.md](../functional-definition.md).

## Filing from the Inbox

**Claude suggests where an Item belongs; you decide.** A suggestion is one of three ways: on a Panel, as a child of an Item, or merged into an Item. Each is *Sure*, *Likely* or a *Guess*, and the colour says which. Which Panels an Item leaves when it is moved is under Filing in [dashboards.md](dashboards.md).

- ***File…* shows at most three suggestions, then lets you choose for yourself.** A *Guess* is not shown when the first is *Sure*. Enter in an empty search takes the first suggestion and never a row of the list.
- **The chip names the first suggestion that is still possible.** A finished or dismissed Item, a deleted Panel and a Panel set to *Never propose* are passed over. The chip, Enter, *File all* and an Alt double-click all act on that same one.
- **The chip adds the Dashboard's name where two Panels share one.**
- **A reading digest story is left out of every suggestion and duplicate mark until it is moved** ([reading-digest.md](reading-digest.md)).
- **An Item waiting in every Inbox cannot be filed into**, since it belongs to no Workspace to hold anything in.
- **Every filing records which suggestion was taken or overruled**, because the router learns from it ([routing-learning.md](../routing-learning.md)).
- **Merging by the chip, a key or *File all* never has Claude rewrite the description.** Only the *File…* window offers that.

### After filing

- **The undo bar offers to show the Item on its Panel, or to add it to another Panel as well**, while you stay where you are. A filing that went to several places offers Undo alone, which puts all of it back. The bar shortens the Item's title and never the destination.
- **An Item that belonged to no Workspace gets no Undo.** Filing it decided its Workspace, and that cannot be put back.

### Groups

- **Rows whose first suggestion is the same are grouped, wherever two or more share one**, so they can be filed together with one Undo. Panels come first, in the order of the Dashboards and Panels, then Items, then *Other*. A child and a merge into the same Item are two groups.
- **Clicking a group's name selects exactly its rows.** *Other* has no such click and no *File all*.

### Keeping your place

**Suggestions arrive seconds after a capture, so the list rearranges while you read it, and it must not move the row you are on.** The row with the keyboard on it stays where it was on screen. Rows slide to their new place, and a press on a row during the slide does nothing. With reduced motion asked for, rows jump instead of sliding.

## Swipe-right

**Swiping right opens the window the row's menu opens for filing, and swiping left dismisses.** Filing is what an Inbox row needs most, so a phone gets to it in one gesture.

- **One meaning per direction, in every list.** The same swipe cannot mean two things depending on the list, so taking an Item off one Panel stays in the menu.
- **One distance.** No action is told apart by a short or a long swipe: the gesture already competes with scrolling under the same thumb, and a hand cannot be relied on for the difference. Other actions go in the row's menu.
- **A mostly vertical move is the list scrolling** and does nothing to the row.
- **The row says what letting go will do from the first pixel**, in the menu's own words, and cannot name an action the release would not take. By the time a swipe is far enough, the direction is already chosen.
- **A Filter panel's row does nothing on a swipe right**, since it has no move.
- **A swipe can start anywhere on the row** except a control that opens a menu when touched, the ⋮ and the waiting pill. A swipe that starts on the chip or the source link does only the swipe.
- **Swiping is for touch.** A mouse drags the row instead. While any row is picked, rows do not swipe.

## How an Item reaches a box

**"In the Inbox" and "shown in a box" are two independent states, not two ends of one pipeline.** An Item can be in either, both or neither. So whether something passes through the Inbox first is a default per source, not an architecture.

**Settled for mail.** A label or category named like a Panel files the Item there and skips the Inbox, with no mark saying it is unseen, because naming it was deliberate. Mail that names no Panel lands in the Inbox. The rules are in [workspaces.md](workspaces.md).

**Open for every other source.** No routing rules are built. Two models:

| | How it works | For | Against |
|---|---|---|---|
| **Inbox first** | everything lands in the Inbox until you file it | one point of control | obvious Items still need filing by hand |
| **Direct, by rule** | a rule sends some Items straight to a box, such as a Slack channel to that customer's Panel | far less busywork | Items appear without a review, so they need an "unseen" mark, or a choice per rule to show them in the Inbox too |

**Passive or active capture decides how a rule should treat an Item.** Being mentioned is passive: file it and mark it unseen. Saving a message on purpose is active: it should skip the Inbox.

**Recommended, not decided: a hybrid.** The Inbox for anything no rule matches, and rules per source or channel for what is obvious or saved on purpose.

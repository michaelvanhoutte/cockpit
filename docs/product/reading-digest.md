# Reading digest

**A digest, at most one per Workspace, picks stories from the places and newsletters you add and files them as Items on an ordinary Panel of items.** It is set up in *Settings › Reading digest*, the only place it is.

## Where it is offered

- **Everywhere but for the shared guest**, who has no digest.
- **Without a key for Claude, nothing is read.** *Turn on* is off and says why, and no mailbox is looked through.
- **Not on a phone**, like most of Settings ([accounts.md](accounts.md)).
- **It works for one Workspace at a time**, chosen at the top of the page and starting on the open one.
- **Without a mailbox that holds newsletters connected**, *Newsletters* says so and leads to *Connections*, and places can still be added. Which mailboxes can is each connector's own claim; the words on screen use the connector's name.

## Places to watch

**A place is a site, added by pasting its address.** *Add* waits up to 10 seconds, finds the site's news feed and names the place by it, or says why it cannot and keeps what was typed. Hacker News works too.

- **Suggest places** asks Claude for sites that fit what you want to read (not for the guest, 10 presses an hour). Each is read first, and at most 6 are shown that have news in the last 30 days and are not on your list. *Add* moves one to the list. *Close* forgets them.
- **Each row shows the name and *Latest:* its newest post**, or *Nothing new for 30 days*, or *Could not be read this morning. Tried again tomorrow.* *Remove* takes it off at once.
- **At most 30 places a Workspace, and 60 addresses tried an hour.** The same site added twice is one place.
- **Cockpit asks only a public site's own name on the usual port**, without a cookie or a word of yours. A bare IP address, localhost, Cockpit itself, another port, a password in the address, or a redirect to any of them is refused.

## Newsletters

**A newsletter is a sender whose mail carries an unsubscribe header**, found by looking through the last 30 days of mail. Only mail with that header is ever listed. Of other mail, nothing leaves the connector.

- **Opening the page starts a look** through each mailbox not looked through in the last hour. The list fills in as it goes.
- **One newsletter is told apart by its name as well as its address**, because several share one address.
- **Each row shows the name, the subject of its latest email and *Add* or *Added*.** With several mailboxes, each row names its account.
- **A newsletter that appears later is listed but not added.** Nothing of it is read until you add it.
- **A mailbox that cannot be read says why**, beside the list, and the list keeps what was found before.
- **Newsletters of a mailbox that is disconnected are kept but not listed**, and come back if it is connected again.

## Settings

| Setting | Rule |
|---|---|
| What you want to read | In your own words, required, up to 2,000 characters. The stories are picked by it and your thumbs. |
| Stories a day | At most 10 to start, from 1 to 30. Up to 2 of them a little outside what you wrote, from 0 to the first number. Lowering the first below the second lowers both. |
| Put the stories on | A Panel of items that is there, shown with its Dashboard ("Reading › Digest"), or a new Panel named *Digest* on a Dashboard you choose or on a new one named *Reading*. A new Panel groups its Items by the day they came in. |
| Categories | Optional, up to 20. They never change which stories are picked. |

- **Before it is on, *Turn on* sends all of it together and waits until there are words and one newsletter.** The bar at the foot says which is missing.
- **Once it is on, each setting is sent when finished**, on leaving the box, on Enter or on a pick, so another device's change to another setting is not written over.
- **Picking another Panel** sends new stories there and moves none. A new Panel is made by *Make Panel*.
- **If the Panel is deleted, the digest pauses**, says so and asks for another.
- **Turning it off keeps** the words, categories, newsletters and Items.
- **The page's answer is never kept on the device.** It holds names and subjects of mail.
- **The morning runs by the device's time zone**, sent when it differs from the one kept.

## The morning

**Every morning at 05:00 where you are, and once on turning it on, the digest is made without a press.** It looks through each mailbox, splits each new email of an added newsletter into stories, reads each place, and has Claude pick the best within your two numbers, once the emails are split and the places read.

- **Only emails of added newsletters from the last 7 days are split**, at most the newest 100. An email that could not be split is tried again on the next 2 mornings, then left.
- **A place puts forward its 20 newest new posts of the last 7 days**; Hacker News its stories with 60 votes or more, most votes first, at most 60. No email is marked as read for a post. Where more than 400 wait, the sources take turns. A place that cannot be read costs only itself.
- **Each picked story is an Item** on your Panel, from the source *Reading digest*, not in the Inbox. It shows the story's title and summary and links to the article, or to the email where the story has none. The best is on top.
- **A picked story from a place gets Claude’s summary of its article** after its Item is made, unless the address is over 250 characters or a newsletter told the story too. It is not written if you changed, finished or dismissed the Item first, and is not your change.
- **A story is never made an Item twice**, nor one that tells news an earlier story told. Stories not picked stay passed over.
- **A story left where the digest put it is dismissed after 5 days**, counted in days where you are: made on Monday, it goes on Saturday morning. It stays if you changed it (its words, category, a note, a file, a child, a link or a Claude run), moved it or finished it. Taking a thumb off does not keep it.
- **That happens first thing each morning**, also with no mail, never while the digest is off or paused.
- **Settings says what became of the last digest**: being made, made with how many stories from how many places and newsletters, or why it could not be made.
- **A morning that fails costs nothing**: the stories wait for the next digest.
- **The emails a digest went through are marked as read in Gmail**, one at a time, and no other mail. A failed morning marks none. Turning the digest off does not undo it.

## A story, and what a thumb teaches

**A story opens to its article and its newsletters, and a thumb teaches the next digest.**

- **A row on the digest's Panel names its newsletters or sites, then the category where the Panel is grouped by date, or the day it came in where it is not.** It has ✓ and a thumb down, on touch too; no other row has them.
- **The form shows the story on every Panel the Item is on**: a line per newsletter or site, with *Read article* on the first and *Open email*, *Open post* or *Open discussion* (Hacker News, with votes), each address once; and *Read*, *Really like* and *Not for me* under the text. An email opens as a Gmail Item does on a phone.
- **✓, *Read*, marks a story done and teaches nothing**, since reading is not liking. *Really like*, in the form only, marks it done and teaches. *Not for me*, the thumb down, dismisses it and teaches. None asks how it ended.
- **Each offers Undo, which also takes back what it taught.** Pressing a thumb that is on only takes it off. Between devices, the last press holds.
- **Only a thumb teaches**, not filing, *Done*, *Dismiss* or expiry.
- **Until moved, a story takes no part in suggestions or duplicate marks**: it is not suggested as a place or a match, nor shown to Claude beside another note, nor marked a duplicate. Moved to another Panel, a whiteboard or inside an Item, it is read as a new capture is; moved back, it is the digest's again.
- **Each morning's choice is told the titles you liked and disliked**, the newest 60 of each among your newest 500 thumbs.
- **A like never takes a place from another subject**, so it cannot narrow the digest; it only helps pick within a subject, and among stories outside what you wrote.
- **The digest's Panel has *Reading digest* in its header**, which opens Settings on that Workspace. A phone has none.

# Reading digest

**A digest, at most one per Workspace, picks stories from the newsletters in the Workspace's mailbox and files them as Items on an ordinary Panel of items.** It is set up in *Settings › Reading digest*, the only place it is.

This file covers the settings page, the morning run, and what a story shows and a thumb teaches.

## Where it is offered

- **Everywhere but for the shared guest**, who has no digest.
- **Without a key for Claude, nothing is read.** *Turn on* is off and says why, and no mailbox is looked through.
- **Not on a phone**, like most of Settings ([accounts.md](accounts.md)).
- **It works for one Workspace at a time**, chosen at the top of the page and starting on the open one.
- **Without a mailbox that holds newsletters connected**, the page says so and leads to *Connections*. Which mailboxes can is each connector's own claim; the words on screen use the connector's name.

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

**Every morning at 05:00 where you are, and once on turning it on, the digest is made without a press.** It looks through each mailbox, splits each new email of an added newsletter into stories, and has Claude pick the best within your two numbers.

- **Only emails of added newsletters from the last 7 days are split**, at most the newest 100. An email that could not be split is tried again on the next 2 mornings, then left.
- **Each picked story is an Item** on your Panel, from the source *Reading digest*, not in the Inbox. It shows the story's title and summary and links to the article, or to the email where the story has none. The best is on top.
- **A story is never made an Item twice**, nor one that tells news an earlier story told. Stories not picked stay passed over.
- **A story left where the digest put it is dismissed after 5 days**, counted in days where you are: made on Monday, it goes on Saturday morning. It stays if you changed it (its words, category, a note, a file, a child, a link or a Claude run), moved it or finished it. A thumb alone does not keep it.
- **That happens first thing each morning**, before any mail is looked at, also one with no mail, and never while the digest is off or paused. It teaches nothing, and the Item is kept as any dismissed Item is.
- **Settings says what became of the last digest**: being made, made with how many stories, or why it could not be made.
- **A morning that fails costs nothing**: the stories wait, and the next digest chooses among them.
- **The emails a digest went through are marked as read in Gmail**, one at a time, and no other mail. A failed morning marks none. Turning the digest off does not undo it.

## A story, and what a thumb teaches

**A story opens to its article and its newsletters, and a thumb teaches the next digest.**

- **A row on the digest's Panel names its newsletters, then the category where the Panel is grouped by date, or the day it came in where it is not.** It has two thumbs, on a phone too. No other Item has thumbs, and a story has none on a row of another Panel.
- **The form shows the story on every Panel the Item is on.** *Read on* the article's site, named by the link's host without `www.`; *Where it came from*, with each newsletter, its email's subject and time and *Open email*; and both thumbs. A story with no article says "The whole story is in the email. It links to no article." An email opens as a Gmail Item does on a phone.
- **Up leaves the Item where it is. Down dismisses it, with Undo, which also brings back the thumb there was.** Pressing the thumb that is on takes it off. Where two devices disagree, the last press holds.
- **Moving a story counts as interesting**: to another Panel, a whiteboard or inside an Item, finished since or not. Back to the Inbox, *Done*, *Dismiss* and expiry teach nothing, and a thumb wins over a move.
- **Until moved, a story takes no part in suggestions or duplicate marks**: it is not suggested as a place or a match, nor shown to Claude beside another note, nor marked a duplicate. It counts as moved on a Panel other than the digest's, on a whiteboard or inside an Item, and is read for what it means then, as a new capture is. Moved back, it is the digest's again.
- **Each morning's choice is told the titles of your newest 60 thumbs and newest 60 moves**, each as interesting or not.
- **The digest's Panel has *Reading digest* in its header**, which opens Settings on that Workspace. A phone has none.

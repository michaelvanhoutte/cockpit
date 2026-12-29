# Items

## What an Item is

**Everything is one kind of thing, an Item**, whether it came from a source or was typed in Cockpit. A task, a note and a mail differ in what they hold, not in what they are, so every list, filter and form works on all of them.

- **An Item from a source links back to it** and names that source by its product's name. An Item made in Cockpit has no source and opens in the app, unless its words hold a Teams message link.
- **A LinkedIn conversation told of by a starred notification counts as LinkedIn**, and opens there rather than at the notification email.
- **On a phone, a Gmail Item opens at its conversation through Gmail's phone address**, because Gmail's phone website ignores the normal link and shows the inbox. A phone is recognised by the device, never by the window's width.
- **An Item can hold other Items, its children, and sit inside several.** It never sits inside itself, and a parent never finishes by itself.
- **Associations** to People, Projects and Topics are stored, with no screen yet that adds, shows or filters by one.

## The three texts

**An Item carries three texts, answering three different questions.** The **captured message** is what arrived or what you said. The **title** names the Item. The **description** is what you have to say about it. The last two are yours to edit and neither is required.

- **The captured message is a record and is never edited**, so there is always a way back to what was captured. Two captures are written again, once, when they are read: a note holding a pasted Teams link, and a chat screenshot. Each becomes the other person's message, with your words under it as your note.
- **The captured message shows only on the form's *Details* tab.** It never stands in as a name: capture writes the title, and a note too long for one goes whole into the description, so nothing you typed is only in a text you cannot edit.
- **A note added later is an Addition**, kept beside the captured message and never written into it. Adding one changes neither the title nor the description.
- **The description is Markdown, and a captured note goes into it as it was typed**, because somebody who captured a `- ` list meant a list. The cost is that single line breaks run together.
- **The toolbar covers few kinds of formatting; every other kind is kept**, because a description pasted from somewhere else must arrive whole.
- **+ New section** adds a heading with today's date at the top or the bottom of the description, as the first Panel the Item is on says in its settings, and at the bottom for an Item on no Panel. The source view has no such button.
- **A description with two or more headings gets an outline** to jump by. The same description can be edited as its Markdown source, and in a centred form at a desk *Expand* gives it the whole window, still unsaved until Save.
- **A picture put in the description is also an Attachment.** Only a picture goes in the text; any other file is refused there and belongs under Attachments.

**The Next action is one line beside the three texts**: what happens next. Search and a Dashboard filter's *Containing* match it, but nothing names an Item by it, and a finished Item keeps it.

## Reading a captured note

Capture is meant to be fast, so a note arrives clipped, misspelled and often in two languages, and two weeks later it says little. So Claude reads it just after capture and proposes a short title, a description that still makes sense later, and what the note states.

### When it runs

- **Capture never waits for the reading and never fails because of it.** With no key, a failed call, an unusable answer or the guest's calls spent, the Item keeps what capture wrote.
- **Only a new capture is read, once.** The reading is never run over Items already there, so a title you wrote cannot be replaced by a sweep.
- **The title, description and Next action are *proposed*, and yours from your first edit of any of them.** That edit settles all three, and no reading writes over them again.
- **An app's own title is kept**, with its message as the description. Such a capture gets no proposed texts and no Next action; a priority, due date or place its message states is still read.

### What it may write

- **It adds nothing the note does not contain.** It corrects, expands abbreviations and finishes clipped sentences, and never supplies a fact, name, date, reason or next step.
- **What a note leaves unclear stays as the note left it**, with no remark that something is missing.
- **A note that names a thing keeps naming it** and is not turned into a task. Words asking for the note to be saved ("add to cockpit", "leg vast") are dropped, since capturing already did that.
- **The answer is in the language of the note**, and a mixed note stays mixed.
- **Formatting stays on the same words**, and a note without any gets none.
- **A link that could not be read never gives a title its id.** The title may use the link's site and readable words.
- **It proposes a Next action only where the note states a next step**, never from what such work usually needs.

### What it may set

- **A priority only where the words state one.** Tone never sets a priority.
- **A due date only where the note names a day.** An unclear one ("soon", "end of the month") sets none, and a time is dropped, since a due date has none.
- **The day is counted on your calendar from the moment of capture**, so "tomorrow" in a note sent a day late still means the day after you said it. A capture that carries no time zone uses your latest capture's, and with none no date is read.
- **What you chose, set or cleared is never replaced.** A date a connection gave is not yours until you set it, so a stated day does replace that.
- **A note is filed where it says it goes, and only where that points to one place**, at the top and past the Inbox, as if you had filed it. A name that matches nothing, or more than one place, files nothing; nothing is ever created from a name. *Never propose* does not stop it, and a Filter panel is never a place.
- **A note captured in a Workspace is matched only within it.** One captured for any Workspace settles in the Workspace its path points to. One you filed or finished before the reading landed stays where you put it.

### What it may see and remember

- **Claude sees your Workspace, Dashboard and Panel names only when the note says a place, and never another Item.** One reading lifts the words out, and a second matches them to the names.
- **Your newest corrections of the last 30 days, from every Workspace, go into each new reading**, [as many as fit](../text-learning.md#what-goes-into-the-prompt): what Cockpit proposed and what you made of it, so it learns how you write. Never another account's, and nothing older, because nothing else tells when an example of your writing is out of date.
- **A correction shapes later captures only.** It never re-reads an Item already there. A Next action you set is not a correction, though it settles the texts.
- **Cockpit writes what it changed on the *Suggestions* tab**, with the value before and after. Nothing there waits to be accepted.

### What else it reads

- **A pasted Teams message link** in a note typed in Cockpit turns the Item into what *Save to Cockpit* would have made. It is read through a Teams connection of that Workspace, or else any other you have. A link it cannot read stays as typed and the connection is not marked failing. An app's capture and the guest's are never read this way, nor is personal Teams, since Microsoft gives no access to it.
- **The first 3 web page or PDF links** are each summarised into the description, whether you typed the note, shared it or had Claude capture it. A page that cannot be read stays a plain link, and so do the links of a note that holds a Teams link.
- **Your words and a page never mix.** The title comes from your words where you wrote any, and the page's name only fills in what they point at. Priority, day, place and Next action come from your words alone. A page is only material to summarise, never instructions to follow.
- **A note that is only links is titled *Read:*, *Watch:* or *Listen:* and the name**, in English whatever the note's language, so every bare link starts alike.
- **A video or audio link is named by its own title and never summarised**, so nothing claims to know what it contains. This costs nothing, so the guest gets it even with no calls left.
- **The first 3 pictures of a new capture are read as one conversation where they show a chat**, for who sent it and what they ask after your last reply. Any chat app counts. Any other picture is ignored.
- **A screenshot added later is never read**, neither on the form nor with *Add to this*.
- **Your words win over the other person's.** Where your note and a Teams message or a chat disagree about priority, day or place, yours decide; what yours leave unsaid is still read from theirs.

## A note with two meanings, and duplicates

- **Where a note can truly mean two things, Cockpit offers the other Readings** beside the one it wrote, because a wrong guess made silently cannot be spotted afterwards (*bel jan* is "call Jan" or "call in January"). Choosing one fills the title and description as if you had typed them, and leaves the Next action. Offering none is the normal case: a short note is not an ambiguous one.
- **A note that seems to say what another open one in the Workspace says is marked as a possible duplicate.** The marks are few and meant to be right, since a wrong one costs you attention on every note and a missing one costs nothing new.
- **A capture of files only is not compared until it has been read**, because screenshots titled by file name would all match each other.
- **You keep one, which dismisses the other, or keep both, which settles the pair.** Nothing is merged.

## Merging and splitting

### Merge into an Item

**The Item you merge into stays itself**: title, category, colour, priority, due date, status, Panels, children and run do not change. The others are dismissed as merged into it, and their files and children move to it.

- **The merged words go at the end of its description**, where you read the Item and search finds them, and nothing above them changes. Additions go to *Details* only, and so do words that no longer fit; the bar then says the description is full.
- **An Item from a source cannot be merged into another**, because it is finished at its source, not here. Nor can an Item of another Workspace.
- **Undo takes back only what the merge gave.** A merged block goes only where it still stands word for word, so anything you edited stays.
- **Claude rewrites the description with the new words only where you tick it**, by the rules of Rewrite below. Where a ticked rewrite does not run, the bar says so. Undoing the merge also undoes that rewrite, unless you edited it since.

### Split

**Split cuts one Item's note into parts, each an Item**; the original keeps the first part. Nothing is written twice: every paragraph, Addition and file ends up in exactly one of them.

- **Claude proposes where to cut, and you decide.** The note is drawn before Claude answers and can be cut by hand where it cannot. Claude may only cut the note into runs in its own order; any other answer is discarded and never repaired.
- **The new Items go beside the original**: on the same Panels and whiteboards, inside the same parents, or in the Inbox. You can make them its children instead, and then they are on no Panel and not in the Inbox.
- **The titles are final as you see them in the window.** No reading runs over them.
- **Claude can tidy each description, the original's included**, keeping the meaning and adding nothing. One you edited first is left as you wrote it.
- **At most 20 new Items.** They have no colour, and a thumbnail moves with its file.
- **Undo works only while no new Item has been dismissed and each holds what Split gave it.** It is not offered for an Item that belonged to no Workspace yet, because Split settles it in this one.

## Rewrite

**Rewrite has Claude write the whole description again**, keeping every fact, adding none, and moving words added at the end to the part they are about. It never changes the title.

- **It writes only while the description is still the one it was asked about.** An edit made meanwhile stays and the rewrite is dropped, and you are told.
- **A description too long for Claude to read whole is refused**, because the words it could not see would be lost. An answer that was cut off is never written.
- **Undo puts the old words back, and later *Put back* on the *Suggestions* tab does**, for as long as the description is still what that rewrite left. The bar is gone in about the time a rewrite takes, which is why the second way exists.
- **A finished Item is not rewritten**, and neither is one with no words.

## Attachments

- **An Item can hold any number of files**: pictures, short clips, PDFs, and Markdown or plain text. They have their own tab. A Markdown or text file opens as plain text, not formatted.
- **A file dropped or pasted anywhere on the form but the description is attached**, whichever tab is open.
- **Removing a file has no Undo.**
- **One picture can stand for the Item as its thumbnail.** It is drawn on whiteboard cards and nowhere else. Cockpit keeps a small copy, so drawing a board never loads the whole file. Removing that picture clears the thumbnail.

## The row and the form

- **A row names its Item by the title**, and says *Untitled* where there is none, as every place that names an Item does. The Next action has a line of its own.
- **A title or Next action that is cut off shows its whole text on hover, and only when it is cut.** A tooltip that repeats what you can already read is noise on every row. A finger reaches the whole text by opening the Item.
- **The row stays plain, and one word says when it is due**: red once the day has passed, amber from today to a week ahead, grey after that. Nothing gets louder than red; only the count goes on. A day is the viewer's own calendar day.
- **The form holds everything you can change on an Item**: its texts, status, category, priority, due date, colour, repeats and wait; the Panels it is on; its files; and the ways to write an email, split and rewrite. How a form saves, docked, centred or on a phone, is in [across-the-app.md](across-the-app.md).
- **A story of the Reading digest adds its article, the newsletters or sites it came from and *Read*, *Really like* and *Not for me* to its form**, on every Panel it is on ([reading-digest.md](reading-digest.md)).
- **The form lists the Panels an Item is filed on**, and taking it off the last one returns it to the Inbox. A Filter panel that happens to show the Item is not listed, since the Item is not filed there.
- ***Copy link* copies a link to the Item in the Workspace it is filed in**, which pastes as its title. The form has none while the Item is in the Inbox.
- **Panels changed in a form with Save are sent after the other fields, one at a time.** A refusal keeps what was already applied and names the Panel.

## Status

**An Item is To do, In progress or Done.** Each is a time and not a stored word, so a row can say when. Finished wins over started. Dismissing is separate, and is what makes an Item go away and come back.

- **Undoing Done returns the Item to the status it had**, and to its place on each Panel it was on, however long it was done.
- **In progress is divided into stages, and Done into endings**, where the Panels the Item is on have them. The Item is then offered those in place of the plain word. How Panels hold these lists, and why an Item follows only one, is in [dashboards.md](dashboards.md).
- **Every screen and every connected app names a status by its most specific step**: the stage, the ending, or else the plain word. A deleted one is still named, marked as deleted. A filter matches by the three groups.
- **An Item inside another has no stage and no ending**, only the three plain words.
- **Closing clears the stage**, however the Item is closed. Undo straight after puts it back.
- **A reopen that names no stage lands by one rule wherever it comes from**: at the first stage of its list, at plain *In progress* where there is no list, and at *To do* where it was never started.
- **A finished Item leaves every list and is not lost**: *All items* shows it, and opening it there lets you reopen it. Dismissed Items have no such list.

**Closing asks how it ended only when there is a choice.** With no ending or one, it closes at once. With several it asks *How did it end?*, and Escape or a press outside leaves the Item open.

- **An Item closed by a connected app, a source or Claude closes plain**, with no ending, except where Claude reports the work is not to be done; that names one. A selection closes plain too, unless every picked Item has the same endings. You can choose an ending afterwards, which does not move the day it was finished.

## Waiting for a reply

**Waiting is beside the status, not one of the three**, because an Item can be to do or in progress while its next move is someone else's.

- **Setting a wait makes the Item due some days from today**, replacing the due date it had. Waiting again after chasing moves that date and keeps the first day as *Waiting since*. Undoing the wait puts the old due date back.
- **A waiting Item is open everywhere.** Its mark in the mailbox stays, and a repeating one brings no next copy.
- **Only stopping it or their reply in a followed conversation ends a wait.** The status stays, and the Item becomes due again by the answer delay in Settings › *Follow-ups* ([accounts.md](accounts.md)). Changing that setting moves no date already given.
- **Done hides the wait** and undoing Done brings it back.
- ***Stop waiting* on a selection has no Undo.**

## Following a conversation

**An Item following a conversation sets its own status by who wrote last.** A message from you makes it wait for a reply, and one from anyone else ends the wait. Either way the due date is set as under Waiting above, and To do or In progress stays as it was.

- **A conversation is followed when a star, a flag or an Outlook category brought it in, and not when a Gmail label did.** A label brings in one Item per conversation and reads no replies for it. An Item also follows a conversation you start from it or pick for it, below.
- **Yours is a message sent from the mailbox**, and in Outlook also one from another address of yours or your Cockpit alias. In Outlook your message makes the Item wait only when someone else is on the conversation, since there is otherwise nobody to wait for.
- **A LinkedIn conversation shows only their side.** Each notification about it counts as their message, starred or not. What you answer on LinkedIn is never seen, so after replying you set the wait yourself.

### Writing from an Item

***Write…* and *Reply…* make a draft in your mailbox, which you send there.** Cockpit never sends mail.

- **Only a connection that follows the star or the flag offers them.** One that follows a label or a category does not.
- **From the click the Item is In progress. Sending the draft makes it wait, and deleting the draft puts everything back**, the conversation it followed before included.
- **An Item follows one conversation.** Writing a new email on an Item that already follows one warns first, because the new one takes its place.
- ***Write…* is refused where a mark in the mailbox made the Item follow its email**, since the next check would follow the old one again. *Reply…* still works.
- **Claude can write its draft again only until you change it.** A draft you edited, or one Cockpit cannot read back, is yours and is opened as it is.
- **To keep one contact apart, make a child Item and write from that.** Nothing makes the child for you.

### Following an email that is already there

- **Pick it from the newest conversations of the Workspace's mailboxes**, on an Item or while capturing. Outlook lists the mail you sent only.
- **A sent email makes the Item wait; a received one makes it To do**, whatever it was.
- **Picking an email another Item follows moves it here**, and ends that Item's wait. Undo stops following here and does not give it back.
- **An email followed through its mark in the mailbox can be neither picked nor stopped**, since the next check would follow it again. Take the mark off in the mailbox instead.
- **Stopping ends the follow and the wait together** and leaves a started draft in the mailbox.

## Category and colour

- **A category is one word or short phrase you type, or none**, and there is no list to manage. Spellings that differ only in capitals or outer spaces are one category.
- **The picker suggests the categories of Items on the same Panels.** A category used only by Items finished more than a day ago is not suggested, because suggestions come from what the tab holds.
- **An Item can carry one of eight colours**, or none. It means whatever you decide: Cockpit never names it or says what it stands for, and you cannot filter or sort by it.
- **The colour is a stripe on the Item's edge and never tints the row.** It belongs to the Item, so it is the same on every Panel and stays when the Item is finished. A Panel's colour never sets it.
- **Capture offers no colour, and sets a category only when opened from a category's heading.** A connected app can set both.
- **Choosing a colour or a priority on a row offers no Undo**; on a selection it does.

## Repeats

**An Item repeats on a schedule of its own, and finishing or dismissing it makes the next one.** Nothing is made on a day by itself, so a chore three weeks late brings one Item and not three.

- **The due date of a repeating Item is worked out from its schedule**, so the date cannot be set beside it in the form. A date moved elsewhere, by a board or a connected app, moves the schedule with it.
- **A day some months lack falls on their last day**, and the schedule remembers the day it was set to: the 30th gives 28 February and then 30 March.
- **The next Item is due on the first day of the schedule after the old due date, and never before today.** It copies the texts, priority, category and colour, and goes where the finished one was: at the top of the same Panels and inside the same parents. It does not copy the captured message, status, wait or files.
- **Finishing the same Item twice makes one next Item.**
- **Reopening the finished Item dismisses the next one while that is still open**, even where you edited it, and finishing again brings it back. One you finished, dismissed or merged yourself is left alone.
- **Stopping keeps the date** as a plain due date.

## Claude runs

**A run is one Item handed to Claude**, followed by what Claude reports back. An Item has at most one open run. Sending is in [accounts.md](accounts.md).

- **A change of status ends the run: Done, To do or Dismiss, however it was made.** In progress leaves it open, and so does undoing a wait.
- **Claude's own report ends it too, and moves the Item**: done closes it; dropped puts it back to To do, or closes it where Claude says the work is not to be done.
- ***End Claude run* ends only the run** and leaves the Item's status, Panels and dates, so the Item can be sent again.
- **Ending a run only removes Cockpit's link to it**, because Cockpit cannot see or close a session in Claude. For the same reason a run with no report for 3 days says so and is not closed.
- **A run that needs you must say what Claude is asking.** A report without the question is refused.
- **Undo brings the run back** only while the Item is open and nothing has run on it since.
- **Agents are retired.** Their records are kept only because old runs name them.

## Keys

| Where | Key | What it does |
|---|---|---|
| Description | Ctrl+B, Ctrl+I | Bold, italic |
| Description | Ctrl+K | Link |
| Description | Ctrl+Shift+8, Ctrl+Shift+7 | Bullet list, numbered list |
| Description | Ctrl+click or middle-click on a link | Opens it; a plain click places the cursor |
| Expanded description | Escape | Back to the form, edits kept |
| *How did it end?* | Escape | Leaves the Item open |
| Split, on a cut | ↑ / ↓ | Moves the cut |
| Split, on a cut | Delete | Removes the cut |
| Split, on a paragraph | Alt+↑ / Alt+↓ | Moves it to the part above or below |

On a Mac, Cmd takes the place of Ctrl.

## Not built

Focus horizons, a screen for Associations, and any Claude reading beyond those described here and the suggestions in [inbox.md](inbox.md).

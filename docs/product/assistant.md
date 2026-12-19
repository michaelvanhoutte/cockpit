# Assistant

**A chat beside the Dashboard that answers questions about your Items, shows them, takes you to them, and adds, changes and deletes them.** It knows where you are, so you can say "this" and "here".

## Opening it

- **✦ in the header or `A` opens and closes it.** At a desk it is a column at the right; on a phone it fills the screen.
- **It stays open over a reload**, on this device, until you close it or sign out.
- **A guest has no ✦**, and the server refuses one too: every guest shares one Account, so they would read each other's questions and spend Cockpit's money.

## What it knows

- **With each message goes where you are**: the names of the Workspace and Dashboard, the ids of the open Item and the picked rows, and the day.
- **The rest it looks up itself**, in your own Account only. The chat shows each time it does. It can read a Dashboard, search all your Items, and read an Item whole.
- **It remembers the recent part of a long conversation**, about 30,000 tokens. A line marks where its memory starts; you can still read what is above it.

## What it shows and where it takes you

- **Items it names come as cards**, drawn from the Item as it is now: a rename or a tick-off made after the answer shows on the card. A card says where the Item is, opens it on a click, and ticks it off as its row does. A dismissed Item says so and opens nothing.
- **Counts come as a bar chart**, one bar for each name. A zero has no bar but still a number.
- **It takes you only to what exists**: a Dashboard, the Inbox, All items, an Item, an Item's Panel, a filter set on a Dashboard, or rows picked on it. It does so when you ask to go there, not when you only ask about it.
- **Only the tab you asked in moves**, once. A second tab, a tab that rejoins and a reload stay where they are.
- **An Item opens as the account chose, chat open or not.** Docked, it sits beside the chat; the Inbox and Dashboard stay from 1600 pixels, else give way; Go to Panel folds. The assistant never closes or replaces a centered form with unsaved changes: the answer says *Not opened: you have unsaved changes*.
- **On a phone the chat closes when it takes you somewhere**, and when you tap a card.

## What it changes

- **It adds, changes, deletes and puts back Items** with the same changes a connected app makes, so a finished Gmail Item loses its label as from its row.
- **The chat lists each change with its old and new value**: title, due date, status, priority, Panel, next action, description (shortened), category, colour, waiting for a reply and files. A refused change says why, listing only what it changed before the refusal. One cut off by a deploy says it may have been made.
- **It asks first, on a card**, before deleting an Item, removing a file, and from the sixth Item it adds, changes or puts back in one answer. Asked for together, they wait together; asked one at a time, the first five are made.
- **The card's words are Cockpit's**, naming each Item from its own data. *Yes* makes exactly the changes on it, once, however late or in however many tabs it is pressed; one on an Item deleted since is skipped and named. *Cancel*, or a new message, makes none.
- **There is no Undo button.** Ask it to put something back. A removed file cannot be, nor more than the first 3,000 characters of a description.
- **An open Item follows its changes** in every box you have not typed in. What you typed stays.

## Setting up your layout

- **It makes and changes Workspaces, Dashboards, Panels and whiteboards**: names, colours, order, places and settings, with the same changes a connected app makes. Asked to set up a new Workspace with two Dashboards and a few Panels, it asks for all of it at once.
- **Every such change waits for *Yes* on a card**, which says in plain words what Yes makes: for a new Workspace, the Dashboards and Panels it ends up with. A long list scrolls inside the card, with the question and the buttons in view. Nothing is made before *Yes*.
- **It never deletes a Workspace, Dashboard, Section, Panel or whiteboard box.** A list that holds one is refused whole, and the reply says where to delete it: in its own menu. A connected app still can.
- **A card may stop between two lists.** It then shows which were made, and a second *Yes* makes nothing twice. Something changed since the card was shown (a Dashboard deleted, a name taken) is said on the card, and the lists after it are left.

## Turning text into Items

- **Pasted notes, a mail, or an open Item to break into steps, come back as a list to edit**, titled *New Items to add*. Nothing is added until you press *Add*. *Turn text into Items* and, with an Item open, *Break it into steps* start one.
- **Each row can be unticked and its title, due date, priority and Panel changed.** The Panels offered are those that take Items. A date, priority or Panel is filled only where the text gave it. *Add* says how many, and is off while a kept row has no title.
- **Cockpit adds what you kept, as you left it**, then Claude says so once. A title you typed stays as typed. The five-Item limit does not apply to a list.
- **Each row says what became of it.** *Add* pressed twice, in two tabs, or after a Stop adds only what is not yet added. A row whose Panel was deleted meanwhile goes to the Inbox and says so. *Cancel*, a new message, or *Continue* on a reply a deploy cut off adds none of the rest.

## Pictures and PDFs

- **Paste, drop or pick pictures and PDFs into the box**, up to 10 MB together in one message. Each waits as a chip that can be taken off before sending. A photo or PDF of notes becomes a list to edit, as pasted text does.
- **A picture Claude cannot take is refused before it is sent**: over 3.75 MB or 8,000 pixels a side. Another kind of file, or one named as a picture that is not one, is refused naming it, and the message stays in the box.
- **A sent picture shows as a thumbnail, a PDF by its name**, both loaded from Cockpit behind the sign-in. Claude reads a file while its message is in the part it remembers. *New conversation* deletes the files with it.

## The conversation

- **There is one, and it is kept until *New conversation* deletes it**, at once and without asking. Scrolling up loads earlier messages.
- **An answer is written on the server**, so closing the chat or reloading loses nothing. Any tab that opens it meanwhile gets the words so far and then the rest.
- **One answer at a time.** A message sent during one is not taken, and its text stays in the box.
- **Stop ends an answer at once and keeps its words.** While one is being written the send button is Stop. The reply says *Stopped*, and a new message can follow.
- **A tab you come back to catches up.** It shows an answer another tab asked for, follows one still being written, and empties if another tab deleted the conversation.
- **A link in an answer shows its address and opens only when clicked. A picture is never loaded**, only its address shown. An Item can hold words somebody else wrote, and loading an address could carry what Claude read to them.

## When it cannot answer

| What happened | What it says |
|---|---|
| Claude does not answer, or there is no key | Claude can't be reached, with *Try again*; under an answer that went on from an interrupted one, it goes on from the same saved words |
| A deploy cut the answer off | Interrupted, with *Continue* under the last answer only, which goes on in a new answer from the words already saved; two tabs pressing it get one answer, and with the day's money spent it says so and stays |
| You have used about $1 that day, counted in UTC, or what it would read next costs more than is left | it is done for today, and from when it answers again |
| What it would read next costs more than a whole day, a PDF of over about 100 pages say | the file is too long to read in a day |
| There is no connection | it needs one; nothing is sent, and your text stays in the box |
| The message never reached Cockpit | it was not sent, with *Try again*, which is answered once |

Only the assistant stops when the day's money is spent. Captured notes are still read.

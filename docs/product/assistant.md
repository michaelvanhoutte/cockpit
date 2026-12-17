# Assistant

**A chat beside the Dashboard that answers questions about your Items.** It knows where you are, so you can say "this" and "here". It changes nothing yet, and says so when you ask it to.

## Opening it

- **✦ in the header or `A` opens and closes it.** At a desk it is a column at the right; on a phone it fills the screen.
- **It stays open over a reload**, on this device, until you close it or sign out.
- **A guest has no ✦**, and the server refuses one too: every guest shares one Account, so they would read each other's questions and spend Cockpit's money.

## What it knows

- **With each message goes where you are**: the names of the Workspace and Dashboard, the ids of the open Item and the picked rows, and the day.
- **The rest it looks up itself**, in your own Account only. The chat shows each time it does. It can read a Dashboard, search all your Items, and read an Item whole.
- **It remembers the recent part of a long conversation**, about 30,000 tokens. A line marks where its memory starts; you can still read what is above it.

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
| You have used about $1 that day, counted in UTC | it is done for today, and from when it answers again |
| There is no connection | it needs one; nothing is sent, and your text stays in the box |
| The message never reached Cockpit | it was not sent, with *Try again*, which is answered once |

Only the assistant stops when the day's money is spent. Captured notes are still read.

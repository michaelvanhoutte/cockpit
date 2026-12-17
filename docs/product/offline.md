# Offline / local-first behavior

## Opening

**Opening draws from the server, never from the copy this device saved**, because an old saved shape once reached the screen. Only when no answer comes within a few seconds does Cockpit count as offline and draw what was saved. A later answer replaces it.

Capture and the Car view are the exception: they open at once, and send when the server answers.

## What works without a connection

- **Reading what was saved:** the Workspaces you have opened, with their Dashboards and Items, where this version can still read them.
- **Attached files are never saved for reading.** Only the files of a capture still waiting to be sent are on the device.
- **All items, and an Item finished more than a day ago, need a connection.** The Workspace saved here holds open Items and those finished in the last day, which is long enough for Undo. Offline, Cockpit says so.
- **Capturing, and adding a note to an Item (an Addition).** These wait on the device.
- **Every other change is refused, with the reason.** Triaging offline is rare, and a queue of changes would have to be reconciled with the sources and with your other devices. Why in full: `docs/architecture.md`, "The local-first decision, recorded".
- **Offline can also start in the middle of a visit.** Changes still queued behind one that got no answer are then sent back with the same reason.

**Work offline**, in the profile menu, does the same by choice. It is remembered on this device, for every tab, until *Go online*; being offline because the server did not answer is not.

## A change on its way

**A change not yet answered is kept only in its tab**, and is lost if the tab closes. So a saving sign shows once one has waited a moment, and leaving the tab asks first.

## A capture that waits

**Capturing never waits on the connection.** The note, its files and the time are kept on this device, the box empties at once, and Cockpit sends it in the background when a connection gets through.

- **The Item says when it was captured, not when it arrived.**
- **Waiting captures go oldest first.** An Addition is sent after the capture it adds to.
- **Only the server refusing it makes a capture *Not sent*,** for example because its Workspace was deleted meanwhile. No connection, a server error or an expired sign-in keeps it waiting.
- **A refused one gives its reason and can be put back in the box.** *Undo* on one still waiting deletes it, so nothing is sent.
- **A waiting capture belongs to whoever captured it.** It is shown and sent only while they are signed in. Only signing out deletes it, and that asks first. The same holds for a recording that could not be transcribed.
- **Where the browser cannot keep it**, such as in a private window, capture sends at once. With no connection it says so and leaves the note in the box.
- **A copy of Cockpit in the background never holds up the one in front.** A hidden tab lets go of what it has open on the device, because a frozen one could otherwise block another tab's captures.

## Not built

Queuing any change other than a capture or an Addition.

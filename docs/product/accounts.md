# Accounts

## Signing in

**You sign in with a Google account, and any Google account gets in.** One the register has never seen becomes an ordinary User with an Account of their own.

- **An Account is the outermost boundary.** Everything belongs to exactly one, and nothing is shared between two. The **register** lists which Accounts and Users exist.
- **The address recognises somebody the first time, and their Google account every time after.** So a changed address does not lock them out, and whoever is given the old address next does not get in as them: an address the register holds for a different Google account is refused, and the page says so.
- **A sign-in lasts a set time, renews while you use it, and expires on its own.** Cockpit then says so and waits for you, rather than failing or moving you to the logon page.
- **Signing out leaves nothing of what you were looking at in the browser.** That includes a capture still waiting to be sent, so it asks first when there is one ([offline.md](offline.md)).

## Settings

**Managing the Account is a window over the Workspace you are in, never a screen instead of it**, because a screen of its own would lose the colour and the open tab that tell you where you are. Capture is the one screen deliberately in no Workspace. A Workspace or a Dashboard is changed on its own tab, not here.

- **A phone's Settings hold Appearance, Connections and, on Android, the widget ([home-screen-widget.md](home-screen-widget.md)).** A phone can be someone's first and only device, so mail is connected there too. *MCP connections*, *Follow-ups*, *Reading digest* and *Platform settings* are for a desk, by decision.
- **Connections belong to one Workspace at a time**, starting on the open one. How connecting works is in [workspaces.md](workspaces.md).

### Follow-ups

Two numbers of days, kept on the Account so every device agrees:

- **How long *Wait for reply…* waits** before the Item is due (3 to start).
- **How soon to answer once they reply**, or once you stop waiting (1 to start; 0 is today).

**Changing either moves no due date already given.** What sets the dates is in [items.md](items.md).

### Reading digest

**One digest per Workspace, set up here and nowhere else**, where the server offers it and never to the guest. What it holds is in [reading-digest.md](reading-digest.md).

## Managing who uses Cockpit

**Platform settings is for an admin**, and holds *Users* and *Usage*. It is the one part of the app that crosses Accounts, since who exists is a question about the whole Cockpit. The server refuses everyone else; not offering the menu entry is only a courtesy.

- **A Role is *user* or *admin*, read afresh on every request**, so one taken away applies to the next thing that person does, without ending their sign-in.
- **Adding somebody takes a name and their Google address.** They start as an ordinary user, in an Account made with them.
- **The address cannot be changed**, because it is what somebody signs in by. Names may repeat; addresses may not. Renaming somebody renames their Account.
- **Nobody can make ordinary, disable or delete the last admin, or themselves.** Either could leave Platform settings with nobody able to open it.
- **Disabling is the reversible way to remove somebody.** Their sign-ins end and everything they own stays. Trying to sign in tells them their access was removed, so a colleague does not go looking for a fault in their Google account. Enabling them does not revive old sign-ins.
- **Deleting somebody destroys the Account they own.** It asks first, naming how many Workspaces go, and only a backup brings any of it back. Whoever is next given that name starts empty. It is refused where another User shares the Account, since it would take their work too.

### Usage

**Usage shows when each person signed in, and how many guest sessions there were**, by day, country and referrer, with what guests captured and opened. Days are counted on the viewer's own calendar. Guests are never listed as people. Page traffic is Cloudflare's, linked and not copied.

### AI usage

**Every call Cockpit makes to a model leaves a record**, failed and retried ones included: what was asked, for whom, on which model, how it ended and what it cost.

- **It never holds the note, the answer, or more of the key than its last 4 characters.**
- **A record is kept for 12 months, also when its User is deleted.**
- **The app has no screen for it.** The Harness Monitor shows the calls paid by Cockpit's Anthropic key. That page is public, so nothing that names a person, an Item or a key is sent to it.

## Guest

**Everybody who presses *Continue as guest* shares one account**, so two guests see each other's work. It is offered only on the deployment meant for strangers.

- **It opens on a demonstration, not on an empty Account**, so a stranger sees Cockpit working. Its due dates count from the day it was last put back, so something is always due.
- **It goes back to that demonstration every night**, and whenever an operator asks. No change a guest makes is kept.
- **A guest can connect no mailbox and no app**, because every other guest would see what came in. The connections a guest sees are part of the demonstration.
- **Guests share a daily number of model calls.** Once those are spent, a capture keeps its raw words and nothing says why. Dictation has its own limit, and *Draft with Claude* is off for guests.

In every other way a guest is an ordinary User, under the same rules.

## Connected apps

**An app such as Claude acts in Cockpit as the person who allowed it**, after a consent page that says what it may do. It belongs to that person and not to a Workspace, so it reaches all of theirs.

- **There are two kinds, and permission for one never works for the other:** an app that works with your Items, Panels, Dashboards, Workspaces and whiteboards, or one that only reads your Panels, as the Android widget does.
- **It can never delete a Workspace**, whose connections would go with it.
- **It works only while that person has access.** Disabling or deleting them cuts it off at once, and enabling them again does not bring it back.
- **Disconnecting ends its access at once.** The Items it captured stay, and each still names the app.
- **You see only the apps you allowed**, even where somebody else uses the same Account.
- **Each app has a limit per minute**, so one stuck in a loop is stopped. Finding Items also has a limit per day, because each search reads so many rows that a loop could use up the hosting allowance for everybody.

What each tool accepts and refuses is in the tool descriptions in `apps/api/src/mcp`.

## Send to Claude

**An Item goes to Claude with *Send to Claude…* on its row's menu**, which needs only Claude connected. Agents are retired and nothing stands in their place. What a send becomes, a **Run**, is in [items.md](items.md).

- **The prompt holds only what the Item says**, restated more clearly in its own language: no added steps, checks or limits. Where Claude cannot be asked, the Item's own words are used.
- **It always ends by telling Claude to stop and ask before it sends, posts, buys or confirms anything.**
- **Nothing is learned from an edit to the prompt.**
- **A start is a first line you saved for one kind of send** (*Scope*: "run scoping on:"). Cockpit offers to save one after two sends on different Items that asked the same thing, and never saves one without a Yes.
- **For an Item never sent, Cockpit may pick a start by the sort of Item, never by its topic**, or pick none. After that the Item opens on what it was last sent with, none included.
- **Rewording a start's line asks whether to change the start** or use the new line just this once.
- **There is no folder to type.** The repository is picked in Claude, as for any new prompt. A start learns its repository from the first report of the last session sent with it, and later sends with that start open there. A Claude Code worktree counts as its repository.

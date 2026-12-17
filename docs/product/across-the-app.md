# Across the app

What holds on every screen. A feature's own file says only where it differs.

## Habits people bring with them

- **Cockpit behaves as the applications people already use do**, since they bring those habits with them and should not have to learn ours. A departure needs a reason, stated in the rule that makes it.
- **So a click selects.** Anything that can be selected (a row, a whiteboard card, box or line) is selected alone by a single click; Ctrl or Cmd adds or removes it. A double-click opens what can be opened, and a right-click or the menu key opens its menu.
- **A word is explained when somebody asks for it, and never before.** The question that makes a Workspace, a Dashboard or a Panel says when to make one and offers *Show me*. A rename explains nothing, being about something already in front of you.
- **Show me is a still drawing of made-up content**, the same whatever the account holds. It keeps what was typed and returns to it.

## One menu, however it opens

- **A thing has one list of entries**, the same from its button, a right-click and the keyboard's menu key.
- **An entry that cannot be chosen right now stays visible and says why**, rather than disappearing. One that never applies there is left out.
- **Three dots mean a menu**, never a link that navigates. The header's profile is the one menu behind something else, your initial.
- **A tab has no dots**, since a button beside every tab in a strip used all day would be chrome nobody needed. Only the tab you are on shows a small arrow, and pressing it opens its menu, because a menu reached only by a gesture is not found. A Panel has the dots and the right-click, since its header is also what you drag it by.
- **A menu opens where all of it fits**, so it scrolls only when it is taller than the screen, or is a long list meant to be capped.
- **There is no footer and no About window**: nobody would open one. The credit is the last line of the profile menu.

## A change shows at once

- **A change is drawn before the server has answered**, and the window or question that made it closes. If the server refuses it, the change goes back and the undo bar says why.
- **The undo bar offers one step back, for the last change only.** It is there for an accident, not as an editor's history, and an Undo cannot itself be undone.
- **Live updates** carry a change made in one place to everywhere else it is shown, other tabs and devices included, without a reload.

## Deleting

**Deleting anything asks first, in a dialog, and the row or tab it was asked from does not change.** The question names what is going and what goes with it.

- **Cancel, then the answer, in that order everywhere**, so the control under the pointer never changes meaning between the press that asks and the press that answers.
- **Escape and Cancel are the two ways to say no.** Pressing outside is deliberately not one: the question expects an answer.
- **A Workspace's question waits for the count it is asking about.** A count that cannot be read lets the delete through rather than trapping you.
- **Focus returns to where it was asked from**, or to the tab you are now on where that has gone.
- **Three things are deleted without asking**: a Section, since only a title is lost; what is selected on a whiteboard when you press Delete, which one Undo brings back; and the assistant's conversation, with *New conversation*.

## Forms

**Editing more than one field at a time happens in a form over the page.**

- **Nothing is written until *Save***, which sends only the fields that changed, so leaving one untouched cannot overwrite an edit made elsewhere.
- **Cancel, Escape and pressing outside discard what was typed, without asking.** Unlike a delete, which has one way to say yes and no way back, a form has *Save* sitting in it, unpressed.
- **An Item's form closes once the server has answered**, so a refused *Save* keeps it open with the reason and what was typed. A Workspace's, Dashboard's or Panel's form closes at the click.
- **A form opened from content has an address of its own**, so Back closes it and a link opens it. Today that is an Item's form. A form opened from a tab is a detour from what you are already looking at, and a question has nothing to link to, so neither has one.

**An Item's form docked to the side is the exception**, since it is meant to stay open and has no moment at which a *Save* would come. It writes each field as it is finished, each with its own Undo. It has no *Save* or *Cancel*, and closing it keeps what is still in a box.

**Below 768px a form fills the screen.**

- The way out is at the top left and the answer at the top right, where the phone's keyboard covers neither.
- A yes-or-no question stays a small card.
- **An Item's form and *File…* open with nothing focused**, so no keyboard comes up over them.
- **An Item's form is a page there, never docked.** It is edited in place. *Save* and *Cancel* leave it open, *Cancel* putting every change back. Leaving it by the bottom bar with unsaved changes asks first.

## Selection

**Selection** picks rows out of the Inbox, or out of the Panels of the open Dashboard, to act on them together.

- **A plain click picks that row alone** and opens nothing, except that a docked form follows it. Ctrl or Cmd adds or removes a row; Shift reaches a span within one Panel.
- **A finger has a long press to pick the first row and a tap for the next**, having no such keys, and no span. With nothing picked, a tap opens the Item.
- **One selection is held at a time, and it is the Inbox's or the open Dashboard's.** A Dashboard's spans all its Panels, and an Item shown on two of them counts once.
- **It ends with Escape, a click on empty space, or leaving the Workspace or Dashboard.** A finger's tap on empty space keeps it. Opening one of the Dashboard's whiteboards and coming back keeps it, since both show the same Items.
- **A row that is no longer shown leaves the selection**, hidden by a filter or finished, and is not picked again when it comes back. *Select all* reaches only what is shown.
- **Two or more picked rows bring up the bar and suspend every row's own menu, ✓, swipe and keys**, so acting on one row cannot happen while several are picked. The chip of a suggestion still works. One picked row suspends nothing, except by touch, where the bar is how you see that a selection has started.
- **Dragging a picked row carries the whole selection**; dragging one that is not picked picks it alone. A phone has no row drag. Where the rows go is Filing, in [dashboards.md](dashboards.md).
- **The bar moves, edits or dismisses every picked Item, with one Undo for the lot.** An edit keeps the selection, so a second field can follow. Dismissing always asks first.
- **Filing stops at the first refusal; an edit or a dismissal carries on past a refused Item.** What did not change stays picked, and the bar says why.

## Ordering

**Ordering** puts rows in the order you choose by dragging one, wherever a list can be reordered, a strip of tabs included. The tabs move as the drag does. A Panel sorted by its Items' fields is the exception: the sort places its rows, and the order you set is kept for when it goes back to Manual.

A Section is renamed in place, as a Panel is.

## Keyboard shortcuts

**Every action with a shortcut shows its key in the UI where the action lives.** A window opened with `?`, or from the profile menu, lists them all, on a computer only.

| Key | What it does |
|---|---|
| `C` | Capture |
| `I` | collapse or open the Inbox |
| `G` | go to a Panel |
| `F` | find an Item |
| `?` | the list of keys |
| menu key or Shift+F10 | the menu of what has focus |
| Escape | ends the selection, or closes what is open |

- **The letters and `?` do nothing while you type in a field**, or while a menu, a window or a form is open over the page.
- **A docked Item form does not hold them back**, since it stays open while you work beside it.
- Each area's other keys are in its own file.

## Updating

**Updating** picks up a new version of Cockpit.

- **A tab older than the server can read nothing it is told, so it stops, fetches the new version and comes back where you were**, without asking. Where there is no newer one to fetch, it says so instead of trying again.
- **A new version found any other way is offered, not taken**, since a reload can throw away what you are part-way through. It is one message however many deploys have landed, it takes away nothing you typed, and *Continue* loads the latest.
- **A tab can be behind without being told.** A deploy takes away the parts of Cockpit it has not fetched yet. Where one will not load, the tab offers the new version and the rest keeps working.
- **Both reloads put an unsaved Capture back**, the cursor included. Attached files are not carried across. A reload you do yourself empties the box.

## Appearance

**Appearance** is dark or light for the whole app, the logon page included. It follows the device unless you choose *Light* or *Dark* in Settings, and the choice belongs to the device, not the account. Colours and contrast are in `docs/design-system.md`.

## What a browser remembers

**How you left the screen is remembered in this browser and forgotten at sign-out**, so nothing of it is left for whoever signs in next: widths, what is collapsed, which view was open, a Dashboard's filter. The appearance and *Work offline* stay, being the device's.

## Dates

**Dates** are stored in UTC and shown in the viewer's own time zone and region, both read from the browser when the date is drawn. There is no setting.

- **The words stay English**; the region decides the order and the clock.
- **A day with no time attached**, such as a due date, is the same day in every zone.
- **Dates handed to agents or exported stay ISO UTC**, because a machine reads them.
- **Every date goes through one formatter**, `apps/web/src/dateFormat.ts`, and `pnpm lint` fails a component that formats one itself, so a new screen cannot pick its own zone or locale.

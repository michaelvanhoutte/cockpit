# Dashboards

**A Dashboard is a named view inside a Workspace, switched between like tabs, holding an arrangement of Panels.** A Workspace can have as many as you like and always has at least one. **The Inbox is not a Dashboard**: it sits beside them, has no menu of its own among theirs, and is never moved, renamed or deleted (see [inbox.md](inbox.md)).

## Making, changing and deleting a Dashboard

- **A Dashboard is added from the open Workspace's menu**, and renamed or deleted from the menu on its own tab. Renaming opens over the Dashboard and has no address, because renaming is a detour from working on one.
- **A name is unique within its Workspace**, whatever the capitalization, so two Workspaces may each have a *Research*.
- **The Dashboards are in the order you put them in, left to right**, the same on every device, a new one last. A tab is moved by dragging it.
- **A Workspace's last Dashboard cannot be deleted.** The last Workspace can, because the app can offer to make one, while a Workspace with no Dashboard has no view at all.
- **A new Dashboard arrives with one Panel**, so there is somewhere to file an Item from the start: the Inbox holds what no Panel holds, so a Dashboard with no Panels is an Inbox with no way out of it.
- **A new account's first Dashboard is the exception and has no Panel**, so nobody meets an empty Panel they did not make. The empty Dashboard says to make the first one. Any Dashboard may also end up with no Panels later.

## All items

**All items is a tab after the Dashboards, listing every Item of the Workspace in one table**, open and finished, but none that were dismissed. It is not a Dashboard.

- **It is off until switched on from the Workspace's menu**, per Workspace and in this browser only. It has an address of its own, and opening that address switches the tab on.
- **A Workspace opens with its open Items and those finished in the last day only**, which is as long as Undo and an open form need one. Every older finished Item is fetched the first time All items is opened, so **it needs a connection** and says so when offline.
- **A link to an Item finished longer ago fetches them too**, before the app says the Item is gone. An Item that could not be looked up is never called gone.
- **Its filter is its own**, the same as a Dashboard's plus one for endings, and changes no Dashboard's filter.
- **It draws part of a long list at a time, while sorting and filtering run over every Item.** The heading gives the count, and the count out of the whole while filtered, so a narrowed view never reads as the whole.

## Panels on a Dashboard

**A Panel is a titled box on a Dashboard.** It holds Items, what a rule gathers (a Filter panel), or a whiteboard.

- **The kind is chosen when the Panel is made and never after**, because changing it raises what happens to the Items already filed there, and nobody has needed that answered.
- **A Panel is not an Item.** It has no status or due date and is never put inside an Item. Something that needs those is an Item filed on the Panel, holding others if it likes. A heading over a row is a Section, and a formatted note is an Item's description.
- **Panels are added, renamed, moved and deleted on the Dashboard itself**, not on a settings page, because dragging one Panel past another is the editing and has to happen where the Panels are drawn.
- **A title is unique among the Dashboard's Panels**, whatever the capitalization. A Panel moved to a Dashboard that already has its name is renamed by the server, and shows its old name until then.
- **All the settings of a Panel are in one form**, opened from its menu: name, how it looks, sort, colour, stages, Inbox suggestions and where new note sections go, each where the kind has it. Nothing is sent until *Save*. Each group of settings is saved as a change of its own, so one the server refuses leaves the others saved.
- **Deleting a Panel or a Dashboard asks first and offers no Undo.** Items that lose a stage by it do not get it back.

**A Panel can have a colour, so it is told apart at a glance.** It is drawn on the Panel's header and border and on nothing else: no Item, row or card is tinted by it, since an Item has a colour of its own ([items.md](items.md)).

### Rows of Panels

**A Dashboard is an ordered list of rows, each holding up to four Panels that share its width and height.** A Panel is moved by dropping it onto another, to join its row, or between two rows, to take a row of its own. There are no coordinates and so no holes.

- **A Panel has no size of its own.** The row carries the height, and each Panel takes a share of the row. Both are set by dragging the lines between and under the Panels. The keyboard has no way to size, nor does a phone.
- **A Dashboard and its Panels never scroll sideways.** A row with no room for its Panels side by side wraps the rest to a line below.
- **Wrapping stores nothing.** Which Panels share a row is something a person put there, and it survives the screen changing under it. A wrapped row is still one row: a Panel dropped on any of its Panels joins that row.
- **The Panels move as the drag does**, so what is on screen is what dropping will keep. A move that cannot happen, such as a fifth Panel in a row, shows nothing happening.

How an arrangement is stored, and what a narrow screen draws instead, is in "Layouts: the arrangement you draw".

### Holding your place

**When the Dashboard's width changes, what you were looking at stays at the same height on screen**: the docked form opening or closing, the Inbox collapsing, a column beside it being dragged, the window resizing. What is held is the open Item's row, else a picked row, else the topmost row on screen.

**Going to a Find result on a Panel, or to a Panel, holds no row.** The column that hides as you go changes the width too, and holding would scroll back from what you went to.

### Scrolling while dragging

**A drag held near the top or bottom edge of a box scrolls that box, one box at a time.**

- **A Panel that runs out of room hands the scroll to the Dashboard, and not the reverse.** A scrolling Dashboard is never taken over by the Panels sliding past under the pointer.
- **The scroll starts inside the box's edge, never past it**, because the tabs above switch Dashboards when a drag rests on them.
- **The Inbox never scrolls under a drag**, since it goes by age and there is no place in it to aim for.

## What a Panel shows

**A Panel of items holds the Items filed onto it, and drawing them is all it does.** Gathering Items by a rule is a Filter panel's work ("What a Filter panel shows"). Filtering by a Project, a Person, a Topic, Focus or an AI classification is not built.

### Filing

**Filing an Item onto a Panel is what takes it out of the Inbox.** An Item can be filed on several Panels and shows on each. Taken off the only Panel holding it, it is back in the Inbox.

- ***Move to…* takes the Item off the Panel it was moved from and leaves the others.** *Also show on…* adds a Panel. *Remove from this panel* takes it off that one only. The window they open is the Inbox's *File…* window ([inbox.md](inbox.md)).
- **An Item is filed on Panels of at most one stage list** (see "One flow per Item"). Filing it onto a second list is refused whole, with the reason. Moving it there takes it off every Panel of the other list.
- **A filing nobody typed is never refused for that.** A connector's pull, a repeat's next copy and a Merge keep the first list named, skip the other Panels and say which.
- **Nothing is filed onto a Filter panel**, by drag or from a menu.
- **A whiteboard card has the menu of a row of that Panel**, with the same entries under the same conditions.

**Dropping a row of one Panel on another asks whether to move or add it.** Shift and Ctrl answer without the question (see "Keys"), and a label at the pointer says what the held key will do. The label never promises what the drop will not do.

**Dragging a picked row drags the whole selection**, asked about once. Those the server refuses go back and stay picked. A move takes each off the Panels of this Dashboard only.

### Dropping a row on another row

**Letting go on the middle of a row asks whether to put the Item inside that one or merge it into it**, once the pointer has rested there a moment. Until then a drop files in the list, as it does between rows. What a drop would do is outlined and named during the drag.

- **Nothing is sent until one is picked, and no held key answers it**: Shift and Ctrl change nothing here.
- **The same question is asked everywhere an Item is dropped on an Item**: a list, a board and a whiteboard.
- **An answer that cannot apply is left out**: an Item never goes inside itself or something it holds, and an Item from a source is never merged. A note still waiting in every Inbox offers neither.

### Items inside Items

**An Item that holds others is drawn once, as a parent row, with its open children under it.** It says how many of all its children are done, however long ago they finished. Each child is a row like any other, with its own menu and drag.

- **Putting an Item inside another takes it off this Dashboard's Panels**, where it then shows only under its parent. Panels of other Dashboards keep it, and Undo puts it back where it was. From a row's own menu it leaves that row's Panel only, and from another parent's list that parent.
- **A child dropped among a list's own rows leaves its parent.** On another Panel the move-or-add question is asked: *Move* takes it out of the parent, *Add* leaves it there too.
- **Taken out from its menu, a child lands directly under its parent's row**, in whatever list that parent is in, so it is never left nowhere.
- **Nothing makes a new parent from a selection.** Capture the parent, then put the others inside it.

What Merge and Split do to the words is in [items.md](items.md).

### Adding an Item to a Panel

**A Panel's + opens Capture with that Panel already chosen**, and the Item lands at its top. A Filter panel and a whiteboard have none on their header.

**Capture opened this way closes once one note is kept**, because it came to add one Item. Opened from its own tab or by key it stays for the next note. How it was opened decides, not the Panel chosen in it. A note that could not be kept leaves it open with the reason.

### Items due later

**A Panel of items hides an Item due more than 30 days from today**, so that Items due months from now do not crowd this week's work. It returns by itself as the day comes closer.

- **The header says how many are hidden**, and showing them is a choice per Panel, in this browser only.
- **A hidden Item counts nowhere but there.** *Select all* leaves it out, and a Panel whose only matches are hidden counts as empty to the Dashboard filter. A hidden parent hides its children.
- **When a repeating Item's next copy is hidden this way, the bar says when it is due and offers to show it**, so the next Item does not look lost. It goes by what arrives, so it also speaks for an Item finished on another device.
- **Filter panels, the Inbox, All items and a board by due date hide none.**

### Never propose

**A Panel can be set so that Cockpit never suggests it.** No suggestion names it, and Items filed there are not learned from, so a Panel filed into alongside another, such as a *Next up*, does not pull every new note towards it. Switching suggestions back on restores both, with the past filings.

### Order and sort

**A Panel of items is drawn in the order you set, unless it is sorted.** The sort is kept on the Panel, the same on every device. The Inbox has no sort to choose, and a Filter panel has its own rules ("What a Filter panel shows").

- **Sorting never touches the order you set.** Going back to *Manual* brings it back as it was.
- **A sorted Panel takes no reordering by drag, but still takes filings.** They go to the top of the order you set and are drawn where the sort puts them.
- **An Item with no value goes last in either direction.**
- **A change of sort has no Undo**, as a change to a Filter's conditions has none.

### Grouping

**A Panel of items puts its Items under headings by category, by the day they were created, or not at all.** It is one choice, kept on the Panel and the same on every device. Choosing one replaces the other. It is in the Panel's menu and its settings form. *By date* and *By category* also stand on the header, but only where the Panel is grouped by date or holds a category. Pressing the pressed one turns grouping off.

- **Category is not something a Panel of items sorts by.** Headings run A to Z, Items without a category last, and the Panel's sort orders the Items inside each heading. Headings need a sort: under *Manual* the choice is kept but not drawn, and *By category* is greyed with the reason.
- **By date needs no sort.** Headings run newest day first ("Today, Friday 18 December", "Yesterday, Thursday 17 December", then "Wednesday 16 December", with the year where it is not this one). The day is the device's. Rows keep the Panel's order inside a day, the order you set under *Manual* too.
- **A row or card dropped under another category heading takes that category**, and on a board that column's stage too, with one Undo. This is the one drag within a sorted Panel that is allowed. Dropped on a board's column away from any heading, a card keeps its category. A selection of several never changes category by drag.
- **Under dates, a row moves within its day and never to another day.** Dropped on another day it goes back and nothing is sent. A card in a board's column moves within its day the same way; dropped on another column it changes status or stage, whatever day is under it.
- **A board by step draws the headings in its columns. A board by due date, a Filter panel and the Android widget draw none.**

### A list in columns

**A Panel of items or a Filter panel can split its list into columns once it is wide enough.** Neither the Inbox nor All items splits.

- **Items are dealt across by position**, first to the left column, second to the next, so the top of the Panel shows its first Items. Each column stacks on its own and they end at different heights.
- **Unfolding a parent never moves another Item to another column.** Its children are drawn in its own column, and only that one grows.
- **Selection, the keyboard and filing follow the reading order**, as if there were one column.

## Stages, endings and boards

### Stages and endings

**A Panel of items can have stages: named steps inside In progress, between To do and Done.** It can also have endings, which are kinds of Done such as *Rejected*. The two together are its stage list. A Panel has none, a list of its own, or the same list as another Panel.

- **A list used by several Panels is one list.** A change from any of them changes it for all. Giving such a Panel its own stages starts it with a copy and leaves the others theirs. Deleting a Panel leaves the list to the rest.
- **A renamed stage or ending is still the same one.** A deleted one stays in the list, marked deleted, and the Items in it keep it.
- **Where a list has endings, they take the place of plain Done.** Marking an Item done closes it with the one ending there is, or asks which of several. An Item can still be closed with none.
- **A Filter panel has no stages.** It gathers Items from Panels with different ones.

### One flow per Item

**An Item follows at most one stage list, and it has a stage or a parent, never both.** Without this, a board let an Item look as if it followed several flows: in a stage on one board and unplaced on another, or a child seeming to move with its parent while its sibling did not. Panels sharing a list count as one, and a Panel without stages counts as none.

- **A child shows its own status, never a stage**, and is not a card of its own.
- **A change that would clear an Item's stage says so first**: putting it inside a parent, moving or removing it from the last Panel of its list, deleting that Panel or its Dashboard, or saving other stages on the Panel. Where the change already asks something, that question says it; where it does not, one is asked, once for all the Items.
- **Holding Shift does not skip this**, though it skips the move-or-add question.
- **Undo puts the stage back**, except after a Panel or Dashboard is deleted.
- **Saving stages that would leave Items on two lists asks whether to take them off the other Panel.** Cancel keeps the form open.
- **A finished Item holds no stage**, so none of this is asked for it.

### Boards

**A Panel of items or a Filter panel is drawn as a list, a board by step or a board by due date.** The choice is kept on the Panel, the same on every device.

**A card is the Item's list row in a frame**, with the same fields, menu, picking and dragging. It leaves out what its column already says. Only Items at the top level are cards; children are rows inside their parent's card.

### A board by step

**It has a column for To do, one for each stage, and one for what is finished.** Without stages there is one In progress column.

- **Dropping a card on a column sets its status or stage.** An Item arriving from another Panel is filed as a list files it, moved or added, and takes the column too, under one Undo.
- **A child dropped on a column leaves its parent** and becomes a card there, with one Undo for both. It is asked nothing about the parent.
- **Done shows the last day only.** A Panel with endings has one *Closed* column instead, holding everything ever closed, by ending. Under a Dashboard filter that column shows the last day only.
- **Dropping a card on an ending closes it with that ending**, and dragging it back to a step reopens it there.
- ***Unsupported* appears only while it holds a card**: an Item in progress that fits no column, having no stage, a deleted one, or one from another list. The card says what it has, and nothing can be dropped there.
- **A Filter panel's board has only To do, In progress and Done.** A card there does not name its stage, but does name its ending.
- **With no room for its columns, on a phone or in a narrow Panel, it draws one at a time**, with a tab for each. The tab chosen is remembered on this device only. A phone has no drag, so a card is moved there from its menu.

### A board by due date

**It has a column per day or span of days, from overdue to no date, counted from today on the device.** A week runs Monday to Sunday, as it does for a Filter panel.

- **It holds every open Item and no finished one.** Items a list hides as due later are in its last dated column.
- **Columns fold together as the Panel narrows, to four and never fewer, and never into tabs.** The fold follows the width each time it is drawn and is stored nowhere, so the same Panel can show seven columns on one screen and four on another.
- **Dropping a card on a column sets its due date**, or clears it, with one Undo. A column covering several days asks which one, and nothing changes until it is picked. Nothing can be dropped on *Overdue*.
- **A row coming from elsewhere keeps its own date** and lands in the column that date belongs to. Only a card already on the board changes date by drag.

## What a Filter panel shows

**A Filter panel gathers the open Items of its Workspace that meet its conditions, on whichever Dashboard they are filed**, so everything due today is in one place without opening each Dashboard.

- **Never an Item still in the Inbox**, whatever it meets, which is what keeps triaging worth doing.
- **Nor one whose only place is a card on a whiteboard.**
- **An Item appears once**, however many Panels it is filed on and however many conditions it meets. Grouping, below, is the exception.
- **With no conditions it shows nothing** and says so, rather than everything.
- **Nothing is filed onto one, and its rows are not reordered.** An Item filed there would leave the Inbox and be drawn nowhere. Where a row sits follows from the Item, not from a filing somebody made, so its menu has nothing to move it from or remove it from.

### Conditions

**A Filter can ask about Due date, Priority, Panel, Dashboard, Status, Waiting and Agent running.**

- **A Due date period includes what is overdue unless you untick it**, because "due today" alone hides exactly the work most in need of looking at. Days are those of the calendar of whoever is looking, and a week runs Monday to Sunday.
- **A Dashboard condition follows its Panels as they come and go**, so a Panel added to that Dashboard later is covered without anyone editing the Filter.
- **Status offers To do and In progress, never Done**, since a Filter gathers open Items.
- **Waiting and Agent running are asked on their own**, whatever the status. An open run counts in any state.
- **An Item with no Priority never matches *Priority is*.** Only the Dashboard filter can ask for *No priority*.

**Priority, Panel, Dashboard, Status and Waiting can also be asked as *is not***, which keeps the Items holding none of the chosen values. An Item with no Priority passes *Priority is not High*.

- **An excluded Panel hides an Item filed on it, but an excluded Dashboard hides only an Item filed nowhere else.** They differ on purpose: excluding a Dashboard must not take away Items that also belong on a board you still want.
- **When every chosen value is gone, an *is* condition matches nothing and an *is not* condition filters nothing.** An *is* whose Panels were all deleted must not turn into "every Panel", and an *is not* with nothing left to exclude excludes nothing. The question that deletes a Dashboard or Panel names the Filters using it, and says which will then show nothing.

### Combining them

**Alternatives are joined by *or* into a row, rows by *and* into a set, and sets by *or*.** An Item shows when it meets every row of any one set. So "(due this week, or high priority) and not on Cockpit" is one set of two rows, and adding "agent running" as a second set adds every Item with an open run.

**The funnel beside the name says the whole rule in a sentence**, so what a Panel gathers can be read without opening its question.

### Grouping and order

- **The list can be grouped by Dashboard or by Panel**, in board order: Dashboards as their tabs stand, Panels as the Layout reads. The choice belongs to the Filter panel, so it is the same on every device.
- **Grouped, an Item filed on two Panels appears under each**, while the count beside the Filter's name still counts distinct Items.
- **A heading goes to what it names**: that Panel, or that Dashboard.
- **A Filter nobody has sorted goes by due date, then priority, then oldest first.** It has no manual order to go back to, because nothing is filed onto it. Otherwise it sorts as a Panel of items does.

## Narrowing a Dashboard: the Dashboard filter

**A Dashboard filter narrows the Panels already on a Dashboard**, where a Filter panel gathers from the whole Workspace and replaces nothing. It opens from the funnel on the open tab, and all its conditions must hold: Status, Priority, Due, Containing, Attachments, Agent running and Waiting. *All items* has the same bar, and adds *Done* and *Ending*, since it is where finished Items are listed.

- **It narrows Filter panels too**, to the Items that meet both rules. The Inbox is untouched.
- **Due follows the same rule as a Filter panel's**, overdue included, so the two never disagree about what "this week" means.
- ***Containing* searches the title, description and next action, not the sender.** *Find item* does search the sender.
- **Agent running keeps a run whose start was refused**, since its Item still shows that it did not start.

**A Panel with no matching Item is not drawn**, and the bar says how many it hid.

- A Panel drawn as a board stays while its *Done* column holds a match finished in the last day.
- A whiteboard stays while one of its cards matches, and then shows every card: the filter decides only whether it is drawn.
- A Section stays while a Panel under it does, and is never counted among the hidden.
- Panels come and go as Items start and stop matching, and **the open form of an Item that stops matching stays open**.

**A filter is a way of looking, not a setting.** It belongs to one Dashboard and is kept in this browser; it is never written to the server, so it does not follow you to another device or person.

**A filter is never on out of sight**. A filtered Dashboard always shows its bar, and its tab carries a filled funnel even when you are on another Dashboard. On a phone a line of what is set takes the bar's place, and opens the conditions as a sheet.

**The funnel has no key**, because `F` is *Find item*. Escape in *Containing* hands the keys back to the page and keeps the text and the filter, where a browser would clear the field.

**While filtered, nothing about the arrangement can change.** No Panel, row or size can be dragged, Panels cannot be added or moved to another Dashboard, and Items are not reordered within a Panel. Filing, editing and adding Items still work. Rows are as tall as what is left in them, and clearing the filter brings everything back at its stored size, because nothing was written.

## Layouts: the arrangement you draw

**A Dashboard has one arrangement, its Layout, and nothing on screen offers a choice of one.** From 768 px up it is drawn as you made it, whatever the screen, so a laptop and a 4K screen show the same Dashboard.

- **Changing the arrangement changes the Layout, and asks nothing.** A Panel is dragged by its header, a whole row by the grip at its left edge, and a Section by its band.
- **A Dashboard nobody has arranged is drawn to fit the screen it is on**, in the order the Panels were added, as many across as stay worth reading. It has no Layout at all until the first move, which records one from what was drawn.

### On a phone

**Below 768 px a Dashboard is a list of cards, one per Panel, and a tap opens that Panel alone.** Only the order comes from the Layout, with Sections as headings, so a Panel dragged to the top on a laptop is at the top here. Nothing can be rearranged.

- **A card says what is worth opening it for**: how many Items, how many are late, and the first one.
- **It counts what the Panel shows, so a Dashboard filter narrows it.** A Panel the filter empties stays as a card reading 0.
- **The Panels before and after are reached by name, not by a sideways swipe**, since a swipe on a row already dismisses it.
- **The open Panel is forgotten** when you leave its Dashboard or reload.

**Every phone screen has the same bar: Capture, Inbox, Dashboard and Find.** There are no Workspace tabs. Pressing Dashboard while on one opens a sheet with the Workspace's Dashboards, the other Workspaces, and everything the tabs' menus do at a desk. *Find* is a screen of its own over Items and Panels, with *Find item*'s rules. Choosing an Item there opens it, and choosing a Panel opens that Panel alone.

### Go to panel

**A column at the right of a Dashboard goes to a Panel by name**, for a board too tall to see whole or a Panel on another Dashboard. It is drawn only where the Inbox has room beside the Dashboard, and *All items*, having no Panels, has none.

- **Each opening starts with an empty search of the whole Workspace**, this Dashboard's Panels first. With several Workspaces, a click searches all of them.
- **The Dashboard follows the highlight**, across Dashboards and Workspaces. Enter or a click stays there and closes the column. **Escape puts you back on the Dashboard and scroll you started from.** Going adds one step to the browser's history however far you moved, so Back returns to where you began.
- **This Workspace's Panels are drawn from the copy the Dashboard already holds, so opening the column asks for nothing.** Another Workspace's are read only once you search them all.
- **Panels a Dashboard filter hides are listed and marked**, and going to one clears that filter.
- **A Section is a heading here, never a place to go**, but searching its title finds the Panels under it.
- **Entries cannot be picked up**: dragging on the Dashboard itself is the one way to rearrange it.
- **A double-click does what a click does.** The column hides under the pointer, so the second press must not reach the row that slides in there.

### Find item

**The same column finds an Item**, in this Workspace only, by its title, description, next action or sender. It lists nothing until you type. The keys, Escape, history and a Dashboard filter in the way work as in *Go to panel*.

- **What is here comes first**: Items this Dashboard draws, filed or gathered, and the Inbox's, which sits beside it. The rest follow under a heading of their own. An Item in several places is one row.
- **A finished Item is never listed**, even one that still has a card: *All items* is where one is found.
- **Enter goes to the Item, not its form**: the keyboard lands on its row, outlined until it moves on. A double-click goes there and opens the form.

## Sections: a title across the board

**A Section is a row of a Dashboard's Layout that holds only a title**, heading the rows under it. It is added where a Panel is, and moved like a row.

- **It is not a Panel**: never offered for filing, never a Filter's condition or group, never counted.
- **Nothing shares its line.** A Panel dropped on that line does nothing; dropped just under it, the Panel takes a row of its own.
- **It needs a title, which need not be unique**, even against a Panel's.
- **Delete takes effect without asking**, since only a title is lost.
- **It stays with nothing under it**, as when the last Panel below it is deleted.

## The whiteboard

**A whiteboard is a kind of Panel where Items are laid out freely.** Each Item is a **card**; cards can sit in **boxes** and be joined by lines. A Dashboard has none until one is added and may have several, each starting empty.

What is on it belongs to the Panel and is the same on every device, so it moves and is deleted with the Panel. **Panels never appear on it, and a box or a line is never an Item.**

### Where it is drawn

- **At a desk it is the live board, in its place on the Dashboard**, where cards are moved, linked and renamed like rows on any Panel. Drawing boxes and lines needs the opened board.
- **Opened, it fills the Dashboard**, beside a column of that Dashboard's Panels to drag rows from. It has an address of its own, so a reload stays on it and Back closes it.
- **Below 768 px it is a still picture**, and nothing on it can be dragged. A finger opens it with one tap; a mouse needs a double-click or *Open*, since a single click may be the start of one. On a phone the opened board is only to look at, and a tap on a card opens its Item.
- **On the Dashboard the board comes back where you left it**, in this browser. The opened board always starts by showing everything, or the Item you had picked.
- **On the Dashboard the wheel scrolls the Dashboard, not the board**; on the opened board it moves the board.

### A card files its Item

**A live card files its Item**: an Item with one is out of the Inbox, and can live on a whiteboard alone. An Item has at most one card per whiteboard, and can be on several whiteboards.

- **A whiteboard is offered wherever an Item is filed**, and a drop on one asks *Move* or *Add* as a drop on any Panel does (Filing, above). So does a card dragged off onto a Panel. Filed without a spot, a card lands clear of everything on the board.
- **Inbox suggestions never name a whiteboard.**
- **Nothing asks before an Item loses its other places.** Taken off its last Panel, or left by a parent or Panel that goes, it is still filed by its card.
- **Losing its only card sends it to the Inbox**, and the undo bar says so. That holds for removing the card, and for deleting the box, the whiteboard or the Dashboard it was on. *Move to…* Inbox takes every card off.
- **Dismissing an Item takes its cards off every board, and Undo brings them back.** A finished Item keeps its card, and reopening it leaves it filed there.

### Working on it

- **A card dragged elsewhere on its own board moves between boxes and open space, and files nothing.**
- **Let go on another card, it asks** whether the Item becomes a child of that one or is merged into it. Becoming a child takes its own card off, since the parent's card unfolds to show it.
- **A card's menu is the Item's one menu.** *Remove from this panel* and *Move to…* mean this card, and leave the Item's other places alone, except where Filing's rule on stage lists makes it leave them.
- **A click on a card picks its Item, and picking a row fills its card**, so one selection holds across the Panels and the board. Opening and closing the board keeps it.
- **A left-drag never pans**: on open space it draws a rectangle that selects. Moving the board takes the right or middle button, or Space.
- **A box has a name and can hold cards and other boxes** to any depth. It can be collapsed, coloured and resized.
- **Cards come in two sizes, so long titles can be read**, chosen on the opened board for everyone. **Switching moves nothing**, so wide cards can overlap their neighbours.
- **Snapping to the grid is each person's own choice**, kept per board in this browser.

**Delete or Backspace removes everything selected on that board at once and without asking**, boxes with what they hold included, as one change with one Undo. It never dismisses an Item, and never acts on rows picked on other Panels. Deleting a box from its menu does ask. Undo leaves off what it can no longer put back, such as the card of an Item dismissed since.

### Links and free lines

**A link joins two Items, not two cards**, so it shows on every board holding both, and removing it removes it from all of them.

- Links join Items of one Workspace only. Two Items have one link of a kind each way, or one in all for a kind with no arrowhead.
- A link to a dismissed Item is hidden until that Item is back.
- Which side of a card a link leaves from is kept for that board alone, and is the same for everyone.
- Moving an end of a link to another Item keeps its kind and label. Let go anywhere that is not an Item, it goes back.

**A free line joins nothing.** It belongs to the one whiteboard it was drawn on. An end drawn to the side of a card or box follows it when that moves.

**Line kinds belong to the Workspace**, so "blocks" looks the same on every board. *Leads to* and *Related* are every Workspace's and cannot be changed or deleted. Deleting an added kind draws its links as *Related*, and Undo gives them their kind back.

**An Item's Relations list its links, and the whiteboards it is on**, each opening what it names.

## What a connected app may rearrange

An app you connected can change Dashboards, Panels, Sections and whiteboards. What it may do and its limits are in [accounts.md](accounts.md). These rules protect the arrangement a person made:

- **A list of changes applies whole or not at all**, so a refusal never leaves a Dashboard half arranged.
- **A place is named relative to a Panel or Section, and worked out from the Layout as it stands when the change applies**, so somebody arranging the same Dashboard at that moment is built on, not overwritten.
- **An app cannot set row heights or Panel widths.** Those are set by dragging.
- **A Dashboard or Panel it deletes can be put back where it was**, with its filings and the stages the delete cleared. What a person changed in the meantime is kept, and the reply says what was left alone.

## Keys

| Where | Key | What it does |
|---|---|---|
| A Panel's row | Enter | Opens the Item |
| Dropping a row or card | Shift | Moves it without asking |
| Dropping a row or card | Ctrl (Option on a Mac) | Adds it without asking |
| Whiteboard | Delete or Backspace | Takes away what is selected |
| Whiteboard | F2 | Renames the selected card or box |
| Whiteboard | Space and drag | Moves the view |
| Whiteboard | Escape | Leaves the tool or menu in use, then the selection |

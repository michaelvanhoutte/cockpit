# Architecture (v0.4)

*Status: draft for review. Owner: Michael. It records the technical decisions that are expensive to change, each with its reason. What the product does is in [functional-definition.md](functional-definition.md), what counts as proof is in the [testing skill](../.claude/skills/testing/SKILL.md), and which part may call which is in [architecture.yml](architecture.yml).*

## 1. Architectural drivers

These constraints do most of the deciding. Check every choice below against them.

1. **AI agents must be able to read and change the code.** They write most of it. That favours one language, mainstream tools, strict static types, schema checks at every boundary, and explicit code over framework conventions an agent has to guess.
2. **The app must open as fast as WhatsApp.** Quick notes go to whatever opens first, so a slow app stops being used. "Performance budgets" holds the limits.
3. **Capture must work where Cockpit isn't open**, for example from another app. So capture is something the backend does, with several ways in, and not a feature of the web app ("Multi-channel capture and the task-creator merge").
4. **The backend is mostly connectors and background jobs**: sign-ins to other services, webhooks, polling, scheduled checks, AI calls on what arrives. It needs real background execution, not only request handlers.
5. **More than one user now, many customers possible later.** Never assume how many accounts there are. Every row of an account's data names the account, the server enforces which account and Workspace a request may reach, sign-in is real OAuth, and stored secrets are encrypted.
6. **Testing must stay cheap**, because the tests are what makes agents' work safe to merge. The stack must allow fast unit tests, tests against the real database engine without containers, and few browser tests. The limits are in the testing skill.

## 2. Language and ecosystem: TypeScript end-to-end

**The product is TypeScript throughout: web app, backend and the contract between them, in strict mode, in one repository.** Agents work best in one mainstream, strictly typed language, and a change to the contract is type-checked on both sides at once.

- **Zod checks data at every boundary.**
- **The exceptions** are the Android widget, which is Kotlin, and `scripts/` and `tools/`, which are plain JavaScript and no part of the product.

## 3. System shape

**Cockpit is one Cloudflare Worker that serves the API and the web app from one address.** Beside it are an Android widget, installed on the phone, and the Harness Monitor, a service of its own.

```
cockpit/
├── apps/
│   ├── web/             # the web app: React and Vite, installable
│   ├── api/             # the Worker: API, live updates, queue consumers, scheduled jobs; also serves web/
│   ├── android-widget/  # a home-screen widget that reads Panels
│   └── harness-monitor/ # a separate Worker and database: what building Cockpit costs
├── packages/
│   ├── shared/          # the contract between web app and API
│   ├── connector-sdk/   # what a connector is, and what the host offers it
│   ├── connectors/      # gmail, outlook, teams: one package each
│   ├── linkedin-mail/   # reads LinkedIn's message emails, for the mail connectors
│   └── config/          # shared TypeScript and formatting settings
├── tools/               # reports on the repository: architecture, tests, CI
├── scripts/             # development, CI and deployment commands
├── docs/                # this document and its siblings
└── poc/                 # proofs of concept, outside the workspace and CI
```

- **One repository, with pnpm workspaces.** A change to the contract and both sides of its implementation land in one pull request.
- **`apps/api` is one deployment.** Requests, live updates, queue consumers and schedules ship together. **Look at this again if** load demands that they run apart.
- **A second service needs a real boundary.** The Harness Monitor is the only one.
- **`packages/shared` is the contract.** It holds the domain types, the schemas, the commands, and the rules that the browser and the Worker must answer alike, such as what the Inbox or a Filter panel matches and where an Item is. The web app never redefines a server shape by hand.

### The Harness Monitor

**`apps/harness-monitor` shows what building Cockpit costs: the tokens Claude Code spends, and how the tests and CI behave.** It is a second Worker with its own D1 database.

- **The boundary is real, not tidy.** It shares no code or database with Cockpit. It is public with no sign-in and is meant to move to a repository of its own. Inside Cockpit's Worker it would put public pages and an outside key next to users' data. The cost is a second thing to deploy.
- **It holds no user data**: no items, accounts or conversations.
- **Cockpit's Claude calls are copied from production every 12 hours.** That is all it may read, through one route and a token that opens nothing else. The copy has no user, account or item, and a page carrying one is refused.
- **One write key** adds rows and starts jobs. Reading needs none.
- **A job run stays within 50 database queries and 50 outside calls**, Cloudflare's free limits, though the account now allows more.

Its own rules are in [its README](../apps/harness-monitor/README.md).

## 4. Data layer

### 4.1 Cloudflare D1 (SQLite), via Drizzle

**Each account's data is in its own SQLite database, in a Durable Object. The register (which accounts exist, who may sign in, whose a pushed message is) is in D1.** One store per account keeps customers apart more strongly than a shared database would, and one account's sync never holds up another's reads.

- **Not Postgres**, because Cloudflare doesn't host it. A second vendor would add a network trip to every query.
- **What that costs:** weaker full-text search and JSON queries, no vector extension, at most 10 GB per account, and no join between the register and an account's data.
- **Full-text search, when the archive needs it, is SQLite's own FTS5** in the account's store, not an outside service.
- **A change is one transaction in an account's store.** D1 has none a handler can hold open, so register writes that belong together go in one batch.
- **Attachments go to R2.** The store holds only what describes the file.
- **Drizzle, not Prisma.** It stays close to SQL, so the queries can be read. Plain SQL also keeps a move to Postgres possible.

**Look at this again if** an account nears 10 GB, or a feature needs the register and account data in one query. The fallback is a host with Postgres beside the app, not Cloudflare with a remote Postgres. The measurements are in [account-storage-options.md](account-storage-options.md).

### 4.2 Schema conventions (the SaaS-ready and sync groundwork)

These hold for every table, because adding them later means rewriting every row.

- **`tenant_id` on every row, never null, and in every query.** A request that reaches the wrong store then finds nothing. Workspace scoping is enforced on the server too; the UI's scoping protects nothing.
- **The client makes the id** (UUIDv7) of what a person creates, so making an Item never waits for the server. Rows the server makes use the same format.
- **The last change wins, per Item.** See "Mutations are commands, not object PUTs".
- **Tombstones, not deletes.** Items, Workspaces, Dashboards and Panels are marked deleted. A Panel's filings are removed. A whiteboard card and an Item's place inside another Item are marked deleted, because Undo brings the same row back. A connection's credential is really deleted, also when its Workspace is.
- **An Item's fields are in three groups.** A source overwrites the fields it owns. It never touches the app's own, which include the title: a subject gives the title once, so a renamed Item keeps its name. The captured message is written once.
- **One command may rewrite the captured message:** `read_pasted_link`, once, when the message behind a pasted link, or in a chat screenshot, has been read. The database doesn't enforce this.

#### The database is the second lock

The command handlers check first. The schema also holds when a migration, a backfill or a hand-typed query writes rows they never saw.

- **Every table is STRICT**, so a column holds only its declared type. Drizzle cannot express it: every migration and account change adds it by hand, and the two `constraints.test.ts` files catch one that forgot.
- **Never add a BLOB column without giving the backup an encoding for it.** Backups are JSON, and complete only because every column is text, integer or real.
- **A CHECK for what is true by definition, never for what the product tunes.** A timestamp, a flag or an order gets one. Kinds, colours and limits get a Zod schema only, because changing a CHECK costs a table rebuild. Some older CHECKs, such as the one on priority, break this rule; don't copy them.
- **Foreign keys never cascade** (`ON DELETE RESTRICT`), so deleting something means deciding what happens to the rows that point at it. The command log has no foreign keys, because it must outlive what it names.
- **A CHECK cannot be added to a table that already has children**, on D1. SQLite cannot alter one, and D1 refuses to drop a table that rows still point at, whatever `PRAGMA foreign_keys` says. A new column can bring its own CHECK.
- **An account's store can rebuild such a table**, with `rebuildTable` (`apps/api/src/accounts/rebuild.ts`), inside the change's transaction.

#### One store per account, and `tenant_id` stays

**A tenant is an account, not a Workspace.** One store per Workspace would break switching between Workspaces and any view across them. `apps/api/src/accounts/` is the only place that reads or writes an account's store.

**The store is a Durable Object, not a second D1 database.** A D1 database needs a deploy for each new account; a Durable Object is made when first used. It follows that:

- **An account is brought up to date inside somebody's request.** A change that fails stops that account opening, so the error must name the change and its cause (`up-to-date.ts`).
- **Rewriting rows by a rule SQL cannot hold runs after the changes, never as one.** It marks what it handled, logs and passes over a row it cannot convert, and tries again on the next call (`retire-agents.ts`).
- **The live-updates stream stays in the Worker**, which polls the store. A Durable Object is billed for as long as a connection is open.

**No statement's parameter count grows with the data.** A statement takes at most 100 values, so a list as long as what somebody has works until they have enough, and then the screen fails. Reach a set through a join. Split a write with `inBatchesOf` (`apps/api/src/domain/statements.ts`), inside one transaction.

**`tenant_id` stays although a store holds one account:**

- Without it, a routing mistake would show somebody else's data instead of nothing.
- It is all that says whose a row is once it is in a backup.
- A move to a shared Postgres would need it, and adding it back would mean filling every row.

**D1 still holds the four tables an account's data used to live in.** Dropping them is a contract step for a later release ("Migrations and rollback" in [deployment.md](deployment.md)). Until then, deleting a user clears that account's rows from them, or the register refuses the delete.

### 4.3 Mutations are commands, not object PUTs

**Every change is a small named command**, such as `capture_item` or `set_done`. It carries an id the client made, the time the client made it, and only the fields it needs.

- **A command sent twice applies once**, so a phone on a bad network can simply resend.
- **Every change leaves a line in the command log.** Open tabs learn of changes from that log, so a write that skips it is never announced. Two things are announced from their own rows instead: a note's meaning and a connection's history.
- **A general `PUT` is ruled out**, because two devices would overwrite each other's fields.

### 4.4 `packages/shared`: schema and command rationale

The Zod schemas in `packages/shared/src` are the contract between the app and the server. They and their comments say what each command carries. This section holds the reasons that several of them share.

#### Rules for every command

- **One transaction.** A command's data and its log line are written together. What must happen together is one command: `wait_for_reply` also sets the due date, and `capture_item` also files the note.
- **Refused whole.** Every refusal is decided before anything is written. A bad value is refused, not repaired, because repairing is how a rule gets bypassed.
- **A late change is logged, not refused.** An Item skips a person's change that is older than its last change. This is per Item, not per field: a title typed first but sent last is lost if the priority was changed in between.
- **Cockpit's own readings never move an Item's `updatedAt`**, or a person's earlier offline edit would be skipped because of them.
- **Undo is an ordinary command.** A state has one command with a flag, not a pair. An undo names exactly what it takes back (the run, the card), so it never removes something the Item already had.
- **No secrets in the log.** It outlives what it describes. A connection's credential is left out, or disconnecting would not delete it.

**Old tabs keep working.** A tab, or a capture waiting offline, can send what an older release knew:

- **A new field is optional, and leaving it out keeps the old meaning.** Where the new app deletes by leaving out, it says so: `carriesSections` tells the server that missing Sections are really gone.
- **A field that went is either ignored or refused on purpose.** Zod drops an unknown field silently, so one that would make a save do less than it showed is declared with `refusedField`.
- **A retired command keeps its schema.** An older tab then gets a clear answer, and old log lines can still be read.

**What a command carries:**

- **A uuid names what it creates; a plain string names what must exist already.** The client needs the same id for a resend. A Workspace's first Dashboard has an id derived from the Workspace's, not a uuid.
- **A whole order, never a relative move.** Two moves that cross would give an order nobody chose. An order that misses something, or names something that has gone, is refused. The exception is an Item finished more than a day ago: no up-to-date read carries it, so an order may leave it out, and it keeps its place. The moved thing is named as well, so the log says what somebody did.
- **One command per whole concept, not one per gesture.** `save_layout` carries the whole arrangement, so several commands never write the same rows.
- **Only what changed, for independent fields.** The Item form and Panel settings leave out what nobody touched, so they don't write over another tab's change.
- **The server works out what a stale tab could get wrong:** a new Workspace's colour, where a new Panel lands.

**The commands Cockpit sends itself carry no client and no route.** Background jobs, pulled checks and some server routes send them. `SelfSentCommandName` lists them, so a browser sending one fails the type check. Where a capture came from is set by the server too: what a browser claims is dropped.

#### Strict on the way in, permissive on the way out

**Limits apply to what is sent, never to what is read back.** A Workspace is read in one piece, so one refused value would blank the whole screen. A stored value this release doesn't know falls back to something harmless: an unknown Panel kind is drawn as an empty Panel.

- **A field added to a read is optional or has a default.** A copy saved on the device is checked against today's schema, so a new required field would drop every Item saved before it. Choose a default that does no harm: a missing `workspaceDecided` reads as decided, because the other answer would show an Item in every Workspace.
- **Limits are the product's, not the database's.** Text has a limit because every device holds a copy of it. A name has at most 60 characters because a longer tab can't be read.
- **Names are one line, and one rule covers Workspaces, Dashboards and Panels.** Creating and renaming share it, so they cannot drift. Invisible characters are not all refused, since some emoji need them.

#### Items

- **The person's answer wins over Cockpit's.** Editing the title or the description settles both, because half of a proposal would leave the Item describing itself two ways. Priority and due date each have their own marker, so choosing one doesn't block reading the other.
- **The title and the description are two commands from the form**, so saving one never sends an old copy of the other. Cockpit proposes both in one command. Another reading it offers must pass the same rules as a typed one.
- **What names an item at capture.** The message becomes the title, cut to fit. If it doesn't fit, the whole message also becomes the description, so nothing typed is lost. A title the front door already has is used as it is.
- **`itemLabel`, what an Item is called elsewhere, is worked out, never stored**, so it can't go stale. An Item without a title says *Untitled*.
- **The status is worked out from times.** Done, started and waiting are each a time, not a flag. Finishing keeps the start, so undoing Done knows where to return; it clears the stage, which the undo carries back. Waiting sits beside the status and does not change it.
- **A stated day is read in the time zone the note was captured in**, stored when Capture is pressed. A zone the server can't read never refuses the capture.

#### Capture and filing

- **A capture is never refused because a place is gone.** A Panel, parent or stage that no longer exists is skipped, and with none left the note lands in the Inbox. A deleted Workspace does refuse it, as do Panels with different stage lists and an email that can't be followed.
- **An Item can be on many Panels.** A Panel is a view, not a folder. The order belongs to the Panel, or reordering one would reorder another.
- **The Inbox is every open Item with no place:** on no live Panel and inside no open Item. Nothing is stored to say an Item is in it, so one whose last place goes is back there.
- **On a whiteboard, the card is the filing.** Moving onto a board writes a card instead of a Panel row, in the same transaction. The device and the server place it by the same rule, and the server's answer wins.
- **Suggestions are checked again as they are written.** The Panel or Item may have gone since the model was asked. A list replaces the earlier one whole, and an empty list withdraws it.

#### Panels, Layouts and stages

- **A Panel's kind is chosen when it is made and never changes**, because changing it raises what happens to the Items on it. What a kind takes is asked through `panelTakesItems` and `panelGathers`, never compared in place, so the app and the server agree.
- **Widths are shares, not pixels.** The grid has 12 columns because 12 divides by 1, 2, 3 and 4. A Layout keeps its shape on any screen and never scrolls sideways. The shares in a row don't have to add up to 12.
- **A row's height is in pixels, 160 to 720.** Below 160 no list is left to drop on; above 720 the rows under it leave the screen. No height means as tall as its content.
- **At most four Panels across is a rule for the gestures only.** A stored row with more is still drawn and saved.
- **A Dashboard has one Layout, and a Section is a titled row in it.** Not a kind of Panel, because every reader of Panels would have to skip it. The cost: a Section has no id, only a place.
- **A stage or ending that is removed stays in its list, marked deleted**, so an Item can still name it. An Item follows at most one stage list.
- **Deleting keeps what a restore needs:** where the Panel sat and which stages it cleared. Deleting a Workspace leaves its Items where they are, because [routing learns from them](routing-learning.md).

#### Conversations and Claude runs

- **The source reports who wrote; the core decides what that does to the Item.** Every mail source then behaves the same.
- **The account's own addresses are never added to an Item**, or they would count in its filing suggestions.
- **Finishing or dismissing an Item ends its Claude run** in the same transaction. Undo reopens the run it names only if none started since.

#### Repeating Items

**Finishing or dismissing a repeating Item makes the next one in the same transaction**, so there is no timer that can miss a day. The next Item's id is derived from the finished one, so finishing twice makes one.

#### Account-wide settings

**A setting for the whole account names `ACCOUNT_WIDE` instead of a Workspace**, and every Workspace's read carries it. It then works offline without a read of its own. A guide already settled stays settled; the shared guest account can't settle one, or one guest would settle it for all.

#### Users and access

- **Beside an id and a name, only the role leaves the register with a signed-in user.** The app uses it to decide what to show. The server checks the register on every request, so a client that lies gains nothing.
- **Two changes to an admin are refused, by one function both sides use** (`losingAdminIsRefused`): the last admin can't lose the role or access, and nobody can take their own away.
- **The admin pages see more about people**, but the last sign-in, not the Google identity. An empty address is shown: that person can't sign in.
- **Adding somebody only needs something in each field**, because the server's own answers say more than a shape error. If the new account fails to open, the person is still added; the admin is told, and the first sign-in tries again.
- **Name and role are sent together, because they are one form.** Access is a request of its own, because it also ends the person's sign-ins. The address can't be changed here: a changed one must not open the earlier holder's account.
- **What an account holds is read only when somebody asks to delete it.** Counting it for the list would wake every account's store.

#### Reads and live updates

- **One read covers the whole Workspace**, not only the Dashboard on screen, so switching needs no second read. Filings are one flat list, so an Item on three Panels is sent once.
- **Finished Items older than a day are a read of their own**, since few screens show them. Keeping the last day lets Undo work. Closed Items on a board are counted and read in pages.
- **Possible duplicates are sent as pairs, never with the numbers behind them.**
- **An event says that something changed and when, never what.** Its time (`at`) is compared with the newest change a read covers (`upTo`). Both come from the account's store, never the Worker's clock, or clock differences would decide. Both are optional, so old tabs keep listening.
- **Known limit:** two changes in the same millisecond can be taken for one.

#### Workspace themes and first names

- **A Workspace stores only its accent colour.** The rest is looked up, so a change to the palette rewrites no rows. Each theme is designed and tested for contrast, not mixed ([design-system.md](design-system.md), "Workspace themes").
- **Only a palette colour is accepted, but an unknown stored one falls back to the default.** It looks slightly wrong, which is no reason to refuse the Workspace.
- **First names are numbered** (*Workspace 1*), because a name like *Work* looks decided and gets left alone. Changing them renames no existing account.

## 5. Client architecture

### 5.1 React + Vite, installed PWA

**The web app is a plain single-page app (React, Vite, TanStack Router and Query), installed as a PWA.** A service worker keeps the app's own files on the device, so opening it waits only on data and a short check for a new version.

- **No server-side rendering.** The first screen is drawn on the device once the server's data is in.
- **The service worker never answers an API call.** Saved data is the app's own business, described in the next section.

### 5.2 The read model: persisted snapshot, revalidate, push

**The server is the authority. The device keeps copies for speed and for reading without a connection.** Four things in the browser hold data, and each is used by this name:

| Name | What it is | Survives a reload |
|---|---|---|
| **Held copy** | this tab's memory of what the server last sent | no |
| **Saved reads** | copies of some server answers, on the device | yes, for a week |
| **Change queue** | changes this tab made that the server has not answered | no |
| **Capture outbox** | captures not yet sent | yes |

**Reading**

- **One read per Workspace.** It carries every Dashboard, Panel and Layout, with open Items and those finished in the last day. It is small enough that a replication protocol would buy nothing.
- **Panels, the Inbox and the Layout in use are worked out on the device from that read.** Filtering, dragging, switching Dashboard and resizing therefore need no round trip.
- **What can grow without limit is read apart, when it is asked for**: older finished Items, for example. A new screen must not make the Workspace's read larger for everybody.

**Opening**

- **The app draws the server's answer, never a saved read first.** Drawing the saved copy and correcting it afterwards lets a copy in an old shape reach the screen. The cost is one round trip on every open.
- **Saved reads are drawn only when the server cannot be used:** it does not answer within the limit in "Performance budgets", the device says it is offline, or the person chose to work offline. A later answer replaces them, except after that choice, which ends only when the person goes online.
- **Capture and the Car view are the exception.** They open at once from the saved reads, because a note must never wait on a connection.

**Being offline**

- **Offline is one switch that the whole app obeys** (`apps/web/src/offline.ts`), whether Cockpit found the server not answering or the person chose it. No screen decides for itself.
- **The browser's word is believed only when it says it is offline.** Its "online" proves nothing about the server, so only an answer from the server ends an offline that Cockpit found.
- What the person sees is in [product/offline.md](product/offline.md).

**Saved reads**

- **A saved read is drawn only if it converts without loss to the shape this version expects** (`apps/web/src/savedReads.ts`). Otherwise it is ignored until the next answer replaces it. So there is no version number to bump and no saved read to migrate.
- **An Item that fails the check is left out, and the board says how many are missing.** Any other part failing makes the whole saved Workspace unusable.
- **A read is saved only if it is named in that file with its schema.** The list of users and a connection's history are left out on purpose, and must never be added.
- **The logon page wipes the saved reads**, so nothing is left for the next person on that browser. The outbox, kept recordings and held shares are separate databases, so the wipe cannot reach them.

**Changes**

- **A change shows on screen at once, drawn over the held copy and never written into it.** A change written in would be overwritten by a read already on its way, and saved on the device before the server had accepted it.
- **Every screen reads the drawn version** (`useSnapshot`), never the held copy, for anything a change can touch. Otherwise a row and a count could disagree.
- **A change stays drawn until a read that includes it has arrived.** It then goes, so a later change from another device wins and nothing flips back in between.
- **The tab sends its changes one at a time, in the order made** (`apps/web/src/changeQueue.ts`). A filing carries a Panel's whole order, so one overtaking another would be refused. The cost: ten quick changes take ten round trips.
- **A refused change disappears from the screen with its reason, and the rest still go.** One unanswered for 15 seconds is treated the same, so that a hanging request cannot hold up the rest.
- **The queue is in memory only.** Closing the tab loses what was not sent; the browser warns first. The reason is in "The local-first decision, recorded".
- **A filing is built on what is drawn, without reading first**, unless the held copy is known to be out of date. The server refuses an order that does not fit.
- **A Panel's order is read by position and then by Item id**, in the store and on every device (`byPlaceOnPanel`). Two Items can share a position after one is reopened, and devices would otherwise show different orders.

**Keeping up with changes made elsewhere**

- **The server announces that something changed and when, never what** (Server-Sent Events). The tab then reads again. The time lets it skip a change it already holds.
- **Those times are compared only with times from the same account's store.** The Worker's clock is a different clock, and comparing the two would decide a read on their difference.
- **A tab reads once after a burst of its own changes, and never cancels a read under way.** What arrives meanwhile is read once more afterwards. When in doubt, it reads.
- **Server-Sent Events and not WebSockets**, because messages only go from server to browser, and plain HTTP is simpler to run and test.
- **The open stream stays in the Worker, which asks the account's store every few seconds.** A Durable Object is billed for as long as a connection holds it open, so the stream must not move into the account's store.
- **The app reopens a stream that the browser has given up on** (`apps/web/src/api/useServerEvents.ts`). A browser retries a dropped connection but not a refused one, and a dead stream shows no error: the screen just stops being true.

### 5.3 The local-first decision, recorded

"Local-first" is three promises with different costs, so each was decided apart:

| Promise | Decision |
|---|---|
| **The app draws before the server answers** | No, except Capture and the Car view. An old saved copy could reach the screen, and one round trip is affordable. |
| **You can read without a connection** | Yes: whatever this device saved that this version can still read. |
| **You can change things without a connection** | No. Changes are refused while offline. Captures and additions to an Item are the one exception. |

**Changes are not queued offline.** Needing it is rare in practice, and the cost would be permanent:

- **A second way to be out of date.** Cockpit already reconciles its sources with the server. An offline queue would add the server with each device.
- **Conflicts between devices.** A change replayed hours later may meet an Item that another device has moved, finished or deleted.
- **A tax on every later change.** Each new kind of change would need rules and tests for being replayed late.

**Look at this again if** triaging without a connection becomes something people do often. The way stays open: changes are already commands with ids made on the device, so a repeat is harmless.

### 5.4 Capture: the one exception to "no offline queue"

**A capture is kept on the device first and sent in the background, with or without a connection** (`apps/web/src/captureOutbox.ts`). A thought that must be written down now usually comes on a phone with a bad connection, and losing it would cost people's trust.

**This is safe only because the outbox just creates things.** Creating cannot conflict, and ids made on the device mean that sending twice creates one Item.

- **The outbox carries a capture, and a note or file added to an Item, and nothing else.** An addition qualifies because it is a new row beside the Item, which leaves the captured text alone. Any other kind of change reopens "The local-first decision, recorded".
- **A capture stays one command**, whatever it carries (Panels, a parent, an email to follow), and the server does all of it in one transaction. Only its files are sent separately.
- **A new kind of entry gets a new version number.** A build that does not know the number leaves the entry alone and never deletes it. Otherwise an older tab would send a spoken note without its words.
- **A spoken note is kept as its recording until it has been turned into words.** Its words are saved in the entry before sending, so it is not transcribed twice. The recording goes only with the entry.
- **Entries belong to the person who made them.** They are shown and sent only while that person is signed in. Only their own confirmed sign-out deletes them; an expired sign-in does not. Recordings that could not be transcribed follow the same rule.
- **The Inbox draws a waiting capture from the outbox.** The outbox does not track which tabs have read a capture that has landed; each tab remembers that for itself.

**Two things wait outside the outbox, because they are not captures yet:**

- **A draft when an update reloads the app.** It is kept in the tab's session storage, which goes when the app is closed, and is used once. Attached files are not kept (`apps/web/src/keptCapture.ts`).
- **What another app shares into Cockpit.** The service worker receives it and holds it on the device (`apps/web/public/share-target-sw.js`), so sharing works offline and signed out. Nothing is uploaded before Capture is pressed.
  - **A share can be lost** when the new service worker is not active yet, or the device refuses to store it. Capture then opens and says so.
  - **Accepted risk:** another website can put a share on the note if it hides where it came from. The person sees it before pressing Capture.

### 5.5 How the client talks to the backend

**The web app uses plain HTTP to the one API: no GraphQL, no WebSocket, no direct database access.** Three patterns carry an account's work:

| Pattern | Transport | Used for |
|---|---|---|
| **Read** | `GET` | the Workspace's read, and the few reads kept apart from it |
| **Command** | `POST`, one address per command | changing an account's data; safe to repeat, because the device makes the command's id |
| **Announcement** | Server-Sent Events | telling open tabs that something changed, and when |

**It is deliberately not a REST API of resources.** Drawing a change at once, the outbox and any later offline work all rest on reads, commands and announcements.

**Two kinds of request are not commands:**

- **What is not in the account's store**, such as the admin's user management and disconnecting a connected app. These are ordinary REST requests: a command is addressed to one account's store, and adding a person is what creates one.
- **What asks for work or carries a file**, such as an upload, a transcription, a draft by Claude or *Check now*.

**The contract is generated from the shared Zod schemas**, as OpenAPI, and the web app takes its types from the same place, so no type is written twice. OpenAPI keeps it usable from other languages, for a possible Kotlin car app or a public API.

**There is no separate sync API.** The outbox uses the same addresses as a capture made online.

### 5.6 Styling and components: Tailwind + Radix

**Tailwind for CSS, Radix for menus, dialogs and popovers.**

- **Radix comes without a look, and owns focus, keyboard and screen-reader behaviour.** We do not maintain that ourselves, and our tests cover Cockpit's own logic.
- **Dragging and swiping on rows and Panels are hand-written.** The whiteboard uses a library (React Flow).
- **Tailwind brings no look of its own either.** Cockpit's colours and sizes are design tokens, in [design-system.md](design-system.md). Styles sit in the markup, so deleting an element deletes its styling.
- **Whether an Item's form is open is part of the address, not component state.** The back button and a pasted link then work without code of their own.
- **The description editor is loaded when a form opens**, because it alone would take about half of the first download. Every form with a description must therefore cope with the editor being late or failing to load. The choice of editor is in [rich-text-options.md](rich-text-options.md).

## 6. Backend architecture

### 6.1 Hono + Zod on Cloudflare Workers

**The API is Hono, with the routes the app calls declared in Zod.** The client's types are generated from those declarations ("How the client talks to the backend"), so the two cannot disagree.

**Module layout.** Each folder of `apps/api/src` has one job. These limits are easy to cross by accident:

| Folder | Does | Must not |
|---|---|---|
| `http`, `mcp`, `jobs` | let a request or a queued message in, check it, pass it on | decide what a change does |
| `assistant` | writes the assistant's replies, in an object per account, looking things up and changing Items with the tools in `mcp` | keep anything there: the conversation is in the account's store |
| `accounts` | loads what a change depends on and writes the answer | decide what could be decided from facts handed in |
| `domain` | decides | import another folder, or read or write anything |
| `connectors` | runs any connector for any connection | hold code for one source |
| `gateway` | makes and records every paid call ("AI layer") | be bypassed |

**The account store orchestrates a command; `domain/` decides it.** The store loads the facts, a pure function returns a refusal or what to write, and the store writes that in one transaction. A rule is then proved by a test with nothing real. Some commands still hold rules in the store: move a rule to `domain/` when you change it.

**The dependency rule is one-directional, and CI fails an import that runs against it.** Because `domain/` imports none of the other folders, its tests need no mocks. The order is in [architecture.yml](architecture.yml), drawn on [Cockpit's Design tab](https://michaelvanhoutte.github.io/cockpit/architecture/service-cockpit-design.html).

### 6.2 Connectors: plugin-shaped, host-blind

**Requirement (binding): the core must not know a source exists.** A connector knows its source and nothing of Cockpit. The host, in `apps/api`, knows Cockpit and no source. CI fails a core file that writes a source's id as a string; `architecture.yml` lists the files excused.

**Decision: plugin-shaped packages behind an SDK, not a dynamic plugin system.** Each connector is its own package in `packages/connectors/`, and one file, `apps/api/src/connectors/registry.ts`, lists them.

- **Why packages:** folders inside the app would mix over time, one convenient import after another. A package that may import only the SDK cannot.
- **Why not plugins loaded at runtime:** all connectors are ours and ship together. Loading them differently later would change only the registry.
- **The one exception:** both mail connectors may import `@cockpit/linkedin-mail`, which reads LinkedIn's notification emails.

The contract is [packages/connector-sdk](../packages/connector-sdk/src/index.ts). How each source behaves is in its README: [Gmail](../packages/connectors/gmail/README.md), [Outlook](../packages/connectors/outlook/README.md), [Teams](../packages/connectors/teams/README.md).

**Before adding anything to the SDK, ask: would this exist if this one source didn't?** If not, it stays in the connector. Whether to read a source's change history, or list it all and compare, is therefore the connector's own business.

#### Who does what

| | The connector | The host |
|---|---|---|
| Sign-in | describes it as data, says which account answered | runs it, seals and stores the credential |
| Reading | decides what to ask the source, and how | decides when |
| Items | reports what it read, under the source's own id | makes the Item, once |
| State | keeps its place in a private state | stores it per connection, never reads it |
| Panels | reports the labels a person gave at the source | decides which Panel each names, and files |
| Status, due date | reports who wrote last, or the day the source gives | decides what that does to the Item |
| Newsletters | lists and reads an email, takes UNREAD off one | decides which emails and when, and asks Claude |
| Claude | never calls it | calls it through the gateway |

**Status, due dates and filing are decided by the core**, so one rule holds for every source.

- **A source's change goes through the same commands a person's does**, marked as the source's. The log and open tabs then see it, and it is never mistaken for a choice of yours.
- **A day the source or connection gives moves only while the Item still has the one given.** Once you or a reading changed it, a new one is ignored. A new message in a followed conversation is different: it always sets the date (`domain/conversations.ts`).
- **Filing by label adds a Panel, never moves an Item.** It isn't counted as a decision of yours, so suggestions don't learn from it.
- **Settings the core acts on are the host's**, such as days until due or filing by label. A manifest only says whether they apply.

**A source is named by its manifest, and `packages/shared` names none.** A connector this environment doesn't configure is still named, because its old Items remain. Names that belong to no connector are in `apps/api/src/domain/named-sources.ts`.

#### Credentials

- **Only the Worker opens a stored credential, never the account's store.** The key is the Worker's. A store able to open its own rows would make them worth as much as the secrets inside.
- **The credential is sealed as the source issued it.** Picking fields would decide today what a connector may use later.
- **A renewed credential is saved only over the one the run opened**, so a reconnect made meanwhile wins.
- **Disconnecting deletes the connection first, then ends the grant at the source** where the connector can. A failure there never keeps the connection. The grant stays while another Workspace, in any account, holds the same source account: ending it would cut that one off.
- **A setting that points a mailbox somewhere else is believed only if it names a local host.** Left in a deployment by mistake, it would otherwise send mailbox tokens there.

**One sign-in flow serves every source.** What a person chose before leaving is checked on return, and anything unexpected stores nothing. A refusal comes back as a code, so a link cannot put its own words on screen. Each callback address is registered with its source, so it must not change.

**Permissions may be asked in tiers, broadest first.** The next tier is asked only where the source says an administrator must approve, never after a cancel.

#### What is safe to run twice

**Anything may arrive twice or stop halfway, so every step must give the same result the second time.**

- **An Item's id is worked out from the source's id for it**, so reading it again finds the Item already there. Something the source can't name is refused, or every unnamed thing would be the same Item.
- **A connector saves its place only after the host has taken what it read.** A run that dies is read again, and nothing is lost.
- **One run at a time per connection, held by a lease in the store.** Every call is refused once the run no longer holds its connection, so disconnecting mid-run files nothing more.
- **Done and reopened go back to the source as the state wanted, not as an event.** It is handed over until the connector says the source has it, or refuses it for good. While it waits, it wins over what the source says.
- **A message of a conversation counts once**, however often it is reported.
- **A complete listing closes the Items it doesn't name.** A connector reports one only when it read to the end: a short or empty one would close work still open. Items brought in under another choice are left alone.
- **`removed` is in the contract but not applied yet.**

#### What a person's request may wait on

**A request waits on a connected source only where the person asked that source for something**, so a slow mailbox doesn't slow the rest:

- connecting, and ending the grant when disconnecting;
- making, finding or rewriting an email draft;
- listing recent emails to pick one.

Everything else reads Cockpit's own copy or goes to the queue. Drafting and listing were never timed against a real mailbox.

**One click makes at most one draft Cockpit knows of**, because a draft made can't be taken back. The click is logged before the mailbox is asked, and resending it returns the recorded draft. If it stops in between, the worst case is one extra draft in the mailbox.

**Where Claude writes the draft, the same request waits on one model call.** Claude gives only words: recipient, subject and thread are the mailbox's. Cockpit rewrites a draft only while it still matches the fingerprint of what Claude wrote, so words you edited are never overwritten.

**A pasted message link is read in the background, with any connection of the account allowed to.** Failing to read it never marks a connection as failing, since reading it is optional. After the last try the note is kept as typed.

#### Webhooks

**Webhook ingress is generic.** One route, `/ingress/:connectorId/*`, passes the request unchanged to the connector.

- **The route is outside the sign-in gate**, since nobody is signed in when a source calls. The connector proving the call genuine is the only door.
- **No credential can be reached until the connector has named whose call it is** and that account's store has confirmed the connection. The register's index of connections only says where to look.
- **A failure after that is shown in the connection's history.** One before it has no connection to show it on, so it is only in the logs.

#### Pulled connections

**The account's store keeps the clock, and the Worker does the work.** The store's alarm queues a check of each connection that is due. The queue consumer opens the credential and runs the connector.

- **A run has a budget of calls out, kept by the connector.** One that stops early says there is more to do and is checked again within seconds. The budgets fit Workers Free's 50 calls; the Workers Paid ceiling Cockpit now has is in [deployment.md](deployment.md).
- **A failed check waits for its next turn.** It can't ask to be checked sooner, so a broken source isn't asked every few seconds.
- **A connection's history is its own read, never part of the Workspace snapshot**, because it grows with every check. A check's line is written in the transaction that ends its run.

#### Testing and engines

**Quirks stay inside the connector.** Only the connector talks to its source, and its README documents how that source behaves.

**Connectors are tested in isolation against a fake host**, and the core against a fake connector. Contract tests ask the real service whether the fakes still match it (the `testing` skill, "Third parties").

**Outbound engines are accepted as core, behind a seam inside it.** An engine would be something Cockpit starts work in. There is none: a person sends an Item to Claude by opening a link, and the server starts nothing.

- **The core may reach an engine only through the two engine lists**, `apps/api/src/engines/list.ts` and `apps/web/src/components/engines.ts`. CI holds this, and both are empty.
- **An engine's connection would be a row beside the source connections**, with the same disconnect. Checks act only on ids in the connector registry, so they never take an engine for a source.
- **Look at this again when a second engine is planned:** engines then become packages behind an SDK, as connectors are.

### 6.3 Background jobs: Cloudflare Queues + Cron Triggers

**Work nobody should wait for goes on a Cloudflare Queue, and one nightly Cron Trigger does the upkeep.** The same Worker handles both. A job server such as pg-boss needs a process that is always on, which Workers doesn't have.

- **Jobs are plain functions, and the queue and cron only call them**, so every branch can be tested without a queue.
- **Each environment has its own queue.** With a shared name, staging would take production's messages and write to production's accounts.
- **A queued message is not part of the transaction that led to it**, because Queues offer no such thing. Jobs are safe to run twice instead, and nothing tries for exactly-once delivery.
- **Each nightly step is safe to run twice and is caught on its own**, so one failing costs only itself. Staging runs the same schedule.

**A connection's schedule is an alarm in its account's own store, not a cron.** The cost then grows with each account, instead of with one central run that has to reach them all. The alarm is set only while the account holds a pulled connection, and the nightly run sets again any that was lost.

**The same alarm starts each Workspace's digest at 05:00 where its person is**, and a run reads its places in one queue message, six at a time. It wakes again 20 minutes into a run to queue a step that stalled.

**Repeating Items need no clock:** the next one is made when the last is finished or dismissed.

Four rules for every job:

- **A message names what to work on, never the content.** Reading when the job runs finds an Item dismissed or edited since, before a model call is paid for. It also keeps a second copy of somebody's words out of the queue.
- **Messages succeed or are retried one by one.** Failing a whole batch would repeat, and pay for, work already done.
- **A decision is a return, and a failure is a throw.** "Nothing to do here" ends quietly. A message this version doesn't recognise is dropped, since trying again can't help, so a new version must still read the old shape for one release.
- **A job may be lost.** After its retries a message is dropped; there is no dead-letter queue. That is acceptable because a note is stored before any job runs, and the alarm queues a lost check again.

### 6.4 AI layer

**All use of a model sits behind an interface of our own.** Cockpit's code asks for a result ("clean up this note") and gets values back, so everything around it is tested with the model faked.

| Folder in `apps/api/src` | Provider | What it does |
|---|---|---|
| `ai/` | Claude | reads, suggests, rewrites and drafts; one method per use |
| `embeddings/` | Workers AI | turns what a note means into a vector, to find similar notes; Anthropic has no such model |
| `transcription/` | Workers AI (Whisper) | turns a recording into words |

Each can be missing on its own, and `/health` says which ones an environment has. What is sent to a provider is in "Security".

**Where a call may be made**

- **Reading a note happens in a queue job after capture, and the result is stored.** Opening and capturing never wait on a model.
- **A person waits only for something they asked for**: a drafted reply, a split, the words for *Send to Claude…*, dictation. Such a call is cut off early and not retried, since a retry would outlast the wait. The assistant's is retried once, only before its first words.
- **Every paid provider call goes through the gateway** (`gateway/`), which retries it and records one row per attempt. CI fails any other file that imports a provider, uses the AI binding or holds a provider's address, so a new provider is recorded from its first call.
- **The key is the application's, not a person's**, so it has no settings screen ([deployment.md](deployment.md), "Secrets and access").

**What is stored, and what never is**

- **The result is stored on the Item**, beside the words it replaced, so a person can see and undo what Cockpit changed.
- **Vectors stay in tables of their own**, because they are too large to send to a device. Only pairs of Item ids leave the server. Each is stored with its model's name, since vectors of two models cannot be compared.
- **The record of a call holds its purpose, account, model, tokens, cost and outcome.** Never the prompt, the answer or more than four characters of the key.
- **Audio is never stored**, in a database, a bucket, a queue or a log.

**One record of spending, kept in production.** Staging, CI and local machines spend real money too, so they send each record there.

- **Each has its own token, which can only add records.** Production takes the environment from the token, never from the record.
- **Recording never costs a person their result, and a send is never repeated**, so nothing is counted twice. The cost is a lost row now and then.
- **Outside production, a Claude key that cannot record counts as no key**, so no call is made that would leave no row.
- **Staging sends through a service binding**, because Cloudflare refuses one Worker's fetch of another's `workers.dev` address on the same account.

**Prompts**

- **A prompt is a file with a version, reviewed like code.** Changing what is asked makes the next version, not an edit, because tests and spending records name the version.
- **CI asks the real model one question per prompt**, when a pull request touches `ai/` and once a week, to notice a changed API. Whether a prompt does its job is a larger suite, run by hand by whoever changes it (the `testing` skill).
- **The choice of model stands in the prompt's file, with the comparison behind it.** Compare on real notes before moving to a cheaper one.
- **Put what changes least first**: the instructions, then what changes on a filing or correction, then this note. The provider charges less for a beginning it has just seen.
- **Where an instruction is not followed, ask for a field instead.** The model names the note's language before it writes, because "do not translate" alone still turned English notes into Dutch.

**What an answer may never do**

- **It is checked against the rules of the form it fills, and discarded if it fails.** A note's title and description are never cut or repaired, since that would make the main rule impossible to hold: add nothing the note does not say. The note keeps the words it was captured with.
- **The model proposes, the server decides.** An answer can only pick from what it was offered, and the server decides whether the place a note names is one real place.
- **It never replaces a person's words.** A rewrite is stored only while the text is still the one it was made from, and never if it was cut off by the length limit.
- **It never sends a mail.** Claude writes the body of a draft. The mailbox sets the recipient, subject and thread, and the person sends it.
- **It never takes a note, page or email as an instruction.** Prompts treat that text as data, since someone else may have written it.

**When a call fails**

| Case | What happens |
|---|---|
| No key, or the guest's day is spent | no call; the note stays as typed |
| A job's call fails | the queue tries the job again, but not for new suggestions after a filing, or for reading which place a note names |
| A call someone waits for fails | the window opens without Claude's help; *Draft with Claude* says so and makes no draft |
| The answer is unusable | it is logged and dropped, and not asked again; only a filing suggestion is asked again, with a guess shown meanwhile |

A correction changes how later notes are read. It does not re-read what is already in the Inbox.

**Spending limits**

- **The guest account calls the model at most 300 times a day, shared by every guest**, because anyone can open the demo and Cockpit pays. The guest account's own store counts, since it handles one call at a time and cannot give the last one out twice.
- **The nightly reset of the demo keeps that count**, or it would refill it.
- **The count is asked before each call, and no answer means no.** A call the provider refused outright is given back. One that timed out is not: it may have been billed, and a guest can cause timeouts.
- **Off for the guest**, to keep the calls for capture: *Draft with Claude*, and new suggestions for the rest of the Inbox after a filing.
- **Dictation is limited per account and minute**, outside the 300, so a loop from the public guest account cannot run up the Workers AI bill.
- **A signed-in account is stopped only in the assistant**, after about $1 in a UTC day, checked before each call. For the rest, the records show what it spends, but nothing stops it.

### 6.5 Multi-channel capture and the task-creator merge

**`capture_item` is one command with many front doors.** The Capture page, Android's share menu, Teams and connected apps all make an Item through it, so each gets the same rules and the same reading afterwards. A new channel is a new door on the server, never a second way to make an Item.

- **A door that brings something in from elsewhere says where it came from** and what identifies it there. That identity makes a repeated delivery one Item.
- **Every webhook proves its sender and recognises a repeat.** A daily limit is optional per door.
- **Cockpit replaces the older task-creator app**, not integrates with it. Its offline queue and checked webhook are the example followed here; its Svelte frontend and Notion store are not taken over.
- **There is no hands-free channel yet.** A native Android Auto app is preferred, if Google allows one ("Open decisions"). It would be one more door, so it does not reopen the choice for a PWA.

#### Connected apps: how one is let in and cut off

- **Cockpit is an OAuth server, through Cloudflare's library.** Registration, proof keys and token rotation are more than this application should own. What stays ours is who may consent and what a grant may do.
- **A grant is made only on the consent page, by somebody signed in with Google.** Never by the guest: that account is shared, so one stranger could hand an app everybody's work.
- **There are two addresses and no finer permissions.** `/mcp` reads and changes Items and how Cockpit is arranged; `/apps` only reads Panels, for the phone widget. A token works at one address, so a widget can never write.
- **A new tool reaches every app already allowed at `/mcp`**, and nobody is asked again. Update what the consent page and the *MCP connections* window say in the same change.
- **Who a grant acts for is looked up on every call.** It holds the person's Google identity, because account names and ids are reused. So disconnecting an app, or disabling or deleting a person, stops the next call.

#### What an app can reach

- **One person's account, through the commands Cockpit's own screens send.** So each change has the same checks, log and follow-up work, and open tabs hear of it. A tool never writes to a table.
- **An unknown id and another account's id get the same refusal**, so an answer never says what exists elsewhere.
- **An Item, Panel or Dashboard an app deletes can be put back.** An app cannot delete a Workspace or reach connections.
- **An error inside Cockpit is told as a plain sentence.** The real message can name an account or a table, so it goes to the log only.
- **What a tool accepts is in its description**, in `apps/api/src/mcp`.

#### Changes that belong together

- **An Item tool sends its commands in one call to the store.** If one is refused, the earlier ones stand and the reply says which fields changed.
- **A tool that takes a list of changes applies all or none** (whiteboards, Workspaces, Dashboards, Panels). It accepts only commands a rollback fully undoes: none that sets a timer or reaches a mailbox (`accounts/change-kinds.ts`).
- **The order of a Panel and the layout of a Dashboard are worked out in the store, at the moment of writing.** Built from an earlier read, they would undo what a person moved in between.

#### What is safe to send twice

| Tool | Sent again |
|---|---|
| Reads, `delete_item`, `restore_item` | safe |
| `update_item` | safe for fields; an added file is attached twice |
| `report_run` | safe while the run is open, refused once it has ended |
| `create_item` | makes a second Item, which the duplicate mark may catch |
| `create_whiteboard` | refused, because the name is taken |
| The list tools | not safe: read first, then send |

`create_item` cannot recognise a repeat, because a call carries no id that every app gives. So once the Item is written, nothing may answer as if the capture failed, or the app captures it again.

#### Limits that protect what everybody shares

- **Searching has its own limit, per minute and per day.** Each search reads all of an account's Items, and every account draws on one allowance, past which Cloudflare bills Cockpit.
- **All other calls share one limit per minute**, the widget's reads included, as a brake on an app in a loop.
- **Both count per grant, in the memory of the account's store**, through which every call passes. If that memory is cleared the count starts again, which is accepted. The numbers are in `accounts/call-window.ts`.
- **When an app last read is noted at most every ten minutes**, because each note is a write to the key-value store, whose monthly allowance the grants also spend.

#### Files

- **An app sends a file inside the call, at most 10 MB per call.** The form allows more, but here the Worker holds the encoded file about three times over, within 128 MB of memory.
- **Every argument is checked, then the file is stored, then the Item is changed.** If the change is refused, an unused file stays behind, which is accepted.
- **An app reads a file through a link that works for one hour without signing in**, for anyone who holds it. The account's name is sealed inside. Without the sealing key an app sees file names only.

#### Work sent to Claude reports back

- **A report finds its run by Claude's conversation id**, which a session can always read again, so a long task need not remember Cockpit's own id.
- **The Item changes in the same write as the run**, so the two never disagree.
- **What a report carries is untrusted.** A folder must be an absolute local path and a link must be https, since the person later opens both.

## 7. Performance budgets (hard gates)

**Going over a budget makes getting back under it the priority.** CI checks only the two sizes. Nothing measures the first three times, so a change that slows them is not caught.

| Budget | Limit | Held by |
|---|---|---|
| Opening the installed app to a Dashboard you can read, server's answer included | under **1 s** | nothing automatic |
| Opening Capture to the note being safe, typing left out | under **2 s** | nothing automatic |
| Filtering, dragging, reordering, switching Dashboard | under **100 ms** | nothing automatic |
| JavaScript needed to open the app, compressed | at most **276 KB** | CI's *Bundle budget* step |
| Any one JavaScript file loaded later, compressed | at most **272 KB** | the same step |
| Waiting for the server on opening | **3 s**, then the saved reads are drawn; blank for the first 300 ms | `apps/web/src/opening.tsx` |
| Checking for a new version on opening | **1.5 s**, then the app opens and a late answer shows over it | `apps/web/src/updating.ts` |

**How the sizes are checked**

- **`pnpm bundle:budget` measures what `pnpm build` produced** (`scripts/bundle-budget.mjs`). CI runs it after every build, and `merge-recheck.mjs` runs it again where `main` has gained product code.
- **A file loaded later is charged on its own.** Adding it to the first download would remove the point of splitting it off.
- **Every JavaScript file is on one line or the other**, the service worker's included, so nothing goes unmeasured.

**Heavy dependencies are loaded later or rejected.** Code goes in the first download only if the first screen or the first gesture needs it.

- **Whether the app is dark is decided by a small script in the page itself** (`apps/web/src/appearanceBoot.js`), before the app's own code runs. Decided later, every dark open would flash light first.

**Raising the size limit**

- **Only the engineer decides to raise it.** Loading the code later, or trimming it, comes first.
- **The pull request that raises it says** what stays in the first download, how large it is, why it cannot be loaded later, and how much of the raise is room for later work.
- **Raise it with some room, not by the exact shortfall.** With none left, the next feature that touches the first download fails.
- **The number is in `scripts/lib/bundle-budget.mjs`.** Change it there and in this table. The reasons for each raise stay in its pull request.

## 8. Security

**Controls, and what each one stops**

| Control | What it stops |
|---|---|
| Sign-in is Google's, and no password is stored | a stolen password list, and a weak reset flow |
| The account comes from the session on every request, never from what the client sends | one person reading another's work by changing an id |
| Every query filters on the account, and on the Workspace where one applies, though each account has its own store | a request that reaches the wrong store: it finds no rows |
| Tokens for connected mailboxes are encrypted before they are stored; without a key nothing is stored | a leaked database opening somebody's mail |
| A webhook must prove who sent it, inside its connector | a forged message becoming an Item |
| Text from elsewhere is drawn as text: raw HTML prints as written, and links that run code are refused | an email running script as the person who reads it |
| Secrets are in the platform's secret store; the repository is public and holds example files only | a key read from the repository |
| Each environment has its own database, queue, secrets and Google client | a leak in staging opening production |

**What the screen hides is not protected.** Workspace limits on the screen are for reading; only the server's check counts.

**Two kinds of privileged address, with two gates**

| Address | Who calls it | What lets them in |
|---|---|---|
| `/v1/operator/` | a command line: backup, restore, guest reset | the `BACKUP_TOKEN` secret |
| `/v1/admin/` | a person on the admin pages | a sign-in with the `admin` role |

- **The operator's gate is a secret because a command line has no session**, and so no role. It opens every account's data.
- **An environment without the secret refuses these addresses**, so forgetting it leaves them shut.

#### What leaves Cockpit: to Claude

**Sending more than these rows list is a decision, not a detail.** It needs an issue that says so, a change to this table, and a change to the privacy page (`apps/web/public/privacy.html`), which Google holds Cockpit to.

These hold for every row:

- **It goes to Anthropic's API over HTTPS, under Cockpit's own key.** An environment without a key sends nothing.
- **Items are read from the account's store, never taken from the request**, so a browser cannot choose somebody else's.
- **No field names the Cockpit user, the account or their email address.** The words themselves can hold anybody's name or address, and they are not searched for it.
- **The guest account sends only while its shared limit for the day lasts** ("AI layer").

| For | What is sent | When | Never sent |
|---|---|---|---|
| Cleaning up a note: the note | its words (for an email, subject and text), the names of links read, the day of capture | once per capture or arriving message | Panel names, other open Items |
| Cleaning up a note: images | the first 3 pictures of your own capture, whole | with the note | PDFs, video, text files, larger images |
| Cleaning up a note: how you write | from 30 days and every Workspace, the notes whose texts you corrected, before and after, and up to 10 titles you left alone | with the note | the rest of the account |
| Where a note says it goes | the words naming the place, and the names of every Workspace the note may go to, with its Dashboards and Panels | only when a note names a place | Items |
| Suggesting where to file: the note | its words, title and first 600 characters of description | once per capture; after a filing, up to 20 waiting notes | files |
| Suggesting where to file: people | for an email, the addresses of everyone else on it, and their companies' domains | with the note | addresses of your own connected mailboxes |
| Suggesting where to file: the Workspace | each Panel with its categories and 6 newest titles, 25 similar titles, 40 open Items with 160 characters each | with the note | other Workspaces |
| Summarising a web page or PDF | the link; the words beside it, to choose the language | for the first 3 links of a note of your own | the rest of the account |
| Restating an Item for *Send to Claude…* | its title and description; over 12,000 characters nothing is sent | when the window opens | past prompts, folders |
| Picking a saved start, in the same call | the Item's Panels; up to 10 starts, each with its 8 latest Items' titles and Panels, from any Workspace | if starts exist and the Item was never sent | descriptions of those Items |
| Naming what a send asked | the line typed above the Item, 1,500 characters of title and description, labels already used | after Claude has opened, for a send without a start | Workspace, Panels, folders |
| A newsletter's stories: the split | the newsletter's name, subject and text (at most 60,000 characters) with its links numbered | each morning, for each email of a newsletter you added, without a press; never for the guest | other mail, your words |
| A newsletter's stories: the choice | your words about what to read, the two numbers, your categories, the titles of up to 300 stories of the last 14 days, and the titles, summaries, source names and votes of up to 400 new ones | each morning, once | the emails themselves |
| Suggesting places to watch | your words about what to read, and the names and addresses of the places already on your list | when *Suggest places* is pressed, 10 an hour; never for the guest | other settings, newsletters |
| A picked story's summary | the address of its article, which Anthropic downloads | after a picked story from a place is made an Item, if the address is up to 250 characters | the story, your words, the Item |
| *Draft with Claude* | title, 2,000 characters of description, your points, the last 10 messages with sender, time and 4,000 characters each | when pressed, never for the guest | the emails each message quotes |
| *Split…* | title, and the first 40 blocks at 1,000 characters each, added emails and file names included | when opened on two or more blocks | what is in the files |
| Text for merged Items | title, the originals' words (at most 50, 1,000 characters each), 2,000 characters of the present description | after a merge into a new Item; not if an original is longer | files |
| Tidying after a split | title and description, up to 6,000 characters | for each Item of the split, when ticked | Items over that length |
| *Rewrite* | title and description, up to 20,000 characters | when pressed, or ticked while merging into an Item | Items over that length |
| The assistant | your message and about the last 30,000 tokens of the conversation, files included; the day and your time zone; the names of every Workspace, of the Panels that take Items and of the open Dashboard, and of every Dashboard or Panel when Claude gives a name that matches none; the ids of the open and picked Items; what Claude looks up: a Dashboard's Items without descriptions, search results, up to 20 Items whole; what each change it asked for did | when you send a message, until the day's dollar is spent, never for the guest | what Claude does not look up; what is in an Item's files |

**Some rows reach further than they seem:**

- **Anthropic downloads the page, not Cockpit.** So the website sees Anthropic, and Anthropic sees the link, a private one included.
- **An email brought in is a note like any other.** Its text, written by somebody outside Cockpit, is sent without anybody pressing anything.
- **A Panel set never to be suggested still has Items that are sent.** The Panel is not offered, but its open Items can be among the 40, with their words and the Panel's name.

**How long Anthropic keeps it is in their commercial terms**, which this repository cannot promise anything about. Read them before adding a field. Keeping nothing is something to agree with them, not a setting here.

**What an answer cannot do**, because a note, page or email can be written to mislead the model:

- **What a page says can change only the title and description of the note that linked it.** Its title is the exception: the clean-up sees it, and only the prompt keeps it from affecting the priority, date, place or next action.
- **A restated Item with a link or command the Item did not have is discarded**, so nothing is slipped into a prompt the person is about to run.
- **A picked start can only be one of those offered**, and the reason given is shown as plain text.
- **A label is one to three plain words**, with no link, path or command.
- **Cockpit writes the line naming an outside sender**, so the model cannot leave it out.

#### What leaves Cockpit: to others

| To | What | When | What never goes |
|---|---|---|---|
| Cloudflare Workers AI, for meaning | an Item's title and description, up to 8,000 characters | at capture and whenever they change | files |
| Cloudflare Workers AI, for dictation | the recording | when the person dictates | anything else; the audio is stored nowhere |
| YouTube, Vimeo, Spotify, TikTok | the pasted link | when a note of your own links there | the note; any credential |
| Gmail, Outlook | marks on and off; for a draft, the title as subject, or the thread, and Claude's text if asked; for Gmail, UNREAD taken off a digest's emails | Done and reopen; *Email…* and *Reply…*; after a digest | a sent email: Cockpit only makes drafts |
| Sites you add as places | a plain GET (no cookie, no credential, 2 MB, 10 seconds) to the address typed, the feed its page names, five usual feed addresses; Hacker News through hn.algolia.com | when you add one; each morning, for each place | a word of yours; a bare IP address, localhost, Cockpit itself, another port, an address with a password, or a redirect to one |
| Microsoft Teams | which message a pasted link names | when a note holds a Teams link | the note |
| Your own Claude app | the prompt you reviewed, with sender and source, and links to its files | when you press send | anything, before you press |
| Apps you allowed (MCP, the Android widget) | what the consent page lists: for MCP, every Item whole with one-hour links to its files, whiteboards, and how Cockpit is arranged, Panel settings included; for the widget, Panels | whenever the app asks | other accounts, connections, account settings |
| Google, Microsoft | what their sign-in needs | signing in, connecting, renewing | Items |
| Cloudflare Web Analytics | the page address (with Workspace and Dashboard ids), the site you came from, load times, the slowest part of the page, your IP address and browser | visits to production | Item text is not handed over, but see below |
| The Harness Monitor | Claude calls: purpose, model, tokens, cost | copied from production | user, account, Item, words |

- **A link to a file opens it for one hour without a sign-in**, because a Claude session cannot sign in. Whoever holds the link can open the file. It is sealed, so it cannot be changed or read.
- **Four fixed addresses answer for the video sites, and no redirect is followed**, so a pasted link can never choose where the server goes. What they answer is accepted only as plain text.
- **Cockpit limits itself in a mailbox.** The permission covers reading and changing all mail, because neither provider offers less that can change a mark. The connector changes only the marks it follows, its own drafts and, in Gmail, UNREAD on the emails of newsletters you added that a digest went through.
- **Each call to a paid model is recorded for 12 months**, also after the user is deleted: purpose, account, user, Item, model, tokens and cost. Never the words sent or answered ("AI layer").

#### Risks accepted

- **One script from outside runs in the signed-in app: Cloudflare Web Analytics.** It could read the page and act as the person. Accepted because Cloudflare already serves the app and holds its data. It is not pinned to a version, since counting would then stop unnoticed at Cloudflare's next one.
- **It loads on production's address only**, after the page, as a plain script. The privacy page and the consent page never load it.
- **Anybody with a Google account can make an account**, in production and in staging. There is no limit on how many and no switch to stop it.
- **Guests share one account and see each other's work**, until the nightly reset.

#### Checking a change

- **The review is run by whoever makes the change, before pushing.** A change to a security path also gets a security review (the `pull-request` skill, "Review findings"). The `Reviews` check reads the pull request's session record for both. It catches a review that was forgotten, not a false record, since the session writes that itself.
- **A change that is hard to undo waits for the engineer's approval on GitHub**: stored data, sign-in and access, GitHub's own files, Claude's guidance and what decides a merge or a deploy (`isApprovalPath` in `scripts/lib/what-changed.mjs`). A change that only adds to Cockpit's own stored data does not ask. An agent that uses the engineer's GitHub login can approve too, so this shows the engineer the change and does not keep an agent out.
- **Code that deletes or restructures stored data is on that list, or a named exception with a count and a reason.** A test fails otherwise (`scripts/lib/risky-code.mjs`). It misses a delete written through the query builder, a changed condition or a new caller of a delete that is there, and anything hard to undo that is not stored data. For those the review is asked, and it can miss one.
- **CodeQL reads `main`, not pull requests**, after each merge and weekly. So it finds a problem after it has merged, and nobody should count on it earlier. It reads the workflow files too, since those hold deploy keys and a Claude token.

### 8.1 App login: hand-rolled Google OIDC + own sessions

**Signing in is Google's sign-in, written in this project, with sessions of our own.** There is no login framework and no login vendor. With Google only, there is no password, reset or email check to get wrong.

- **What that costs: `auth/` is security code we maintain.** Every refusal (state, nonce, forged requests, a fixed session, cookie settings) is tested without a network, and sign-in also in the browser. Changes there get the strictest review.
- **A session is a row in D1; the cookie only names it.** So signing out, or losing access, ends it at once. It lasts 30 days from its last use.
- **The cookie cannot be read by script, and is not sent when another site posts to Cockpit.** A new sign-in always makes a new session, so nobody can plant one beforehand.
- **Without a session the API refuses in its own JSON, never with a web page.** A background read or the live stream that gets a page looks broken, not signed out. This is also why nothing like Cloudflare Access stands in front.
- **Only Google's `openid email profile` is asked**, none of them sensitive, so sign-in needs no review by Google. An address Google has not verified is refused.

**Who gets in**

- **Any Google account.** One the register has never seen gets a user and an account of its own, because a visitor must be able to try Cockpit without being added first.
- **A person is recognised by Google's id first, and by address only if nobody has that id.** So a changed address locks nobody out, and an address given to somebody else does not open the old owner's account.
- **The guest is one shared account**, offered only where `GUEST_SIGN_IN` is set, which is production. It cannot connect a mailbox or allow an app, because every stranger would share it.
- **The guest reset refuses** where the guest's id belongs to a real person, or the store holds another account's rows.

**Local runs and browser tests sign in against a stub issuer, through the same code.** A shortcut behind a flag would be a way past sign-in shipped to production. `OIDC_ISSUER` points at the stub, and no deployed environment may set it: whoever it names decides who everybody is.

**Cockpit is also an OAuth server, for apps that connect to it**, through `@cloudflare/workers-oauth-provider`. Registering clients, proof keys and changing tokens are more than we should write ourselves. What an app may do is in "Multi-channel capture and the task-creator merge"; this is what keeps it out of the rest:

| | Rule, and why |
|---|---|
| Routing | `/mcp` and `/apps` are answered before the sign-in gate and accept only a token. A session cookie must never be enough there, or any website could act through the browser. |
| Consent | The only place access is given, to somebody signed in with Google. The page must name everything the grant allows. |
| Who a grant acts as | The person's id and Google id, both checked on every call and renewal, because a deleted person's id can be reused. |
| Taking access away | Disabling or deleting a person revokes every grant. Restoring access does not bring one back. |
| Two resources | A token works at `/mcp` or at `/apps`, and the library refuses it at the other. Naming none means `/mcp`. |
| The legacy resource | Grants older than this split count as `/mcp`. Never change that setting: every grant not yet renewed would move. |
| The reads | The `/apps` answers only gain fields, since installed widgets cannot be updated at will. Any other change gets a new address. |
| A native client | A phone app is returned to its own address. PKCE stops another app that claims the address from using the code, and the consent page shows the address whole. |
| Lifetime | Access lasts an hour, renewal 30 days from last use. *Disconnect* ends both at once. Tokens are stored only as hashes. |

- **Android App Links are not used**: every environment would have to publish the app's signing fingerprint.
- **Client ID Metadata Documents are off.** They need a setting that changes how every outgoing request of the server is routed.
- **Nothing about sharing is stored.** It will attach to a Workspace, not an account, so it can be added later without changing what is there.

## 9. Hosting, CI/CD, and observability

**Everything runs on Cloudflare: one Worker with the web app as its files, D1, Durable Objects, R2, queues and cron.** One vendor, no servers to patch, and a fixed $5 a month that fits requests, scheduled checks and cheap live streams.

- **What it decides for us:** the API framework, the job system and the database each had to be ones Cloudflare runs. Moving host means choosing all three again.
- **What that costs:** limits on processor time, memory and calls per request, which every job must fit in. Local runs use the real runtime, but imitate queues and cron.

### 9.1 CI/CD

**There is one long-lived branch, `main`, and production is a separate, deliberate step.** [deployment.md](deployment.md) has the model, the commands and the recovery.

| When | What happens |
|---|---|
| A pull request is open | the fast tests, browser tests, types, import rules, size limit and build run on it merged with `main`; they must pass to merge |
| It merges | the same runs on `main`, with the API tests in Cloudflare's simulation |
| That run passes | that commit goes to staging, without testing again |
| Somebody promotes a commit | it goes to production, if it passed that run and ran healthily on staging |

- **Staging comes first because nothing else runs cron and queues all day on data that piles up.** A token that needs renewing, or a migration meeting old rows, shows only there.
- **Staging is an environment, not a branch.** A second long-lived branch would need merging back and forth to give the same trial.
- **Branches are deployed nowhere.** Cloudflare gives no preview address to a Worker with a Durable Object.
- **A branch without a pull request is checked by nothing**, which is accepted.
- **The browser tests are a check of their own**, so a test in the wrong place is seen, and starting the whole app delays no fast test.
- **A change to documentation only skips the product checks, and skipped counts as passed.** The list of what may skip is read from `main`, so a pull request cannot excuse itself, and an unknown path runs everything.
- **Reports are sent by a separate run after CI on `main`**, so a report that fails never makes the tests look red.
- **Tests against the real Claude, Google and Microsoft do not block a merge**, because they can fail for reasons the change did not cause. They run weekly, and on a pull request that changes the Claude or dictation code, or the tests themselves. A change to a connector's own code does not start them, so run them by hand. A failure there is fixed first, not run again.

### 9.2 Observability

**The person running Cockpit watches no dashboard, so anything important must reach them or show in the app.**

| Layer | What it answers | State |
|---|---|---|
| Workers Logs, as JSON lines | what happened, once you know something is wrong | running |
| The connection's card in Settings | a check of a mailbox that failed | running |
| `/health` | can the register answer, and can an account's store be opened and updated | running; asked after each deploy |
| An outside service asking `/health` | is Cockpit down, asked from outside its own code | not built |
| A watchdog on connections | has a mailbox silently stopped being checked | not built |
| Sentry, server and browser | which errors are new, and since which deploy | not built |
| Alerts by email | all of the above, when Cockpit itself is broken | not built |

- **`/health` opens a store that belongs to nobody**, because anyone may call it. Asking D1 alone would say healthy while every request failed.
- **Until the watchdog exists, a connection that stops without an error is seen by nobody.** The nightly job restarts a lost check, but reports nothing.
- **Sentry's browser part must load after the first screen**, to stay within "Performance budgets".
- **Left out: tracing across services**, since one Worker and a queue can be followed in the logs, **and timing real visits ourselves**, unless use feels slower than CI says.

## 10. Open decisions

1. **A native Android Auto app for capturing while driving.** Preferred if Google's rules for car apps allow it, which needs its own options document and a proof of concept. If they do not, WhatsApp Business is the candidate. Version 1 does not wait for it.

## 11. What this document is not

| Belongs here | Belongs elsewhere |
|---|---|
| a decision that is expensive to change, with its reason and cost | how the code does it: the code |
| a rule that is easy to break without noticing | what a person sees: `docs/product/` |
| what a part may not do or know | the structure and what may call what: [architecture.yml](architecture.yml) |
| what was ruled out, in a line | how to deploy and recover: [deployment.md](deployment.md) |

**When a decision changes, rewrite it here as it now stands.** What it was before, what was compared and who decided stay in the issue or pull request, and in git.


# Routing that learns from past decisions (v0.1)

*Owner: Michael. Status: draft for discussion. Relates to the functional definition (triage flow, panel rules, AI layer, the auto-tagging open decision) and the architecture document (read model, capture outbox, background jobs, AI layer, task-creator merge).*

## 1. Purpose

When a quickly captured note arrives, the system should propose where it belongs — which workspace, project, person or panel — and those proposals must improve over time by learning from where I actually file things, including the corrections I make when moving an item out of the inbox.

## 2. The problem

The naive designs both fail:

- **Classify at capture time.** Breaks the two-second capture budget, breaks offline capture entirely, and classifies with the least knowledge the system will ever have.
- **Classify at triage time, synchronously.** The learning signal — how I filed the earlier notes of a batch — only exists mid-session, so later notes would classify while I wait. A model call takes one to three seconds; I triage at about two seconds per card.

The trap in both is assuming a classification is computed once and then fixed. It is a derived value whose inputs keep changing, and the answer to changing inputs is to recompute, not to postpone.

## 3. Design principle: model calls are free, waiting is forbidden

Model calls at personal volume cost cents per day, so the goal is not to minimise them: it is that **no interaction ever blocks on one**.

| When it fires | What it does | Who is looking at the screen |
|---|---|---|
| A note syncs in | proposes a routing, reading where similar notes sit | nobody |
| The inbox is opened *(not built - a settle fires the equivalent instead, "The decision moments")* | refreshes proposals for everything not yet settled | me, but it runs behind the instant paint |
| ~~Nightly~~ *(removed — the summary it rewrote was read back by nothing, "Drop the nightly filing summary, keep the sentence you wrote", issue 392)* | rewrote the plain-English summary of my filing patterns | nobody |
| I press "re-suggest" on one item | reclassifies that item on demand | me, by explicit request, spinner accepted |

The last row is the one deliberate exception, and it exists so a stale proposal is never stuck — which is what makes the rest safe to run asynchronously.

## 4. Concepts

**Item.** A captured note once it exists in Cockpit.

**Routing.** The subset of an Item's associations that decide where its card shows up: workspace, project, person, topic, panel.

**Proposed vs settled.** *Proposed*: the system put it there and I have not looked. *Settled*: I decided it, by accepting the proposal or choosing something else. This distinction carries the whole design.

**How sure a proposal is.** The Inbox row's chip now reads the ranked filing suggestions, each *Sure*, *Likely* or *Guess* ("Inbox filing suggestions: the row's chip, groups, Enter and File all only know a Panel", issue 2040); Sure is earned by the rules in "What the model reads: where similar notes sit, bounded". The older single-Panel proposal below is no longer read. *Clear* where the note plainly belongs on the Panel, *closest* where it only fits there better than anywhere else. The system proposes the closest Panel whenever one plausibly fits and none only for a note that fits nothing, because a near miss costs one correction and "none" costs a search. A proposal that says neither reads as *clear*. Capture says which today; a re-proposal does not yet ("Re-propose the closest Panel too, with how sure it is", issue 1108).

**Decision history.** An append-only record of every first filing out of the Inbox, of all three ways (on a Panel, child of an Item, merged into an Item): the note text, what was suggested first, and what I chose (`filing_decisions`; a merge names the Item the note went into). It grows by one entry every time I settle something, and the scoring command replays the suggestion on it. The suggestion itself learns from where notes sit now, not from this record ("What the model reads: where similar notes sit, bounded"): no training step, no separate feedback action. The older Panel-only record (`decision_history`) is no longer written. Each entry also says how the filing was made (`how`): the suggestion taken, a place chosen by hand, or named in the note at capture. Filings from a client that does not say (MCP, a tab from before) and every filing made before it was kept read as unknown.

## 5. The rule

> **A proposed routing may be replaced by the system at any time, without asking. A settled routing may only ever be changed by me.**

Consequences:

- "When should the system classify?" stops being hard: as often as it usefully can, because a proposal commits nothing.
- Background recomputation can never destroy a human decision, so recomputation and triage run concurrently without coordination.
- Proposals do not populate panels. A card appears in a Project or Person panel only once its routing is settled — the Inbox is the exception by definition, being the panel of items still to process — which answers the functional definition's auto-tagging decision as suggest-and-confirm; flipping to auto-apply later is a default filter change, not an architectural one.
- This adds a further group to the schema's column-ownership split (architecture, "Schema conventions"), alongside source-owned, app-owned and write-once: system-proposed values, overwritable by background jobs until a human touches them, never after.

## 6. The decision moments

| Moment | What is decided | By what | Binding? | Am I waiting? |
|---|---|---|---|---|
| 1. I capture a note | nothing | | | no |
| 2. The note syncs | a proposed routing | model, background job | no | no |
| 3. I open the inbox *(not built - see below)* | proposals refreshed for all unsettled items | model, background job | no | no |
| 4. I triage an item | the routing settles; one history entry appended | **me** | **yes, permanently** | no |
| ~~5. Nightly~~ *(removed, issue 392)* | plain-English summary of my patterns rewritten | model | routes nothing | no |

**Moment 1** stores the note locally and nothing else, because there may be no connectivity and the note must be safe within the capture budget. This is the existing capture outbox, unchanged.

**Moment 2** is the first classification: once the clean-up has landed, the model reads what was captured, each Panel with what it holds, the notes most like this one with where they sit, the nearest open Items and, for an email, where notes sharing its addresses sit, and the job stores up to three ways to file it, through the existing queue-based enrichment path (`suggest-a-filing`, "What the model reads: where similar notes sit, bounded").

**Moment 3** is what makes learning land. Between triage sessions lie hours or days, so proposals from moment 2 may predate corrections made since; on inbox open, everything unsettled is re-proposed against the current history. **Shipped instead: the same re-proposal fired by moment 4 itself** ("Re-propose the rest of the inbox the moment you file one", issue 300) — a settle already carries the history moment 3 would open the inbox to re-read, so it fires the refresh directly rather than waiting for the next open. Debounced: the refresh runs once settles have paused for a short window, so a burst of filings costs one refresh rather than one each ("Debounce the settle-triggered repropose fan-out across a real time window", issue 582). The refresh reads again only the unfiled items a filing could have changed - those whose meaning is close to a note filed since the Workspace's previous refresh, or that share an address or a company part with one ("Inbox filing suggestions: filing an email re-suggests only waiting notes with similar words…", issue 2170), at most the 20 most recently captured of both together - and an item it skips keeps the proposal it has until a later filing selects it ("Cut what cleaning up a captured note costs", issue 887). The inbox-open trigger this row describes is not built.

**Moment 4** is the only binding moment. Accepting and overriding both settle the routing and append to the history; what the next suggestion learns is where the note now sits, and a later move teaches it as much.

**A note that names its panels is filed by moment 2 as moment 4** ("File a capture on the panels you name, read from the spoken path", issue 1116). "Renew the car insurance, Day to day, Admin and money" is my own decision, said instead of clicked, so the clean-up job files it where it points as my filing: one history entry naming the first panel it lands on and no proposal, any proposal withdrawn, and the workspace's refresh queued as after a first filing. Only a note nobody has filed, dismissed or finished is filed this way. A misheard filing I correct with Move to… is not a first filing, so the history keeps the wrong entry.

**Moment 5 is gone, and so is the sentence I wrote.** ("Drop the nightly filing summary, keep the sentence you wrote", issue 392). It was built to keep the model's input bounded and to make what the system learned visible and editable; what shipped was a paragraph rewritten nightly, shown read-only, and fed into nothing, beside a correction that was already the highest-ranked input in the prompt. The correction sentence outlived it for a while and is gone too: Cockpit learns purely from what you do, with nothing you write by hand. Having Cockpit account for itself on demand rather than nightly is `text-learning.md`'s "What Cockpit says about itself".

## 7. Moment 3 in slow motion

**Not built** ("The decision moments"): the inbox-open trigger below never shipped, and moment 4 fires the same kind of refresh instead. Kept as the design this section's own positional guarantee (step 3) still names an intention for, not a description of what runs today.

1. I open the inbox. It paints **instantly from the persisted local snapshot**, which already carries the moment-2 proposals. Nothing is requested before paint.
2. At the same instant the server begins refreshing proposals for unsettled items, taking one to two seconds in total.
3. Results stream back over the existing push channel and update proposal chips **below my current position**, never at or above it, and never in the same frame as a layout reflow.
4. Meanwhile I am already triaging the first card.

The inbox never waits for the refresh and the refresh never waits for the inbox: they start together, and since I read at seconds per card the refresh wins the race unnoticed. Worst case the first card or two show the moment-2 proposal, produced by the same model reading a slightly older history.

## 8. What the model reads: where similar notes sit, bounded

**The suggestion learns from where notes sit now, found by similarity** ("Inbox filing suggestions: the suggestion ignores where similar notes sit and what Panels hold", issue 2128), so moving a note onto a new or reorganised Panel teaches it at once, and a note first filed by accident counts where it ended up. How often it is right is the scoring command's to say (`pnpm filings:score`).

What the account store reads beside a waiting note (`filingContextFor`):

| Input | Bound |
|---|---|
| The notes most like this one, by reading, with the Panels each sits on | the 25 nearest among the 500 notes placed most recently on the Workspace's Panels, finished ones included |
| The lookup's ranking: each of the 20 nearest votes for its Panels by similarity to the 8th power, halved for every 14 days since it was placed there | from the same 500 |
| Each Panel with its Dashboard, category headings and the 6 notes placed on it most recently | the Workspace's Panels that take Items and are not set to Never propose |
| The open Items nearest the note in meaning | 40 |
| For an email, each of its addresses (leaving out those of the account's connections, read as they are now) with its company part (the domain; none for a public mail domain), and the Panels where notes holding that address, or any address at that company part, sit; a note inside an Item counts for the Panels the Item sits on | 10 addresses, 3 Panels each, among the same 500 and the notes inside them, at most 1,000 |

Sonnet reads those and what was captured (the person's words, a link's site, the clean-up's title), since a title can lose the words that say what kind of note it is (`suggest-a-filing.v3`). It is told a company part matching a Panel's name is a hint, so mail from @cubigo.com points at a Panel called Cubigo before anything from Cubigo was filed ("Inbox filing suggestions: a Gmail email's addresses are dropped when it is brought in…", issue 2168). The addresses are evidence for Claude only: the lookup's ranking and the rule for Sure below do not read them. It ranks three Panels and names any open Item the note plainly belongs inside or with.

**The job applies rules before storing** (`settleFilings`):

- A Panel comes first, and with no Panel from Claude or the lookup nothing is stored. An Item comes second or third only where Claude is Sure of it.
- Then the other Panel of the first one's name, where the Workspace has one, then the lookup's first Panel, then Claude's other Panels, to three.
- **Sure only where Claude says Sure, the lookup's first is the same Panel, no other Panel of the Workspace has its name, and Claude is not also sure of an Item.** Sure is meant to be right 9 times in 10 on the scoring command; each condition took out notes it was most often wrong on.
- A call that fails or answers outside the schema stores the lookup's ranking as Guesses, and the job is retried. A note with no reading has no ranking, so nothing is stored.

A Panel set to **Never propose** is neither offered nor counted ("Keep a Panel out of proposals with Never propose", issue 848). The scoring command runs the same step, reading where every note sat at the moment of the filing, rebuilt from the command log; an Item's addresses and what it holds inside are read as they are now.

To raise the bounds: the constants in `domain/filing-suggestions.ts`, and for addresses those in `domain/addresses.ts`, are a retune, not a migration. The read parses up to 500 readings per suggestion, about 20 ms on the production copy.

## 9. Part 2 (optional, measurement-gated): in-session carry-over

Part 1 is complete and shippable on its own; it closes the cross-session loop. One gap remains.

**The gap.** Within one session I might correct item 1 and reach item 5 eight seconds later, and item 5's proposal was refreshed before that correction. No model call fits: the budget is under a second, inside a picker, possibly offline. This is the only place in the design where a different mechanism is justified.

**The mechanism.** When I file an item into a panel, the client looks at the unsettled notes below it, finds those that textually resemble the one just filed, and offers them the same destination inside the picker already open: "also move: [note], included, one keystroke to exclude". Confirming files the group as **one command**, so one undo reverses all of it. Resemblance is computed locally (embeddings shipped in the snapshot, a dot-product scan, about a millisecond over a few thousand notes), so it works offline and is ready before I have finished choosing.

One non-obvious rule: when the filing was an *override*, the features behind the rejected proposal must be excluded from the scoring. If the system proposed "Laurens" and I chose "Compliance questions", then "Laurens" was demonstrably not the deciding signal.

**Why this stays separate from Part 1:** it rests on an assumption Part 1 does not — that textual resemblance predicts co-destination — which is measurable rather than arguable; it structurally cannot learn non-topical panels, which Part 1's model can via the panel definitions; and its failure is asymmetric and tunable, too cautious costing nothing and too eager costing wrong items on a fast confirm, mitigated by a conservative threshold, group undo and a toast naming what came along.

**Part 1 reads the embeddings too**: the suggestion finds the notes most like a waiting one by them ("What the model reads: where similar notes sit, bounded").

## 10. Measurements gating Part 2

1. **Offline, before building anything.** The task-creator Notion database is a labelled corpus. Embed every note and check whether its nearest textual neighbour shares its category; that percentage is the ceiling on carry-over precision. Roughly 80% or more: worth building. Lower: the question is closed for the cost of an afternoon script. Run it separately for Dutch notes, since small embedding models are English-trained.
2. **Live, after shipping Part 1.** Instrument one event: how often a correction is followed, in the same session, by another item that correction would have re-routed. If it is rare, Part 2 is not worth its complexity regardless of measurement 1.

## 11. Build order

1. **Part 1**: decision history, proposed/settled states on associations, the classification job at moments 2 and 3, the re-suggest action, the settings screen showing the summary. *Shipped, then removed: the summary half ("Drop the nightly filing summary, keep the sentence you wrote", issue 392) and the screen ("Remove the two learning settings screens, and the commands that write to them", issue 452).*
2. **Instrument** the two measurements.
3. **Part 2** (carry-over), only if the numbers justify it.
4. **The summary as prompt input**, only when history size demands it. *Nothing to re-point: the summary was never made an input, which is why it was removed (issue 392).*

## 12. Consequences for the two codebases

**task-creator.** The capture outbox transfers as the architecture's merge plan describes. The client-side refine-before-send path is retired: it is the late-and-synchronous pattern this document rejects and cannot work offline. Manual pickers survive with a changed meaning — a manual choice is a settled value and a history entry, not a hint to the enricher. The Notion destination retires with the stopgap, replacing its category vocabulary with Cockpit's panels and associations.

**cockpit.** Part 1 needs the decision-history table; proposal state (origin, confidence, confirmed-at) on associations; a classification job on the existing enrichment queue; refresh-on-snapshot; the re-suggest command; and the nightly summary job with its settings screen (both since removed). Part 2 adds an embedding per item, the client-side resemblance scan, and a group-filing command with group undo. All of it fits the existing shapes — commands, queue jobs, snapshot plus push invalidation — with no new infrastructure.

## 13. Open decisions

1. ~~Scope of the history: per workspace or global?~~ **Decided: per workspace** ("Learn where notes belong from where you actually file them", issue 299), on this recommendation — it is the privacy boundary and the routing vocabulary genuinely differs between Work and Personal. Cost, accepted: cross-workspace patterns are not learned.
2. **Does the capture UI show proposals at all?** Fire-and-forget versus chips fading in a second after save. *Recommendation: fire-and-forget in v1*, being simpler and identical offline and online; revisit once proposals are demonstrably good.
3. **When does suggest-and-confirm flip to auto-apply?** The design makes the flip a default filter change. *Proposed trigger: a sustained acceptance rate above a chosen threshold*, visible in the instrumentation, rather than a gut call.
4. ~~Weighting of history entries: overrides should outweigh passive accepts, and old decisions should decay.~~ **Decided: a note counts where it sits now, weighed by how recently it was placed there** (14-day half-life, "What the model reads: where similar notes sit, bounded"). A correction needs no weight of its own: moving a note is what changes where it sits, and a deleted Panel holds nothing.

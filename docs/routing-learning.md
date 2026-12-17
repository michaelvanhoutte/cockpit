# How Cockpit learns where a note belongs

Cockpit suggests up to three ways to file each note waiting in the Inbox, based on where you keep similar notes now. Titles and descriptions are learned separately, in [text-learning.md](text-learning.md). What the Inbox shows is in [product/inbox.md](product/inbox.md).

## The rule

> **Cockpit may replace what it proposed at any time. What you settled only you can change.**

A *proposed* filing is Cockpit's, and you have not acted on it. A *settled* one is your decision, whether you took the suggestion or not. So:

- Suggestions can be worked out again in the background as often as is useful.
- A suggested note does not appear on the Panel until you file it.
- You never wait for a model call.

## The decision moments

| Moment | What happens |
|---|---|
| 1. You capture a note | It is stored and nothing is decided, so capture is quick and works offline. |
| 2. The note reaches the server | A background job cleans it up and suggests ways to file it. |
| 3. You open the Inbox | Nothing; see "Moment 3 in slow motion". |
| 4. You file a note | The filing is settled and recorded, and other waiting notes are looked at again. |

**A note that names its Panels is filed at moment 2, as your own filing.** "Renew the car insurance, Admin and money" is your decision, said instead of clicked.

**Looking again after a filing** (`reproposePanels` in `apps/api/src/jobs/enrichment.ts`):

- It waits until you pause, so a burst of filings costs one refresh.
- It reads at most 20 notes, and only those the filing could have changed: close in meaning, or sharing an address or company. The others keep their suggestion.
- It never touches titles or descriptions, since nobody asked for new wording.

## Moment 3 in slow motion

Not built: the refresh after each filing does this work. If one is added, the Inbox must paint from what the browser already holds and never wait for it.

## What the model reads: where similar notes sit, bounded

**It learns from where notes sit now, not from past decisions.** Moving a note to a new Panel teaches it at once, and a note first filed by accident counts where it ended up.

| What is read beside the waiting note | Why |
|---|---|
| The notes most like it in meaning, finished ones included, with their Panels | The main evidence. |
| Each Panel's Dashboard, categories and newest notes | Says what a Panel is for, even a new one. |
| The open Items closest in meaning | The note may belong inside one, or be the same thing. |
| For an email, where notes from the same address or company sit | A company matching a Panel's name is a hint, even for its first email. |

Two answers are combined:

- **The lookup** is a plain calculation. The most similar notes vote for their Panels, and a placement loses half its weight every 14 days.
- **Claude** reads the whole table and the words you captured, since the cleaned-up title can lose the ones that say what kind of note it is.

Each thing sent to Claude has a fixed limit, whatever the size of the account. The limits are constants in `apps/api/src/domain/filing-suggestions.ts` and `addresses.ts`; changing one needs no migration.

A Panel set to **Never propose** is neither suggested nor learned from.

## How sure a suggestion is

Each is *Sure*, *Likely* or *Guess*. *Sure* is meant to be right nine times in ten, so Claude's word is not enough. A Panel is Sure only when:

- Claude is Sure of it;
- the lookup puts the same Panel first;
- no other Panel in the Workspace has that name;
- Claude is not also Sure the note belongs to an Item.

A Panel always comes first, and an Item is offered only where Claude is Sure of it. `settleFilings` holds these rules. If Claude fails on a new note, the lookup's answer is stored as Guesses (`guessFromLookup`) and the job is tried again. A refresh after a filing is not.

## Checking a change to it

`filing_decisions` keeps one entry for each first filing out of the Inbox: what was suggested, what you chose and how. Run this before and after changing the prompt, the limits or the rules above:

```bash
pnpm filings:score --user <account>
```

It replays the last filings through the code in your checkout and reports how often the suggestion was right. It needs a production backup restored locally and spends money on model calls; `scripts/score-filings.mjs` has the steps. Its reports hold note texts, so never commit them.

Nothing writes to the older `decision_history` any more.

## Choices that stand

| Choice | Why |
|---|---|
| Each Workspace learns on its own | It is the privacy boundary, and work and home use different Panels. |
| Suggest, never file automatically | A suggestion commits nothing, so it can be redone freely. |
| Suggest something close rather than nothing | Correcting a near miss is less work than searching for a Panel. |
| No rules to write, no summary of what was learned | Moving a note is the correction. |
| Capture does not show a suggestion | It would work differently offline. |

## Not built

- **Suggest again on one note.** Only a filing refreshes suggestions.
- **Filing similar notes along with the one you just filed, without a model call.** Measure first whether notes that read alike belong together. It could not learn a Panel that is not about a subject. File the group as one command, so one undo reverses it.
- **Filing without asking.** Wait until suggestions are right often enough; no threshold is set.

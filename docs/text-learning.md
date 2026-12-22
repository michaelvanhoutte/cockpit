# Learning how you write

Cockpit proposes a title and a description for every captured note, and learns the wording from what you change. Where a note is filed is learned separately; see [routing-learning.md](routing-learning.md).

## What is wrong today

This is the problem the learning solves. The prompt can ask for a short title that names the work to do, and it does. It cannot know your words.

In 29 notes compared with the titles their author wanted, notes averaged 92 characters and titles 17 to 55. The author's titles used words the note did not contain: "alle issues in 1 keer fixen" became "Onboarding procedure stroomlijnen". Only examples of how you write can teach that.

## The rules

> **Cockpit may replace a text it proposed at any time. A text you settled changes only when you change it or ask for it.**

Editing either the title or the description settles both. `applyProposedTexts` (`apps/api/src/domain/items.ts`) refuses a proposal for such an Item.

> **A note you never acted on says nothing. A text you left alone says something, but less than a correction does.**

Leaving a text alone can mean it was good, tolerable, or that you were in a hurry. So it counts, as weaker evidence. An Item counts once you have filed, dismissed, finished or corrected it. One still waiting in the Inbox counts neither way.

Two edits teach nothing about wording and are not recorded: clearing a title, and saving without a change.

## What is stored

`text_corrections` holds one row for each Item whose proposed text you changed: the note, what Cockpit proposed, and what you made of it.

- **The proposal is frozen at your first edit; your side stays live.** Later edits update the same row, so it shows what you finally chose rather than a half-finished first pass.
- **The note's text is copied onto the row**, so the row survives if the Item is deleted.
- **Texts you left alone are not stored.** They are counted from the Items themselves. `textsProposedAt` on an Item tells a real proposal from the plain title capture makes before Claude has read the note.

This differs from filing, where each first filing adds a permanent entry: filing is one act, while a text is often edited several times.

## What goes into the prompt

Both sections cover the last 30 days. Writing style has no Panel that could disappear and make an example out of date, so a date is the limit.

| Section | What it shows | When it is left out |
|---|---|---|
| Corrections | The newest that fit in 15,000 characters, oldest first: the note, what Cockpit wrote and what you made of it, each cut to 300 characters and marked | No correction left to show. One is enough. |
| What stood | How many proposals were corrected, and up to ten titles you left alone | Fewer than three texts stood, since that few shows no pattern. |

**That ratio is the point of the second section.** Without it, the model sees only its mistakes and cannot tell five corrections in four hundred from five in six. The sample stays small so that it does not drown the corrections.

An empty section is left out. Older examples are never brought in to fill it.

There is no search for similar notes here, as there is for filing: the newest corrections are sent, within a limit that stops their cost growing with use.

The examples written into the prompt itself stay. They teach things your corrections do not, such as answering in the note's own language.

**A wrong lesson is fixed on the Item.** Edit its title again and the correction follows.

## Scope: per account

How you write belongs to you, so corrections from every Workspace are used in every Workspace. Filing is kept per Workspace.

The cost was accepted knowingly: **the text of a Personal note can be sent to the model while you capture in Work.** Anyone changing this, or letting several people share one account, has to look at it again. Nothing else crosses between Workspaces this way.

## Choices that stand

| Choice | Why |
|---|---|
| No rules or example titles to write by hand | Cockpit learns from what you do. The screens for both were removed, and nothing reads their tables. |
| No like or dislike button | Editing a text says the same, and gives the right answer too. |
| Correcting a title does not rewrite the others in the Inbox | In a trial that mostly reworded titles and sometimes damaged one. Corrections shape later captures only. |
| No stored summary of what was learned | It would go stale, and compete with the corrections themselves. |

## Not built

- **Asking for another title.** A rejected proposal would be recorded without a right answer beside it, as weaker evidence than a correction. *Rewrite* on an Item's form is something else: it rewrites the description and never the title.
- **A screen showing what was learned.** It needs something you can do on it, since a log alone is not worth a place. If it explains the style in words, write that when the screen opens and store nothing.

## Open decisions

**Should an edit say which kind it was?** The "Onboarding procedure stroomlijnen" example changes what the note is about, not only its wording, so it can teach the model to invent. One tap could separate the two. Measure how often it matters first, since the tap would be added to every edit.

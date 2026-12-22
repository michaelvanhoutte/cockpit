---
name: scoping
description: Cockpit's process for deciding whether a piece of work has to be seen before it is scoped and for sharpening fuzzy requirements into the whole, unsliced piece of work - before any design, slicing or code. Run by product or an engineer; hands off to `engineering-plan`. Use whenever starting new feature work, a bug fix, or a larger request, whether or not it will become a GitHub issue. Triggers on the work starting, not on the decision to file an issue.
---

# Scoping a piece of work

Fuzzy scope is where features go wrong, before a line of code or an issue exists. This runs on **any** new piece of work, and starting the work is the trigger. It ends by filing the ticket the next two skills build on.

## Process

### 1. Read the inputs

- The request itself: the conversation, the Cockpit Item, the bug report.
- The existing rules for every part of the product this touches: the relevant file(s) in [docs/product/](../../../docs/product/), [functional-definition.md](../../../docs/functional-definition.md) for purpose, problems and open decisions, [architecture.md](../../../docs/architecture.md), and any topic doc for the area (e.g. [routing-learning.md](../../../docs/routing-learning.md), the [testing](../testing/SKILL.md) skill for test placement).
- Open and closed issues and pull requests touching the same area (`gh api 'search/issues?q=repo:{owner}/{repo}+is:issue+<keywords>'`, then again with `is:pr`, since the search refuses a query naming neither), so this doesn't redo something already decided or in flight.

### 2. Decide whether it has to be seen first

Prose that reads fine fails on contact — two designs agreed in discussion over the new-user onboarding work were rejected the moment they were on screen. So where the work puts a surface in front of the user, decide here, once, which of three things it needs.

| | Answers | Costs | Take it when |
|---|---|---|---|
| **Nothing** | — | — | the default: the surface exists and the change follows a pattern already settled in the app |
| **A design canvas** (`design` skill) | what it should look like, with the arrangements you rejected beside it | minutes, no branch | the surface is new and more than one layout is defensible, or it is a data view with a scale, colour ramp, sort order, default bucket or size constant to pick — drawn from real rows, since a number picked without them is redone once they are on screen |
| **A POC** on a branch in the real app | whether it survives contact with what is already there | a branch and a sitting, thrown away | the doubt is about affordance, interaction, or fit with existing behaviour — none of which a mockup shows |

**Escalate only against a named doubt.** Write down the question the artifact will answer; if you cannot write one, take *Nothing*.

**The request wins over the table, and neither answer is silent.** "Just scope it" or "mock it first" settles it and is not asked again; otherwise this is question 1 of the round in step 3, carrying your recommendation. Never start a POC unannounced, and never skip the question on a surface nobody has seen.

**Challenge the result rather than presenting it**: name what you chose and what you rejected, and ask about the concept and its presentation separately — the concept is usually right and the presentation is what comes back.

**Answer a change put as a question ("wouldn't X be more expected?") with the case for and against and your pick, and build it only once the person decides**, since the question is asking for a judgment, not an edit: on "Whiteboard Panel: on a Dashboard it is a still picture…" (issue 2031) a suggested left-drag box went straight into the POC, and was stopped with "challenge me on my assumption".

**A POC is throwaway**: in the real app rather than `poc/`, no tests, no docs. Save the diff outside git before reverting, because what it found is an input to step 3 and rows in step 6.

**Build a POC's screen from the nearest existing one's layout and controls, and give it data that shows every case the doubt names**, before handing it over: a new design is judged on its look rather than the doubt, and a case the data never shows cannot be judged at all. On "Inbox filing: only a Panel is ever proposed…" (issue 2036) the first window came back as "completely different vibe/style than the rest of Cockpit" until rebuilt as Move to…'s picker, and its sample notes never produced a sub-task or a merge.

**Before showing a mock or a POC, check that the product already has the data behind every figure in it, and mark on the screen any figure it does not**, since the person otherwise picks something that cannot be built as shown: a mock for "Harness Monitor: no page shows how long tests hold up a pull request…" (issue 2338) gave Test coverage minutes that nothing records, and came back as "I thought we didn't have that data?".

**Where a POC tries a design already agreed, build every agreed screen as it was drawn, never a patch on today's screens, and check each agreed point against it before handing it over**, since a POC missing what was agreed cannot be judged and is thrown away: the first phone-shell POC on "On a phone Cockpit is a squeezed desk layout…" (issue 2327) kept the old tabs, Panels and forms with a few controls changed, and came back as "somewhat of a mess".

**What the person picks on screen is the spec — a POC, or an artboard chosen on a design canvas — never a prose retelling of it.** Record the pick in their words and by its label ("B · Layout chosen by picture"), confirm it back before filing, and post its source on the ticket as a comment — the POC's saved diff, or the canvas link with the chosen artboard's file — saying so in What to build. Whoever builds it reproduces that source's layout, controls, wording and order, wired to the real data, compares the built screen with it side by side before shipping, and names any deviation in the pull request — because a builder working from a description rebuilds the screen rather than reproducing the one that was chosen.

### 3. Sharpen fuzzy language before sizing anything

Resolve any term used inconsistently with those docs, and any unstated product decision, before drafting. Never guess, and never ask the user what you could answer by reading the docs or the code.

**A question is unresolved scope, not open scope, whenever two answers to it would produce different diffs.** Close it here through discussion, or — where the doubt is about a surface nobody has seen — via step 2's POC; never carry it forward for whoever builds the issue to answer. "Take the width and the name off a layout, now that its size carries them" (issue 264) is a case discussion alone would have closed: its body named wiping every Layout's arrangement as "the agreed trade," described the alternative, said "Decide before building," and then listed that same question as out of scope anyway; a full review round went on the question that was already known to be open before a line was written.

**A bug report's cause is such a question: find it before drafting**, from the code and whatever the reporter can check, rather than filing a list of places to look. The cause decides whether the ticket is a fix or a product decision: "Bring in each email you star in Gmail as its own Item" (issue 1398) began as a star that never arrived, and its draft named two candidate defects, but the cause was Gmail grouping two invoices into one conversation, which the product's own rule then brought in once.

Use the `grilling` skill's round-based interview (mattpocock-skills): number each open question, give a recommended answer, work one round at a time until nothing about the scope is fuzzy. Skip only when the request is already small and unambiguous.

**Put three questions to anything new, even where the round is skipped.** For each new control: which existing control already does this, and is the new one easier than the primary action, since a secondary action that is easier gets used instead? For each gesture, new or changed: what do the applications people already use do with it (a file manager, Figma, Miro, PowerPoint), since the user brings that habit, and Cockpit follows it unless the person agrees a reason not to (see the paragraph "Cockpit behaves as the applications people already use do" in `docs/product/across-the-app.md`)? For each new concept or setting: who uses it, and how often, since one used only occasionally gets no permanent place on screen.

**Open with the concrete scenario, not the column name or the doc citation.** A question framed first around implementation detail costs a round trip the same question would not have asked plainly: "Learn how you write from the titles you correct" (issue 394) opened with `items.unseen`, functional-definition.md's own undecided routing question, and an unbuilt-feature reference, came back "I don't understand your question," and only landed once restated as what the person would actually see - a title proposed a moment ago, still unread in the Inbox.

**Write each answer option so it stands alone, as what the person would see after choosing it.** The option is often read without the prose around it, so a label and description compressed from an explanation give back only its jargon: on "Claude runs: a stale or linkless chip can't be cleared without finishing the Item…" (issue 1770) an option summing up a clear three-step explanation came back "I don't understand" twice, once before the explanation and once after.

Do not write to `CONTEXT.md` or `docs/adr/` — Cockpit's product rules and glossary live in `docs/product/`, its open decisions in `functional-definition.md`, its architecture in `architecture.md`, and integration research in the `*-options.md` docs. **Record there only what somebody who reads the code would get wrong without it**, as the rule now stands and only once it is built: why it works this way, what it deliberately does not do, and who may do what. Often that is nothing. How it behaves step by step is the code's to say. How it looks belongs in `docs/design-system.md`. Behaviour shared across features is stated once, in `docs/product/across-the-app.md`, and referred to from the feature. A rule is edited in place rather than appended, with its reason in a clause where it would otherwise look arbitrary. Designs not yet built stay on their ticket, or as a Cockpit Item until one is filed; what a rule replaced and which issue decided it stay in git and the issue.

### 4. Gate before the engineering plan

Do not hand off if any of these holds:

- The work puts up a surface nobody has seen and step 2's question was never asked → step 2.
- A question would produce a different diff depending on its answer → step 3, or step 2's POC where discussion can't settle it. It is unfinished scope, not an entry for **Out of scope / open questions**.

## Output

**File the whole piece of work as one ticket**, unsliced, through the [github-issue](../github-issue/SKILL.md) skill: Problem, What to build and Out of scope, labelled `unsliced`, which tells `/build` and any reader that the engineering plan has not run, and titled by github-issue's [Title](../github-issue/SKILL.md#title) rule. Product can stop here; an engineer picks the ticket up by number.

Name what runs next and who runs it; nothing here calls it: [engineering-plan](../engineering-plan/SKILL.md), by the engineer. It traces each action's request path and designs where the work stores data, crosses a sync or async boundary, adds an integration or job, or changes state it cannot put back, then — once the engineer agrees the design — finishes the ticket or splits it into children under it.

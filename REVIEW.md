# What a review of Cockpit looks for

## Important

Report these even when they need an unlikely coincidence:

- One account can see or change another's data, or learn that it exists.
- Stored data or something a person typed is lost, overwritten or unreadable, including rows written by an older release.
- A migration breaks the code that is still running, or removes something in the release that stops using it.
- A message is sent twice, or something is sent or deleted that the person did not ask for.
- A secret or a person's content reaches a log, or a place it was not meant for.
- A change adds something hard to undo, such as deleting stored data, widening access or acting in another system, in a file that is not on `APPROVAL_PATHS` (`scripts/lib/what-changed.mjs`). Never a nit.

A bug that was there before, in what the change builds or touches, is graded like a new one. One in unrelated code is left out.

## Evidence

Give the file and line, and the steps that lead to the failure. For a race or an unguarded state, name the writers and the order of events. If you have not traced them, leave it out.

## Leave out

Unless it is on the Important list:

- **Already decided**: what the issue, its design, its Decisions or the approved POC specify, wording included.
- **Outside the work**: another issue's scope, or a deliberate copy of a sibling path's rule.
- **Rare or small**: an unlikely coincidence, or an efficiency point at a small bounded size.
- **Style only**, where no written rule is broken.
- **Documents**: one that does not mention the change. One the change made false is a finding.
- **Tests**: one that repeats lower-level coverage, or cannot fail at its level.
- **Deliberate**: sharing code between tools kept apart by design; leaving old deployed rows in place in an expand step, since removing them belongs to the contract step.
- **Already bounded**: another security layer where an existing control limits the risk.

## Nits

A broken CLAUDE.md rule is a nit. Report at most three, and none in a recheck of fixes.

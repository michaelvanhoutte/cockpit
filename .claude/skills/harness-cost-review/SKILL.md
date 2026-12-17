---
name: harness-cost-review
description: Finds where Cockpit's harness (CI, local tests and reviews, deploys) is too slow, too expensive or too unstable. Shows the trend, investigates the worst parts down to a cause, then presents at most three proposals ranked by impact and asks which to scope. Use when asked whether the harness, CI or the tests cost too much, take too long or fail too often. Files no ticket before the person picks, and never edits tests, workflows or rules.
---

# Where the harness costs too much

The harness is everything a change waits on besides the coding: local tests and reviews, CI, deploys, fixing what they report, and the tokens all of that takes. This review answers three questions in order: is it getting better or worse, why, and which three changes would help most.

**Numbers say where to look; judgment says what to propose.** No threshold decides for you. A slow, steady climb matters as much as a jump.

## Process

### 1. Show the trend

Put each figure in consecutive 14-day windows, as far back as the data goes. Compare the newest window with the one before and with **the best one on record**, never only with the last review, which may have been a peak. The best window is the one with the lowest harness time against coding; use it for every figure.

| Figure | Read from |
|---|---|
| Harness against coding, harness minutes, local test minutes, CI minutes, rounds (medians per pull request) | `<monitor>/cycle-time?format=json&period=all`: `balance`, `time`, `time.localParts` and `rounds` of each of `pulls` |
| How often `main`'s full run passes, of the runs that finished, and how many were cancelled | the runs of `ci.yml`, with the command below |
| Deploy minutes and failures | the runs of `deploy-staging.yml` and `deploy-production.yml`; the time per step, for the last 7 and 30 days only, from `<monitor>/stability?format=json` |
| Failures that passed on a re-run | `flukes` of each of `pulls` |
| Number of tests of each kind, against lines of app code | the repository at a commit from each window, counting test definitions |
| Token cost per merged pull request, and its split | `pnpm cost:issue --since <date> --json`, split into windows by each issue's `wallClock`, with the unpriced tokens beside it |

`<monitor>` is `gh variable get HARNESS_MONITOR_URL`. Read a tool's README before quoting its figures.

```bash
gh api --paginate 'repos/{owner}/{repo}/actions/workflows/<file>/runs?branch=main&created=>=<start>&per_page=100' --jq '.workflow_runs[] | [.created_at, .conclusion, .run_attempt, .run_started_at, .updated_at] | @tsv'
```

- **Give the size of the pull requests beside the minutes**, since larger ones take longer.
- **Split a window at a large change to the harness**, or the old figures hide the new ones.
- **Say what could not be read.** A missing or stale figure is a finding, since nobody is watching it: `<monitor>/v1/cycle-time` and `<monitor>/v1/stability` give the newest row held.

### 2. Find out why

Take the two or three figures that cost the most or worsened the most, and follow each until you can name a cause somebody could fix. A job that takes 20 minutes is a figure; what it spends them on, and the rule or code that makes it, is the cause.

**Open the tests, the rules, the workflows and the logs.** The reports do not hold the cause. Ask of the slowest and most repeated work:

- **Does it need to run at all?** Two tests may prove the same thing, or a rule may ask for a test nobody needs.
- **Does it need to run here, and again there?** Local, the pull request, `main`, staging and production may each repeat it.
- **Why is one run slow?** Split it into setup and real work, and time the largest part yourself.
- **What makes it grow?** Look for a rule that keeps adding work, and a limit that is raised whenever it is reached.
- **Why does it fail?** Sort the failures of `main` into real breaks, unreliable tests, time limits and broken tooling. A test that fails at random may be showing a real bug.

Then look at the whole: several symptoms often share one cause, and that cause is the proposal.

### 3. Check what is already known

```bash
gh api --paginate 'repos/{owner}/{repo}/issues?labels=harness-cost-review&state=all&per_page=100' --jq '.[] | select(.pull_request | not) | {number, title, state, created_at, closed_at}'
gh api --paginate 'repos/{owner}/{repo}/issues?labels=selection-alarm&state=open&per_page=100' --jq '.[] | {number, title, created_at}'
```

**An existing ticket never removes a cause from the review.** Say how long it has been open and whether the figure has improved since. Where it was closed as decided, say what was decided and what has changed. A proposal not chosen last time is offered again, since not chosen means not now.

### 4. Present at most three proposals

Open with one sentence saying whether the harness is getting better or worse, then the trend table. Then the proposals, the highest impact first: hours saved over all pull requests in a window. Where `main` fails more often than it passes, that comes first, since nobody can then tell a real break from noise. Tokens come last.

**A proposal is one cause and the change that removes it**, in about 120 words. Do not join unrelated changes to stay within three; what does not fit goes in the closing line.

Each proposal says:

- **What is wrong**, with the cause and the figures behind it.
- **What would change**, and what it should save. Say which part is measured and which is estimated.
- **The risk.** Proposing to remove, skip or weaken a check is allowed: say what it has caught, and where else that would be noticed.
- **Its ticket**, if there is one, and its age.

Close with one line naming what was left out, so it is not forgotten. Then **ask which proposals to scope, and stop**.

### 5. Scope only what was picked

Take each pick through [scoping](../scoping/SKILL.md), reusing its open ticket where there is one. Add the `harness-cost-review` label to the ticket. File nothing for the rest.

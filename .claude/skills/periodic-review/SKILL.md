---
name: periodic-review
description: Cockpit's process for learning from the last four weeks and keeping the guidance small - reads what was corrected after a build and which review findings were declined, checks whether earlier fixes held, looks for rules that can go, and shows at most three proposals with their impact. Use every few weeks, or when asked to find process gaps in recent pull requests or to clean up CLAUDE.md and the skills. Changes nothing before the person picks.
---

# Learning from the last four weeks

Speed and cost of the harness belong to [harness-cost-review](../harness-cost-review/SKILL.md), corrections inside a live session to [session-review](../session-review/SKILL.md).

Use REST (`gh api`) or the GitHub MCP tools: a cloud session blocks GraphQL.

## 1. Read the window

The window is the four weeks before today, whenever the last run was.

```bash
gh api --paginate "search/issues?q=repo:{owner}/{repo}+is:pr+is:merged+merged:>=<start>&per_page=100" --jq '.items[] | {number, title, body}'
gh api --paginate "repos/{owner}/{repo}/pulls/comments?since=<start>T00:00:00Z&per_page=100" --jq '.[] | {pull_request_url, body}'
gh api --paginate "repos/{owner}/{repo}/issues/comments?since=<start>T00:00:00Z&per_page=100" --jq '.[] | {html_url, body}'
```

Save the bodies to the scratchpad and read every title, every opening paragraph and every `## Review` section. Open an issue only where one of those points to it. Split the reading over subagents when it does not fit, each returning counts and one line per instance.

Count three kinds:

- **Correction**: a pull request that fixes, reworks or reverses what an earlier one shipped. A planned follow-up is not one.
- **Declined finding**: a review finding turned down, with its reason.
- **Review comment**: one left by a person or a bot. Status notes do not count.

## 2. Group by cause

Group instances by why the mistake got through. Keep a group only if it is **broad**: it was seen in at least two unrelated features, and its fix would change how the next feature is built, whatever that feature is.

Name a fault in one feature only in the closing line, where it is still broken and no open issue covers it.

## 3. Look back

Find what earlier runs filed, and compare each with your groups:

```bash
gh api --paginate 'search/issues?q=repo:{owner}/{repo}+"periodic-review"+in:body&per_page=100' --jq '.items[] | {number, title, state, closed_at}'
```

**Where a problem came back, find out why before proposing anything**: the fix was never followed, it covers too little, or it cannot work. The proposal then replaces the earlier fix.

A fix that landed less than two weeks ago is too new to judge: leave the problem out, and say so in the closing line.

## 4. Look for what can go

Sort the rules in `CLAUDE.md`, `.claude/skills/` and `.claude/commands/` by why they exist:

| Kind | When it can go |
|---|---|
| The engineer's choice | only when they change their mind. Never propose it; where two contradict each other, ask which holds |
| A fact about the project | when it is no longer true |
| A workaround for the agent | when a check now does it, or a newer model manages without it |

Rules that protect deployed data, uncommitted work or security stay. Where the kind is unclear, ask, and write the answer into the rule as its reason.

Take at most ten removals or merges. Add the open pull requests that only change guidance, each with a yes or a no.

## 5. Check the approval list

A test finds unlisted code that deletes stored data; only the review looks for other risks. List the window's changed files, with how often each changed:

```bash
git log origin/main --since=<start> --format= --name-only | sort | uniq -c
```

Find each that is not on `APPROVAL_PATHS` (`scripts/lib/what-changed.mjs`) and gained code that decides who gets in or what may merge or deploy, or changes another system for good. Show it after the clean-up, whatever its impact, with how often it would ask.

## 6. Choose three

Give each group an impact, and rank by it:

| Impact | When |
|---|---|
| **High** | it reached production or stopped a deployment, and happened at least five times; or it would be Medium, and an earlier fix did not hold |
| **Medium** | it reached production or stopped a deployment, or happened at least five times |
| **Low** | anything else |

**Show the top three, and fewer where fewer reach Medium.** Within one level, what cost the person most comes first, then what happened most. Prefer a fix a test or check can enforce, then an edit to an existing rule, and a new rule last. A fix for what reviews report goes to [REVIEW.md](../../../REVIEW.md).

## 7. Show them

At most 250 words in all, in what the person would notice in the product or in their day, with no internal term and no list of pull request numbers:

> **1. <What keeps going wrong, in one sentence>** (High)
> <How often, what it cost, and one example.> <"Came back after <the earlier fix>", where it did.>
> **Change:** <what will be different, and what it costs.>
>
> **Clean-up:** <n> rules can go, such as <one>. <n> open pull requests with old rules: <n> to merge, <n> to close.
>
> **Left out:** <n> groups, <the largest and why>. <Any fault still broken.>
>
> Which should I do: 1, 2, 3, the clean-up, the list?

Keep the instances in the scratchpad for questions.

## 8. Do what they picked

Change nothing before they answer. For the clean-up, name each pull request you would close in one line, and close none before they agree. Then:

- **Guidance**: one draft pull request for every text change and removal, each on its own line in the body, so a single one can be refused.
- **Code, a test or a check**: an `unsliced` ticket through [scoping](../scoping/SKILL.md), [engineering-plan](../engineering-plan/SKILL.md) and [github-issue](../github-issue/SKILL.md), with the instances in **Problem**.

Both carry the line `Found by periodic-review`, which the next look back searches for.

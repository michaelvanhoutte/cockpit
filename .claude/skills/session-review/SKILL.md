---
name: session-review
description: Cockpit's process for closing a long session - reading its conversation back for every correction the user gave, keeping only the process rules, and asking which to write into CLAUDE.md, a skill or a doc. Drafts only what the person picks, and no product code. `/build` runs it at the end of every run; elsewhere, use it as the last step of a long session that held a correction.
---

# Closing a session

A correction that stays in the session teaches nobody else. Find the ones worth a rule, ask, and write only what the person picks. It works the same inside `/build` and by hand.

## 1. Find the corrections

Read back everything still in context. **A correction is the user rejecting, reversing or redoing something the agent already did or proposed.** A fresh instruction, an answer to a question or added scope is not one.

Where this session already merged a rules pull request, read its diff and skip what it holds.

## 2. Look for the rule that should have caught it

Search CLAUDE.md, the skills and the docs.

| What you find | What to do |
|---|---|
| No rule | Work out the one that would have caught it |
| A rule that is unclear, or not loaded at the moment it was needed | Suggest rewording or moving it |
| A clear rule that was loaded and skipped | Drop it, since saying it again changes nothing |

## 3. Keep only process rules, at most three

**A process rule is how the agent works on any task**: when to ask, what to check, how to report. Keep one only if different work could repeat the mistake. Drop, and write nowhere:

- a correction tied to one feature, library, screen or part of the product, which belongs in that work's ticket or doc;
- how this person likes to work, rather than how this repository does.

Keep the three that would save the most work or come up most often, strongest first. The rest are dropped, not queued.

**Nothing left is the normal outcome**: stop, write nothing, and do not mention it.

## 4. Ask which to write

Open with one sentence: the person is choosing which rules to add, and the ones they pick are written, checked and merged without asking again. Then, for each:

- **Your correction**, quoted.
- **What the agent will do differently**, in one plain sentence with no issue number or term from this session's work.
- **How often it would come up**, saying when.

The list and the question are the last lines of the session's last message; inside `/build`, of its report.

**No pick or no answer: write nothing and keep nothing for later.**

## 5. Draft the picked rules

- **Put each where it is read at the moment it matters**: CLAUDE.md for what every session needs before acting, a skill for what one kind of task needs, a doc for the reason behind a decision.
- **Change or remove a rule before adding one.** Where nothing covers the ground, add it and cut at least as many words from the same file.
- **Leave the incident out of the rule.** It goes in the pull request.

## 6. Merge them in a pull request of their own

Never use the session's own branch: it may hold product code, or be merged already. Work in a new worktree, so the session's files are not touched. `<branch>` is the session's branch with its slashes as dashes.

```bash
git fetch origin main
git worktree add .claude/worktrees/session-review-<branch> -b session-review/<branch> origin/main
```

Follow the [pull-request](../pull-request/SKILL.md) skill from there, with these differences:

- **Open it ready, not as a draft**, since the person approved the content. It needs no issue.
- **In place of "How to see it work", the body has one line per edit**: what the agent will do differently, and the correction behind it. Leave out the suggestions the person did not pick.
- **Wait with `node scripts/ci-wait.mjs <number> --no-record`**, and write no session record, since that times an issue.
- **Merge it even where the session's own pull request is on hold**, but only while `git diff --name-only origin/main...HEAD` lists only `CLAUDE.md`, Markdown files in `.claude/` and `docs/`, and `scripts/document-limits.json`. Otherwise leave it open and say why.

Confirm it merged (`gh api repos/{owner}/{repo}/pulls/<number> --jq .merged`), remove the worktree, and give the person the pull request's number.

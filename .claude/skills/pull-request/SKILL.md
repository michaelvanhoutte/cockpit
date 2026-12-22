---
name: pull-request
description: Cockpit's steps from finished work to a merged pull request - which review a change gets and at what level, opening the draft, waiting for checks, answering review comments and merging. Use before the first push of any change, documents included, and again for every later push, review comment or merge. `/build` follows it too.
---

# From finished work to a merged pull request

## Review findings

**Run the reviews yourself before pushing.** They are the only review a change gets. `node scripts/local-changes.mjs` prints which ones it needs, and at what level, on its `Reviews:` line.

- **Commit, then mark each review's start and end**, as the table of phases in [build.md](../../commands/build.md) says. The start records the commit the review reads, and is refused while a tracked file has uncommitted changes.
- **Type the level**: a bare `/code-review` reuses the last one typed. Never `max`, which is too slow, nor `ultra`, which is billed and only the user can start.
- **`/code-review` runs inline.**
- **`/security-review` runs as a foreground `general-purpose` `Agent` call**, on the session's model or stronger. Run inline, its closing instruction ends your own turn before the fixes and the push.
- **What counts as a finding is in [REVIEW.md](../../../REVIEW.md)**, which `/code-review` reads from `main` by itself. `/security-review` does not, so tell its agent to run `git show origin/main:REVIEW.md` first and follow it.

### After the fixes

**Commit the fixes, then recheck them, not the whole diff**: one `/code-review` over the files they touched, and a `/security-review` only where a fix touches a security path. Mark each recheck too. Fix or decline what it finds, without another pass. Fixes to documents or tests alone need none.

Run every review the change needs again only where a fix touches a stored-data path, or the fixes change more than 25% of the original diff or 40 lines, whichever is larger. A conflict resolved by hand counts as a fix.

**The `Reviews` check judges this from the session record** and names what is missing. Run that review; never mark one that did not run.

## Opening it

**Open a draft while the work is unfinished, and mark it ready when it is done.**

```bash
gh api repos/{owner}/{repo}/pulls -f title="..." -f head=<branch> -f base=main -F body=@<file> -F draft=true
node scripts/pull-request.mjs <number> ready
```

The body holds:

- **How to see it work**: what to open, what to click, what should happen, kept to what a reader would not guess. Where there is nothing on screen, say that.
- **`Real device: <device> - <what happened>`**, on a line of its own, for each check the issue or pull request asks for on a real device. `/build` does not mark the pull request ready while one has no result.
- **`## Review`**: each declined finding with a one-line reason, since local reviews leave no thread and `/periodic-review` learns from it.
- **Each defect you fixed on the way**, and what you cut from a document to stay within its maximum.

## After every push

1. **Run `node scripts/ci-wait.mjs <number>`**, from inside the repository. It writes the session record into the body and prints each check.
2. **Run it in the background where the session is woken when a command ends**, and elsewhere in the foreground with the longest timeout (600000 ms), again if it is cut off. The task is not finished while it runs: carry on when it returns.
3. **Fix what fails**, and push again.

Where you skip the wait, write the record yourself: `node scripts/pull-request.mjs <number> body`. Do that when you open it and mark it ready too.

## Review comments

Answer a comment in its own thread, since a push does not resolve one:

1. `node scripts/pull-request.mjs <number> threads` lists the open ones with their comment ids.
2. Reply with the commit that fixed it and what changed, after checking the committed code: `gh api repos/{owner}/{repo}/pulls/<number>/comments/<comment_id>/replies -f body=...`
3. `node scripts/pull-request.mjs <number> resolve <comment_id>`.

Where you decline, or the fix did not land, reply with the reason and leave the thread open for the user. An open thread blocks the merge, so say so.

## Merging

**Merge only when the user said so**, and only after `node scripts/merge-recheck.mjs <number>` exits 0. For a `session-review` pull request, the user's pick of rules is that yes.

```bash
gh api -X PUT repos/{owner}/{repo}/pulls/<number>/merge -f merge_method=squash
```

| `merge-recheck.mjs` exits | What to do |
|---|---|
| 1 | merge `main` in, fix what it names, push |
| 2 | it could not check: fix the cause and run it again |
| 3 | a limit refuses it, and merging `main` in does not help |

- **Merge `main` into the branch only when GitHub reports a conflict or that script exits 1.** A conflicted pull request gets no checks. Any other merge only restarts them.
- **Over the limit on test time, no feature merges.** The next change makes the tests faster, moves them to a cheaper kind or removes them, and says so in its body: `Lowers test time: <from> to <to>, <how>`. Adding runners does not count.
- **Only the engineer raises a limit**, on test time or on a document's length, or lets an urgent fix past one. The body quotes them, in the words the script prints.

**Before you finish, read the rules `main` gained while you worked**, since this session read its copy at the start. Compare with the commit you started from; the merge-base moves when you merge `main` in.

```bash
git fetch origin main
git diff <the SHA HEAD was when you started>..origin/main --stat -- CLAUDE.md .claude/
```

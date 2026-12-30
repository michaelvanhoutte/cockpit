---
name: pull-request
description: Cockpit's steps from finished work to a merged pull request - reviews, fixes, the draft, checks, comments and merging. Use before the first push of any change, documents included, and again for every later push, review comment or merge.
---

# Shipping

## Review findings

**Have the change reviewed before pushing.** `node scripts/local-changes.mjs` names the reviews and their level. Never `max` (too slow) or `ultra` (billed).

**Every review and recheck, at every level, runs in a new foreground `general-purpose` `Agent`**, on the session's model or stronger, since one that saw the change designed, built or fixed shares its assumptions.

1. **Commit, then mark each review's start**, as the phases in [build.md](../../commands/build.md) say.
2. **Send the prompt below with only its blanks filled**: no summary, nothing on what was decided or checked. `<folder>` is this worktree, `<from>` is `git merge-base origin/main HEAD`, `<to>` the last commit.
3. **Wait for every report; change nothing meanwhile.**
4. **Fix each finding as below, or decline it.**

```text
Review one change in <folder>. Change, commit and post nothing.
Ticket: <number>. Commits: <from>..<to>. Level: <level>.

Call the Skill tool once, with skill `code-review` and these args:
<level> <from>..<to> Before judging, read the ticket and its Technical design with `gh api repos/{owner}/{repo}/issues/<number> --jq .body`: it says which choices were made on purpose. You may still question one, as REVIEW.md allows.

Then run `node scripts/session-record.mjs mark review-end code-review <level> <count>` from <folder>, where <count> is how many findings you report, 0 for none. If the review did not run, mark nothing and say so.
Report every finding in full.
```

**For `/security-review`**, replace the middle paragraph, and the kind in the mark:

```text
Run `git show origin/main:REVIEW.md` and follow what it counts as a finding. Read the ticket and its Technical design with `gh api repos/{owner}/{repo}/issues/<number> --jq .body`: it says which choices were made on purpose. You may still question one, as REVIEW.md allows.
Then call the Skill tool once, with skill `security-review`, and follow its steps, sub-tasks included, on `git diff <from>..<to>`, whatever diff it shows you.
```

**Without a ticket**, quote the person's request word for word instead of the number and the args' ticket sentences.

### Fixing a finding

1. **For a finding about behaviour, first see an assertion fail on the finding's own example**, placed as the `testing` skill says. Where no test can show it, say why under `## Review`.
2. **Before changing a line, name what it handles correctly today**, and keep that working.
3. **Change only what the finding needs.**
4. **Before committing, read the fix** for a new branch without a test, and for a comment or document it made untrue.

### After the fixes

**Commit the fixes, then recheck their commits, not the whole diff**: one `/code-review`, and a `/security-review` only where a fix touches a security path. Fix or decline what it finds, without another pass. Fixes to documents or tests alone need none.

Use the same prompt, from the commit first reviewed to the last fix. Where `main` was merged in between, name each fix commit instead, and a merge as `git show --remerge-diff <commit>`. End the args, or the security prompt's middle paragraph, with:

```text
These commits are fixes for the findings below. Report each finding they do not solve, and anything they break.
<the findings they answer, word for word, from whichever review>
```

and this before the mark:

```text
Read the fixes yourself too, and say for each finding above whether it is solved, and by which line. One that is not solved counts as a finding.
```

Run every review the change needs again only where a fix touches a stored-data path, or the fixes change more than 25% of the original diff or 40 lines, whichever is larger, tests and documents not counted. A conflict resolved by hand counts as a fix.

**The `Reviews` check reads the session record** and names what is missing. Run that review; never mark one that did not run.

## Opening

**Open a draft while unfinished, then mark it ready.**

```bash
gh api repos/{owner}/{repo}/pulls -f title="..." -f head=<branch> -f base=main -F body=@<file> -F draft=true
node scripts/pull-request.mjs <number> ready
```

The body holds:

- **How to see it work**: what to open, click and expect, kept to what a reader would not guess. Where nothing is on screen, say that.
- **`Real device: <device> - <what happened>`**, on its own line, for each real-device check the issue or pull request asks for.
- **`## Review`**: each declined finding, with a one-line reason, since local reviews leave no thread for `/periodic-review` to learn from.
- **Each defect you fixed on the way**, and what you cut to fit a document's maximum.

## After every push

1. **Run `node scripts/ci-wait.mjs <number>`** inside the repository; it writes the record into the body.
2. **Run it in the background where its end wakes the session**, elsewhere in the foreground with the longest timeout (600000 ms), again if cut off. Then carry on.
3. **Fix what fails**, then push.
4. **On exit 3, stop and give the user the link it prints**, to approve on GitHub. Never approve it yourself. Then wait again.

Write the record yourself when you open it, mark it ready or skip the wait: `node scripts/pull-request.mjs <number> body`.

## Review comments

Answer a comment in its thread; a push does not resolve it:

1. `node scripts/pull-request.mjs <number> threads` lists open ones with their comment ids.
2. Reply with the commit that fixed it and what changed, after checking the committed code: `gh api repos/{owner}/{repo}/pulls/<number>/comments/<comment_id>/replies -f body=...`
3. `node scripts/pull-request.mjs <number> resolve <comment_id>`.

Where you decline, or the fix did not land, reply why and leave the thread open for the user. It blocks the merge, so say so.

## Merging

**Merge only when the user said so**, and only after `node scripts/merge-recheck.mjs <number>` exits 0. For a `session-review` pull request, the user's pick of rules is that yes.

```bash
gh api -X PUT repos/{owner}/{repo}/pulls/<number>/merge -f merge_method=squash
```

| `merge-recheck.mjs` exits | What to do |
|---|---|
| 1 | merge `main` in, fix what it names, push |
| 2 | it could not check: fix the cause and run it again |
| 3 | a limit refuses it; merging `main` does not help |

- **Merge `main` in only when GitHub reports a conflict or that script exits 1.** A conflicted pull request gets no checks.
- **Over the limit on test time, no feature merges.** The next change makes the tests faster, moves them to a cheaper kind or removes them, not by adding runners, and says so in its body: `Lowers test time: <from> to <to>, <how>`.
- **Only the engineer raises a limit**, on test time or document length, or lets an urgent fix past one. Quote them in the body as the script prints.

**Before you finish, read rules `main` gained while you worked.**

```bash
git fetch origin main
git diff <the SHA HEAD was when you started>..origin/main --stat -- CLAUDE.md .claude/
```

# Cockpit

Unified Inbox & Dashboards. One Cloudflare Worker (`apps/api`) serves the Hono API, live updates and the built web app (`apps/web`) on one address; `packages/shared` is the contract between them. Node 24 (>= 24.16), pnpm workspace.

## Run it

```bash
pnpm install
pnpm dev
```

`pnpm dev` prepares the local database, then runs the API, the web app and the stand-in for Google you sign in against. Re-running is safe, and Ctrl+C stops all of it. The [readme](readme.md) has the other commands.

**Read the ports off what `pnpm dev` prints**, since each worktree has its own. Never write a port into a document or a test: ask `portsFor` (`scripts/lib/ports.mjs`).

## Deployed data is real

**Nothing may delete, re-seed, wipe or restore over production or staging.** Both hold real data, and staging's old rows are the only proof that new code still reads what is already there.

- **Migrations are expand-then-contract**, in separate releases.
- **Run `pnpm backup:export --env production` before anything that writes to production.** Staging needs no backup before an update.

This repeats `docs/deployment.md`, the document of record, because it has to hold in a session that never opens it. The exceptions are in its "The environments" and "Migrations and rollback".

## Never discard uncommitted work

`git checkout <ref> -- .`, `git restore .` and `git reset --hard` take the whole working tree, with nothing to recover from. Commit first.

**Measuring or investigating there only reads.** Say what it reads, and that it changes nothing, before proposing it, and leave any click that changes data to the person or to a local copy of the same shape, since an offer to "time a few actions" in production left unsaid whether it would write ("Show an Item or filing change the moment you make it, with a saving sign while the server answers", issue 1329).

## Writing

**Say it once, in as few sentences as it takes.** This holds for documents, issues, pull requests and review replies.

- **Before adding a line to a document, ask whether somebody who reads the code would decide wrongly without it.** If not, leave it out. Most changes need no document change.
- **Give the instruction, then the reason in a clause.** Say what to do, not how the tool behaves.
- **No history.** The incident, the measurements and what was weighed stay in the issue or pull request.
- **Say it in one place.** Point to a rule a skill holds. Repeat it only where it has to hold in a session that never loads that skill, and say so there.
- **Parallel items are a table or a list.**
- **Start at the point.** Do not describe the code, diff or table that follows.
- **Cite a section by its name and an issue by its title**, never by the number alone.
- **When a rule or a fact changes, search the whole repository for it.** Counts are facts too: "nine areas" goes stale.

**Length is checked**: no paragraph, list item or table cell over 80 words, and a maximum for each document (`scripts/document-limits.json`). Over it, cut something and say in the pull request what you cut. Where you shorten a document, lower its maximum. That file also counts the long paragraphs a document still has, and the number only goes down. Only the engineer raises a limit.

`pnpm test:scripts` runs that check and the other writing rules, which `scripts/lib/writing-rules.mjs` lists. It also prints the counting words on the lines you touched, as a prompt to check each is still true.

## Asking the engineer

- **Put a design choice in what they would see in the product, before any internal term.** Use a small case ("your Rent Panel holds A, B and C, and you reopen B"), say what they would see under each option, then which you would pick.
- **Open a request for approval with one sentence saying what they decide and what happens on a yes.** The details come after it.
- **When you point them at the running app, say what changed, then give the address, the sign-in and the clicks that show it.** First check that the app they will open holds the change, built fresh.
- **When the app or its tooling cannot do what they need, change the tooling** rather than handing them manual steps.

## Scoping new work

**`/build <number>` is the way to work on an issue.** It runs every step, from checking the issue to merging.

**Run `scoping`, then `engineering-plan`, before writing code for any feature or fix.** Neither calls the other, so product can stop after scoping. Starting the work triggers the first.

**Check the issue is still open and unclaimed at the moment you start it.** Several sessions work this repository at once, and fetching `main` does not show it.

```bash
gh api repos/{owner}/{repo}/issues/<number> --jq '{state, title, assignees: [.assignees[].login]}'
gh api 'search/issues?q=repo:{owner}/{repo}+is:pr+<number>' --jq '.items[] | {number, title, state}'
```

**Without an issue number, ask it of the files instead**, when you start and again before you mark the pull request ready:

```bash
for n in $(gh api --paginate 'repos/{owner}/{repo}/pulls?state=open&per_page=100' --jq '.[].number'); do
  gh api --paginate repos/{owner}/{repo}/pulls/$n/files --jq '.[].filename' | grep -qx '<the file>' && echo "$n"
done
```

## Working in parallel

Some tools named here exist only in the desktop app. Without one, skip its rule unless it gives another way.

- **Fix a defect in what the issue builds or touches in the same pull request**, whether or not a test case names it, and say so in the body. A ticket for each leaves the engineer sorting what was meant to work from what is optional.
- **A defect in unrelated code goes elsewhere**: propose a session with `start_session`, giving the files and the symptom, or open a short issue. Name each in your final report, with whether it blocks anything.
- **Look up the live state of issues and pull requests before saying what is left or what to run next**, since other sessions merge work while this one waits.
- **Before running a skill in the middle of a session, follow `main`'s version where it is newer**: `git fetch origin main`, then `git show origin/main:.claude/skills/<name>/SKILL.md`.
- **Mark a chapter at each phase boundary** with `mark_chapter`, three to eight in a session.
- **Rename the session only when the deliverable it was started for changes**, with `set_session_title`. A `/build` run keeps the title of its issue throughout.

## Tests

**Follow the `testing` skill before writing, moving or reviewing any test.** It is the test strategy; change a rule there. These are repeated here because they have to hold before it loads:

- **Test at the lowest level that can prove the behaviour**, and never prove it again higher up.
- **Add an assertion to a test that already reaches the state before writing a new test.** Add a browser test only where no faster test can notice the behaviour breaking, or for a connection between parts none goes through yet.
- **Nothing is "working" until you have started the app and used the changed behaviour in the browser.**

**Run only the test files for what you are changing, by name**; CI runs the rest on each push. `node scripts/local-changes.mjs` prints the commands. Run them while building, after each review fix and once before the first push.

**A change to documents or to test files alone has no browser pass.** The first line of that script's answer says whether yours is one.

## Before you push

**Follow the `pull-request` skill before the first push of any change, documents included.** It holds which reviews to run, how to open the pull request, wait for checks, answer comments and merge. Nothing downstream catches what a skipped review misses.

## Where things are decided

| Document | What it settles |
|---|---|
| `docs/functional-definition.md` | purpose, problems, open decisions, and a map to the rest |
| `docs/product/*.md` | what the product does, one file per area |
| `docs/design-system.md` | how it looks |
| `docs/architecture.md` | how it is built |
| `.claude/skills/testing/SKILL.md` | what counts as proof it works |
| `docs/deployment.md` | where it runs and how it gets there |
| `tools/architecture/README.md` | the architecture page, redrawn every night from the code, which a design is a diff to |

`docs/*-options.md` hold research on integrations. `poc/` holds throwaway experiments and never runs in CI.

**Write file content with `Write` and `Edit`, and keep the shell for commands**, since a heredoc can mangle backslashes, null bytes and line ends without an error.

# Architecture

Draws how Cockpit is built, from the checked-out repository alone, as HTML pages with a `model.json` beside them.

The report is live at **<https://michaelvanhoutte.github.io/cockpit/architecture/services-design.html>**. The `Architecture` job of [`nightly.yml`](../../.github/workflows/nightly.yml) redraws it every night. Run that workflow by hand for a missed night. `/architecture/` itself is not a page.

## What to edit

| To change | Edit |
|---|---|
| what may call what, and why | `docs/architecture.yml`, the rules |
| wording, where a box sits, where the tool looks for code | `tools/architecture/description.yml` |
| the tables drawn | nothing by hand: a test writes the schema files ([Databases](#databases)) |

- **A layer, part or caller named in one of the two files and not the other fails the run**, naming it.
- **A new area of the code** needs an entry under a layer in `description.yml`, or this package's tests fail.
- **A path written in backticks** in a description's intro becomes a link to GitHub.

## The pages

| Page | Shows |
|---|---|
| Services (the front page) | Cockpit, the Harness Monitor, the widget and the calls between them, then What changed |
| a service: Design | the intended design only, drawn from the rules |
| a service: Logical | the same design with the calls found in the code laid over it |
| a service: Deployment | each environment: what it runs on, what ships it, its storage, queues, settings and the names of its secrets |
| Modules and Dependencies | which area of the code imports which |
| a database | its tables, columns, indexes and relations |

### Design

Each rule carries a mark:

- **agreed**: the rule has `agreed: true`.
- **question for you**: it has a `question`, or no reason.
- **drafted, not agreed**: anything else.

### Logical

| Line | Means |
|---|---|
| grey, with a file count | the design allows it and the code does it |
| red, numbered | the code does it and the design does not allow it |
| grey, marked ✓ | not allowed, but accepted with a reason for every file that does it |
| dotted | the design allows it and no file does it |
| dashed blue | how a caller reaches the service |

Evidence is an import, or a match of the `marker` pattern that finds a store or an outside service. Comments do not count.

**CI fails on a red line** unless `known breaches` in `docs/architecture.yml` names the file. That list only shrinks, and its lines stay red on the page.

**To accept a red line**, add it to `accepted` in `docs/architecture.yml` in a pull request, with `from`, `to`, the `files` and the `reason`. A file the entry does not name stays red. In either list, CI also fails on a file that no longer makes the call.

**Every source folder belongs to exactly one part.** A folder in none or in two fails the tests, because its calls could not be checked. A folder nearly everything reads goes in `noLine` instead.

**Only Cockpit is ruled inside.** In the Harness Monitor every line between layers is allowed. The widget is Kotlin, so its lines are found by class and function names, and a common word can draw a line that is not there.

### Modules and Dependencies

- **Modules** shows each area in its layer, above what it imports. An import that a longer chain already covers is not drawn.
- **Dependencies** counts, per cell, the files in the row's area that import the column's area. A file counts once, type-only imports count, and tests and third-party packages do not.
- **The order** leaves the fewest imports pointing up. It is exact up to 23 areas and approximate beyond, and the page says which. `pins` in `description.yml` corrects it.
- **Red** is an import pointing up the order, usually half of a cycle.
- **`readByEveryone`** lists areas whose imports never count, such as the API's root files.

| Mark | When |
|---|---|
| undescribed | the area is on disk and not in `description.yml` |
| gone | the area is described and no longer on disk |
| imports beyond the SDK | a connector package imports another workspace package that `connectorRule` does not allow it |

Nothing fails on the last mark here.

A core file belongs to a connector when its **file name** holds the connector's name as a whole word: `gmail-check.ts` does and `gmailish.ts` does not.

### What changed

The foot of the front page lists what changed since the commit the live report was drawn from. It redraws that commit with today's tool and compares the two, so a change to the tool alone lists nothing and a missed night loses nothing.

- File and line counts are not changes.
- New rule breaches, new upward imports and connector files arriving in the core come first.
- If the earlier report cannot be read or its commit cannot be drawn, the section says why and the run goes on.

## Databases

The pages read two schema files, because the nightly job has no Workers runtime. A test in each app writes its file from a real database after every migration has run. A schema change fails that test until you write the file again:

```bash
pnpm --filter @cockpit/api exec vitest run tests/integration/db/schema-file.test.ts -u
pnpm --filter @harness-monitor/worker exec vitest run tests/integration/schema-file.test.ts -u
```

A table, column or index is struck through in red when any of these holds:

- `NO_LONGER_USED` in `apps/api/src/accounts/schema.ts` lists it, with the reason.
- No query is written against it (register only).
- No code outside the schema files names it.
- It is an index on such a column.

**These checks go by name, so do not delete a column on the mark alone.** A column read only as part of a whole row is marked though it is used. One named like a common word is never marked.

## The table pages

Register, account store and Harness Monitor each have one. The first tab shows relations and the second every column. A line runs from a pointing column to the row it points at.

The Monitor's SQL declares no foreign keys. Its relations are guessed from column names, and the page says so. Its tables are never marked as unused.

## Deployment

- An environment comes from a Wrangler config, and its top level is production. Cron schedules and static assets are inherited from there; a binding an environment does not declare is one it does not have.
- A setting whose name looks like a secret shows `(set)`, never its value.
- **One known mistake:** `deploy-harness-monitor.yml` is drawn as deploying Cockpit's production, because it runs `wrangler deploy` with no environment. `shippedBy` in `description.yml` corrects the Monitor's own page only.

## Running it

```bash
pnpm architecture                          # from the repository root; writes tools/architecture/out/
pnpm --filter @cockpit/architecture model  # model.json alone
pnpm --filter @cockpit/architecture test
```

From `tools/architecture`, `node src/cli.js --help` lists the options. These are the useful ones:

| Option | Does |
|---|---|
| `--previous https://michaelvanhoutte.github.io/cockpit/architecture/model.json` | fills What changed against the live report |
| `--root <folder>` | draws another checkout |
| `--monitor <address>` | links the Harness Monitor's pages |

- **A file it cannot read fails the run and writes nothing**, so the live report stays as it was.
- Links to GitHub need `GITHUB_REPOSITORY` set to `owner/name`. GitHub Actions sets it; a local run does not.
- It needs no token. Only `--previous` uses the network.
- In `src/`, `read.js` touches the disk and git, `model.js` works everything out, and `render/` draws.

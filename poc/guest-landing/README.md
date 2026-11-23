# Guest landing POC

Throwaway. The spec source for the guest demo ticket's landing: **C · trimmed storyline** (`C-chosen-trimmed.png`) was picked.

Built against a running `pnpm dev`, signed in as guest, through the command API rather than a seed change:

1. `build-landing.mjs` adds the *Cutover storyline* whiteboard to Halcyon Health › Platform migration (four boxes, Leads to links), puts it full width above *This week's priorities* shown as a board with the stages *Building* and *In review*, nests two Items under the cutover runbook, sets one Item Waiting for reply and finishes another. Card coordinates are relative to their box.
2. `set-stages.mjs` moves three started Items into stages.
3. `trim.mjs` dismisses everything not part of the story: the Inbox to 3, each workstream Panel to 2–4 Items.

`A-today.png` is the landing before; `B-*` the untrimmed version, closed and opened.

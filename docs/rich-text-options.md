# Rich text for an Item description

**Decided and built: Milkdown**, loaded only when a form needs it. Descriptions are stored as Markdown, because you can switch to a source view and back. The measurements are from September 2026 (Milkdown 7.22.1, Tiptap 3.31.0) and are kept in [poc/rich-text-spike](../poc/rich-text-spike/readme.md).

## The candidates

| Editor | Verdict | Reason |
|---|---|---|
| **Milkdown** | Chosen | Works on Markdown directly, was smaller than Tiptap when measured, and kept more of the text. Tables and images came with it. |
| Tiptap | The fallback | Lost or changed text when converting to Markdown and back. |
| Lexical | Rejected | Tables and images would need Markdown conversion written by hand. It can run in tests without a browser page, which the others cannot. |
| A plain text box with a preview | Rejected | Bold has to look bold while you type. |
| Our own editor | Rejected | Browsers and phone keyboards differ too much. |

## What the spike found

| Editor, with tables | Compressed size |
|---|---|
| Milkdown | 130 KB |
| Tiptap | 153 KB |

Either is too large to load when the app opens, so the editor stays a separate download. `scripts/lib/bundle-budget.mjs` holds the limits.

## Fidelity, measured

Twenty real descriptions went through each editor and back. Both tidy the Markdown, for example making all bullets the same sign, and change nothing more on a second pass. They differed in this:

| Text | Milkdown | Tiptap |
|---|---|---|
| A table, when tables are not switched on | Kept as plain text | **Deleted without a word** |
| `a < b` | Kept | Stored as `a &lt; b` |
| `<b>bold</b>` | Kept as text | Turned into bold |
| `<script>` | Kept, shown as harmless text | Whole line deleted |

**So the editor accepts more than its toolbar offers** (`apps/web/src/description/syntax.ts`): what an editor does not know, it may delete. Do not narrow that list to match the buttons.

## Two corrections to what is written above

Both editors' published documentation was misleading on these points:

- **Milkdown's `html` node is safe. Keep it.** It shows raw HTML as text and runs nothing. Removing it would delete what somebody pasted.
- **Both editors hide an unsafe link such as `javascript:` on screen, but keep it in the stored Markdown.** Cockpit therefore checks the address itself when a link is made (`apps/web/src/description/safeHref.ts`).

**If a description is ever shown without the editor, use `react-markdown`**, which never makes an HTML string. `marked` passes raw HTML through, and descriptions hold text from other people's mail.

## Testability and mobile

The editor measures itself on screen, which the simulated page in our fast tests cannot do. `apps/web/tests/setup.ts` fakes just enough for it to start. Anything about the cursor, a selection or the toolbar needs a browser test.

## What would change this

- Milkdown going a year without a release. It is a much smaller project than the other two. Moving to Tiptap keeps the stored Markdown, not the code written around the editor.
- Several people editing one description at the same time. That needs a different kind of editor, so the choice starts again.

Throwaway line, never merge.

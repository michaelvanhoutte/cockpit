# Explainer video: style POC

Three ways of animating the guest explainer for "Guest demo: there is no video saying what Cockpit is for" (issue 1975), over the storyline that issue settles: three acts and a close, on the Halcyon Health cutover. Every screen is faked in React and there is no voice; it answers how the video should move, not what it says.

```bash
cd poc/explainer-video
pnpm install --ignore-workspace
pnpm dev        # http://localhost:6175, the style in the URL's hash: #calm, #kinetic, #sketch
```

| Style | Moves | Problems drawn as | Scene change | Captions |
|---|---|---|---|---|
| A · Calm | eased, soft rises, camera creeps in | dashed outlines fading in | cross-fade | fade up |
| B · Kinetic | springs with a small overshoot | dashed outlines fading in | pushed in from the right | word by word |
| C · Sketch | eased, quicker | hand-drawn lines drawing themselves, handwritten labels | circle wipe | drawn underline |

`src/style.ts` holds what differs between them, `src/scenes.tsx` the eleven scenes, `src/kit.tsx` the faked Cockpit screens. Remotion is used under its evaluation terms; the real render needs the licence check the issue names.

## Five clips

Made at the quality we would ship, after the three styles above were judged amateurish, in conselit.be's look (Source Serif 4 headlines, Inter, ochre). Each clip stands alone; all are 20 seconds but Clip2, which is 11.

| Composition | What it shows |
|---|---|
| `Clip1` | a thought said at the wheel slips away; said into the Car view, Claude tidies it into a task |
| `Clip2` | the same thing said twice is flagged *Duplicate?*, and its form keeps the first (11 seconds) |
| `Clip3` | starred in Gmail, saved in Teams: both land in one Inbox (the demo has no Outlook item) |
| `Clip4` | the sign-off row follows the email sent to Hanne (*Follow an email…*) and waits; her reply comes in on Gmail; the row says she replied and the wait has ended |
| `Clip6` | the Inbox grouped by where Claude would file each note; *File all* on the Data migration group moves both notes onto that Panel |
| `Clip5` | along the project's whiteboard, a card dragged to its next stage on the board, and the whiteboard following |

**Every Cockpit screen is the app's own, captured from `pnpm dev`.** `capture.mjs` saves the Platform migration dashboard as seeded. `capture-states.mjs` drives the app through each change the clips show and saves the screen after each: two notes spoken into the real Car view on a phone-sized page (only the microphone and transcriber stood in for) and read by Claude, the duplicate question and the keep, the board's drag, and the Inbox grouped by Claude's suggestions with one group filed by *File all* (the Inbox dragged to 440px so each group's header shows its whole place). `capture-follow.mjs` captures Clip4's screens as the seeded Michael, since the guest connects no mailbox: it lays out a Workspace like the demo's Halcyon Health, connects Gmail to the local stub mailbox (`scripts/lib/stub-issuer.mjs`), follows the email sent to Hanne, adds her reply there and has Cockpit's real connection read it, then deletes the Workspace. Restart `pnpm dev` before it, so the stub mailbox holds no email from an earlier run. A clip only lights a row, folds one in or out, lays the app's form over the screen or rings a whiteboard card; what a row says is what the app wrote. Gmail and Teams are drawn after their real layouts with no vendor logo.

The state capture needs the model key in `apps/api/.dev.vars` (Claude reads the notes; a few small calls) and resets the local guest account before each part and at the end (`pnpm guest:reset --env local`, this worktree's own database only).

```bash
node poc/explainer-video/capture.mjs          # with this worktree's pnpm dev running; finds its port itself
node poc/explainer-video/capture-states.mjs   # about three minutes`nnode poc/explainer-video/capture-follow.mjs   # Clip4, about a minute
cd poc/explainer-video
npx remotion render src/Root.tsx Clip1 out/clip1.mp4 --crf=18            # Clip1 … Clip5; about a minute each
node frames.mjs Clip2 1.3 7.5                                             # review stills of one clip at those seconds
node steady.mjs Clip4 12.5 4 1000,180,800,700                             # a held shot must not change between frames
```

**Hold a shot still, and place screens on whole pixels.** A slow creep in scale, a position at a fraction of a pixel, or a screen kept as a 3D layer makes its text and hairlines snap differently each frame, which plays as a shimmer; `steady.mjs` counts the pixels that change in a region across consecutive frames, and a held shot should show none.

**What still breaks quietly**: the clips name a few demo rows by id or title (Els's and Sara's messages, the waiting sign-off, the card dragged), and a change that drops one stops the capture or the render with an error. But the Gmail, Teams and Hanne's-reply windows repeat what those messages say, in `src/clip3/apps.tsx` and `src/clip4/Clip4.tsx`, so a change to their words in the demo has to be made there too.

**Nothing here is maintained.** It exists to pick a style; the choice goes into the issue.

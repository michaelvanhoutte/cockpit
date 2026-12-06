/**
 * POC (throwaway): Workspace, Dashboard and Panel in one small picture of
 * Cockpit itself, shown in each `+` window with the level being made lit and
 * the other two dimmed, so the three are told apart at a glance instead of
 * from a paragraph. Each level's one line sits beside its own row.
 */

export type Level = 'workspace' | 'dashboard' | 'panel';

/** One line per level, read beside its row of the picture. */
const LEVEL_SAYS: Record<Level, { name: string; line: string }> = {
  workspace: { name: 'Workspace', line: 'a separate world with its own mail' },
  dashboard: { name: 'Dashboard', line: 'a page of it, one per project or customer' },
  panel: { name: 'Panel', line: 'a box of Items; one Item can sit in two' },
};

/** When to make another, said under the picture for the level being made. */
export const WHEN_TO_MAKE_ONE: Record<Level, string> = {
  workspace: 'Most people need one. Make another only for a different life, like a second employer: nothing is shared between them.',
  dashboard: 'Same mail, same Items: a Dashboard is another page of them.',
  panel: 'Name it after what you would look for: a customer, Waiting on others, Next board meeting.',
};

function Item({ text, shared = false, show }: { text: string; shared?: boolean; show: boolean }) {
  return (
    <div
      className={`truncate rounded-[3px] px-1.5 py-0.5 text-[11px] leading-tight ${
        shared && show ? 'bg-accent text-on-accent' : 'bg-field text-ink-soft'
      }`}
    >
      {text}
    </div>
  );
}

function Label({ level, of }: { level: Level; of: Level }) {
  const here = level === of;
  return (
    <div className={`text-xs leading-snug ${here ? 'text-ink' : 'text-ink-faint'}`}>
      <span className={`font-semibold ${here ? 'text-accent-deep' : ''}`}>{LEVEL_SAYS[of].name}</span>
      <br />
      {LEVEL_SAYS[of].line}
    </div>
  );
}

export function ThreeLevels({ level }: { level: Level }) {
  const row = (one: Level) =>
    `rounded-[5px] p-1 transition-opacity ${level === one ? 'ring-2 ring-accent' : 'opacity-40'}`;
  const showShared = level === 'panel';
  return (
    <div className="grid grid-cols-[1fr_9.5rem] items-center gap-x-3 gap-y-2 rounded-md bg-ground p-2.5 mt-3" aria-hidden="true">
      <div className={`flex gap-1 bg-accent/60 ${row('workspace')}`}>
        <span className="rounded-[3px] bg-white/25 px-2 py-0.5 text-[11px] font-semibold text-chrome-ink">Work ✉</span>
        <span className="px-2 py-0.5 text-[11px] text-chrome-ink-soft">Freelance ✉</span>
      </div>
      <Label level={level} of="workspace" />

      <div className={`flex gap-1 ${row('dashboard')}`}>
        <span className="rounded-[3px] bg-surface px-2 py-0.5 text-[11px] font-semibold text-ink">Atlas</span>
        <span className="px-2 py-0.5 text-[11px] text-ink-faint">Hiring</span>
        <span className="px-1 py-0.5 text-[11px] text-ink-faint">+</span>
      </div>
      <Label level={level} of="dashboard" />

      <div className={`grid grid-cols-2 gap-1.5 ${row('panel')}`}>
        <div className="flex min-w-0 flex-col gap-1 rounded-[4px] bg-surface p-1.5">
          <div className="text-[10px] font-semibold tracking-wide text-accent-deep uppercase">Contract</div>
          <Item text="Send the quote" shared show={showShared} />
          <Item text="Sign the NDA" show={showShared} />
        </div>
        <div className="flex min-w-0 flex-col gap-1 rounded-[4px] bg-surface p-1.5">
          <div className="text-[10px] font-semibold tracking-wide text-accent-deep uppercase">Waiting on</div>
          <Item text="Send the quote" shared show={showShared} />
          <Item text="Legal's reply" show={showShared} />
        </div>
      </div>
      <Label level={level} of="panel" />
    </div>
  );
}

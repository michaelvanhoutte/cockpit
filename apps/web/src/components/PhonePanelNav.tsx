/**
 * The row above an open Panel on a phone ("Phone shell: Panel cards that open a
 * Panel full screen", issue 2329): back to the cards, and the Panels either
 * side of this one, named, in the Dashboard's Layout order. Buttons rather than
 * a sideways swipe, because a swipe on a row already dismisses it.
 */
export function PhonePanelNav({
  order,
  at,
  names,
  dashboardName,
  onGo,
  onBack,
}: {
  order: readonly string[];
  at: string;
  names: ReadonlyMap<string, string>;
  dashboardName: string;
  onGo: (panelId: string) => void;
  onBack: () => void;
}) {
  const index = order.indexOf(at);
  const before = index > 0 ? order[index - 1] : undefined;
  const after = index >= 0 ? order[index + 1] : undefined;
  return (
    <div className="flex items-center gap-1 px-1 pb-1" data-phone-panel-nav="">
      <button type="button" onClick={onBack} className="flex min-h-11 min-w-0 items-center gap-1 px-2 text-sm text-ink-soft">
        <span aria-hidden="true">‹</span> <span className="truncate">{dashboardName}</span>
      </button>
      <span className="flex-1" />
      {before !== undefined && (
        <button type="button" onClick={() => onGo(before)} className="min-h-11 min-w-0 max-w-[40%] truncate px-2 text-sm text-ink-faint">
          ‹ {names.get(before)}
        </button>
      )}
      {after !== undefined && (
        <button type="button" onClick={() => onGo(after)} className="min-h-11 min-w-0 max-w-[40%] truncate px-2 text-sm text-ink-faint">
          {names.get(after)} ›
        </button>
      )}
    </div>
  );
}

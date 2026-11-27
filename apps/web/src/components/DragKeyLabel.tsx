import { useEffect } from 'react';
import { forgetWhatLettingGoDoes, useDragKeyLabel } from '../dragKeyLabel';

/**
 * What a held key makes letting go do, drawn just below and right of the pointer, in the style of the *Put inside*
 * label ("Show what a held Shift or Ctrl does as a row is dragged", issue 2030). Mounted once, by the shell.
 *
 * It goes where the drag does: as every `dragover` begins (the place the pointer is over says it again where it
 * has something to say), when the drag leaves the window, ends or drops.
 */
export function DragKeyLabel() {
  const shown = useDragKeyLabel();
  useEffect(() => {
    const leftTheWindow = (event: DragEvent) => {
      if (event.relatedTarget === null) forgetWhatLettingGoDoes();
    };
    window.addEventListener('dragover', forgetWhatLettingGoDoes, true);
    window.addEventListener('dragleave', leftTheWindow, true);
    window.addEventListener('drop', forgetWhatLettingGoDoes, true);
    window.addEventListener('dragend', forgetWhatLettingGoDoes, true);
    return () => {
      window.removeEventListener('dragover', forgetWhatLettingGoDoes, true);
      window.removeEventListener('dragleave', leftTheWindow, true);
      window.removeEventListener('drop', forgetWhatLettingGoDoes, true);
      window.removeEventListener('dragend', forgetWhatLettingGoDoes, true);
    };
  }, []);
  if (!shown) return null;
  return (
    <span
      data-drag-key-label=""
      className="pointer-events-none fixed z-[1000] rounded bg-accent px-1.5 py-0.5 text-[11px] font-medium text-white shadow"
      style={{ left: shown.x + 14, top: shown.y + 18 }}
    >
      {shown.text}
    </span>
  );
}

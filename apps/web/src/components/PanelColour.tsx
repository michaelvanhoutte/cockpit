import { SWATCHES, type Swatch } from '@cockpit/shared/board';
import { swatchInk, swatchLabel, swatchTint } from '../panelColour';

/**
 * *Colour* in Panel settings ("Brainstorming: Panels can't be told apart at a
 * glance", issue 1832): the eight swatches or *None*. A pick is held by the
 * form and applied with the rest on Save, so Cancel keeps the Panel as it was.
 */
export function PanelColourSection({ colour, onChange }: { colour: Swatch | null; onChange: (next: Swatch | null) => void }) {
  return (
    <div className="flex flex-col gap-3">
      <p className="text-ink-soft">Drawn on its header and border in the lists.</p>
      <div className="flex flex-wrap items-center gap-2" role="radiogroup" aria-label="Colour">
        {SWATCHES.map((one) => (
          <button
            key={one}
            type="button"
            role="radio"
            aria-checked={colour === one}
            aria-label={swatchLabel(one)}
            title={swatchLabel(one)}
            onClick={() => onChange(one)}
            className={`size-7 rounded-full border-2 ${colour === one ? 'ring-2 ring-accent ring-offset-2 ring-offset-surface' : ''}`}
            style={{ background: swatchTint(one), borderColor: swatchInk(one) }}
          />
        ))}
        <button
          type="button"
          role="radio"
          aria-checked={colour === null}
          onClick={() => onChange(null)}
          className={`rounded-full border border-shade/20 px-3 py-1 text-ink-soft ${colour === null ? 'ring-2 ring-accent ring-offset-2 ring-offset-surface' : ''}`}
        >
          None
        </button>
      </div>
      <p className="text-xs text-ink-faint">Applied when you press Save, like the other tabs.</p>
    </div>
  );
}

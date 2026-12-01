import { DICTATION_LANGUAGES, type DictationLanguage } from '@cockpit/shared';
import { DICTATION_TAGS, type DictationLanguageChoice } from '../dictationLanguage';

/**
 * The EN/NL tag beside the mic, in Write and in the Car view ("Dictation: Whisper writes spoken Dutch or English as gibberish in another language", issue 2076): two buttons, neither lit at first.
 * Tapping one lights it, tapping the lit one clears it, tapping the other
 * switches. Both are disabled while a recording runs, since its language is
 * the one it started under. There is no "Auto": neither lit is the automatic
 * state. The view draws the buttons (`buttonClass`), since Write's strip and the
 * Car view's footer look different.
 */
export function DictationLanguageTag({
  choice,
  disabled,
  buttonClass,
}: {
  choice: DictationLanguageChoice;
  disabled: boolean;
  buttonClass: (selected: boolean) => string;
}) {
  return (
    <>
      {DICTATION_LANGUAGES.map((language: DictationLanguage) => {
        const { tag, name } = DICTATION_TAGS[language];
        const selected = choice.language === language;
        return (
          <button
            key={language}
            type="button"
            onClick={() => choice.tap(language)}
            disabled={disabled}
            aria-pressed={selected}
            aria-label={`Dictation language: ${name}`}
            title={selected ? `Dictating in ${name}. Tap to clear.` : `Dictate in ${name}`}
            className={buttonClass(selected)}
          >
            {tag}
          </button>
        );
      })}
    </>
  );
}

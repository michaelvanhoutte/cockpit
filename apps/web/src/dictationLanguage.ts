import { useEffect, useRef, useState } from 'react';
import { dictationLanguageSchema, type DictationLanguage } from '@cockpit/shared';
import { browserStore } from './lastVisited';

/**
 * The language a person names for what they dictate: **none, English or Dutch**,
 * chosen on the EN/NL tag beside the mic in Write and in the Car view ("Dictation: Whisper writes spoken Dutch or English as gibberish in another language", issue 2076).
 *
 * None is the start and the automatic state: Whisper then hears the language
 * from the speech alone. Named, every recording made on this device is
 * transcribed in it, until the same tag is tapped again to clear it.
 *
 * **Kept per device, not per account, and shared by the two views**, as the
 * tag before Whisper was (issue 714), but under a key of its own: the old key
 * (`cockpit.dictation-language`) is never read, so a device that chose English
 * months ago starts at none rather than waking up on it.
 */

export const DICTATION_LANGUAGE_KEY = 'cockpit.dictation-language-named';

/** What each tag says and its name, for the button's label. */
export const DICTATION_TAGS: Record<DictationLanguage, { tag: string; name: string }> = {
  en: { tag: 'EN', name: 'English' },
  nl: { tag: 'NL', name: 'Dutch' },
};

/** The language this device has named, or null for none - also where storage refuses or holds anything else. */
export function readDictationLanguage(store: Storage | undefined): DictationLanguage | null {
  try {
    const stored = dictationLanguageSchema.safeParse(store?.getItem(DICTATION_LANGUAGE_KEY));
    return stored.success ? stored.data : null;
  } catch {
    return null;
  }
}

export function writeDictationLanguage(store: Storage | undefined, language: DictationLanguage | null): void {
  try {
    if (language === null) store?.removeItem(DICTATION_LANGUAGE_KEY);
    else store?.setItem(DICTATION_LANGUAGE_KEY, language);
  } catch {
    // Not remembered; this visit still uses the choice.
  }
}

export interface DictationLanguageChoice {
  /** What the tag shows now. */
  language: DictationLanguage | null;
  /** Taps a tag: selects it, clears it where it is the selected one, or switches from the other. */
  tap(language: DictationLanguage): void;
  /** What the choice is this instant, for a recording that has just stopped. */
  now(): DictationLanguage | null;
}

/**
 * The device's choice for a view. Another tab's change is read as it happens, so
 * the tag there shows it and its next recording carries it.
 */
export function useDictationLanguage(store: Storage | undefined = browserStore()): DictationLanguageChoice {
  const [language, setLanguage] = useState(() => readDictationLanguage(store));
  const current = useRef(language);
  current.current = language;
  useEffect(() => {
    const heard = (event: StorageEvent) => {
      if (event.storageArea === store && (event.key === DICTATION_LANGUAGE_KEY || event.key === null)) {
        setLanguage(readDictationLanguage(store));
      }
    };
    window.addEventListener('storage', heard);
    return () => window.removeEventListener('storage', heard);
  }, [store]);
  return {
    language,
    tap: (tapped) => {
      const next = current.current === tapped ? null : tapped;
      current.current = next;
      writeDictationLanguage(store, next);
      setLanguage(next);
    },
    now: () => current.current,
  };
}

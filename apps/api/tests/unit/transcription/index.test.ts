import { describe, expect, it } from 'vitest';
import { TRANSCRIPTION_MODEL, WhisperTranscriber, base64Of } from '../../../src/transcription/index.js';

/**
 * Unit level: what Whisper is asked is the edge, so Workers AI is faked at the
 * binding and what its `run` was handed is the outcome ("Dictation: Whisper writes spoken Dutch or English as gibberish in another language", issue 2076).
 */

const AUDIO = new Uint8Array([0x1a, 0x45, 0xdf, 0xa3, 1, 2, 3]);

/** A Workers AI that answers every call with the same words and remembers what it was asked. */
function whisper() {
  const asked: { model: string; input: Record<string, unknown> }[] = [];
  const ai = {
    run: async (model: string, input: Record<string, unknown>) => {
      asked.push({ model, input });
      return { text: 'words' };
    },
  } as unknown as ConstructorParameters<typeof WhisperTranscriber>[0];
  return { asked, transcriber: new WhisperTranscriber(ai, async () => {}) };
}

describe('Capture', () => {
  describe('Whisper hears only the speech, and writes in the language named with the recording, where one is', () => {
    it.each([
      { situation: 'a recording with no language named', language: undefined, asksFor: { vad_filter: true } },
      { situation: 'a recording named Dutch', language: 'nl' as const, asksFor: { vad_filter: true, language: 'nl' } },
      { situation: 'a recording named English', language: 'en' as const, asksFor: { vad_filter: true, language: 'en' } },
    ])('$situation', async ({ language, asksFor }) => {
      const { asked, transcriber } = whisper();

      const words = await transcriber.transcribe(AUDIO, 'account', language);

      expect(words).toBe('words');
      expect(asked).toEqual([{ model: TRANSCRIPTION_MODEL, input: { audio: base64Of(AUDIO), ...asksFor } }]);
      // No language key at all where none was named, not an empty or undefined one.
      if (language === undefined) expect(Object.keys(asked[0]!.input)).not.toContain('language');
    });
  });
});

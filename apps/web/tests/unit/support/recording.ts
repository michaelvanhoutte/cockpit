import { act } from '@testing-library/react';
import type { DictationLanguage } from '@cockpit/shared';
import { CommandRefused } from '../../../src/api/client';
import { TooManyTranscriptions } from '../../../src/api/transcription';
import type { RecordingEvents, RecordingSession, StartRecording } from '../../../src/recording';

/**
 * The phone's recorder and the Worker's transcription, both of which are third
 * parties here and have no working implementation in jsdom: these do what they
 * are told. A recording is a tiny blob; what matters is when it started, when it
 * was stopped or let go, and what the transcription answers and when.
 */

/**
 * How long the last recording lasted, added to `Date.now` from its stop until
 * the next one starts, so a test that taps the mic twice straight away still has
 * a recording of the length it says, which the hook reads off the clock. Never
 * more than one recording's length, so the clock never drifts far from `new
 * Date()`. A test on fake timers moves its own clock instead.
 */
let lasted = 0;
const realNow = Date.now.bind(Date);
Date.now = () => realNow() + lasted;

/** What a recording is by default: long enough to be kept and sent. */
const SECONDS_BY_DEFAULT = 2000;

export class FakeRecording implements RecordingSession {
  stopped = false;
  cancelled = false;
  constructor(
    private readonly events: RecordingEvents = {},
    private readonly how: { lastsMs: number; sound: boolean } = { lastsMs: SECONDS_BY_DEFAULT, sound: true },
  ) {}
  stop(): Promise<Blob> {
    this.stopped = true;
    lasted = this.how.lastsMs;
    return Promise.resolve(new Blob(this.how.sound ? ['audio'] : [], { type: 'audio/webm' }));
  }
  cancel(): void {
    this.cancelled = true;
  }
  /** The recorder ended without being stopped: the microphone taken, the recorder failing. */
  async endsByItself() {
    await act(async () => this.events.endedByItself?.());
  }
}

/** A browser that can record, and every recording it has made. */
export function aRecorder() {
  const made: FakeRecording[] = [];
  let refusal: { name: string } | null = null;
  let held: ((session: FakeRecording) => void) | null = null;
  let holdNext = false;
  const how = { lastsMs: SECONDS_BY_DEFAULT, sound: true };
  const record: StartRecording = (events) => {
    if (refusal) return Promise.reject(Object.assign(new Error('refused'), refusal));
    lasted = 0;
    const session = new FakeRecording(events, { ...how });
    made.push(session);
    if (holdNext) {
      holdNext = false;
      return new Promise((resolve) => {
        held = resolve as (session: FakeRecording) => void;
      });
    }
    return Promise.resolve(session);
  };
  return {
    record,
    /** Every recording started, newest last. */
    recordings: () => made,
    /** The recording in progress now. */
    current: () => made.at(-1)!,
    /** Recordings made from here on last this long, in milliseconds, when stopped. */
    lasts(ms: number) {
      how.lastsMs = ms;
    },
    /** Recordings made from here on come back with no bytes. */
    recordsNoSound() {
      how.sound = false;
    },
    /** The next ask for the microphone is refused the way `getUserMedia` refuses: by the error's name. */
    refusesWith(name: string) {
      refusal = { name };
    },
    /** The next ask for the microphone waits, as it does while the permission prompt is up. */
    holdsTheNextAsk() {
      holdNext = true;
    },
    /** The permission was given. */
    async allows() {
      await act(async () => held?.(made.at(-1)!));
    },
  };
}

/** A few turns of the event loop: a recording is kept on the device before it is sent, and its words land after the device is asked again. */
const deviceTurns = async () => {
  for (let i = 0; i < 30; i++) await new Promise((resolve) => setImmediate(resolve));
};

/**
 * A transcription that answers when the test says so. Each answer goes to the
 * latest request still waiting, waited for where it has not been sent yet, and
 * returns once what follows from it on the device has settled.
 */
export function aTranscriber() {
  const asked: {
    resolve: (words: string) => void;
    reject: (reason: Error) => void;
    settled: boolean;
    language: DictationLanguage | undefined;
  }[] = [];
  const settle = async (how: (one: (typeof asked)[number]) => void) => {
    await act(async () => {
      let waiting = asked.filter((one) => !one.settled).at(-1);
      for (let i = 0; !waiting && i < 50; i++) {
        await deviceTurns();
        waiting = asked.filter((one) => !one.settled).at(-1);
      }
      if (!waiting) throw new Error('nothing was sent to transcribe');
      waiting.settled = true;
      how(waiting);
      await deviceTurns();
    });
  };
  return {
    transcribe: (_recording: Blob, language?: DictationLanguage) =>
      new Promise<string>((resolve, reject) => {
        asked.push({ resolve, reject, settled: false, language });
      }),
    /** The language each recording was sent with, in the order sent; undefined for none. */
    languages: () => asked.map((one) => one.language),
    /** How many recordings were sent. */
    sent: () => asked.length,
    answers: (words: string) => settle((one) => one.resolve(words)),
    fails: () => settle((one) => one.reject(new Error('no connection'))),
    /** The Worker held the account to its transcriptions a minute. */
    isTurnedAway: () => settle((one) => one.reject(new TooManyTranscriptions())),
    /** The Worker refused it as empty. */
    isRefusedAsEmpty: () =>
      settle((one) => one.reject(new CommandRefused(400, 'The recording could not be transcribed (400).'))),
  };
}

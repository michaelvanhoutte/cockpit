import { describe, expect, it } from 'vitest';
import { WAITS_FOR_AN_IMAGE_SECONDS, imagesToRead, nextWait, typeOfImageBytes } from '../../../src/jobs/capture-images.js';
import { base64Of } from '../../../src/domain/attachments.js';
import { QUEUE_RETRIES } from '../../../src/jobs/index.js';

/**
 * "Capture: a captured chat screenshot is never seen by the reading" (issue 2149): which of a capture's files the reading is
 * sent with, and how long it waits for an upload that is late. Fetching them from the bucket is proved against a real one
 * (tests/integration/http/chat-screenshots.test.ts).
 */
describe('Capture', () => {
  describe('the first three images a capture announced are the ones read, in order', () => {
    const file = (id: string, type: string) => ({ id, type });

    it.each([
      { situation: 'one screenshot', files: [file('a', 'image/png')], read: ['a'] },
      { situation: 'five images', files: ['a', 'b', 'c', 'd', 'e'].map((id) => file(id, 'image/png')), read: ['a', 'b', 'c'] },
      { situation: 'a PDF first, then two images', files: [file('pdf', 'application/pdf'), file('a', 'image/jpeg'), file('b', 'image/webp')], read: ['a', 'b'] },
      { situation: 'a video and a text file', files: [file('v', 'video/mp4'), file('t', 'text/plain')], read: [] },
      { situation: 'a gif among four images', files: [file('a', 'image/gif'), file('b', 'image/png'), file('c', 'image/png'), file('d', 'image/png')], read: ['a', 'b', 'c'] },
      { situation: 'no files named', files: undefined, read: [] },
    ])('reads $read for $situation', ({ files, read }) => {
      expect(imagesToRead(files)).toEqual(read);
    });
  });

  describe('waiting for an upload and failing a call are counted apart', () => {
    it('waits six times, each longer than the one before, for about ten minutes in all', () => {
      expect(WAITS_FOR_AN_IMAGE_SECONDS).toHaveLength(6);
      expect([...WAITS_FOR_AN_IMAGE_SECONDS]).toEqual([...WAITS_FOR_AN_IMAGE_SECONDS].sort((a, b) => a - b));
      expect(WAITS_FOR_AN_IMAGE_SECONDS.reduce((sum, seconds) => sum + seconds, 0)).toBe(600);
    });

    it.each([
      { waited: 0, wait: 5 },
      { waited: 3, wait: 100 },
      { waited: 5, wait: 240 },
      { waited: 6, wait: null },
    ])('after $waited waits it waits $wait seconds', ({ waited, wait }) => {
      expect(nextWait(waited)).toBe(wait);
    });

    it('is decided by the waits already made alone, so a call that fails after waiting still has all its retries', () => {
      // The wait is a message of its own: a delivery is counted from 1 again, and only the queue's own retries make it the last.
      expect(nextWait.length).toBe(1);
      expect(QUEUE_RETRIES).toBe(3);
    });
  });

  describe('an image is the type its first bytes show', () => {
    const webp = [0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50];

    it.each([
      { situation: 'a PNG', bytes: [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1], type: 'image/png' },
      { situation: 'a JPEG', bytes: [0xff, 0xd8, 0xff, 0xe0], type: 'image/jpeg' },
      { situation: 'a GIF', bytes: [0x47, 0x49, 0x46, 0x38, 0x39, 0x61], type: 'image/gif' },
      { situation: 'a WebP', bytes: webp, type: 'image/webp' },
      { situation: 'a WAV, which opens as a WebP does', bytes: [0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x41, 0x56, 0x45], type: null },
      { situation: 'a PNG cut short', bytes: [0x89, 0x50, 0x4e], type: null },
      { situation: 'a HEIC', bytes: [0, 0, 0, 0x18, 0x66, 0x74, 0x79, 0x70, 0x68, 0x65, 0x69, 0x63], type: null },
      { situation: 'nothing', bytes: [], type: null },
    ])('reads $situation as $type', ({ bytes, type }) => {
      expect(typeOfImageBytes(Uint8Array.from(bytes))).toBe(type);
    });
  });

  it('writes bytes as base64, whatever their size', () => {
    const bytes = Uint8Array.from({ length: 70_000 }, (_, at) => at % 256);

    expect(atob(base64Of(bytes)).length).toBe(70_000);
    expect(base64Of(new Uint8Array([104, 105]))).toBe('aGk=');
  });
});

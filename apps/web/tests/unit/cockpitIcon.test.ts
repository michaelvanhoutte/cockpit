import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

/** F1: the icon ChatGPT's connect form accepts is a PNG of 256 x 256 px or larger, at most 10 KB. */
describe('the icon offered by Download icon', () => {
  const file = readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), '../../public/cockpit-icon.png'));

  it('is a PNG', () => {
    expect([...file.subarray(0, 8)]).toEqual([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  });

  it('is at least 256 x 256 px', () => {
    expect(file.readUInt32BE(16)).toBeGreaterThanOrEqual(256);
    expect(file.readUInt32BE(20)).toBeGreaterThanOrEqual(256);
  });

  it('is at most 10 KB', () => {
    expect(file.length).toBeLessThanOrEqual(10 * 1024);
  });
});

import { describe, expect, it } from 'vitest';
// The shipped file, read through Vite as a data URL rather than from the disk.
import icon from '../../public/cockpit-icon.png?inline';

/** F1: the icon ChatGPT's connect form accepts is a PNG of 256 x 256 px or larger, at most 10 KB. */
describe('MCP connections', () => {
  describe('the icon offered by Download icon', () => {
    const base64 = icon.slice(icon.indexOf(',') + 1);
    const file = Uint8Array.from(atob(base64), (char) => char.charCodeAt(0));
    const view = new DataView(file.buffer);

    it('is a PNG', () => {
      expect([...file.subarray(0, 8)]).toEqual([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    });

    it('is at least 256 x 256 px', () => {
      expect(view.getUint32(16)).toBeGreaterThanOrEqual(256);
      expect(view.getUint32(20)).toBeGreaterThanOrEqual(256);
    });

    it('is at most 10 KB', () => {
      expect(file.length).toBeLessThanOrEqual(10 * 1024);
    });
  });
});

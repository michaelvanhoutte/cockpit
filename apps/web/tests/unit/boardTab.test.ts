import { describe, expect, it } from 'vitest';
import { forgetEveryBoardTab, readBoardTab, writeBoardTab } from '../../src/boardTab';

/**
 * F1, and pure: which column a Panel's one-column board shows is read off and
 * written to a store handed in, the split `laterItems.test.ts` makes. That the
 * board draws from it is tests/unit/components/StageBoard.test.tsx.
 */
function aStore(): Storage {
  const held = new Map<string, string>();
  return {
    get length() {
      return held.size;
    },
    key: (i: number) => [...held.keys()][i] ?? null,
    getItem: (k: string) => held.get(k) ?? null,
    setItem: (k: string, v: string) => void held.set(k, v),
    removeItem: (k: string) => void held.delete(k),
  } as Storage;
}

const refusing = {
  get length(): number {
    throw new Error('refused');
  },
  key: () => {
    throw new Error('refused');
  },
  getItem: () => {
    throw new Error('refused');
  },
  setItem: () => {
    throw new Error('refused');
  },
  removeItem: () => {
    throw new Error('refused');
  },
} as unknown as Storage;

describe('Panels', () => {
  describe('the column a Panel’s one-column board shows is remembered per Panel in this browser', () => {
    it('is none until chosen, then the column chosen, and per Panel', () => {
      const store = aStore();
      expect(readBoardTab(store, 'jobs')).toBeNull();
      writeBoardTab(store, 'jobs', 'interview');
      expect(readBoardTab(store, 'jobs')).toBe('interview');
      expect(readBoardTab(store, 'reading')).toBeNull();
    });

    it('is forgotten at sign-out, with nothing else in the store', () => {
      const store = aStore();
      writeBoardTab(store, 'jobs', 'interview');
      store.setItem('cockpit.later-items.jobs', '1');

      forgetEveryBoardTab(store);

      expect(readBoardTab(store, 'jobs')).toBeNull();
      expect(store.getItem('cockpit.later-items.jobs')).toBe('1');
    });

    it('is none, and never throws, where the browser refuses storage', () => {
      expect(readBoardTab(refusing, 'jobs')).toBeNull();
      expect(() => writeBoardTab(refusing, 'jobs', 'done')).not.toThrow();
      expect(() => forgetEveryBoardTab(refusing)).not.toThrow();
      expect(readBoardTab(undefined, 'jobs')).toBeNull();
    });
  });
});

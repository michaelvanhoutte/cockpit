import { describe, expect, it } from 'vitest';
import { forgetBoardView, forgetEveryBoardView, readBoardView, writeBoardView } from '../../src/boardView';

/**
 * F1, and pure: where a whiteboard Panel's board was left is read off and
 * written to a store handed in, the split `boardTab.test.ts` makes. That the
 * board starts from it is tests/e2e/whiteboard-panel.test.ts.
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

describe('Whiteboard', () => {
  describe('where a Panel’s board was left is remembered per Panel in this browser', () => {
    it('is none until kept, then the view kept, and per Panel', () => {
      const store = aStore();
      expect(readBoardView(store, 'plan')).toBeNull();
      writeBoardView(store, 'plan', { x: -120, y: 40.5, zoom: 0.6 });
      expect(readBoardView(store, 'plan')).toEqual({ x: -120, y: 40.5, zoom: 0.6 });
      expect(readBoardView(store, 'other')).toBeNull();
    });

    it('is none for a value that does not parse or is not a view', () => {
      const store = aStore();
      store.setItem('cockpit.board-view.plan', '{not json');
      expect(readBoardView(store, 'plan')).toBeNull();
      store.setItem('cockpit.board-view.plan', JSON.stringify({ x: 1, y: 2 }));
      expect(readBoardView(store, 'plan')).toBeNull();
      store.setItem('cockpit.board-view.plan', JSON.stringify({ x: 1, y: 2, zoom: 0 }));
      expect(readBoardView(store, 'plan')).toBeNull();
      store.setItem('cockpit.board-view.plan', 'null');
      expect(readBoardView(store, 'plan')).toBeNull();
    });

    it('is forgotten at sign-out, with nothing else in the store', () => {
      const store = aStore();
      writeBoardView(store, 'plan', { x: 1, y: 2, zoom: 1 });
      writeBoardView(store, 'other', { x: 3, y: 4, zoom: 2 });
      store.setItem('cockpit.board-tab.plan', 'done');

      forgetEveryBoardView(store);

      expect(readBoardView(store, 'plan')).toBeNull();
      expect(readBoardView(store, 'other')).toBeNull();
      expect(store.getItem('cockpit.board-tab.plan')).toBe('done');
    });

    it('is forgotten for one Panel when it is fitted, and for no other', () => {
      const store = aStore();
      writeBoardView(store, 'plan', { x: 1, y: 2, zoom: 1 });
      writeBoardView(store, 'other', { x: 3, y: 4, zoom: 2 });

      forgetBoardView(store, 'plan');

      expect(readBoardView(store, 'plan')).toBeNull();
      expect(readBoardView(store, 'other')).toEqual({ x: 3, y: 4, zoom: 2 });
    });

    it('is none, and never throws, where the browser refuses storage', () => {
      expect(readBoardView(refusing, 'plan')).toBeNull();
      expect(() => forgetBoardView(refusing, 'plan')).not.toThrow();
      expect(() => writeBoardView(refusing, 'plan', { x: 1, y: 2, zoom: 1 })).not.toThrow();
      expect(() => forgetEveryBoardView(refusing)).not.toThrow();
      expect(readBoardView(undefined, 'plan')).toBeNull();
    });
  });
});

import { beforeAll, describe, expect, it } from 'vitest';
import { render } from '@testing-library/react';
import { ReactFlow, ReactFlowProvider, type NodeProps } from '@xyflow/react';
import type { Item } from '@cockpit/shared';
import { BoardCard } from '../../../src/whiteboard/BoardCard';
import { Dots } from '../../../src/whiteboard/BoardLinks';
import { anchorOf } from '../../../src/whiteboard/snapping';

/**
 * F1 for which dots a whiteboard draws ("Whiteboard lines: ends don't snap to dots…", issue 2065): a dot on each
 * side of a card, a box and an Item inside an unfolded card, the Item's own by its id. That they show on hover, and
 * that a drag from one snaps to another, is the browser walk's (tests/e2e/whiteboard.test.ts): jsdom has no layout
 * engine and no hover.
 */
const anItem = (id: string): Item => ({ id, title: id, tenantId: 't', workspaceId: 'ws', source: 'internal', createdAt: '2026-11-01T10:00:00.000Z', updatedAt: '2026-11-01T10:00:00.000Z' }) as Item;
const NOW = Date.parse('2026-11-20T09:00:00.000Z');
const PARENT = { ...anItem('chapter'), childrenCount: 2, childrenDone: 0 } as Item;
const CHILDREN = [anItem('harbour'), anItem('storm')];

/** The board's own composition of a card and of a box: the dots, then what they sit on. */
function CardNode({ id, data }: NodeProps) {
  const unfolded = (data as { unfolded: boolean }).unfolded;
  return (
    <div data-card-id={id}>
      <Dots readOnly={false} />
      <BoardCard
        item={PARENT}
        sourceNames={{}}
        now={NOW}
        children={CHILDREN}
        unfolded={unfolded}
        onUnfold={() => {}}
        childDots={(childId) => <Dots readOnly={false} prefix={`in:${childId}:`} />}
      />
    </div>
  );
}
function BoxNode({ id }: NodeProps) {
  return (
    <div data-box={id}>
      <Dots readOnly={false} />
    </div>
  );
}

function board(nodes: { id: string; type: 'card' | 'box'; unfolded?: boolean }[]) {
  return render(
    <ReactFlowProvider>
      <div style={{ width: 800, height: 600 }}>
        <ReactFlow
          nodes={nodes.map((node, n) => ({ id: node.id, type: node.type, position: { x: n * 300, y: 0 }, width: 200, height: 100, data: { unfolded: node.unfolded ?? false } }))}
          edges={[]}
          nodeTypes={{ card: CardNode, box: BoxNode }}
        />
      </div>
    </ReactFlowProvider>,
  );
}

/** The dots drawn on one node, as the board's own anchors for them. */
function dotsOn(container: HTMLElement, nodeId: string) {
  const handles = [...container.querySelectorAll(`.react-flow__node[data-id="${nodeId}"] .react-flow__handle`)];
  return handles.map((el) => anchorOf({ nodeId, id: el.getAttribute('data-handleid') }));
}

beforeAll(() => {
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
});

describe('Whiteboard', () => {
  describe('every card, box and Item inside an unfolded card has a dot on each side', () => {
    const sides = ['bottom', 'left', 'right', 'top'];
    const sidesOf = (anchors: ReturnType<typeof dotsOn>, inside: string | null) =>
      anchors
        .filter((one) => one?.inside === inside)
        .map((one) => one!.side)
        .sort();

    it('draws four dots on a card, and none for the Items it holds while it is folded', () => {
      const { container } = board([{ id: 'card', type: 'card' }]);
      const dots = dotsOn(container, 'card');
      expect(dots).toHaveLength(4);
      expect(sidesOf(dots, null)).toEqual(sides);
    });

    it('draws four dots on a box', () => {
      const { container } = board([{ id: 'box', type: 'box' }]);
      const dots = dotsOn(container, 'box');
      expect(dots).toHaveLength(4);
      expect(sidesOf(dots, null)).toEqual(sides);
    });

    it('draws four dots on an unfolded card and four on each Item inside it, apart by the Item', () => {
      const { container } = board([{ id: 'card', type: 'card', unfolded: true }]);
      const dots = dotsOn(container, 'card');
      expect(dots).toHaveLength(12);
      expect(sidesOf(dots, null)).toEqual(sides);
      expect(sidesOf(dots, 'harbour')).toEqual(sides);
      expect(sidesOf(dots, 'storm')).toEqual(sides);
    });
  });
});

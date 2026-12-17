import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { EndingChoices } from '../../../src/components/HowDidItEnd';

const held = vi.hoisted(() => ({ shown: false, settle: vi.fn() }));

// Whether the account has settled the hint is tour/useHint.test.tsx's; the question's part is which hint it asks for, the line and settling as it shows.
vi.mock('../../../src/tour/useHint', () => ({
  useHint: (name: string, workspaceId: string) => ({ shown: held.shown && name === 'endings' && workspaceId === 'ws', settle: held.settle }),
}));

/**
 * F1: the first *How did it end?* says what the endings are, in one line above them ("Getting started: a
 * first whiteboard and a first "How did it end?" say nothing about what they are for…", issue 2204).
 */

const groups = [{ panel: null, stages: [{ id: 'e1', name: 'Rejected' }, { id: 'e2', name: 'Withdrew' }] }];
const LINE = /These are the Panel.s endings/;

beforeEach(() => {
  held.shown = false;
  held.settle.mockReset();
});

describe('Onboarding', () => {
  it('the first time, draws the line above the endings and settles the hint as it shows', () => {
    held.shown = true;
    render(<EndingChoices workspaceId="ws" subtitle="Acme" groups={groups} onChoose={() => {}} />);

    expect(screen.getByText(LINE)).toHaveTextContent('Stages');
    expect(screen.getAllByRole('button').map((one) => one.textContent)).toEqual(['Rejected', 'Withdrew']);
    expect(held.settle).toHaveBeenCalledTimes(1);
  });

  it('draws no line and settles nothing where the hint is not due (settled, or an account from before guides)', () => {
    render(<EndingChoices workspaceId="ws" subtitle="Acme" groups={groups} onChoose={() => {}} />);

    expect(screen.queryByText(LINE)).toBeNull();
    expect(held.settle).not.toHaveBeenCalled();
  });
});

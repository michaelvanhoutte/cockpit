import { act, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { askAboutStages, forgetStageQuestion } from '../../../src/stageQuestion';
import { StageQuestionHost } from '../../../src/components/StageQuestionHost';

/** F1: "One flow per Item" (issue 1994): the stage question whose chunk does not arrive answers Cancel rather than leaving a change waiting. */
vi.mock('../../../src/components/StageLossQuestion', () => {
  throw new Error('Failed to fetch dynamically imported module');
});

describe('the stage question whose dialog does not arrive', () => {
  afterEach(() => forgetStageQuestion());

  it('answers Cancel, so the change is not sent and the next one is asked as usual', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    render(<StageQuestionHost />);
    let answer: Promise<boolean>;
    act(() => {
      answer = askAboutStages('Offsite leaves Beslist on Quiz.');
    });
    await expect(answer!).resolves.toBe(false);
    expect(screen.queryByRole('alertdialog')).toBeNull();
  });
});

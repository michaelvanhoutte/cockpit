import { answerAboutStages, useStageQuestion } from '../stageQuestion';
import { DeleteQuestion } from './DeleteQuestion';

/**
 * The question `askAboutStages` opens (`stageQuestion.ts`): one sentence saying
 * which stages a change clears, and **Continue** / **Cancel**. Fetched only when
 * asked, so it costs the initial bundle nothing.
 */
export default function StageLossQuestion() {
  const sentence = useStageQuestion();
  if (sentence === null) return null;
  return (
    <DeleteQuestion
      open
      question={sentence}
      confirmText="Continue"
      confirmLabel="Continue"
      variant="affirmative"
      onCancel={() => answerAboutStages(false)}
      onConfirm={() => answerAboutStages(true)}
    />
  );
}

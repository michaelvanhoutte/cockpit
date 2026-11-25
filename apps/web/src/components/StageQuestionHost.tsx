import { Suspense, lazy } from 'react';
import { answerAboutStages, useStageQuestion } from '../stageQuestion';
import { WhateverTheQuestionDoes } from './WhateverTheQuestionDoes';

// The stages a change would clear (`stageQuestion.ts`), fetched when first asked.
const StageLossQuestion = lazy(() => import('./StageLossQuestion'));

/**
 * Where the question `askAboutStages` opens is drawn. A dialog that does not arrive (a tab open across a deploy) answers
 * *Cancel*: the change is not sent, and the next change is not left waiting behind a question nobody can answer.
 */
export function StageQuestionHost() {
  const question = useStageQuestion();
  if (question === null) return null;
  return (
    <WhateverTheQuestionDoes onFailure={() => answerAboutStages(false)}>
      <Suspense fallback={null}>
        <StageLossQuestion />
      </Suspense>
    </WhateverTheQuestionDoes>
  );
}

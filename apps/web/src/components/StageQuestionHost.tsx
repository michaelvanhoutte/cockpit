import { Suspense, lazy } from 'react';
import { answerAboutStages, useStageQuestion } from '../stageQuestion';
import { useUndo } from '../undo';
import { WhateverTheQuestionDoes } from './WhateverTheQuestionDoes';

// The stages a change would clear (`stageQuestion.ts`), fetched when first asked.
const StageLossQuestion = lazy(() => import('./StageLossQuestion'));

/**
 * Where the question `askAboutStages` opens is drawn. A dialog that does not arrive (a tab open across a deploy) answers
 * *Cancel*, which is said: the change is not sent, and the next change is not left waiting behind a question nobody can
 * answer. The page has to be reloaded to get the dialog again.
 */
export function StageQuestionHost() {
  const question = useStageQuestion();
  const say = useUndo();
  if (question === null) return null;
  return (
    <WhateverTheQuestionDoes onFailure={() => {
        answerAboutStages(false);
        say({ what: 'That change was not made: this page is out of date. Reload it and try again.' });
      }}>
      <Suspense fallback={null}>
        <StageLossQuestion />
      </Suspense>
    </WhateverTheQuestionDoes>
  );
}

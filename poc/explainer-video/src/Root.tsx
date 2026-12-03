import '@fontsource-variable/inter';
import { Composition, registerRoot } from 'remotion';
import { Clip1, CLIP1_SECONDS } from './clip1/Clip1';
import { Clip2, CLIP2_SECONDS } from './clip2/Clip2';
import { Clip3, CLIP3_SECONDS } from './clip3/Clip3';
import { FPS, H, W } from './clip3/motion';
import { Clip4, CLIP4_SECONDS } from './clip4/Clip4';
import { Clip5, CLIP5_SECONDS } from './clip5/Clip5';
import { Clip6, CLIP6_SECONDS } from './clip6/Clip6';

function Root() {
  return (
    <>
      <Composition id="Clip1" component={Clip1} durationInFrames={CLIP1_SECONDS * FPS} fps={FPS} width={W} height={H} />
      <Composition id="Clip2" component={Clip2} durationInFrames={CLIP2_SECONDS * FPS} fps={FPS} width={W} height={H} />
      <Composition id="Clip3" component={Clip3} durationInFrames={CLIP3_SECONDS * FPS} fps={FPS} width={W} height={H} />
      <Composition id="Clip4" component={Clip4} durationInFrames={CLIP4_SECONDS * FPS} fps={FPS} width={W} height={H} />
      <Composition id="Clip5" component={Clip5} durationInFrames={CLIP5_SECONDS * FPS} fps={FPS} width={W} height={H} />`n      <Composition id="Clip6" component={Clip6} durationInFrames={CLIP6_SECONDS * FPS} fps={FPS} width={W} height={H} />
    </>
  );
}

registerRoot(Root);

import '@fontsource-variable/inter';
import '@fontsource/caveat/600.css';
import { Player, type PlayerRef } from '@remotion/player';
import { useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { FPS, SCENES, Story, TOTAL_SECONDS } from './Story';
import { STYLES, type StyleId } from './style';

const ink = '#16181d';
const soft = '#555b68';

function App() {
  const initial = (location.hash.slice(1) as StyleId) || 'calm';
  const [styleId, setStyleId] = useState<StyleId>(STYLES.some((s) => s.id === initial) ? initial : 'calm');
  const player = useRef<PlayerRef>(null);
  const [frame, setFrame] = useState(0);

  useEffect(() => {
    location.hash = styleId;
  }, [styleId]);

  useEffect(() => {
    const p = player.current;
    if (!p) return;
    (window as unknown as { player: PlayerRef }).player = p;
    const on = () => setFrame(p.getCurrentFrame());
    p.addEventListener('frameupdate', on);
    return () => p.removeEventListener('frameupdate', on);
  }, []);

  const current = STYLES.find((s) => s.id === styleId)!;
  const sec = frame / FPS;

  return (
    <div style={{ fontFamily: "'Inter Variable', system-ui, sans-serif", color: ink, maxWidth: 1280, margin: '0 auto', padding: '28px 24px 60px' }}>
      <h1 style={{ fontSize: 24, fontWeight: 650, margin: '0 0 4px' }}>Explainer video · animation style POC</h1>
      <p style={{ margin: '0 0 20px', color: soft, fontSize: 15 }}>
        One storyline, three ways of moving. Switch style at any point; the video keeps its place. No voice yet, and
        every screen is faked: the real cut uses snippets captured from the app.
      </p>

      <div style={{ display: 'flex', gap: 10, marginBottom: 10 }}>
        {STYLES.map((s) => (
          <button
            key={s.id}
            onClick={() => setStyleId(s.id)}
            style={{
              font: 'inherit',
              fontSize: 15,
              fontWeight: 600,
              padding: '9px 18px',
              borderRadius: 8,
              cursor: 'pointer',
              border: `2px solid ${s.id === styleId ? '#3f8f78' : 'rgba(22,24,29,.18)'}`,
              background: s.id === styleId ? '#3f8f78' : '#f3f3f2',
              color: ink,
            }}
          >
            {s.name}
          </button>
        ))}
      </div>
      <p style={{ margin: '0 0 16px', fontSize: 15, color: soft, minHeight: 44 }}>{current.blurb}</p>

      <div style={{ borderRadius: 12, overflow: 'hidden', boxShadow: '0 14px 44px rgba(22,24,29,0.18)' }}>
        <Player
          ref={player}
          component={Story}
          inputProps={{ styleId }}
          durationInFrames={TOTAL_SECONDS * FPS}
          fps={FPS}
          compositionWidth={1920}
          compositionHeight={1080}
          controls
          clickToPlay
          spaceKeyToPlayOrPause
          style={{ width: '100%', aspectRatio: '16 / 9' }}
        />
      </div>

      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(220px, 1fr))', gap: 8, marginTop: 18 }}>
        {SCENES.map((s) => {
          const here = sec >= s.start && sec < s.start + s.dur;
          return (
            <button
              key={s.name}
              onClick={() => {
                player.current?.seekTo(s.start * FPS);
                player.current?.play();
              }}
              style={{
                font: 'inherit',
                textAlign: 'left',
                padding: '8px 12px',
                borderRadius: 8,
                cursor: 'pointer',
                border: `1.5px solid ${here ? '#3f8f78' : 'rgba(22,24,29,.12)'}`,
                background: here ? 'rgba(63,143,120,.14)' : '#f3f3f2',
                color: ink,
              }}
            >
              <div style={{ fontSize: 12, color: soft, minHeight: 15 }}>{s.act || ' '}</div>
              <div style={{ fontSize: 14, fontWeight: 600 }}>
                {Math.floor(s.start / 60)}:{String(s.start % 60).padStart(2, '0')} · {s.name}
              </div>
            </button>
          );
        })}
      </div>
    </div>
  );
}

createRoot(document.getElementById('root')!).render(<App />);

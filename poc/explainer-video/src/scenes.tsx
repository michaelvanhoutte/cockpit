import { interpolate } from 'remotion';
import { Drawing, DrawnWindow, Scribble, ellipse, line, rect } from './drawn';
import {
  At, Board, Button, C, Caption, Card, Enter, Logo, PhoneCar, Pill, Pointer, Row, Scene, TopBar, Well, Whiteboard,
} from './kit';
import { clamp01, useT } from './style';

type P = { dur: number };

function typed(text: string, q: number) {
  return text.slice(0, Math.round(text.length * clamp01(q)));
}

/* ===== Act 1: never lose a thought ===== */

export function S1Thought({ dur }: P) {
  const car = [
    'M 330 650 L 350 570 Q 370 530 420 525 L 520 470 Q 560 450 620 450 L 740 450 Q 790 450 820 490 L 870 545 Q 900 555 900 590 L 900 650 Z',
    ellipse(470, 655, 42, 42),
    ellipse(770, 655, 42, 42),
    'M 540 480 L 600 480 L 600 535 L 470 535 Z',
    'M 630 480 L 740 480 L 790 535 L 630 535 Z',
  ];
  const road = [line(160, 700, 1060, 700), line(220, 740, 320, 740), line(520, 740, 620, 740), line(820, 740, 920, 740)];
  const bubble = [ellipse(930, 420, 12, 12), ellipse(985, 365, 20, 20), ellipse(1300, 280, 300, 160)];
  return (
    <Scene dur={dur}>
      <Drawing paths={road} at={0.1} dur={0.8} />
      <Drawing paths={car} at={0.3} dur={1.4} />
      <Drawing paths={bubble} at={1.3} dur={1.0} />
      <Scribble x={1100} y={200} at={2.2} out={5.6}>call Jan…</Scribble>
      <Scribble x={1250} y={265} at={2.7} out={5.9}>rollback?</Scribble>
      <Scribble x={1130} y={330} at={3.2} out={6.2}>before Friday</Scribble>
      <Caption text="Ideas come when you can't write them down." at={0.6} />
    </Scene>
  );
}

export function S2Car({ dur }: P) {
  const { lin, sec, frame, fps } = useT();
  const words = 'uh… need to call Jan about the rollback thing, before Friday I think';
  const q = lin(1.8, 4.6);
  const pulse = ((frame / fps) % 1.2) / 1.2;
  const stopped = sec > 7.4;
  const t = Math.min(sec, 7.4) - 1;
  const timer = `0:${String(Math.max(0, Math.floor(t))).padStart(2, '0')}`;
  return (
    <Scene dur={dur}>
      <Enter at={0.2} x={430} y={70} dir="left">
        <PhoneCar status={stopped ? 'Captured' : 'Listening'} timer={timer} pulse={stopped ? 0 : pulse} done={lin(7.5, 0.5)} />
      </Enter>
      <Enter at={1.2} x={960} y={300} w={760}>
        <div style={{ fontSize: 46, lineHeight: 1.35, color: C.ink, fontStyle: 'italic' }}>
          "{typed(words, q)}
          {q < 1 && <span style={{ opacity: frame % 20 < 10 ? 1 : 0 }}>|</span>}
          {q >= 1 && '"'}
        </div>
      </Enter>
      <Pointer keys={[{ at: 6.4, x: 1100, y: 800 }, { at: 7.4, x: 640, y: 640, click: true }]} hideAt={8.4} />
      <Caption text="Say it. Don't phrase it." at={0.5} />
    </Scene>
  );
}

export function S3Tidy({ dur }: P) {
  const { lin, p } = useT();
  const shrink = lin(2.2, 0.8);
  const accept = lin(6.6, 0.3);
  return (
    <Scene dur={dur}>
      <At x={200} y={300} style={{ opacity: 1 - shrink * 0.65, transform: `scale(${1 - 0.15 * shrink})`, transformOrigin: 'left center' }}>
        <Card raw w={620} title={'"uh… need to call Jan about the rollback thing, before Friday I think"'} />
      </At>
      <Enter at={2.4} x={960} y={190} dir="right">
        <svg width={120} height={60} style={{ position: 'absolute', left: -150, top: 150 }}>
          <path d="M 4 30 L 110 30 M 92 14 L 110 30 L 92 46" fill="none" stroke={C.teal} strokeWidth={5} strokeLinecap="round" />
        </svg>
        <Card w={720} title="Call Jan about the rollback plan">
          <Pill tone="due">Due Fri</Pill>
          <span style={{ opacity: p(4) }}>
            <Pill tone="panel">→ Cutover · Halcyon Health</Pill>
          </span>
          <span style={{ opacity: p(4.6), marginLeft: 'auto' }}>
            <span
              style={{
                fontSize: 20,
                fontWeight: 600,
                padding: '8px 18px',
                borderRadius: 8,
                background: accept > 0 ? C.teal : '#fff',
                border: `2px solid ${C.teal}`,
                color: C.inkStrong,
              }}
            >
              File
            </span>
          </span>
        </Card>
      </Enter>
      <Enter at={7.3} x={960} y={500}>
        <div style={{ fontSize: 28, color: C.tealDeep, fontWeight: 600 }}>✓ Captured → Cutover</div>
      </Enter>
      <Pointer keys={[{ at: 5.2, x: 1500, y: 600 }, { at: 6.6, x: 1600, y: 345, click: true }]} hideAt={8} />
      <Caption text="Cockpit tidies it up and says where it goes." at={0.5} />
    </Scene>
  );
}

export function S4Merge({ dur }: P) {
  const { lin, p } = useT();
  const come = lin(5.4, 1.2);
  const merged = lin(6.5, 0.5);
  return (
    <Scene dur={dur}>
      <At x={180 + 330 * come} y={260} style={{ opacity: 1 - merged }}>
        <Card w={640} title="Call Jan about the rollback plan">
          <Pill tone="due">Due Fri</Pill>
          <Pill tone="panel">Cutover</Pill>
        </Card>
      </At>
      <Enter at={1} x={1080 - 570 * come} y={260 + 0 * come} dir="right" style={{ opacity: 1 - merged }}>
        <Card w={640} raw title={'"rollback plan, ask Jan re the Friday window"'}>
          <span style={{ opacity: p(2.5) }}>
            <Pill tone="dup">Duplicate? · Merge</Pill>
          </span>
        </Card>
      </Enter>
      <At x={510} y={250} style={{ opacity: merged, transform: `scale(${0.95 + 0.05 * merged})` }}>
        <Card w={900} title="Call Jan about the rollback plan and the Friday window">
          <Pill tone="due">Due Fri</Pill>
          <Pill tone="panel">Cutover</Pill>
          <span style={{ fontSize: 20, color: C.inkFaint }}>2 notes merged</span>
        </Card>
      </At>
      <Pointer keys={[{ at: 3.6, x: 1500, y: 700 }, { at: 4.6, x: 1310, y: 395, click: true }]} hideAt={5.6} />
      <Caption text="Notes about the same thing become one." at={0.5} />
    </Scene>
  );
}

export function S5Workspaces({ dur }: P) {
  const { p } = useT();
  return (
    <Scene dur={dur} zoomFrom={1.35} zoomTo={1}>
      <TopBar active="Halcyon Health" />
      <Enter at={0.2} x={140} y={170}>
        <Well title="Cutover" count={3} w={760}>
          <Row title="Call Jan about the rollback plan and the Friday window" right={<Pill tone="due">Fri</Pill>} flash={1 - p(1.5)} />
          <Row title="Freeze the schema" />
          <Row title="Copy the archive" last />
        </Well>
      </Enter>
      <Enter at={1.4} x={1020} y={170}>
        <div style={{ fontSize: 22, color: C.violet, fontWeight: 650, letterSpacing: '0.09em', marginBottom: 12 }}>PERSONAL</div>
        <Well title="Home" count={2} w={760} tone={C.violet}>
          <Row title="Book the dentist" />
          <Row title="Renew the car insurance" right={<Pill tone="due">Dec 2</Pill>} last />
        </Well>
      </Enter>
      <Caption text="Work and home, each in its own place." at={1} />
    </Scene>
  );
}

/* ===== Act 2: one list across every app ===== */

export function S6Apps({ dur }: P) {
  return (
    <Scene dur={dur}>
      <DrawnWindow x={110} y={110} w={540} h={560} title="Mail · flagged" lines={6} at={0.4} />
      <DrawnWindow x={690} y={110} w={540} h={560} title="Teams · saved" lines={4} at={1.1} />
      <DrawnWindow x={1270} y={110} w={540} h={560} title="Slack · saved" lines={3} at={1.8} />
      <Scribble x={500} y={120} at={4.1} size={30}>6</Scribble>
      <Scribble x={1080} y={120} at={5.6} size={30}>4</Scribble>
      <Scribble x={1660} y={120} at={7.1} size={30}>3</Scribble>
      <Scribble x={760} y={720} at={8.6} size={44}>6 + 4 + 3 = ?</Scribble>
      <Pointer
        keys={[
          { at: 3.2, x: 960, y: 900 },
          { at: 4, x: 380, y: 300, click: true },
          { at: 5.5, x: 960, y: 300, click: true },
          { at: 7, x: 1540, y: 300, click: true },
        ]}
        hideAt={8.2}
      />
      <Caption text="Every app keeps its own 'later' list." at={0.5} until={8.4} />
      <Caption text="None of them shows you the rest." at={8.9} />
    </Scene>
  );
}

const INBOX = [
  { src: 'Gmail', title: 'Steven: can we confirm the cutover window?', from: 0 },
  { src: 'Teams', title: 'Priya: data check results for the move', from: 1 },
  { src: 'Slack', title: 'Ops: who signs off go-live?', from: 2 },
];

export function S7Inbox({ dur }: P) {
  const { p, sec } = useT();
  const winY = [90, 340, 590];
  return (
    <Scene dur={dur}>
      <DrawnWindow x={80} y={winY[0]} w={420} h={220} title="Mail" lines={2} at={0} out={9} />
      <DrawnWindow x={80} y={winY[1]} w={420} h={220} title="Teams" lines={2} at={0.2} out={9} />
      <DrawnWindow x={80} y={winY[2]} w={420} h={220} title="Slack" lines={1} at={0.4} out={9} />
      <Scribble x={420} y={190} at={1.2} out={2.6} size={34}>✓ sent</Scribble>
      <Scribble x={420} y={440} at={2.2} out={3.6} size={34}>✓ done</Scribble>
      <Enter at={4.6} x={760} y={110} dir="right">
        <Well title="Inbox" count={sec < 5.2 ? 0 : Math.min(3, Math.floor((sec - 5.2) / 0.7) + 1)} w={1060}>
          {INBOX.map((r, i) => {
            const q = p(5.2 + i * 0.7);
            const filed = p(10.8 + i * 0.25);
            const fromY = winY[r.from] + 100 - 200 - i * 74;
            return (
              <div
                key={r.title}
                style={{
                  opacity: clamp01(q * 2),
                  transform: `translate(${-640 * (1 - q)}px, ${fromY * (1 - q)}px)`,
                }}
              >
                <Row
                  src={r.src}
                  title={r.title}
                  meta={r.src === 'Gmail' ? 'flagged in Gmail' : `saved in ${r.src}`}
                  right={
                    <span style={{ opacity: filed }}>
                      <Pill tone="panel">→ Cutover</Pill>
                    </span>
                  }
                  last={i === INBOX.length - 1}
                />
              </div>
            );
          })}
        </Well>
      </Enter>
      <Caption text="Some you answer straight away." at={0.6} until={4.4} />
      <Caption text="The rest land in one place, wherever they came from." at={4.9} until={10.4} />
      <Caption text="And file onto the same project." at={10.9} />
    </Scene>
  );
}

/* ===== Act 3: status without syncing ===== */

export function S8Board({ dur }: P) {
  const { p } = useT();
  return (
    <Scene dur={dur}>
      <TopBar active="Halcyon Health" dash="Platform migration" />
      <At x={120} y={160}>
        <Whiteboard reveal={(i) => p(0.6 + i * 0.6)} />
      </At>
      <At x={120} y={520}>
        <Board reveal={(i) => p(3.4 + i * 0.35)} />
      </At>
      <Caption text="Open the project and see where it stands." at={0.5} />
    </Scene>
  );
}

export function S9Reply({ dur }: P) {
  const { lin, p, frame } = useT();
  const reply = 'Friday 22:00 works for us. Rollback plan attached.';
  const q = lin(1.6, 2.8);
  const sent = lin(5.4, 0.5);
  const waiting = p(6.6);
  return (
    <Scene dur={dur}>
      <Drawing paths={[rect(100, 120, 760, 640), line(100, 190, 860, 190), rect(640, 660, 180, 64, 10)]} at={0.2} dur={1} out={6.2} />
      <Scribble x={130} y={136} at={0.5} size={28} out={6.2}>Your mail app · Re: cutover window</Scribble>
      <Scribble x={680} y={672} at={1} size={28} out={6.2}>Send</Scribble>
      <At x={140} y={240} w={680} style={{ opacity: 1 - lin(6.2, 0.5) }}>
        <div style={{ fontSize: 38, lineHeight: 1.4, color: C.ink }}>
          {typed(reply, q)}
          {q < 1 && <span style={{ opacity: frame % 20 < 10 ? 1 : 0 }}>|</span>}
        </div>
      </At>
      <Enter at={0.8} x={1000} y={300} dir="right">
        <Well title="Cutover" count={3} w={820}>
          <Row
            src="Gmail"
            title="Confirm the cutover window"
            meta={waiting > 0.5 ? 'Gmail · you replied just now' : 'Gmail · Steven wrote yesterday'}
            right={
              waiting > 0 ? (
                <span style={{ opacity: waiting }}>
                  <Pill tone="waiting">Waiting for reply</Pill>
                </span>
              ) : (
                <Pill tone="due">Today</Pill>
              )
            }
            flash={waiting * (1 - lin(7.6, 1))}
          />
          <Row title="Data check for the move" />
          <Row title="Call Jan about the rollback plan" last />
        </Well>
      </Enter>
      <Pointer keys={[{ at: 4.4, x: 900, y: 860 }, { at: 5.4, x: 730, y: 692, click: true }]} hideAt={6.2} />
      <Caption text="Reply where you always do." at={0.5} until={6.2} />
      <Caption text="Cockpit sees it, and waits for them." at={6.7} />
      <div style={{ display: 'none' }}>{sent}</div>
    </Scene>
  );
}

export function S10TheyReply({ dur }: P) {
  const { lin, p, sec } = useT();
  const days = ['Wed', 'Thu', 'Fri'];
  const di = Math.min(2, Math.max(0, Math.floor((sec - 1) / 1.1)));
  const flip = ((sec - 1) % 1.1) / 1.1;
  const replied = p(4.6);
  return (
    <Scene dur={dur}>
      <Enter at={0.3} x={180} y={200}>
        <div style={{ width: 240, background: '#fff', borderRadius: 14, boxShadow: C.shadow, overflow: 'hidden', textAlign: 'center' }}>
          <div style={{ background: C.tealBar, color: '#f3f3f2', fontSize: 22, fontWeight: 650, padding: 8 }}>DECEMBER</div>
          <div
            style={{
              fontSize: 72,
              fontWeight: 650,
              color: C.inkStrong,
              padding: '18px 0 26px',
              transform: sec < 4.3 && sec > 1 ? `rotateX(${interpolate(flip, [0, 0.15, 1], [70, 0, 0])}deg)` : undefined,
            }}
          >
            {days[di]}
          </div>
        </div>
      </Enter>
      <Enter at={0.3} x={560} y={260} dir="right">
        <Well title="Cutover" count={3} w={1180}>
          <Row
            src="Gmail"
            title="Confirm the cutover window"
            meta={replied > 0.5 ? 'Gmail · Steven replied today' : 'Gmail · you replied Wednesday'}
            right={
              replied > 0.5 ? (
                <span style={{ opacity: replied }}>
                  <Pill tone="due">Answer by Mon</Pill>
                </span>
              ) : (
                <Pill tone="waiting">Waiting for reply</Pill>
              )
            }
            flash={replied * (1 - lin(6, 1.2))}
          />
          <Row title="Data check for the move" />
          <Row title="Call Jan about the rollback plan" last />
        </Well>
      </Enter>
      <Caption text="When they answer, you see it." at={0.5} until={6} />
      <Caption text="Nothing to copy, nothing to sync." at={6.5} />
    </Scene>
  );
}

/* ===== Close ===== */

export function S11Close({ dur }: P) {
  const { p, lin } = useT();
  const shrink = lin(2.4, 1.2);
  return (
    <Scene dur={dur}>
      <At x={0} y={0} style={{ width: 1920, height: 1080, opacity: 1 - shrink, transform: `scale(${1 - 0.3 * shrink})` }}>
        <TopBar active="Halcyon Health" dash="Platform migration" />
        <At x={120} y={160}>
          <Whiteboard reveal={() => 1} />
        </At>
        <At x={120} y={520}>
          <Board reveal={() => 1} />
        </At>
      </At>
      <Enter at={3.2} x={0} y={300} w={1920}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 24 }}>
          <Logo size={88} light={C.inkStrong} />
          <span style={{ fontSize: 96, fontWeight: 700, color: C.inkStrong, letterSpacing: '-0.02em' }}>Cockpit</span>
        </div>
        <div style={{ textAlign: 'center', fontSize: 40, color: C.ink, marginTop: 24 }}>
          Everything you still have to do, in one place.
        </div>
      </Enter>
      <Enter at={4.4} x={0} y={640} w={1920}>
        <div style={{ display: 'flex', justifyContent: 'center', gap: 32 }}>
          <Button primary glow={Math.sin(Math.max(0, lin(5.5, 3) * Math.PI * 2)) ** 2}>Try the demo</Button>
          <Button>Sign in with Google</Button>
        </div>
      </Enter>
      <div style={{ display: 'none' }}>{p(0)}</div>
    </Scene>
  );
}

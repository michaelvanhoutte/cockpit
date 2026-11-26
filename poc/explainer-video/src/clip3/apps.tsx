// The three apps of the problem: Gmail in a browser, Outlook and Teams. Each is drawn close
// enough to its real layout that a viewer knows it at a glance, without any vendor's logo.
// Layout constants are exported so the clip can find a row's place on screen and lift it out.
import '@fontsource/roboto/400.css';
import '@fontsource/roboto/500.css';
import '@fontsource/roboto/700.css';
import type { CSSProperties, ReactNode } from 'react';

export const WIN_W = 1280;
export const WIN_H = 800;

export const winShadow =
  '0 0 0 1px rgba(22,24,29,0.08), 0 2px 4px rgba(22,24,29,0.04), 0 24px 60px -16px rgba(22,24,29,0.22), 0 70px 130px -40px rgba(22,24,29,0.2)';

const ROBOTO = "Roboto, 'Inter Variable', system-ui, sans-serif";
const SEGOE = "'Segoe UI Variable Text', 'Segoe UI', 'Inter Variable', system-ui, sans-serif";

function Shell({ children, style, bg, font }: { children: ReactNode; style?: CSSProperties; bg: string; font: string }) {
  return (
    <div
      style={{
        position: 'absolute',
        width: WIN_W,
        height: WIN_H,
        borderRadius: 12,
        background: bg,
        boxShadow: winShadow,
        overflow: 'hidden',
        fontFamily: font,
        ...style,
      }}
    >
      {children}
    </div>
  );
}

function Lights({ x = 18, y }: { x?: number; y: number }) {
  return (
    <div style={{ position: 'absolute', left: x, top: y - 6, display: 'flex', gap: 8 }}>
      {['#ff5f57', '#febc2e', '#28c840'].map((c) => (
        <span key={c} style={{ width: 12, height: 12, borderRadius: 6, background: c, boxShadow: 'inset 0 0 0 0.5px rgba(0,0,0,.15)' }} />
      ))}
    </div>
  );
}

function Avatar({ initials, bg, size = 40, presence }: { initials: string; bg: string; size?: number; presence?: boolean }) {
  return (
    <div
      style={{
        position: 'relative',
        width: size,
        height: size,
        borderRadius: size / 2,
        background: bg,
        color: '#fff',
        fontSize: size * 0.38,
        fontWeight: 600,
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        flexShrink: 0,
      }}
    >
      {initials}
      {presence && (
        <span style={{ position: 'absolute', right: -1, bottom: -1, width: size * 0.3, height: size * 0.3, borderRadius: '50%', background: '#6bb700', border: '2px solid #fff' }} />
      )}
    </div>
  );
}

/** A 20-pixel line icon, drawn from one path. */
function Ico({ d, color = '#444746', size = 20, fill = 'none', sw = 1.7 }: { d: string; color?: string; size?: number; fill?: string; sw?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" style={{ flexShrink: 0 }}>
      <path d={d} fill={fill} stroke={color} strokeWidth={sw} strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}
const I = {
  menu: 'M4 7h16M4 12h16M4 17h16',
  search: 'M10.5 17a6.5 6.5 0 1 0 0-13 6.5 6.5 0 0 0 0 13zM15.5 15.5 20 20',
  inbox: 'M4 13l2.5-8h11L20 13v6H4zM4 13h5l1 2.5h4l1-2.5h5',
  star: 'M12 3.6l2.6 5.3 5.8.8-4.2 4.1 1 5.8-5.2-2.7-5.2 2.7 1-5.8-4.2-4.1 5.8-.8z',
  clock: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM12 7v5l3 2',
  send: 'M4 12l16-8-6 16-2.5-6.5z',
  file: 'M7 3h7l4 4v14H7zM14 3v4h4',
  pencil: 'M4 20l1-4L16 5l3 3L8 19zM14 7l3 3',
  refresh: 'M19 12a7 7 0 1 1-2-5M19 4v4h-4',
  dots: 'M12 6h.01M12 12h.01M12 18h.01',
  tag: 'M4 4h8l8 8-8 8-8-8z',
  people: 'M9 11a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7zM2.5 20c.5-3.5 3-5.5 6.5-5.5s6 2 6.5 5.5M16 4.5a3.5 3.5 0 0 1 0 6.5M18 14.5c2 .6 3.3 2.5 3.5 5.5',
  lock: 'M7 11V8a5 5 0 0 1 10 0v3M6 11h12v9H6z',
  mail: 'M3.5 6h17v12h-17zM3.5 6.5l8.5 6.5 8.5-6.5',
  trash: 'M5 7h14M10 7V4h4v3M7 7l1 13h8l1-13',
  archive: 'M4 5h16v4H4zM5 9v10h14V9M10 13h4',
  flag: 'M5 21V4m0 0h10.5l-1.8 4 1.8 4H5',
  reply: 'M10 7L4 12l6 5M4 12h10a6 6 0 0 1 6 6',
  replyAll: 'M9 7l-5 5 5 5M13 7l-5 5 5 5M8 12h6a6 6 0 0 1 6 6',
  forward: 'M14 7l6 5-6 5M20 12H10a6 6 0 0 0-6 6',
  bell: 'M6 16V11a6 6 0 0 1 12 0v5l1.5 2h-15zM10 20.5a2 2 0 0 0 4 0',
  chat: 'M4 5h16v11H9l-5 4z',
  calendar: 'M4 6h16v14H4zM4 10h16M8 3v4M16 3v4',
  phone: 'M6 3h3l2 5-2.5 1.5a11 11 0 0 0 6 6L16 13l5 2v3a2 2 0 0 1-2 2A16 16 0 0 1 4 5a2 2 0 0 1 2-2z',
  apps: 'M5 5h5v5H5zM14 5h5v5h-5zM5 14h5v5H5zM14 14h5v5h-5z',
  chevL: 'M15 5l-7 7 7 7',
  chevR: 'M9 5l7 7-7 7',
  filter: 'M4 6h16M7 12h10M10 18h4',
  bookmark: 'M7 4h10a1 1 0 0 1 1 1v15l-6-4-6 4V5a1 1 0 0 1 1-1z',
};

// ================================================================ Gmail, in a browser

const G = { tabsH: 42, urlH: 44, barH: 64, nav: 256, toolH: 48, catH: 56, row: 52, pad: 16 };
const G_CHROME = G.tabsH + G.urlH;
const G_PANEL_TOP = G_CHROME + G.barH;
const G_LIST_TOP = G_PANEL_TOP + G.toolH + G.catH;

export const GMAIL = [
  { from: 'Halcyon IT Service Desk', subject: 'Change calendar for week 48', preview: 'Three changes are scheduled this week, including the network switch-over', time: '09:41', unread: false },
  { from: 'Els Maes', subject: 'Slow logins at the Ghent clinic', preview: 'Since Monday every login takes about forty seconds. The front desk has started', time: '09:12', unread: true },
  { from: 'Jonas Peeters', subject: 'Re: Q4 budget review', preview: 'Thanks, I added the hosting costs to the sheet. Can you check the totals', time: '08:58', unread: false },
  { from: 'Marie Dubois', subject: 'Lunch on Friday?', preview: 'There is a new place next to the station, we could try it after the review', time: '08:30', unread: false },
  { from: 'Halcyon Health News', subject: 'November newsletter', preview: 'A new wing opens in Leuven, the winter rota is out, and the canteen menu', time: 'Nov 24', unread: false },
  { from: 'Tom Verhaegen', subject: 'Rollback plan, version 3', preview: 'I folded in your comments on the database step. The only open point is', time: 'Nov 24', unread: false },
  { from: 'Cutover team', subject: 'Minutes from Tuesday', preview: 'Attendees: Els, Tom, Sara, Jonas. Decisions: the switch-over moves to the', time: 'Nov 23', unread: false },
  { from: 'Pieter Claes', subject: 'Licence renewal', preview: 'Finance approved the three-year term. I will send the order form today', time: 'Nov 23', unread: false },
];

/** Where Gmail's row i sits inside its window. */
export const gmailRow = (i: number) => ({ x: G.nav, y: G_LIST_TOP + i * G.row, w: WIN_W - G.nav - G.pad, h: G.row });
/** The star of Gmail's row i, in window coordinates: where the pointer clicks. */
export const gmailStarAt = (i: number) => ({ x: G.nav + 62, y: G_LIST_TOP + i * G.row + G.row / 2 });

export function GmailWindow({ stars, hoverRow, style }: { stars: Record<number, number>; hoverRow: number; style?: CSSProperties }) {
  return (
    <Shell style={style} bg="#f6f8fc" font={ROBOTO}>
      <GmailChrome tab="Inbox (2) - Gmail" />
      <GmailListPanel />
      {GMAIL.map((m, i) => (
        <GmailRow key={m.from} m={m} i={i} star={stars[i] ?? 0} hover={hoverRow === i} />
      ))}
    </Shell>
  );
}

/** The browser around Gmail, and Gmail's own bar and navigation. */
function GmailChrome({ tab }: { tab: string }) {
  const nav: [string, string, string, boolean][] = [
    ['Inbox', I.inbox, '2', true],
    ['Starred', I.star, '', false],
    ['Snoozed', I.clock, '', false],
    ['Sent', I.send, '', false],
    ['Drafts', I.file, '2', false],
    ['Cutover', I.tag, '', false],
  ];
  return (
    <>
      {/* browser tabs */}
      <div style={{ position: 'absolute', left: 0, right: 0, top: 0, height: G.tabsH, background: '#dde3ea' }}>
        <Lights y={G.tabsH / 2} />
        <div style={{ position: 'absolute', left: 92, bottom: 0, width: 250, height: 34, background: '#ffffff', borderRadius: '10px 10px 0 0', display: 'flex', alignItems: 'center', gap: 10, padding: '0 14px', fontSize: 13, color: '#1f1f1f' }}>
          <Ico d={I.mail} color="#d93025" size={16} sw={2} />
          {tab}
        </div>
        <div style={{ position: 'absolute', left: 362, top: 12, fontSize: 18, color: '#5f6368' }}>+</div>
      </div>
      {/* address bar */}
      <div style={{ position: 'absolute', left: 0, right: 0, top: G.tabsH, height: G.urlH, background: '#ffffff', borderBottom: '1px solid #e3e3e3', display: 'flex', alignItems: 'center', gap: 14, padding: '0 16px' }}>
        <Ico d={I.chevL} color="#5f6368" size={18} />
        <Ico d={I.chevR} color="#b0b4b8" size={18} />
        <Ico d={I.refresh} color="#5f6368" size={18} />
        <div style={{ flex: 1, height: 32, borderRadius: 16, background: '#f1f3f4', display: 'flex', alignItems: 'center', gap: 10, padding: '0 14px', fontSize: 14, color: '#1f1f1f' }}>
          <Ico d={I.lock} color="#5f6368" size={14} />
          mail.google.com/mail/u/0/#inbox
        </div>
      </div>
      {/* Gmail's own bar */}
      <div style={{ position: 'absolute', left: 0, right: 0, top: G_CHROME, height: G.barH, display: 'flex', alignItems: 'center' }}>
        <div style={{ width: 64, display: 'flex', justifyContent: 'center' }}>
          <Ico d={I.menu} size={22} />
        </div>
        <div style={{ width: 192, display: 'flex', alignItems: 'center', gap: 10 }}>
          <Ico d={I.mail} color="#d93025" size={30} sw={2.2} />
          <span style={{ fontSize: 22, color: '#444746' }}>Gmail</span>
        </div>
        <div style={{ width: 720, height: 48, borderRadius: 24, background: '#e9eef6', display: 'flex', alignItems: 'center', gap: 14, padding: '0 18px', fontSize: 16, color: '#444746' }}>
          <Ico d={I.search} size={22} />
          Search mail
        </div>
        <div style={{ marginLeft: 'auto', marginRight: 22 }}>
          <Avatar initials="M" bg="#7b1fa2" size={34} />
        </div>
      </div>
      {/* navigation */}
      <div style={{ position: 'absolute', left: 0, top: G_PANEL_TOP, width: G.nav }}>
        <div style={{ marginLeft: 8, marginTop: 6, width: 142, height: 56, borderRadius: 16, background: '#c2e7ff', display: 'flex', alignItems: 'center', gap: 14, paddingLeft: 18, fontSize: 14, fontWeight: 500, color: '#001d35', boxShadow: '0 1px 2px rgba(0,0,0,.08)' }}>
          <Ico d={I.pencil} color="#001d35" />
          Compose
        </div>
        <div style={{ marginTop: 16 }}>
          {nav.map(([name, icon, n, sel]) => (
            <div
              key={name}
              style={{
                width: 240,
                height: 32,
                borderRadius: '0 16px 16px 0',
                background: sel ? '#d3e3fd' : 'transparent',
                display: 'flex',
                alignItems: 'center',
                gap: 18,
                padding: '0 18px 0 26px',
                fontSize: 14,
                fontWeight: sel ? 700 : 400,
                color: '#1f1f1f',
                boxSizing: 'border-box',
              }}
            >
              <Ico d={icon} color={sel ? '#001d35' : '#444746'} size={19} />
              <span style={{ flex: 1 }}>{name}</span>
              <span style={{ fontSize: 12, fontWeight: sel ? 700 : 400 }}>{n}</span>
            </div>
          ))}
        </div>
      </div>
    </>
  );
}

function GmailListPanel() {
  return (
      <div style={{ position: 'absolute', left: G.nav, right: G.pad, top: G_PANEL_TOP, bottom: G.pad, background: '#ffffff', borderRadius: 16 }}>
        <div style={{ height: G.toolH, display: 'flex', alignItems: 'center', gap: 22, padding: '0 20px', color: '#444746' }}>
          <span style={{ width: 16, height: 16, borderRadius: 2, border: '2px solid #5f6368' }} />
          <Ico d={I.refresh} size={19} />
          <Ico d={I.dots} size={19} sw={3} />
          <span style={{ marginLeft: 'auto', fontSize: 12 }}>1–50 of 2,318</span>
          <Ico d={I.chevL} size={18} color="#b0b4b8" />
          <Ico d={I.chevR} size={18} />
        </div>
        <div style={{ height: G.catH, display: 'flex', borderBottom: '1px solid #e8eaed' }}>
          {[
            ['Primary', I.inbox, true],
            ['Promotions', I.tag, false],
            ['Social', I.people, false],
          ].map(([name, icon, sel]) => (
            <div key={name as string} style={{ width: 250, display: 'flex', alignItems: 'center', gap: 16, padding: '0 18px', fontSize: 14, fontWeight: 500, color: sel ? '#0b57d0' : '#444746', position: 'relative' }}>
              <Ico d={icon as string} color={sel ? '#0b57d0' : '#444746'} />
              {name as string}
              {sel && <span style={{ position: 'absolute', left: 8, right: 8, bottom: 0, height: 3, borderRadius: '3px 3px 0 0', background: '#0b57d0' }} />}
            </div>
          ))}
        </div>
      </div>
  );
}

function GmailRow({ m, i, star: s, hover }: { m: (typeof GMAIL)[number]; i: number; star: number; hover: boolean }) {
        const r = gmailRow(i);
        const pop = 1 + 0.4 * Math.sin(Math.min(s, 1) * Math.PI);
        return (
          <div
            style={{
              position: 'absolute',
              left: r.x,
              top: r.y,
              width: r.w,
              height: r.h,
              background: m.unread ? '#ffffff' : '#f2f6fc',
              borderBottom: '1px solid #eceff1',
              boxShadow: hover ? 'inset 1px 0 0 #dadce0, inset -1px 0 0 #dadce0, 0 1px 2px 0 rgba(60,64,67,.3), 0 1px 3px 1px rgba(60,64,67,.15)' : 'none',
              zIndex: hover ? 2 : 1,
              fontSize: 14,
              color: '#1f1f1f',
            }}
          >
            <span style={{ position: 'absolute', left: 22, top: r.h / 2 - 9, width: 14, height: 14, borderRadius: 2, border: '2px solid #c4c7c5' }} />
            <svg width="24" height="24" viewBox="0 0 24 24" style={{ position: 'absolute', left: 50, top: r.h / 2 - 12, transform: `scale(${pop})` }}>
              <path d={I.star} fill={s > 0.01 ? '#f4b400' : 'none'} fillOpacity={s} stroke={s > 0.5 ? '#f4b400' : hover ? '#444746' : '#c4c7c5'} strokeWidth="1.7" strokeLinejoin="round" />
            </svg>
            <span style={{ position: 'absolute', left: 92, top: 0, lineHeight: `${r.h}px`, width: 190, fontWeight: m.unread ? 700 : 400, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{m.from}</span>
            <span style={{ position: 'absolute', left: 300, right: 96, top: 0, lineHeight: `${r.h}px`, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
              <span style={{ fontWeight: m.unread ? 700 : 400 }}>{m.subject}</span>
              <span style={{ color: '#5f6368' }}> - {m.preview}</span>
            </span>
            <span style={{ position: 'absolute', right: 22, top: 0, lineHeight: `${r.h}px`, fontSize: 12, fontWeight: m.unread ? 700 : 400 }}>{m.time}</span>
          </div>
        );
}

export type MailMessage = { from: string; ini: string; bg: string; address: string; to: string; time: string; body: string };

/**
 * A conversation opened in Gmail: each message under the last, the newest appearing by `arrived`
 * (0 → 1) with Gmail's own "new" look, as a reply comes in while the thread is open.
 */
export function GmailThreadWindow({ subject, messages, arrived, style }: { subject: string; messages: MailMessage[]; arrived: number; style?: CSSProperties }) {
  return (
    <Shell style={style} bg="#f6f8fc" font={ROBOTO}>
      <GmailChrome tab={`${subject} - Gmail`} />
      <div style={{ position: 'absolute', left: G.nav, right: G.pad, top: G_PANEL_TOP, bottom: G.pad, background: '#ffffff', borderRadius: 16, padding: '22px 32px 0 72px', boxSizing: 'border-box', color: '#1f1f1f', overflow: 'hidden' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
          <span style={{ fontSize: 22 }}>{subject}</span>
          <span style={{ fontSize: 12, background: '#ddd', borderRadius: 4, padding: '1px 6px', color: '#444746' }}>Inbox</span>
        </div>
        {messages.map((m, i) => {
          const last = i === messages.length - 1;
          const shown = last ? arrived : 1;
          if (shown <= 0) return null;
          return (
            <div
              key={i}
              style={{
                display: 'flex',
                gap: 14,
                marginTop: 22,
                marginLeft: -52,
                paddingTop: 18,
                borderTop: i > 0 ? '1px solid #eceff1' : 'none',
                opacity: shown,
                transform: `translateY(${(1 - shown) * 24}px)`,
              }}
            >
              <Avatar initials={m.ini} bg={m.bg} size={40} />
              <div style={{ flex: 1 }}>
                <div style={{ fontSize: 14 }}>
                  <b>{m.from}</b> <span style={{ color: '#5f6368', fontSize: 12 }}>&lt;{m.address}&gt;</span>
                  <span style={{ float: 'right', color: '#5f6368', fontSize: 12, fontWeight: last ? 700 : 400 }}>{m.time}</span>
                </div>
                <div style={{ fontSize: 12, color: '#5f6368' }}>to {m.to}</div>
                <div style={{ fontSize: 14, lineHeight: 1.6, marginTop: 12, color: '#222', whiteSpace: 'pre-line' }}>{m.body}</div>
              </div>
            </div>
          );
        })}
      </div>
    </Shell>
  );
}

// ================================================================ Outlook

const OB = '#0f6cbd';
const O = { barH: 48, ribbonH: 88, folders: 236, list: 470, headH: 92, row: 86 };
const O_LIST_TOP = O.barH + O.ribbonH + O.headH;

export const OUTLOOK = [
  { from: 'Halcyon Facilities', ini: 'HF', bg: '#8a8886', subject: 'Badge access for the new wing', preview: 'From Monday the east entrance needs the new badges. Pick yours up at…', time: '10:14', unread: false },
  { from: 'Lumen Imaging', ini: 'LI', bg: '#4f6bed', subject: 'Security questionnaire for the imaging link', preview: 'Please find our questionnaire attached. We need it back before go-live…', time: '09:47', unread: true },
  { from: 'Pieter Claes', ini: 'PC', bg: '#038387', subject: 'Re: Licence renewal', preview: 'Finance approved the three-year term. I will send the order form…', time: '09:20', unread: false },
  { from: 'Sophie Laurent', ini: 'SL', bg: '#c239b3', subject: 'Training slots in December', preview: 'There are two sessions left, on the 9th and the 16th. Shall I book…', time: 'Wed', unread: false },
  { from: 'Halcyon HR', ini: 'HR', bg: '#8764b8', subject: 'Holiday rota for the winter', preview: 'The rota is now final. Swaps can be asked for until the end of next…', time: 'Wed', unread: false },
  { from: 'Ruben Janssens', ini: 'RJ', bg: '#ca5010', subject: 'Photos of the server room', preview: 'As promised, the new racks before and after the cabling. The labels…', time: 'Tue', unread: false },
];

/** Where Outlook's row i sits inside its window. */
export const outlookRow = (i: number) => ({ x: O.folders, y: O_LIST_TOP + i * O.row, w: O.list, h: O.row });
/** The flag button of Outlook's row i, in window coordinates. */
export const outlookFlagAt = (i: number) => ({ x: O.folders + O.list - 30, y: O_LIST_TOP + i * O.row + 56 });

export function OutlookWindow({ flags, hoverRow, style }: { flags: Record<number, number>; hoverRow: number; style?: CSSProperties }) {
  const fav: [string, string, boolean][] = [
    ['Inbox', '2', true],
    ['Sent Items', '', false],
    ['Drafts', '2', false],
  ];
  const folders = ['Inbox', 'Drafts', 'Sent Items', 'Deleted Items', 'Junk Email', 'Archive', 'Cutover'];
  const sel = OUTLOOK[0];
  return (
    <Shell style={style} bg="#f0f0f0" font={SEGOE}>
      {/* the blue bar */}
      <div style={{ position: 'absolute', left: 0, right: 0, top: 0, height: O.barH, background: OB, display: 'flex', alignItems: 'center', color: '#fff' }}>
        <Lights y={O.barH / 2} />
        <div style={{ position: 'absolute', left: 92, display: 'grid', gridTemplateColumns: 'repeat(3, 4px)', gap: 3 }}>
          {Array.from({ length: 9 }, (_, i) => (
            <span key={i} style={{ width: 4, height: 4, borderRadius: 1, background: '#fff' }} />
          ))}
        </div>
        <div style={{ position: 'absolute', left: 126, fontSize: 16, fontWeight: 600 }}>Outlook</div>
        <div style={{ position: 'absolute', left: 380, width: 520, height: 32, borderRadius: 4, background: 'rgba(255,255,255,0.92)', display: 'flex', alignItems: 'center', gap: 10, padding: '0 12px', fontSize: 14, color: '#616161' }}>
          <Ico d={I.search} color={OB} size={18} />
          Search
        </div>
        <div style={{ position: 'absolute', right: 18 }}>
          <Avatar initials="M" bg="#7b1fa2" size={30} />
        </div>
      </div>
      {/* the ribbon */}
      <div style={{ position: 'absolute', left: 0, right: 0, top: O.barH, height: O.ribbonH }}>
        <div style={{ height: 38, display: 'flex', alignItems: 'center', gap: 26, padding: '0 22px', fontSize: 14, color: '#424242' }}>
          {['Home', 'View', 'Help'].map((tab, i) => (
            <span key={tab} style={{ position: 'relative', fontWeight: i === 0 ? 600 : 400, color: i === 0 ? '#242424' : '#424242' }}>
              {tab}
              {i === 0 && <span style={{ position: 'absolute', left: 0, right: 0, bottom: -9, height: 3, borderRadius: 2, background: OB }} />}
            </span>
          ))}
        </div>
        <div style={{ position: 'absolute', left: 10, right: 10, top: 40, height: 42, borderRadius: 6, background: '#ffffff', boxShadow: '0 1px 2px rgba(0,0,0,.08)', display: 'flex', alignItems: 'center', gap: 20, padding: '0 8px', fontSize: 14, color: '#242424' }}>
          <div style={{ height: 32, borderRadius: 4, background: OB, color: '#fff', display: 'flex', alignItems: 'center', gap: 8, padding: '0 14px', fontWeight: 600 }}>
            <Ico d={I.mail} color="#fff" size={17} />
            New mail
          </div>
          {[
            [I.trash, 'Delete'],
            [I.archive, 'Archive'],
            [I.reply, 'Reply'],
            [I.replyAll, 'Reply all'],
            [I.forward, 'Forward'],
            [I.flag, 'Flag / Unflag'],
            [I.mail, 'Read / Unread'],
          ].map(([d, label]) => (
            <span key={label} style={{ display: 'flex', alignItems: 'center', gap: 7 }}>
              <Ico d={d} color={OB} size={18} />
              {label}
            </span>
          ))}
        </div>
      </div>
      {/* folders */}
      <div style={{ position: 'absolute', left: 0, top: O.barH + O.ribbonH, width: O.folders, padding: '10px 8px', boxSizing: 'border-box', fontSize: 14, color: '#242424' }}>
        <div style={{ fontWeight: 600, padding: '6px 12px' }}>⌄ Favorites</div>
        {fav.map(([name, n, s]) => (
          <div key={name} style={{ display: 'flex', alignItems: 'center', height: 32, padding: '0 12px 0 30px', borderRadius: 4, background: s ? '#ffffff' : 'transparent', fontWeight: s ? 600 : 400, position: 'relative' }}>
            {s && <span style={{ position: 'absolute', left: 4, top: 8, bottom: 8, width: 3, borderRadius: 2, background: OB }} />}
            <span style={{ flex: 1 }}>{name}</span>
            <span style={{ color: s ? OB : '#616161', fontWeight: 600, fontSize: 13 }}>{n}</span>
          </div>
        ))}
        <div style={{ fontWeight: 600, padding: '14px 12px 6px' }}>⌄ Folders</div>
        {folders.map((name) => (
          <div key={name} style={{ height: 32, display: 'flex', alignItems: 'center', padding: '0 12px 0 30px' }}>
            {name}
          </div>
        ))}
      </div>
      {/* the message list */}
      <div style={{ position: 'absolute', left: O.folders, top: O.barH + O.ribbonH, width: O.list, bottom: 0, background: '#ffffff', borderRadius: '8px 0 0 0', borderRight: '1px solid #e0e0e0' }}>
        <div style={{ height: O.headH, padding: '14px 18px 0', boxSizing: 'border-box', borderBottom: '1px solid #ebebeb' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 20, fontWeight: 600, color: '#242424' }}>
            Inbox
            <Ico d={I.star} color="#616161" size={17} />
            <span style={{ marginLeft: 'auto' }}>
              <Ico d={I.filter} color="#616161" size={18} />
            </span>
          </div>
          <div style={{ display: 'flex', gap: 22, marginTop: 16, fontSize: 14 }}>
            <span style={{ fontWeight: 600, color: '#242424', position: 'relative', paddingBottom: 10 }}>
              Focused
              <span style={{ position: 'absolute', left: 0, right: 0, bottom: 0, height: 3, borderRadius: 2, background: OB }} />
            </span>
            <span style={{ color: '#616161' }}>Other</span>
          </div>
        </div>
      </div>
      {OUTLOOK.map((m, i) => {
        const r = outlookRow(i);
        const f = flags[i] ?? 0;
        const hover = hoverRow === i;
        const selected = i === 0;
        const pop = 1 + 0.4 * Math.sin(Math.min(f, 1) * Math.PI);
        const bg = selected ? '#ebf3fc' : hover && f < 0.5 ? '#f5f5f5' : `color-mix(in srgb, #fff4ce ${f * 100}%, #ffffff)`;
        return (
          <div key={m.from} style={{ position: 'absolute', left: r.x, top: r.y, width: r.w, height: r.h, background: bg, borderBottom: '1px solid #f0f0f0', color: '#242424' }}>
            {m.unread && <span style={{ position: 'absolute', left: 0, top: 0, bottom: 0, width: 4, background: OB }} />}
            <div style={{ position: 'absolute', left: 16, top: 14 }}>
              <Avatar initials={m.ini} bg={m.bg} size={32} />
            </div>
            <div style={{ position: 'absolute', left: 60, right: 16, top: 10, display: 'flex', fontSize: 14 }}>
              <span style={{ flex: 1, fontWeight: m.unread ? 700 : 400 }}>{m.from}</span>
            </div>
            <div style={{ position: 'absolute', left: 60, right: hover || f > 0 ? 64 : 16, top: 31, display: 'flex', gap: 10, fontSize: 14 }}>
              <span style={{ flex: 1, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', color: m.unread ? OB : '#242424', fontWeight: m.unread ? 600 : 400 }}>{m.subject}</span>
              <span style={{ fontSize: 12, color: m.unread ? OB : '#616161', fontWeight: m.unread ? 600 : 400 }}>{m.time}</span>
            </div>
            <div style={{ position: 'absolute', left: 60, right: 64, top: 53, fontSize: 13, color: '#616161', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{m.preview}</div>
            <svg width="22" height="22" viewBox="0 0 24 24" style={{ position: 'absolute', right: 19, top: 45, opacity: hover || f > 0 ? 1 : 0, transform: `scale(${pop})` }}>
              <path d={I.flag} fill={f > 0.01 ? '#c4314b' : 'none'} fillOpacity={f} stroke={f > 0.5 ? '#c4314b' : '#424242'} strokeWidth="1.7" strokeLinejoin="round" strokeLinecap="round" />
            </svg>
          </div>
        );
      })}
      {/* the reading pane */}
      <div style={{ position: 'absolute', left: O.folders + O.list + 8, right: 8, top: O.barH + O.ribbonH, bottom: 8, background: '#ffffff', borderRadius: 8, padding: '22px 26px', boxSizing: 'border-box', color: '#242424' }}>
        <div style={{ fontSize: 20, fontWeight: 600 }}>{sel.subject}</div>
        <div style={{ display: 'flex', gap: 12, alignItems: 'center', marginTop: 18 }}>
          <Avatar initials={sel.ini} bg={sel.bg} size={40} />
          <div style={{ fontSize: 14 }}>
            <div style={{ fontWeight: 600 }}>{sel.from}</div>
            <div style={{ color: '#616161', fontSize: 13 }}>To: Halcyon staff · Today 10:14</div>
          </div>
        </div>
        <div style={{ fontSize: 14, lineHeight: 1.6, marginTop: 22, color: '#424242' }}>
          <p style={{ margin: '0 0 12px' }}>Hello all,</p>
          <p style={{ margin: '0 0 12px' }}>From Monday the east entrance of the new wing only opens with the new badges. You can pick yours up at reception between 8:00 and 17:00.</p>
          <p style={{ margin: '0 0 12px' }}>Old badges keep working everywhere else until the end of the year.</p>
          <p style={{ margin: 0 }}>Thanks, Facilities</p>
        </div>
      </div>
    </Shell>
  );
}

// ================================================================ Teams

// Teams' own colours: the indigo header, the dark app bar and its purple.
const PURPLE = '#6264a7';
const T_HEADER = '#464775';
const T_RAIL = '#33344a';
const T = { barH: 48, rail: 68, list: 320, headH: 60 };
const T_CONV = T.rail + T.list;
const T_TOP = T.barH + T.headH;
export const CHAT_MSG = { x: T_CONV + 32, y: T_TOP + 214, w: 640, h: 96 };

export function TeamsWindow({ hover, saved, style }: { hover: number; saved: number; style?: CSSProperties }) {
  const rail: [string, string, boolean][] = [
    ['Activity', I.bell, false],
    ['Chat', I.chat, true],
    ['Teams', I.people, false],
    ['Calendar', I.calendar, false],
    ['Calls', I.phone, false],
    ['Apps', I.apps, false],
  ];
  const chats: [string, string, string, string, boolean][] = [
    ['Sara Okafor', 'SO', '#b45309', 'Can we move Thursday’s sync…', true],
    ['Cutover team', 'CT', '#0f766e', 'Tom: rollback plan is in the…', false],
    ['Tom Verhaegen', 'TV', '#1d4ed8', 'Thanks!', false],
    ['Els Maes', 'EM', '#c2410c', 'I sent the logs by mail', false],
    ['Design review', 'DR', '#7c3aed', 'Friday 14:00 works', false],
  ];
  return (
    <Shell style={style} bg="#f5f5f5" font={SEGOE}>
      {/* title bar */}
      <div style={{ position: 'absolute', left: 0, right: 0, top: 0, height: T.barH, background: T_HEADER, display: 'flex', alignItems: 'center', color: '#fff' }}>
        <Lights y={T.barH / 2} />
        <div style={{ position: 'absolute', left: 96, display: 'flex', gap: 12 }}>
          <Ico d={I.chevL} color="#e1e1f0" size={18} />
          <Ico d={I.chevR} color="#9a9bc4" size={18} />
        </div>
        <div style={{ position: 'absolute', left: 160, fontSize: 15, fontWeight: 600 }}>Microsoft Teams</div>
        <div style={{ position: 'absolute', left: 400, width: 480, height: 32, borderRadius: 4, background: '#f0f0f5', display: 'flex', alignItems: 'center', gap: 10, padding: '0 12px', fontSize: 14, color: '#616161' }}>
          <Ico d={I.search} color="#616161" size={17} />
          Search
        </div>
        <div style={{ position: 'absolute', right: 18 }}>
          <Avatar initials="M" bg="#7b1fa2" size={30} presence />
        </div>
      </div>
      {/* app rail */}
      <div style={{ position: 'absolute', left: 0, top: T.barH, bottom: 0, width: T.rail, background: T_RAIL, display: 'flex', flexDirection: 'column', alignItems: 'center', paddingTop: 6 }}>
        {rail.map(([label, d, sel]) => (
          <div key={label} style={{ position: 'relative', width: T.rail, height: 60, display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: 3, fontSize: 10.5, color: sel ? '#ffffff' : '#c8c6d4', fontWeight: sel ? 600 : 400, background: sel ? 'rgba(255,255,255,0.08)' : 'transparent' }}>
            {sel && <span style={{ position: 'absolute', left: 0, top: 10, bottom: 10, width: 4, borderRadius: '0 2px 2px 0', background: '#a6a7dc' }} />}
            <Ico d={d} color={sel ? '#ffffff' : '#c8c6d4'} fill={sel ? 'rgba(166,167,220,0.45)' : 'none'} size={22} />
            {label}
          </div>
        ))}
      </div>
      {/* chat list */}
      <div style={{ position: 'absolute', left: T.rail, top: T.barH, bottom: 0, width: T.list, background: '#f3f2f1', borderRight: '1px solid #e1dfdd', padding: '16px 10px', boxSizing: 'border-box', color: '#242424' }}>
        <div style={{ display: 'flex', alignItems: 'center', padding: '0 10px 14px' }}>
          <span style={{ fontSize: 20, fontWeight: 700, flex: 1 }}>Chat</span>
          <Ico d={I.filter} color="#616161" size={18} />
          <span style={{ width: 14 }} />
          <Ico d={I.pencil} color="#616161" size={18} />
        </div>
        {chats.map(([name, ini, bg, last, sel], i) => (
          <div key={name}>
            {(i === 0 || i === 2) && <div style={{ fontSize: 12, color: '#616161', padding: '8px 10px 6px' }}>{i === 0 ? '⌄ Pinned' : '⌄ Recent'}</div>}
            <div style={{ display: 'flex', gap: 12, alignItems: 'center', padding: '9px 10px', borderRadius: 6, background: sel ? '#ffffff' : 'transparent', boxShadow: sel ? '0 1px 2px rgba(0,0,0,.1)' : 'none', marginBottom: 2 }}>
              <Avatar initials={ini} bg={bg} size={34} presence={i < 3} />
              <div style={{ minWidth: 0, flex: 1 }}>
                <div style={{ fontSize: 14, fontWeight: sel ? 700 : 400 }}>{name}</div>
                <div style={{ fontSize: 12.5, color: '#616161', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{last}</div>
              </div>
            </div>
          </div>
        ))}
      </div>
      {/* conversation header */}
      <div style={{ position: 'absolute', left: T_CONV, right: 0, top: T.barH, height: T.headH, background: '#ffffff', borderBottom: '1px solid #e0e0e0', display: 'flex', alignItems: 'center', gap: 12, padding: '0 24px', color: '#242424' }}>
        <Avatar initials="SO" bg="#b45309" size={32} presence />
        <span style={{ fontSize: 16, fontWeight: 700 }}>Sara Okafor</span>
        <span style={{ marginLeft: 18, fontSize: 14, fontWeight: 600, position: 'relative', alignSelf: 'stretch', display: 'flex', alignItems: 'center' }}>
          Chat
          <span style={{ position: 'absolute', left: 0, right: 0, bottom: 0, height: 3, borderRadius: 2, background: PURPLE }} />
        </span>
        <span style={{ fontSize: 14, color: '#616161' }}>Shared</span>
      </div>
      {/* the thread */}
      <div style={{ position: 'absolute', left: T_CONV + 32, top: T_TOP + 26 }}>
        <Bubble who="Sara Okafor" time="10:02" text="Morning! Quick one about this week." first />
      </div>
      <div style={{ position: 'absolute', right: 40, top: T_TOP + 118, background: '#e5e5f1', borderRadius: 6, padding: '10px 16px', fontSize: 15, color: '#242424' }}>
        Sure, what’s up?
      </div>
      <div style={{ position: 'absolute', left: CHAT_MSG.x, top: CHAT_MSG.y }}>
        <div style={{ position: 'relative' }}>
          <Bubble text="Can we move Thursday’s sync to Friday? Half the team is at the clinic on Thursday." lit={hover} saved={saved} />
          <Toolbar show={hover} saved={saved} />
        </div>
      </div>
      <div style={{ position: 'absolute', left: T_CONV + 24, right: 24, bottom: 20, height: 50, borderRadius: 6, background: '#ffffff', boxShadow: '0 0 0 1px #e0e0e0', display: 'flex', alignItems: 'center', padding: '0 16px', fontSize: 15, color: '#616161' }}>
        Type a message
      </div>
      {/* "Saved" note */}
      <div
        style={{
          position: 'absolute',
          left: T_CONV + (WIN_W - T_CONV) / 2,
          top: T_TOP + 16,
          transform: `translate(-50%, ${(1 - saved) * -10}px)`,
          opacity: saved,
          background: '#242424',
          color: '#fff',
          fontSize: 14,
          fontWeight: 600,
          padding: '9px 16px',
          borderRadius: 6,
          boxShadow: '0 8px 24px rgba(0,0,0,.25)',
          display: 'flex',
          alignItems: 'center',
          gap: 8,
        }}
      >
        <Ico d={I.bookmark} color="#fff" fill="#fff" size={15} />
        Message saved
      </div>
    </Shell>
  );
}

function Bubble({ who, time, text, first, lit = 0, saved = 0 }: { who?: string; time?: string; text: string; first?: boolean; lit?: number; saved?: number }) {
  return (
    <div style={{ display: 'flex', gap: 14, alignItems: 'flex-start' }}>
      <div style={{ width: 36, flexShrink: 0, paddingTop: who ? 20 : 0 }}>{first && <Avatar initials="SO" bg="#b45309" size={32} />}</div>
      <div>
        {who && (
          <div style={{ fontSize: 12.5, color: '#616161', marginBottom: 5 }}>
            <span style={{ fontWeight: 600, color: '#424242' }}>{who}</span>&nbsp;&nbsp;{time}
          </div>
        )}
        <div
          style={{
            background: `color-mix(in srgb, #f0f0fa ${lit * 100}%, #ffffff)`,
            borderRadius: 6,
            padding: '11px 16px',
            fontSize: 15,
            lineHeight: 1.45,
            maxWidth: 560,
            color: '#242424',
            boxShadow: `0 1px 2px rgba(0,0,0,.12)${saved > 0.5 ? `, inset 3px 0 0 ${PURPLE}` : ''}`,
          }}
        >
          {text}
        </div>
      </div>
    </div>
  );
}

/** The hover toolbar's save button, relative to the message block. */
export const SAVE_BTN = { x: 560 + 50 - 26, y: -14 };

function Toolbar({ show, saved }: { show: number; saved: number }) {
  return (
    <div
      style={{
        position: 'absolute',
        left: 560 + 50 - 190,
        top: -32,
        display: 'flex',
        alignItems: 'center',
        gap: 4,
        padding: '5px 8px',
        borderRadius: 8,
        background: '#fff',
        boxShadow: '0 0 0 1px rgba(0,0,0,.06), 0 6px 16px rgba(0,0,0,.14)',
        opacity: show,
        transform: `translateY(${(1 - show) * 6}px)`,
        fontSize: 18,
      }}
    >
      {['👍', '❤️', '😆', '😮'].map((e) => (
        <span key={e} style={{ width: 32, textAlign: 'center' }}>
          {e}
        </span>
      ))}
      <span style={{ width: 1, height: 22, background: '#e0e0e0', margin: '0 4px' }} />
      <svg width="32" height="32" viewBox="0 0 24 24">
        <path d={I.bookmark} fill={saved > 0.01 ? PURPLE : 'none'} fillOpacity={saved} stroke={saved > 0.5 ? PURPLE : '#555b68'} strokeWidth="1.7" strokeLinejoin="round" />
      </svg>
    </div>
  );
}

// ================================================================ Pointer

export function Pointer({ x, y, press, opacity = 1 }: { x: number; y: number; press: number; opacity?: number }) {
  return (
    <div style={{ position: 'absolute', left: x, top: y, opacity, transform: `scale(${1 - 0.14 * press})`, transformOrigin: '4px 3px', zIndex: 50 }}>
      <div
        style={{
          position: 'absolute',
          left: -18,
          top: -18,
          width: 40,
          height: 40,
          borderRadius: 20,
          border: '2px solid rgba(22,24,29,0.35)',
          opacity: press,
          transform: `scale(${0.4 + press * 0.8})`,
        }}
      />
      <svg width="30" height="38" viewBox="0 0 30 38" style={{ filter: 'drop-shadow(0 3px 6px rgba(0,0,0,.28))' }}>
        <path d="M2 2 L2 29 L9 22.5 L13.6 33.5 L18.6 31.4 L14 20.6 L23.5 20.6 Z" fill="#ffffff" stroke="#16181d" strokeWidth="2" strokeLinejoin="round" />
      </svg>
    </div>
  );
}

import type { KindOfDevice } from '../phoneDevice';
import { SettingsPanel } from './SettingsPanel';

/**
 * The newest widget release's APK. GitHub sends the browser on to the file of the
 * repository's latest release that is named this, so the address names no version
 * and a later release needs no change here. Every widget release publishes its APK
 * under this name (`widget-release.yml`).
 */
const DOWNLOAD = 'https://github.com/michaelvanhoutte/cockpit/releases/latest/download/cockpit-widget.apk';

const STEP = 'pl-1';
const NAMED = 'font-medium text-ink-strong';

/**
 * Settings › Android widget ("Settings: an Android widget section with
 * Download", issue 2367): what the widget is for, a picture of it, and where to
 * get it. An Android phone is offered Download and the steps to put it on the
 * home screen; a computer is told to open Cockpit on the phone. Nothing is read
 * from the account, and the section is not drawn for an iPhone.
 */
export default function ManageAndroidWidget({ on }: { on: Exclude<KindOfDevice, 'other-phone'> }) {
  return (
    <section>
      <h3 className="text-base font-semibold">Android widget</h3>
      <p className="mt-1 text-sm text-ink-soft">
        Keep a Panel on your phone’s home screen, so you see what is due without opening Cockpit. Tap an Item to open it.
      </p>

      <WidgetPicture />

      <SettingsPanel name="Get the app" hint="A small app, Cockpit widget, that can only read your Panels.">
        {on === 'android-phone' ? (
          <>
            <a
              href={DOWNLOAD}
              className="inline-block rounded-md bg-accent px-4 py-1.5 text-sm font-medium text-on-accent hover:bg-accent-hover"
            >
              Download
            </a>
            <p className="mt-3 text-xs text-ink-faint">
              It does not update itself. Download it again to get a newer version, which installs over this one.
            </p>
          </>
        ) : (
          <>
            <p className="text-sm text-ink-strong">
              Open Cockpit on your Android phone to install it. Download is in Settings, under Android widget.
            </p>
            <p className="mt-2 text-sm text-ink-strong">
              <code className="select-all break-words font-mono">{window.location.origin}</code>
            </p>
          </>
        )}
      </SettingsPanel>

      {on === 'android-phone' && (
        <SettingsPanel name="Put it on your home screen">
          <ol className="flex list-decimal flex-col gap-2 pl-5 text-sm text-ink-soft">
            <li className={STEP}>Open the downloaded file and install it. Android asks once to allow apps from your browser.</li>
            <li className={STEP}>
              Open <strong className={NAMED}>Cockpit widget</strong> and sign in.
            </li>
            <li className={STEP}>
              Hold an empty spot on your home screen, choose <strong className={NAMED}>Widgets</strong>, then{' '}
              <strong className={NAMED}>Cockpit widget</strong>.
            </li>
            <li className={STEP}>Pick the Panel to show. Add more widgets for more Panels.</li>
          </ol>
        </SettingsPanel>
      )}
    </section>
  );
}

/** The widget's own colour of that name (styles.css), the same in light and dark appearance. */
const w = (name: string) => `var(--color-widget-${name})`;

const ICON = { fill: 'none', stroke: w('ink'), strokeWidth: 2, strokeLinecap: 'round', strokeLinejoin: 'round' } as const;

interface Pill {
  text: string;
  background: string;
  color: string;
}

/** One of the sample rows: a flag in its colour, the title and the pill saying when. */
function SampleItem({ flag, title, pill, last }: { flag: string; title: string; pill: Pill; last?: boolean }) {
  return (
    <div style={{ display: 'flex', gap: 10, padding: '9px 0', borderBottom: last ? undefined : `1px solid ${w('rule')}` }}>
      <svg aria-hidden="true" width="16" height="16" viewBox="0 0 16 16" style={{ flexShrink: 0, marginTop: 2 }}>
        <rect width="16" height="16" rx="4" fill={flag} />
        <path d="M5.5 12.5V4h5l-1 2 1 2h-5" fill="none" stroke={w('white')} strokeWidth="1.4" strokeLinejoin="round" strokeLinecap="round" />
      </svg>
      <div style={{ minWidth: 0, flex: 1 }}>
        <p style={{ margin: 0, fontSize: 15, lineHeight: '20px', color: w('ink') }}>{title}</p>
        <span
          style={{
            display: 'inline-block',
            marginTop: 4,
            borderRadius: 99,
            padding: '2px 7px',
            fontSize: 11,
            lineHeight: '14px',
            background: pill.background,
            color: pill.color,
          }}
        >
          {pill.text}
        </span>
      </div>
    </div>
  );
}

/**
 * The widget on a home screen, drawn as markup: fixed sample content with three
 * Items that shows nobody's, and looks the same in light and dark appearance
 * because the widget on a phone does not follow Cockpit's. Close to the real
 * widget, not exact.
 */
function WidgetPicture() {
  return (
    <div className="mt-4">
      <div
        role="img"
        aria-label="The widget on a home screen, showing a Panel named This week with three Items"
        style={{ borderRadius: 12, background: w('wallpaper'), padding: 16 }}
      >
        <div
          style={{
            // 300 of content and its padding, as the approved mock lays it out; the app's boxes include padding.
            maxWidth: 332,
            margin: '0 auto',
            borderRadius: 24,
            background: w('card'),
            padding: '14px 14px 6px 18px',
            fontFamily: 'Roboto, Inter, sans-serif',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 4 }}>
            <div style={{ flex: 1, minWidth: 0 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <span style={{ width: 10, height: 10, borderRadius: 99, background: 'var(--color-cat-teal)' }} />
                <span style={{ fontSize: 18, lineHeight: '24px', fontWeight: 500, color: w('ink') }}>This week</span>
                <span style={{ fontSize: 18, lineHeight: '24px', color: w('muted') }}>3</span>
              </div>
              <p style={{ margin: '0 0 0 18px', fontSize: 12, lineHeight: '16px', color: w('muted') }}>Updated 11:05</p>
            </div>
            <RoundButton>
              <path d="M20 11a8 8 0 1 0-2 6M20 5v6h-6" />
            </RoundButton>
            <RoundButton>
              <path d="M12 5v14M5 12h14" />
            </RoundButton>
          </div>
          <SampleItem flag={w('flag-red')} title="Send the signed offer" pill={{ text: 'Overdue 2d', background: w('overdue'), color: w('white') }} />
          <SampleItem flag={w('flag-amber')} title="Book the train to Ghent" pill={{ text: 'Due today', background: w('due-today'), color: w('due-today-ink') }} />
          <SampleItem flag={w('flag-grey')} title="Renew the passport" pill={{ text: 'Due in 2d', background: w('soon'), color: w('soon-ink') }} last />
        </div>
      </div>
    </div>
  );
}

function RoundButton({ children }: { children: React.ReactNode }) {
  return (
    <span
      aria-hidden="true"
      style={{
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        width: 36,
        height: 36,
        borderRadius: 99,
        background: w('button'),
      }}
    >
      <svg width="18" height="18" viewBox="0 0 24 24" {...ICON}>
        {children}
      </svg>
    </span>
  );
}

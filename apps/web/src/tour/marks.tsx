import { useEffect, useState } from 'react';

/**
 * What the tour points at, shared by the tour on a computer (`TourWindow.tsx`) and
 * the first run on a phone (`PhoneTourWindow.tsx`): finding a thing on the page by
 * a selector, following its rectangle, and the dashed mark drawn on it.
 */

/** The Inbox's first group of mail Cockpit proposes for one Panel ("→ Dashboard ▸ Home · 2"). */
export function groupHeader(): Element | null {
  return [...document.querySelectorAll('.well-inbox li > h4')].find((h) => h.textContent?.trim().startsWith('→')) ?? null;
}

export function find(selector: string | null): Element | null {
  if (!selector) return null;
  if (selector === 'group:') return groupHeader();
  if (selector.startsWith('text:')) {
    const label = selector.slice(5);
    return [...document.querySelectorAll('button')].find((b) => b.textContent?.trim() === label) ?? null;
  }
  return document.querySelector(selector);
}

export function useRect(selector: string | null) {
  const [rect, setRect] = useState<DOMRect | null>(null);
  useEffect(() => {
    if (!selector) {
      setRect(null);
      return;
    }
    const tick = () => setRect(find(selector)?.getBoundingClientRect() ?? null);
    tick();
    const id = window.setInterval(tick, 200);
    return () => window.clearInterval(id);
  }, [selector]);
  return rect;
}

/**
 * The tour's mark on something a step has you touch: dashed and inside its edges, so two neighbouring rows stay two
 * marks and it never reads as Cockpit's own solid drop ring. Its label sits to its right, off the rows around it.
 */
export function Ring({ rect, label }: { rect: DOMRect; label?: string | undefined }) {
  return (
    <div
      aria-hidden
      className="pointer-events-none fixed rounded-md"
      style={{
        zIndex: 30, // z-floating: menus share it and open later on the page, so they draw over the tour
        left: rect.left + 2,
        top: rect.top + 2,
        width: rect.width - 4,
        height: rect.height - 4,
        border: '2px dashed var(--color-accent-soft)',
        background: 'color-mix(in srgb, var(--color-accent) 10%, transparent)',
        animation: 'tour-breathe 1.6s ease-in-out infinite',
      }}
    >
      {/* Beside what it marks; inside it where there is no room on the right (a Panel at the dashboard's edge). */}
      {label && (
        <span
          className="absolute top-1/2 whitespace-nowrap rounded-full px-2.5 py-1 text-xs font-semibold text-white shadow"
          style={
            rect.right + 150 < window.innerWidth
              ? { left: 'calc(100% + 10px)', transform: 'translateY(-50%)', background: 'var(--color-accent)' }
              : { left: '50%', transform: 'translate(-50%, -50%)', background: 'var(--color-accent)' }
          }
        >
          {rect.right + 150 < window.innerWidth ? `← ${label}` : label}
        </span>
      )}
    </div>
  );
}

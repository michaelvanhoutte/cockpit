import { useLayoutEffect, useRef, type SyntheticEvent } from 'react';

/** How far each scrolled box stood, kept apart from the boxes so one that goes away is forgotten with it. */
const places = new WeakMap<Element, { top: number; left: number }>();

/**
 * A box that is not drawn forgets how far it was scrolled, so what is hidden
 * with `display: none` comes back at the top ("Assistant: show Items as cards...",
 * issue 2408). Give the element holding what is hidden the returned
 * `onScrollCapture`: each box's place is noted as it is scrolled, and put back
 * when `hidden` ends.
 */
export function useKeepsScroll(hidden: boolean) {
  const holder = useRef<Element | null>(null);
  useLayoutEffect(() => {
    if (hidden) return;
    for (const box of holder.current?.querySelectorAll('*') ?? []) {
      const place = places.get(box);
      if (!place) continue;
      if (place.top !== box.scrollTop) box.scrollTop = place.top;
      if (place.left !== box.scrollLeft) box.scrollLeft = place.left;
    }
  }, [hidden]);
  const onScrollCapture = (event: SyntheticEvent) => {
    holder.current = event.currentTarget as Element;
    if (!hidden && event.target instanceof Element) places.set(event.target, { top: event.target.scrollTop, left: event.target.scrollLeft });
  };
  return onScrollCapture;
}

import { useLayoutEffect, useRef, type SyntheticEvent } from 'react';

/** How far each scrolled box stood, kept apart from the boxes so one that goes away is forgotten with it. */
const places = new WeakMap<Element, number>();

/**
 * A box that is not drawn forgets how far it was scrolled, so what is hidden
 * with `display: none` comes back at the top ("Assistant: show Items as cards...",
 * issue 2408). Give the element holding what is hidden the `ref` and the
 * `onScrollCapture`: each box's place is noted as it is scrolled, and put back
 * when `hidden` ends.
 */
export function useKeepsScroll(hidden: boolean) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (hidden) return;
    for (const box of ref.current?.querySelectorAll('*') ?? []) {
      const top = places.get(box);
      if (top !== undefined && top !== box.scrollTop) box.scrollTop = top;
    }
  }, [hidden]);
  const onScrollCapture = (event: SyntheticEvent) => {
    if (!hidden && event.target instanceof Element) places.set(event.target, event.target.scrollTop);
  };
  return { ref, onScrollCapture };
}

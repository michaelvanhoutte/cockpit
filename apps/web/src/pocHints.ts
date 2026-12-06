import { useRef } from 'react';
import { useQuery } from '@tanstack/react-query';
import { meQuery } from './api/queries';

/**
 * POC (issue 2195): a one-time hint, remembered per account in this browser.
 * The real one is a settled guide on the account ("Getting started: nothing
 * remembers which tours an account has finished…", issue 2190), so it is the
 * same on every device. `fresh` is whether it had never been seen when this
 * mounted, so marking it `seen` does not make it vanish under the reader.
 */
export function useFirstTime(hint: string): { fresh: boolean; seen: () => void } {
  const { data: me } = useQuery(meQuery);
  const key = me ? `poc-hint-${hint}:${me.user.id}` : null;
  const atMount = useRef<boolean | null>(null);
  if (key && atMount.current === null) atMount.current = localStorage.getItem(key) === null;
  return {
    fresh: atMount.current === true,
    seen: () => {
      if (key) localStorage.setItem(key, 'seen');
    },
  };
}

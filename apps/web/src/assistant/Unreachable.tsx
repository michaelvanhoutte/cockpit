import { useState, type ComponentType } from 'react';
import { useIsOffline } from '../offline';
import { takeTheNewVersion } from '../updating';
import type { AssistantProps } from './AssistantHere';
import { Column, Trouble } from './Column';

/**
 * The column where the chat's own file could not be fetched: it is not kept on
 * the device, so offline there is none, and after a deploy this page's version
 * of it is gone.
 */
export default function Unreachable(props: AssistantProps) {
  const offline = useIsOffline();
  const [Arrived, setArrived] = useState<ComponentType<AssistantProps> | null>(null);
  if (Arrived) return <Arrived {...props} />;
  const again = () =>
    void import('./AssistantHere').then(
      (loaded) => setArrived(() => loaded.default),
      () => takeTheNewVersion(),
    );
  return (
    <Column onClose={props.onClose}>
      <div className="p-4">
        <Trouble onAgain={again}>{offline ? 'You are offline. The assistant needs a connection.' : "The assistant can't be reached."}</Trouble>
      </div>
    </Column>
  );
}

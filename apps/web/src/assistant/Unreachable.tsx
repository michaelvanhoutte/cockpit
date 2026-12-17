import { useCallback, useEffect, useState, type ComponentType } from 'react';
import { useIsOffline } from '../offline';
import { realVersions, takeTheNewVersion } from '../updating';
import type { AssistantProps } from './AssistantHere';
import { Column, Trouble } from './Column';

/** The chat once it has been fetched after all, kept for the next time the column opens: the shell goes on drawing this component until a reload. */
let arrived: ComponentType<AssistantProps> | null = null;

/**
 * The column where the chat's own file could not be fetched: it is not kept on
 * the device, so offline there is none, and after a deploy this page's version
 * of it is gone.
 */
export default function Unreachable(props: AssistantProps) {
  const offline = useIsOffline();
  const [Arrived, setArrived] = useState<ComponentType<AssistantProps> | null>(() => arrived);
  /** Whether the chat may take the keyboard: not where it arrives by itself, as you may be typing elsewhere by then. */
  const [byItself, setByItself] = useState(false);
  const fetched = useCallback(
    () =>
      import('./AssistantHere').then((loaded) => {
        arrived = loaded.default;
        setArrived(() => loaded.default);
      }),
    [],
  );
  useEffect(() => {
    // As it opens, and as the connection comes back.
    if (offline || arrived) return;
    setByItself(true);
    void fetched().catch(() => {});
  }, [offline, fetched]);
  if (Arrived) return <Arrived {...props} justOpened={props.justOpened && !byItself} />;
  const again = () => {
    setByItself(false);
    void fetched().catch(async () => {
      // The server answers with this same build, so the file is there and it is the browser that remembers failing to
      // fetch it, as Chromium does until a reload. The column is open again after one.
      if ((await takeTheNewVersion()) === 'nothing-new') realVersions.reload();
    });
  };
  return (
    <Column onClose={props.onClose}>
      <div className="p-4">
        <Trouble onAgain={offline ? undefined : again}>{offline ? 'You are offline. The assistant needs a connection.' : "The assistant can't be reached."}</Trouble>
      </div>
    </Column>
  );
}

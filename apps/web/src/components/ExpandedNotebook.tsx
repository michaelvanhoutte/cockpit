import * as Dialog from '@radix-ui/react-dialog';
import type { ReactNode } from 'react';

/**
 * The window the expanded description is drawn in (issue 1960). Its own file so
 * the dialog is fetched only when Expand is pressed, not with the first screen.
 */
export default function ExpandedNotebook({ onBack, children }: { onBack: () => void; children: ReactNode }) {
  return (
    <Dialog.Root open onOpenChange={(open) => !open && onBack()}>
      <Dialog.Portal>
        <Dialog.Content aria-describedby={undefined} className="fixed inset-0 z-floating flex flex-col bg-surface">
          <Dialog.Title className="sr-only">Notebook</Dialog.Title>
          {children}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

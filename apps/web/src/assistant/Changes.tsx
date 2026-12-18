import type { AssistantCardPart, AssistantChange } from '@cockpit/shared/assistant';
import { weekdayDayLabel } from '../dateFormat';

/**
 * What the assistant changed, and the card that asks first ("Assistant: it can
 * talk about your Items but not change them: let it add, change and delete
 * them, asking first before a delete or more than five", issue 2409). **Every
 * word here is Cockpit's**, from the change and the Item's own data, never
 * Claude's: the card is the only guard on a delete.
 */

const FIELD_NAMES: Record<string, string> = {
  title: 'Title',
  dueDate: 'Due date',
  status: 'Status',
  priority: 'Priority',
  panels: 'Panel',
  nextAction: 'Next action',
  description: 'Description',
  category: 'Category',
  colour: 'Colour',
  waiting: 'Waiting for a reply',
  files: 'Files',
};

const valueOf = (field: string, value: string | null): string => {
  if (value === null) return field === 'waiting' ? 'no' : 'none';
  if (field === 'dueDate') return weekdayDayLabel(value);
  if (field === 'priority' || field === 'colour') return value.charAt(0).toUpperCase() + value.slice(1);
  return value;
};

/** What a change did, or would do, by how it stands. */
const VERBS: Record<AssistantChange['what'], Record<AssistantChange['state'], string>> = {
  add: { asked: 'Add', making: 'Adding', done: 'Added', refused: "Couldn't add", declined: 'Not added', unknown: 'May have added' },
  change: { asked: 'Change', making: 'Changing', done: 'Changed', refused: "Couldn't change", declined: 'Not changed', unknown: 'May have changed' },
  delete: { asked: 'Delete', making: 'Deleting', done: 'Deleted', refused: "Couldn't delete", declined: 'Not deleted', unknown: 'May have deleted' },
  restore: { asked: 'Put back', making: 'Putting back', done: 'Put back', refused: "Couldn't put back", declined: 'Not put back', unknown: 'May have put back' },
};

const MARKS: Record<AssistantChange['state'], string> = { asked: '•', making: '●', done: '✓', refused: '✕', declined: '–', unknown: '?' };

/** One change: what it was, the Item by its title, and each field's old and new value. A refused one says why. */
export function ChangeLine({ change }: { change: Omit<AssistantChange, 'id'> }) {
  const { what, state, title, fields, why } = change;
  return (
    <div className="text-xs">
      <p className={state === 'refused' || state === 'declined' ? 'text-ink-faint' : 'text-ink-soft'}>
        <span aria-hidden="true" className={state === 'making' ? 'motion-safe:animate-pulse' : undefined}>
          {MARKS[state]}
        </span>{' '}
        {VERBS[what][state]} <span className="font-medium text-ink">{title || 'an Item'}</span>
        {state === 'unknown' && <span>: it may have been made</span>}
      </p>
      {fields.length > 0 && (
        <ul className="mt-0.5 space-y-0.5 pl-4 text-ink-soft">
          {fields.map(({ field, from, to }) => (
            <li key={field} className="wrap-anywhere">
              {FIELD_NAMES[field] ?? field}: {from === null && what === 'add' ? '' : <span className="text-ink-faint line-through">{valueOf(field, from)}</span>}
              {from === null && what === 'add' ? '' : ' → '}
              <span className="text-ink">{valueOf(field, to)}</span>
            </li>
          ))}
        </ul>
      )}
      {why && <p className="pl-4 text-over-ink">{why}</p>}
    </div>
  );
}

const button = 'rounded-lg px-3 py-1.5 text-sm font-medium disabled:opacity-50';
const quiet = `${button} text-ink-soft hover:bg-shade/5`;

/** The question and the confirm button's words, from what the card holds. */
export function askedOf(changes: readonly Pick<AssistantChange, 'what'>[]): { question: string; confirm: string } {
  const count = changes.length;
  const deletes = changes.every((change) => change.what === 'delete');
  if (deletes) return { question: count === 1 ? 'Delete this Item?' : `Delete these ${count} Items?`, confirm: count === 1 ? 'Delete it' : `Delete ${count} Items` };
  return { question: count === 1 ? 'Make this change?' : `Make these ${count} changes?`, confirm: count === 1 ? 'Yes, make it' : `Yes, make all ${count}` };
}

/** Changes held for Yes or No, each named from Cockpit's own data. Answered, it shows what became of each. */
export function ChangeCard({ card, onAnswer }: { card: AssistantCardPart; onAnswer: ((yes: boolean) => void) | undefined }) {
  const { question, confirm } = askedOf(card.changes);
  return (
    <div className="my-2 overflow-hidden rounded-xl border border-shade/10 bg-card text-sm text-ink">
      <p className="px-3 pt-3 font-medium text-ink-strong">{question}</p>
      <ul className="space-y-1.5 px-3 pt-2">
        {card.changes.map((change) => (
          <li key={change.id}>
            <ChangeLine change={change} />
          </li>
        ))}
      </ul>
      <div className="flex justify-end gap-2 p-3">
        {card.answer === 'waiting' ? (
          <>
            <button type="button" className={quiet} disabled={!onAnswer} onClick={() => onAnswer?.(false)}>
              Cancel
            </button>
            <button type="button" className={`${button} bg-over-deep text-white`} disabled={!onAnswer} onClick={() => onAnswer?.(true)}>
              {confirm}
            </button>
          </>
        ) : (
          <span className="text-xs text-ink-faint">{card.answer === 'yes' ? 'You said yes' : 'You cancelled this'}</span>
        )}
      </div>
    </div>
  );
}

import { useId, useRef, useState, type DragEvent, type KeyboardEvent } from 'react';
import { isSingleLine, uuidv7, type Panel } from '@cockpit/shared';
import {
  STAGE_NAME_MAX_LENGTH,
  STAGES_AT_MOST,
  clashingStageName,
  liveEndings,
  liveStages,
  type PanelStages,
  type StageList,
} from '@cockpit/shared/stages';

/** One stage as the form holds it while it is being edited. */
interface EditedStage {
  id: string;
  name: string;
}

type Use = PanelStages['use'];

const TODO_TITLE = 'Every board starts with To do';
const DONE_TITLE = 'Every board ends with Done';

/** The transfer type a row's handle carries, one per column, so a drop moves a row only when one of its own column is in the air. */
const STAGE_BEING_DRAGGED = 'application/x-cockpit-stage';

/** Which row's handle or name to focus once it is drawn: one just moved, or just added. */
interface FocusOn {
  id: string;
  part: 'grip' | 'name' | 'add';
}

/** What the Stages section holds: which of the three, and each list's stages as edited so far, by list id. */
export interface StagesState {
  use: Use;
  /** The list *Its own stages* writes: the one the Panel has alone, or a new one made the first time it is chosen. */
  ownListId: string | null;
  /** The Panel *Same as* names. */
  sameAs: string | null;
  edits: Readonly<Record<string, readonly EditedStage[]>>;
  /** Each list's endings as edited so far, by list id ("Endings: a Panel's stages have no endings to choose from", issue 1955). */
  endingEdits: Readonly<Record<string, readonly EditedStage[]>>;
}

/** The other Panels of the Workspace naming this list, oldest first. */
function sharing(listId: string | null, panel: Panel, panels: readonly Panel[]): Panel[] {
  return listId === null ? [] : panels.filter((one) => one.id !== panel.id && (one.stageListId ?? null) === listId);
}

/**
 * How the section opens: *None* for a Panel with no list, *Its own stages* for
 * a list no other Panel uses, and *Same as* the first Panel that shares it for
 * one that does, the list shown under it to edit for all of them.
 */
export function stagesAtOpen(panel: Panel, panels: readonly Panel[], lists: readonly StageList[]): StagesState {
  const list = lists.find((one) => one.id === panel.stageListId) ?? null;
  if (list === null) return { use: 'none', ownListId: null, sameAs: null, edits: {}, endingEdits: {} };
  const others = sharing(list.id, panel, panels);
  return others.length > 0
    ? { use: 'same', ownListId: null, sameAs: others[0]!.id, edits: {}, endingEdits: {} }
    : { use: 'own', ownListId: list.id, sameAs: null, edits: {}, endingEdits: {} };
}

/** The Panels *Same as* offers: the Workspace's others whose list holds stages, never this one. */
export function panelsWithStages(panel: Panel, panels: readonly Panel[], lists: readonly StageList[]): Panel[] {
  return panels.filter(
    (one) => one.id !== panel.id && lists.some((list) => list.id === one.stageListId && liveStages(list).length > 0),
  );
}

function storedStages(listId: string | null, lists: readonly StageList[]): EditedStage[] {
  const list = lists.find((one) => one.id === listId);
  return list ? liveStages(list).map(({ id, name }) => ({ id, name })) : [];
}

function storedEndings(listId: string | null, lists: readonly StageList[]): EditedStage[] {
  const list = lists.find((one) => one.id === listId);
  return list ? liveEndings(list).map(({ id, name }) => ({ id, name })) : [];
}

/** The list the section shows, and its stages and endings as edited, or null under *None*. */
function shown(state: StagesState, panels: readonly Panel[], lists: readonly StageList[]) {
  const listId =
    state.use === 'own'
      ? state.ownListId
      : state.use === 'same'
        ? (panels.find((one) => one.id === state.sameAs)?.stageListId ?? null)
        : null;
  if (listId === null) return null;
  return { listId, stages: state.edits[listId] ?? storedStages(listId, lists), endings: state.endingEdits[listId] ?? storedEndings(listId, lists) };
}

const sameStages = (a: readonly EditedStage[], b: readonly EditedStage[]) =>
  a.length === b.length && a.every((stage, at) => stage.id === b[at]!.id && stage.name.trim() === b[at]!.name);

/** Why the section cannot be saved as it is, or null where it can. */
export function stagesProblem(state: StagesState, panels: readonly Panel[], lists: readonly StageList[]): string | null {
  const list = shown(state, panels, lists);
  if (list === null) return state.use === 'same' ? 'Choose the panel to share stages with.' : null;
  if (list.stages.length === 0) return 'Add a stage, or choose None.';
  if (list.stages.some((stage) => stage.name.trim() === '')) return 'Every stage needs a name.';
  // The server takes a name only on a single line, so a pasted tab is caught here rather than lost after Save.
  if (list.stages.some((stage) => !isSingleLine(stage.name.trim()))) return 'A stage name can’t hold tabs or line breaks.';
  const clash = clashingStageName(list.stages);
  if (clash !== null) return `Two stages are called ${clash}.`;
  if (list.endings.length > STAGES_AT_MOST) return `A list can have at most ${STAGES_AT_MOST} endings.`;
  if (list.endings.some((ending) => ending.name.trim() === '')) return 'Every ending needs a name.';
  if (list.endings.some((ending) => !isSingleLine(ending.name.trim()))) return 'An ending name can’t hold tabs or line breaks.';
  const endingClash = clashingStageName(list.endings);
  return endingClash === null ? null : `Two endings are called ${endingClash}.`;
}

/**
 * What Save sends for the section, or undefined where nothing changed. A list
 * edited under *Same as* is sent whole under its own id, which changes it for
 * every Panel that shares it and points this one at it.
 */
export function stagesChange(state: StagesState, panel: Panel, panels: readonly Panel[], lists: readonly StageList[]): PanelStages | undefined {
  // A list this copy of the Workspace does not hold is none, as the section opened on.
  const before = lists.some((one) => one.id === panel.stageListId) ? panel.stageListId! : null;
  const list = shown(state, panels, lists);
  if (list === null) return before === null ? undefined : { use: 'none' };
  const stages = list.stages.map(({ id, name }) => ({ id, name: name.trim() }));
  const endings = list.endings.map(({ id, name }) => ({ id, name: name.trim() }));
  const stagesEdited = !sameStages(storedStages(list.listId, lists), stages);
  const endingsEdited = !sameStages(storedEndings(list.listId, lists), endings);
  const edited = stagesEdited || endingsEdited;
  if (state.use === 'own' || edited) {
    if (list.listId === before && !edited) return undefined;
    // Endings go only where they changed or a new list starts with some, so a save of steps leaves another tab's endings alone.
    const withEndings = endingsEdited || (!lists.some((one) => one.id === list.listId) && endings.length > 0);
    return { use: 'own', listId: list.listId, stages, ...(withEndings ? { endings } : {}) };
  }
  return list.listId === before ? undefined : { use: 'same', panelId: state.sameAs! };
}

/** "Recruiters", "Recruiters and Leads", "Recruiters, Leads and Offers". */
function namesTogether(names: readonly string[]): string {
  return names.length <= 1 ? (names[0] ?? '') : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`;
}

/**
 * *Stages* in Panel settings ("Board view: a Panel has no stages of its own",
 * issue 1894), laid out as the design canvas's *Panel settings · Stages*: none,
 * a list of its own as one column from locked To do to its endings, or the same list as another
 * Panel of the Workspace, which is shown to edit for all of them. Held by the
 * form, which saves it with everything else.
 */
export function PanelStagesSection({
  panel,
  panels,
  lists,
  state,
  onChange,
}: {
  panel: Panel;
  /** Every Panel of the Workspace. */
  panels: readonly Panel[];
  lists: readonly StageList[];
  state: StagesState;
  onChange: (next: StagesState) => void;
}) {
  const ids = useId();
  const offered = panelsWithStages(panel, panels, lists);
  const list = shown(state, panels, lists);
  const others = list === null ? [] : sharing(list.listId, panel, panels);

  const setStages = (next: EditedStage[]) => {
    if (list === null) return;
    onChange({ ...state, edits: { ...state.edits, [list.listId]: next } });
  };
  const setEndings = (next: EditedStage[]) => {
    if (list === null) return;
    onChange({ ...state, endingEdits: { ...state.endingEdits, [list.listId]: next } });
  };

  const chooseOwn = () => {
    if (state.use === 'own') return;
    if (state.ownListId !== null) return onChange({ ...state, use: 'own' });
    // A linked Panel's own stages start as a copy of the names, as new stages, so the others keep theirs,
    // whether it comes from Same as directly or by way of None.
    const ownListId = uuidv7();
    const linked = panel.stageListId ?? null;
    const from = list?.stages ?? (linked === null ? [] : (state.edits[linked] ?? storedStages(linked, lists)));
    const copied = from.map(({ name }) => ({ id: uuidv7(), name }));
    const endingsFrom = list?.endings ?? (linked === null ? [] : (state.endingEdits[linked] ?? storedEndings(linked, lists)));
    const endingsCopied = endingsFrom.map(({ name }) => ({ id: uuidv7(), name }));
    onChange({
      ...state,
      use: 'own',
      ownListId,
      edits: { ...state.edits, [ownListId]: copied },
      endingEdits: { ...state.endingEdits, [ownListId]: endingsCopied },
    });
  };
  const chooseSame = (panelId: string | null) => onChange({ ...state, use: 'same', sameAs: panelId ?? state.sameAs ?? offered[0]?.id ?? null });

  return (
    <section aria-label="Stages" className="flex flex-col gap-2">
      <p className="text-xs text-ink-faint">The columns of this panel when it is a board.</p>
      <fieldset className="flex flex-col gap-1">
        <legend className="sr-only">Stages</legend>
        <label className="flex items-center gap-2 py-0.5">
          <input type="radio" name={`${ids}-use`} checked={state.use === 'none'} onChange={() => onChange({ ...state, use: 'none' })} />
          None — one In progress column
        </label>
        {state.use === 'none' && (
          <div className="ml-6 flex flex-col gap-1.5 pb-1">
            <LockedRow name="To do" title={TODO_TITLE} />
            <LockedRow name="In progress" title="The one column between To do and Done while this panel has no stages" />
            <LockedRow name="Done" title={DONE_TITLE} />
          </div>
        )}
        <label className="flex items-center gap-2 py-0.5">
          <input type="radio" name={`${ids}-use`} checked={state.use === 'own'} onChange={chooseOwn} />
          Its own stages
        </label>
        {state.use === 'own' && list !== null && (
          <StageListEditor
            listId={list.listId}
            stages={list.stages}
            endings={list.endings}
            others={others}
            onStages={setStages}
            onEndings={setEndings}
          />
        )}
        <div className="flex flex-wrap items-center gap-2 py-0.5">
          <label className="flex items-center gap-2">
            <input
              type="radio"
              name={`${ids}-use`}
              checked={state.use === 'same'}
              disabled={offered.length === 0}
              onChange={() => chooseSame(null)}
            />
            Same as
          </label>
          <select
            aria-label="Same stages as"
            value={state.use === 'same' && state.sameAs !== null ? state.sameAs : ''}
            disabled={offered.length === 0}
            onChange={(event) => chooseSame(event.target.value)}
            className="rounded-md border border-shade/15 bg-surface px-1.5 py-1 text-ink-soft disabled:opacity-60"
          >
            <option value="" disabled>
              {offered.length === 0 ? 'No other panel has stages' : 'Choose a panel…'}
            </option>
            {offered.map((one) => (
              <option key={one.id} value={one.id}>
                {one.name}
              </option>
            ))}
          </select>
        </div>
        {state.use === 'same' && list !== null && (
          <StageListEditor
            listId={list.listId}
            stages={list.stages}
            endings={list.endings}
            others={others}
            onStages={setStages}
            onEndings={setEndings}
          />
        )}
      </fieldset>
    </section>
  );
}

/** A column the board always has for the choice made (To do, Done, and In progress under *None*): drawn in a stage's box with a lock where its handle is, never part of the list edited, so it takes no drop. */
function LockedRow({ name, title }: { name: string; title?: string }) {
  return (
    <div title={title} className="flex items-center gap-2 rounded-md border border-shade/15 bg-surface px-2 py-1">
      <svg
        role="img"
        aria-label="Fixed"
        width="18"
        height="14"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
        className="shrink-0 text-ink-faint"
      >
        <rect x="5" y="11" width="14" height="10" rx="2" />
        <path d="M8 11V7a4 4 0 0 1 8 0v4" />
      </svg>
      <span className="grow">{name}</span>
    </div>
  );
}

/** What one section of rows says in words, so steps and endings share the rows' behaviour. */
interface RowsKind {
  /** The group's accessible name. */
  heading: string;
  /** The Status menu's word for the section, drawn as its label, or as its locked row while it holds no row. */
  section: string;
  /** What the locked row says it is, drawn while the section holds no row. */
  lockedTitle: string;
  /** One row's accessible name, with its place: "Stage 2". */
  rowLabel: string;
  /** What a row is called in a sentence: "stage". */
  noun: string;
  add: string;
}

const STEPS: RowsKind = {
  heading: 'Steps',
  section: 'In progress',
  lockedTitle: 'The one column between To do and Done while this panel has no stages',
  rowLabel: 'Stage',
  noun: 'stage',
  add: '+ Add step',
};
const ENDINGS: RowsKind = {
  heading: 'Endings',
  section: 'Done',
  lockedTitle: DONE_TITLE,
  rowLabel: 'Ending',
  noun: 'ending',
  add: '+ Add ending',
};

/**
 * A list as one column in the Status menu's order ("Stages: lay a list out as
 * one column", issue 2137): a locked *To do*, *In progress* holding the steps,
 * then *Done* holding the endings, each with its own *+ Add* and a locked row
 * in its place while it holds none. The column scrolls inside its own box, so
 * the form does not grow with the list.
 */
function StageListEditor({
  listId,
  stages,
  endings,
  others: sharedWith,
  onStages,
  onEndings,
}: {
  listId: string;
  stages: readonly EditedStage[];
  endings: readonly EditedStage[];
  others: readonly Panel[];
  onStages: (next: EditedStage[]) => void;
  onEndings: (next: EditedStage[]) => void;
}) {
  return (
    <div className="ml-6 flex flex-col gap-2 pb-1" data-stage-list={listId}>
      <div role="group" aria-label="Stages in order" className="flex max-h-[16rem] flex-col gap-1.5 overflow-y-auto pr-1">
        <LockedRow name="To do" title={TODO_TITLE} />
        <StageRows kind={STEPS} rows={stages} onRows={onStages} />
        <StageRows kind={ENDINGS} rows={endings} onRows={onEndings} />
      </div>
      {sharedWith.length > 0 && (
        <p className="text-xs text-ink-faint">
          Also used by <b className="font-semibold text-ink-soft">{namesTogether(sharedWith.map((one) => one.name))}</b> · editing here
          changes {sharedWith.length === 1 ? 'both' : 'all of them'}.
        </p>
      )}
    </div>
  );
}

/** One section of the column: renamed in place, deleted, added to and dragged into order. */
function StageRows({ kind, rows: stages, onRows: onStages }: { kind: RowsKind; rows: readonly EditedStage[]; onRows: (next: EditedStage[]) => void }) {
  const dragging = useRef<string | null>(null);
  const dragType = `${STAGE_BEING_DRAGGED}-${kind.noun}`;
  const focusOn = useRef<FocusOn | null>(null);

  const move = (stageId: string, to: number) => {
    const from = stages.findIndex((stage) => stage.id === stageId);
    if (from < 0 || to < 0 || to >= stages.length || from === to) return;
    const next = [...stages];
    const [moved] = next.splice(from, 1);
    next.splice(to, 0, moved!);
    // Kept on its handle, so the arrow keys can carry on moving it.
    focusOn.current = { id: stageId, part: 'grip' };
    onStages(next);
  };
  const gripKey = (event: KeyboardEvent, stageId: string, at: number) => {
    if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
      event.preventDefault();
      move(stageId, event.key === 'ArrowUp' ? at - 1 : at + 1);
    }
  };
  const drop = (event: DragEvent, at: number) => {
    // Only a row's own handle moves it: text dragged out of a name box does not.
    if (!event.dataTransfer.types.includes(dragType)) return;
    event.preventDefault();
    if (dragging.current !== null) move(dragging.current, at);
    dragging.current = null;
  };

  return (
    <div className="flex min-w-0 flex-col gap-1.5" role="group" aria-label={kind.heading}>
      {stages.length === 0 ? (
        <LockedRow name={kind.section} title={kind.lockedTitle} />
      ) : (
        <div data-section-label className="text-xs font-semibold text-ink-soft">{kind.section}</div>
      )}
      {stages.length > 0 && (
        <ol aria-label={`${kind.heading} in order`} className="flex flex-col gap-1.5 pl-4">
          {stages.map((stage, at) => (
            <li
              key={stage.id}
              onDragOver={(event) => event.dataTransfer.types.includes(dragType) && event.preventDefault()}
              onDrop={(event) => drop(event, at)}
              className="flex items-center gap-2 rounded-md border border-shade/15 bg-surface px-2 py-1"
            >
              {/* A span rather than a button: Firefox starts no drag from a button. */}
              <span
                role="button"
                tabIndex={0}
                ref={(grip) => {
                  if (grip && focusOn.current?.id === stage.id && focusOn.current.part === 'grip') {
                    focusOn.current = null;
                    grip.focus();
                  }
                }}
                draggable
                onDragStart={(event) => {
                  event.dataTransfer.setData(dragType, stage.id);
                  // Text as well, because Firefox starts no drag without something it recognises.
                  event.dataTransfer.setData('text/plain', stage.name);
                  event.dataTransfer.effectAllowed = 'move';
                  dragging.current = stage.id;
                }}
                onDragEnd={() => (dragging.current = null)}
                onKeyDown={(event) => gripKey(event, stage.id, at)}
                aria-label={`Move ${stage.name.trim() || `this ${kind.noun}`}`}
                title="Drag, or use the arrow keys, to move it"
                className="cursor-grab px-0.5 text-sm tracking-[-2px] text-ink-faint"
              >
                ⋮⋮
              </span>
              <input
                value={stage.name}
                onKeyDown={(event) => {
                  // Enter goes on to the next row, adding one after the last, rather than saving the whole form mid-list.
                  // Not while an input method is still composing a word: that Enter confirms it.
                  if (event.key !== 'Enter' || event.nativeEvent.isComposing) return;
                  event.preventDefault();
                  const next = event.currentTarget.closest('ol')?.querySelectorAll('input')[at + 1];
                  if (next) next.focus();
                  else if (stage.name.trim() !== '' && stages.length < STAGES_AT_MOST) {
                    const added = { id: uuidv7(), name: '' };
                    focusOn.current = { id: added.id, part: 'name' };
                    onStages([...stages, added]);
                  }
                }}
                aria-label={`${kind.rowLabel} ${at + 1}`}
                maxLength={STAGE_NAME_MAX_LENGTH}
                ref={(box) => {
                  if (box && focusOn.current?.id === stage.id && focusOn.current.part === 'name') {
                    focusOn.current = null;
                    box.focus();
                  }
                }}
                onChange={(event) => onStages(stages.map((one) => (one.id === stage.id ? { ...one, name: event.target.value } : one)))}
                className="min-w-0 grow bg-transparent outline-none"
              />
              <button
                type="button"
                aria-label={`Delete ${stage.name.trim() || `this ${kind.noun}`}`}
                onClick={() => {
                  // Focus goes to the row that takes its place, so the keyboard keeps its place in the list.
                  const after = stages[at + 1] ?? stages[at - 1];
                  focusOn.current = after ? { id: after.id, part: 'name' } : { id: '', part: 'add' };
                  onStages(stages.filter((one) => one.id !== stage.id));
                }}
                className="ml-auto rounded px-1 text-ink-soft hover:bg-accent-tint hover:text-accent-deep"
              >
                ×
              </button>
            </li>
          ))}
        </ol>
      )}
      {stages.length < STAGES_AT_MOST && (
        <button
          type="button"
          data-add
          ref={(add) => {
            if (add && focusOn.current?.part === 'add') {
              focusOn.current = null;
              add.focus();
            }
          }}
          onClick={() => {
            const added = { id: uuidv7(), name: '' };
            focusOn.current = { id: added.id, part: 'name' };
            onStages([...stages, added]);
          }}
          className="ml-4 self-start rounded px-2 py-1 text-[13px] font-medium text-accent hover:bg-accent-tint"
        >
          {kind.add}
        </button>
      )}
    </div>
  );
}

import { useId, useMemo, useRef, useState } from 'react';
import { X } from 'lucide-react';
import type { EntityBlockAssociation, TimeBlock, TimeBlockDraft, TimeBlockType } from '../types';
import { useOrganiser } from '../context/useOrganiser';
import { useModalFocus } from '../utils/useModalFocus';
import { BLOCK_TYPES, blockClockNotice, minuteLabel, parseBlockTime } from '../utils/timeBlocks';
import { usePlannerEntities } from '../utils/usePlannerEntities';

interface Props {
  date: string;
  initialType: TimeBlockType;
  block?: TimeBlock;
  onClose: () => void;
}

export function TimeBlockEditor({ date, initialType, block, onClose }: Props) {
  const { tasks, saveTimeBlock, deleteTimeBlock, workspaceGeneration } = useOrganiser();
  const id = useId();
  const initialFocus = useRef<HTMLSelectElement>(null);
  const dateField = useRef<HTMLInputElement>(null);
  const modal = useModalFocus({ isOpen: true, onClose, initialFocusRef: initialFocus });
  const [duplicate, setDuplicate] = useState(false);
  const [type, setType] = useState(block?.type ?? initialType);
  const [taskId, setTaskId] = useState(block?.taskId ?? '');
  const [association, setAssociation] = useState(block?.association);
  const [entityKind, setEntityKind] = useState<'habit' | 'routine' | ''>(block?.association?.kind === 'task' ? '' : block?.association?.kind ?? '');
  const [search, setSearch] = useState('');
  const [title, setTitle] = useState(block?.title ?? '');
  const [localDate, setLocalDate] = useState(block?.localDate ?? date);
  const [start, setStart] = useState(minuteLabel(block?.startMinute ?? 540));
  const [end, setEnd] = useState(minuteLabel(block?.endMinute ?? 570));
  const [notes, setNotes] = useState(block?.notes ?? '');
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const canLinkEntity = type === 'activity' || type === 'personal';
  const { entities, error: entityError } = usePlannerEntities(workspaceGeneration, entityKind && localDate ? localDate : undefined);
  const habit = entities?.habits.find(({ id }) => entityKind === 'habit' && id === association?.id);
  const routine = entities?.routines.find(({ id }) => entityKind === 'routine' && id === association?.id);
  const estimated = routine?.steps.reduce((sum, step) => sum + (step.estimatedSeconds ?? 0), 0);
  const missing = routine?.steps.filter(({ estimatedSeconds }) => !estimatedSeconds).length ?? 0;
  const suggestion = habit?.remaining ?? (estimated ? Math.ceil(estimated / 60) : undefined);
  const choices = useMemo(() => tasks.filter((task) =>
    task.id === taskId || (!task.archived && !task.completed && task.title.toLowerCase().includes(search.trim().toLowerCase())),
  ), [tasks, search, taskId]);

  const draft: TimeBlockDraft = {
    type, taskId: type === 'task' ? taskId : undefined, association: canLinkEntity && entityKind ? association : undefined,
    title, localDate, startMinute: parseBlockTime(start),
    endMinute: parseBlockTime(end), notes,
  };
  const clock = blockClockNotice(draft);

  function chooseTask(value: string) {
    setTaskId(value);
    if (block) return;
    const estimate = tasks.find((task) => task.id === value)?.duration;
    const from = parseBlockTime(start);
    if (Number.isFinite(from) && from < 1440) setEnd(minuteLabel(Math.min(1440, from + (estimate && estimate > 0 ? Math.max(1, Math.round(estimate)) : 30))));
  }

  async function submit(operation: () => Promise<void>) {
    if (saving) return;
    setSaving(true);
    setError('');
    try {
      await operation();
      onClose();
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'Unable to save the time block.');
      setSaving(false);
    }
  }

  return (
    <div className="modal-overlay" onClick={onClose}>
      <div ref={modal} role="dialog" aria-modal="true" aria-labelledby={id}
        className="modal-card time-block-editor" onClick={(event) => event.stopPropagation()}>
        <header className="planner-row">
          <h2 id={id}>{duplicate ? 'Duplicate time block' : block ? 'Edit time block' : 'Add time block'}</h2>
          <button type="button" className="btn-icon" aria-label="Close time block editor" onClick={onClose}><X size={20} /></button>
        </header>
        <form onSubmit={(event) => { event.preventDefault(); void submit(() => saveTimeBlock(draft, block, duplicate)); }}>
          <label>Block type
            <select aria-label="Block type" ref={initialFocus} disabled={duplicate} value={type} onChange={(event) => setType(event.target.value as TimeBlockType)}>
              {Object.entries(BLOCK_TYPES).map(([value, label]) => <option value={value} key={value}>{label}</option>)}
            </select>
          </label>
          {type === 'task' && <>
            <label>Find a task<input disabled={duplicate} type="search" value={search} onChange={(event) => setSearch(event.target.value)} /></label>
            <label>Task
              <select aria-label="Task" disabled={duplicate} required value={taskId} onChange={(event) => chooseTask(event.target.value)}>
                <option value="">Choose a task</option>
                {choices.map((task) => <option value={task.id} key={task.id}>
                  {task.title}{task.dueDate ? ` — ${task.dueDate}` : ' — No due date'}
                </option>)}
              </select>
            </label>
          </>}
          {canLinkEntity && <>
            <label>Linked entity<select aria-label="Linked entity" value={entityKind} disabled={duplicate}
              onChange={(event) => { setEntityKind(event.target.value as EntityBlockAssociation['kind'] | ''); setAssociation(undefined); }}>
              <option value="">No linked entity</option><option value="habit">Habit</option><option value="routine">Routine</option>
            </select></label>
            {entityKind && <label>{entityKind === 'habit' ? 'Habit' : 'Routine'}
              <select aria-label={entityKind === 'habit' ? 'Habit' : 'Routine'} required disabled={duplicate}
                value={association?.id ?? ''} onChange={(event) => setAssociation(event.target.value
                  ? { kind: entityKind, id: event.target.value } : undefined)}>
                <option value="">Choose {entityKind === 'habit' ? 'a habit' : 'a routine'}</option>
                {(entityKind === 'habit' ? entities?.habits : entities?.routines)?.filter((entity) =>
                  entity.id === association?.id || (!entity.archivedAt && (!('eligible' in entity) || entity.eligible))).map(({ id, name, archivedAt }) =>
                  <option key={id} value={id}>{name}{archivedAt ? ' (archived)' : ''}</option>)}
              </select>
            </label>}
            {entityKind && entityError && <p role="alert">{entityError}</p>}
            {routine && missing > 0 && <p className="planner-help">{missing} {missing === 1 ? 'step has' : 'steps have'} no estimate.</p>}
            {suggestion !== undefined && suggestion > 0 && <button type="button" className="btn btn-secondary" onClick={() => {
              const from = parseBlockTime(start);
              if (Number.isFinite(from) && from < 1440) setEnd(minuteLabel(Math.min(1440, from + suggestion)));
            }}>Use suggested {suggestion} min</button>}
          </>}
          <label>{type === 'task' || draft.association ? 'Title override (optional)' : 'Title'}
            <input disabled={duplicate} required={type !== 'task' && !draft.association} value={title} onChange={(event) => setTitle(event.target.value)} />
          </label>
          <div className="planner-time-fields">
            <label>Planning date<input ref={dateField} type="date" required value={localDate} onChange={(event) => setLocalDate(event.target.value)} /></label>
            <label>Start time<input type="time" required value={start} onChange={(event) => setStart(event.target.value)} /></label>
            <label>End time<input required aria-describedby={id + '-end'} value={end} onChange={(event) => setEnd(event.target.value)} placeholder="HH:MM" /></label>
          </div>
          <p id={id + '-end'} className="planner-help">Use HH:MM for the end time. Midnight is 24:00.</p>
          <label>Notes (optional)<textarea disabled={duplicate} rows={2} value={notes} onChange={(event) => setNotes(event.target.value)} /></label>
          {clock && <p role="status" className="planner-help">{clock.message}</p>}
          {error && <p role="alert">{error}</p>}
          <div className="planner-row planner-actions">
            {block && !duplicate && <button type="button" className="btn btn-secondary" disabled={saving} onClick={() => {
              setType(block.type);
              setTaskId(block.taskId ?? '');
              setAssociation(block.association);
              setEntityKind(block.association?.kind === 'task' ? '' : block.association?.kind ?? '');
              setTitle(block.title ?? '');
              setNotes(block.notes ?? '');
              setSearch('');
              dateField.current?.focus();
              setDuplicate(true);
            }}>Duplicate Block</button>}
            {block && !duplicate && <button type="button" className="btn btn-secondary" disabled={saving}
              onClick={() => void submit(() => deleteTimeBlock(block))}>Delete block</button>}
            <button type="button" className="btn btn-secondary" onClick={onClose}>Cancel</button>
            <button type="submit" className="btn btn-primary" disabled={saving || clock?.invalid}>Save block</button>
          </div>
        </form>
      </div>
    </div>
  );
}

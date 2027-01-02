import React, { useState, useEffect, useRef } from 'react';
import { useOrganiser } from '../context/useOrganiser';
import type { Task, RecurrenceFrequency, ReminderType, MissedOccurrencePolicy } from '../types';
import { X, Calendar, Clock, Tag, Bell, Flag, Folder, Trash2, Plus } from 'lucide-react';
import { format } from 'date-fns';
import { isCalendarDate, taskScheduleFields } from '../utils/taskUtils';
import { REMINDER_OPTIONS } from '../utils/reminderSchedule';
import { useModalFocus } from '../utils/useModalFocus';

interface TaskEditorModalProps {
  task: Task | null;
  isOpen: boolean;
  onClose: () => void;
  defaultDate?: string;
  defaultTitle?: string;
  returnFocusRef?: React.RefObject<HTMLElement | null>;
}

export const TaskEditorModal: React.FC<TaskEditorModalProps> = ({
  task,
  isOpen,
  onClose,
  defaultDate,
  defaultTitle,
  returnFocusRef,
}) => {
  const titleInputRef = useRef<HTMLInputElement>(null);
  const modalRef = useModalFocus({ isOpen, onClose, initialFocusRef: titleInputRef, returnFocusRef, inertBackground: true });
  const {
    tasks,
    addTask,
    updateTask,
    seriesVersions,
    priorities,
    categories,
    addCategory,
    settings,
    projects,
    addSubtask,
    toggleSubtask,
    deleteSubtask,
  } = useOrganiser();

  const currentTask = task ? tasks.find((t) => t.id === task.id) || task : null;

  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [dueDate, setDueDate] = useState('');
  const [dueTime, setDueTime] = useState('');
  const [duration, setDuration] = useState<number | ''>('');
  const [priorityId, setPriorityId] = useState('p-med');
  const [categoryId, setCategoryId] = useState('');
  const [projectId, setProjectId] = useState('');
  const [tagsInput, setTagsInput] = useState('');
  const [isTopPriority, setIsTopPriority] = useState(false);
  const [notes, setNotes] = useState('');
  const [reminder, setReminder] = useState<ReminderType>('none');
  const [schedule, setSchedule] = useState<'none' | 'date' | 'daily' | 'custom'>('none');
  const [missed, setMissed] = useState<MissedOccurrencePolicy | ''>('skip');
  const [interval, setIntervalValue] = useState(1);
  const [endDate, setEndDate] = useState('');
  const [weekdays, setWeekdays] = useState<number[]>([]);
  const [newCategory, setNewCategory] = useState(false);
  const [categoryName, setCategoryName] = useState('');
  const [categoryColor, setCategoryColor] = useState('#6366f1');
  const [seriesVersion, setSeriesVersion] = useState<string>();
  const [scope, setScope] = useState<'one' | 'future' | 'end'>('one');
  const [error, setError] = useState('');
  const [recFreq, setRecFreq] = useState<RecurrenceFrequency>('daily');
  const [newSubtaskTitle, setNewSubtaskTitle] = useState('');

  useEffect(() => {
    if (isOpen) {
      setTitle(task?.title ?? defaultTitle ?? '');
      setDescription(task?.description || '');
      setDueDate(task?.dueDate ?? defaultDate ?? '');
      setDueTime(task?.dueTime || '');
      setDuration(task?.duration ?? '');
      setPriorityId(task?.priorityId || settings.defaultPriorityId || priorities[0]?.id || 'p-med');
      setCategoryId(task?.categoryId || '');
      setNewCategory(false);
      setCategoryName('');
      setError('');
      setScope('one');
      setSeriesVersion(task?.recurrenceSeriesId ? seriesVersions[task.recurrenceSeriesId] : undefined);
      setProjectId(task?.projectId || '');
      setTagsInput(task?.tags ? task.tags.join(', ') : '');
      setIsTopPriority(task?.isTopPriority || false);
      setNotes(task?.notes || '');
      setReminder(task?.reminder || 'none');
      setSchedule(task?.recurrence ? (task.recurrence.frequency === 'daily' && (task.recurrence.interval ?? 1) === 1 ? 'daily' : 'custom')
        : (task ? task.dueDate : defaultDate) ? 'date' : 'none');
      setMissed(task?.recurrence ? task.recurrence.missed ?? '' : 'skip');
      setIntervalValue(task?.recurrence?.interval ?? 1);
      setEndDate(task?.recurrence?.endDate ?? '');
      setWeekdays(task?.recurrence?.daysOfWeek ?? []);
      setRecFreq(task?.recurrence?.frequency || 'daily');
      setNewSubtaskTitle('');
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOpen, task?.id]);

  if (!isOpen) return null;
  const originalLegacy = !!task?.recurrence && !task.recurrence.missed;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!title.trim()) return;

    const parsedTags: string[] = [];
    tagsInput
      .split(',')
      .map((t) => t.trim().replace(/^#/, '').toLowerCase())
      .filter(Boolean)
      .forEach((t) => {
        if (!parsedTags.includes(t)) {
          parsedTags.push(t);
        }
      });

    if (schedule !== 'none' && !isCalendarDate(dueDate)) {
      setError('Choose a valid scheduled date.');
      return;
    }
    if ((schedule === 'daily' || schedule === 'custom') && endDate && endDate < dueDate) {
      setError('The end date must be on or after the start date.');
      return;
    }
    const frequency = schedule === 'daily' ? 'daily' : recFreq;
    const recurrence = schedule === 'daily' || schedule === 'custom' ? {
      ...task?.recurrence,
      frequency,
      interval: schedule === 'daily' ? 1 : interval,
      endDate: endDate || undefined,
      daysOfWeek: frequency === 'custom' ? weekdays : undefined,
      missed: missed || undefined,
    } : undefined;
    // Keep the legacy rule unchanged when the user made no scheduling changes.
    const originalRule = task?.recurrence;
    const savedRule = originalRule && recurrence && !missed && frequency === originalRule.frequency &&
      interval === (originalRule.interval ?? 1) && endDate === (originalRule.endDate ?? '') &&
      weekdays.join(',') === (originalRule.daysOfWeek ?? []).join(',')
      ? originalRule : recurrence;

    const fields = {
      title: title.trim(),
      description,
      ...taskScheduleFields(schedule !== 'none', dueDate, dueTime, duration),
      priorityId,
      categoryId,
      projectId: projectId || undefined,
      tags: parsedTags,
      isTopPriority,
      notes,
      reminder,
      recurrence: savedRule,
    };
    try {
      if (task) await updateTask({ ...task, ...fields }, task, scope, seriesVersion);
      else await addTask(fields);
    } catch (error) {
      setError(error instanceof Error ? error.message : 'Could not save task.');
      return;
    }
    onClose();
  };

  const handleAddSubtaskLocal = async () => {
    if (!newSubtaskTitle.trim() || !currentTask) return;
    await addSubtask(currentTask.id, newSubtaskTitle.trim());
    setNewSubtaskTitle('');
  };

  return (
    <div className="modal-overlay" onClick={onClose}>
      <div
        ref={modalRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="task-editor-dialog-title"
        tabIndex={-1}
        className="modal-card"
        onClick={(e) => e.stopPropagation()}
      >
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
          <h2 id="task-editor-dialog-title" style={{ fontSize: '1.25rem', fontWeight: 600 }}>
            {task ? 'Edit Task' : 'Create New Task'}
          </h2>
          <button onClick={onClose} className="btn-icon" title="Close dialog" aria-label="Close dialog">
            <X size={18} />
          </button>
        </div>

        <form onSubmit={handleSubmit} style={{ display: 'flex', flexDirection: 'column', gap: '1rem' }}>
          <div>
            <label htmlFor="task-edit-title" style={{ fontSize: '0.82rem', color: 'var(--text-secondary)', fontWeight: 600 }}>
              TASK TITLE *
            </label>
            <input
              ref={titleInputRef}
              id="task-edit-title"
              type="text"
              placeholder="e.g. Finish quarterly presentation"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              required
              style={{ width: '100%', marginTop: '0.25rem' }}
            />
          </div>

          <div>
            <label htmlFor="task-edit-description" style={{ fontSize: '0.82rem', color: 'var(--text-secondary)', fontWeight: 600 }}>
              DESCRIPTION
            </label>
            <textarea
              id="task-edit-description"
              rows={2}
              placeholder="Add details, links, or context..."
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              style={{ width: '100%', marginTop: '0.25rem' }}
            />
          </div>

          <label>
            Scheduling
            <select value={schedule} onChange={(event) => {
              const next = event.target.value as typeof schedule;
              setSchedule(next);
              if (next === 'daily' && !dueDate) setDueDate(format(new Date(), 'yyyy-MM-dd'));
              if (next === 'date' && !dueDate && defaultDate) setDueDate(defaultDate);
            }}>
              <option value="none">No due date</option>
              <option value="date">Specific date</option>
              <option value="daily">Daily task</option>
              <option value="custom">Custom recurring</option>
            </select>
          </label>
          {error && <p role="alert">{error}</p>}
          <div className="task-editor-schedule">
            {schedule !== 'none' && <>
            <div>
              <label htmlFor="task-edit-due-date" style={{ fontSize: '0.82rem', color: 'var(--text-secondary)', fontWeight: 600, display: 'flex', alignItems: 'center', gap: '0.3rem' }}>
                <Calendar size={14} /> {schedule === 'date' ? 'DUE DATE' : 'START DATE'}
              </label>
              <input
                id="task-edit-due-date"
                type="date"
                required
                value={dueDate}
                onChange={(e) => setDueDate(e.target.value)}
                style={{ width: '100%', marginTop: '0.25rem' }}
              />
            </div>

            <div>
              <label htmlFor="task-edit-due-time" style={{ fontSize: '0.82rem', color: 'var(--text-secondary)', fontWeight: 600, display: 'flex', alignItems: 'center', gap: '0.3rem' }}>
                <Clock size={14} /> DUE TIME
              </label>
              <input
                id="task-edit-due-time"
                type="time"
                value={dueTime}
                onChange={(e) => setDueTime(e.target.value)}
                style={{ width: '100%', marginTop: '0.25rem' }}
              />
            </div>

            </>}
            <div>
              <label htmlFor="task-edit-duration" style={{ fontSize: '0.82rem', color: 'var(--text-secondary)', fontWeight: 600 }}>
                EST. DURATION (MINS)
              </label>
              <input
                id="task-edit-duration"
                type="number"
                min={0}
                step="any"
                value={duration}
                onChange={(e) => setDuration(e.target.value === '' ? '' : Number(e.target.value))}
                style={{ width: '100%', marginTop: '0.25rem' }}
              />
            </div>
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: '0.75rem' }}>
            <div>
              <label htmlFor="task-edit-priority" style={{ fontSize: '0.82rem', color: 'var(--text-secondary)', fontWeight: 600, display: 'flex', alignItems: 'center', gap: '0.3rem' }}>
                <Flag size={14} /> PRIORITY
              </label>
              <select
                id="task-edit-priority"
                value={priorityId}
                onChange={(e) => setPriorityId(e.target.value)}
                style={{ width: '100%', marginTop: '0.25rem' }}
              >
                {priorities.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label htmlFor="task-edit-category" style={{ fontSize: '0.82rem', color: 'var(--text-secondary)', fontWeight: 600 }}>
                CATEGORY
              </label>
              <select
                id="task-edit-category"
                value={newCategory ? '__create_category__' : (categories.some((c) => c.id === categoryId) ? categoryId : '')}
                onChange={(event) => {
                  if (event.target.value === '__create_category__') setNewCategory(true);
                  else {
                    setNewCategory(false);
                    setCategoryId(event.target.value);
                  }
                }}
                style={{ width: '100%', marginTop: '0.25rem' }}
              >
                <option value="">No category</option>
                {categories.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
                <option value="__create_category__">+ Create new category</option>
              </select>
              {newCategory && (
                <fieldset className="inline-category">
                  <legend>New category</legend>
                  <label>Name <input value={categoryName} onChange={(event) => setCategoryName(event.target.value)} /></label>
                  <label>Colour <input type="color" value={categoryColor} onChange={(event) => setCategoryColor(event.target.value)} /></label>
                  <button type="button" className="btn btn-secondary" onClick={async () => {
                    const id = crypto.randomUUID();
                    if (await addCategory({ id, name: categoryName, color: categoryColor })) {
                      setCategoryId(id);
                      setNewCategory(false);
                      setCategoryName('');
                    }
                  }}>Create and select</button>
                  <button type="button" className="btn btn-secondary" onClick={() => setNewCategory(false)}>Cancel</button>
                </fieldset>
              )}
            </div>
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: '0.75rem' }}>
            <div>
              <label htmlFor="task-edit-project" style={{ fontSize: '0.82rem', color: 'var(--text-secondary)', fontWeight: 600, display: 'flex', alignItems: 'center', gap: '0.3rem' }}>
                <Folder size={14} /> PROJECT
              </label>
              <select
                id="task-edit-project"
                value={projectId}
                onChange={(e) => setProjectId(e.target.value)}
                style={{ width: '100%', marginTop: '0.25rem' }}
              >
                <option value="">No Project</option>
                {projects.filter((pr) => !pr.archivedAt || pr.id === projectId).map((pr) => (
                  <option key={pr.id} value={pr.id}>
                    {pr.name}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label htmlFor="task-edit-tags" style={{ fontSize: '0.82rem', color: 'var(--text-secondary)', fontWeight: 600, display: 'flex', alignItems: 'center', gap: '0.3rem' }}>
                <Tag size={14} /> TAGS (comma separated)
              </label>
              <input
                id="task-edit-tags"
                type="text"
                placeholder="design, work, urgent"
                value={tagsInput}
                onChange={(e) => setTagsInput(e.target.value)}
                style={{ width: '100%', marginTop: '0.25rem' }}
              />
            </div>
          </div>

          {(task?.recurrenceSeriesId || task?.recurrence) && (
            <label>Apply changes to
              <select value={scope} onChange={(event) => setScope(event.target.value as typeof scope)}>
                <option value="one">This occurrence only</option>
                <option value="future">This and future occurrences</option>
                <option value="end">End series after this occurrence</option>
              </select>
            </label>
          )}
          {scope === 'future' && <p>Future scheduling starts at this occurrence. Recorded work and independent edits are kept.</p>}
          {scope === 'end' && <p>Saving stops new occurrences after this one and keeps recorded work.</p>}
          <div className="task-editor-schedule">
            {(schedule === 'daily' || schedule === 'custom') && (!task?.recurrence || scope === 'future') && <>
              {schedule === 'custom' && <>
                <label>Frequency
                  <select value={recFreq} onChange={(event) => setRecFreq(event.target.value as RecurrenceFrequency)}>
                    <option value="daily">Daily</option><option value="weekdays">Weekdays</option>
                    <option value="weekly">Weekly</option><option value="monthly">Monthly</option>
                    <option value="custom">Custom</option>
                  </select>
                </label>
                {recFreq !== 'weekdays' && !(recFreq === 'custom' && weekdays.length) && (
                  <label>Interval <input type="number" min="1" value={interval}
                    onChange={(event) => setIntervalValue(Math.max(1, Number(event.target.value)))} /></label>
                )}
                {recFreq === 'custom' && <fieldset className="recurrence-weekdays"><legend>Repeat on</legend>
                  {['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].map((label, index) => (
                    <label key={label}><input type="checkbox" checked={weekdays.includes(index)}
                      onChange={(event) => setWeekdays((days) => event.target.checked
                        ? [...days, index].sort() : days.filter((day) => day !== index))} /> {label}</label>
                  ))}
                </fieldset>}
              </>}
              <label>Missed occurrences
                <select value={missed} onChange={(event) => setMissed(event.target.value as typeof missed)}>
                  {originalLegacy && <option value="">After completion (existing)</option>}
                  <option value="skip">Skip missed occurrences</option>
                  <option value="keep">Keep missed occurrences</option>
                </select>
              </label>
              <label>End date <input type="date" value={endDate} onChange={(event) => setEndDate(event.target.value)} /></label>
            </>}
            <div>
              <label htmlFor="task-edit-reminder" style={{ fontSize: '0.82rem', color: 'var(--text-secondary)', fontWeight: 600, display: 'flex', alignItems: 'center', gap: '0.3rem' }}>
                <Bell size={14} /> REMINDER
              </label>
              <select
                id="task-edit-reminder"
                value={reminder}
                aria-describedby="task-edit-reminder-help"
                onChange={(e) => setReminder(e.target.value as ReminderType)}
                style={{ width: '100%', marginTop: '0.25rem' }}
              >
                {REMINDER_OPTIONS.map(([value, label]) => <option key={value} value={value}
                  disabled={value !== 'none' && (schedule === 'none' || !dueTime)}>{label}</option>)}
              </select>
              <small id="task-edit-reminder-help" style={{ color: 'var(--text-secondary)' }}>
                {schedule === 'none' || !dueTime ? 'Choose a date and a due time to use a reminder.' :
                  settings.notificationsEnabled ? 'Shown in Daymark while the app is open.' : 'Turn on in-app reminders in Settings to receive alerts.'}
              </small>
            </div>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
            <input
              type="checkbox"
              id="top-priority-check"
              checked={isTopPriority}
              onChange={(e) => setIsTopPriority(e.target.checked)}
            />
            <label htmlFor="top-priority-check" style={{ fontSize: '0.9rem', cursor: 'pointer' }}>
              Designate as Top Priority for the day
            </label>
          </div>

          {currentTask && (
            <div style={{ borderTop: '1px solid var(--border-color)', paddingTop: '0.75rem' }}>
              <label style={{ fontSize: '0.85rem', fontWeight: 600, display: 'block', marginBottom: '0.5rem' }}>
                SUBTASKS ({(currentTask.subtasks || []).filter((s) => s.completed).length}/{(currentTask.subtasks || []).length})
              </label>
              <div style={{ display: 'flex', flexDirection: 'column', gap: '0.35rem', marginBottom: '0.5rem' }}>
                {(currentTask.subtasks || []).map((st) => (
                  <div
                    key={st.id}
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      gap: '0.5rem',
                      fontSize: '0.88rem',
                      background: 'var(--bg-tertiary)',
                      padding: '0.3rem 0.6rem',
                      borderRadius: 'var(--radius-sm)',
                    }}
                  >
                    <input
                      type="checkbox"
                      checked={st.completed}
                      onChange={() => toggleSubtask(currentTask.id, st.id)}
                      aria-label={`Toggle subtask "${st.title}"`}
                    />
                    <span style={{ flex: 1, textDecoration: st.completed ? 'line-through' : 'none' }}>
                      {st.title}
                    </span>
                    <button
                      type="button"
                      onClick={() => deleteSubtask(currentTask.id, st.id)}
                      className="btn-icon"
                      style={{ width: 22, height: 22, color: '#ef4444' }}
                      title={`Delete subtask "${st.title}"`}
                      aria-label={`Delete subtask "${st.title}"`}
                    >
                      <Trash2 size={12} />
                    </button>
                  </div>
                ))}
              </div>
              <div style={{ display: 'flex', gap: '0.5rem' }}>
                <input
                  id="task-new-subtask-input"
                  aria-label="Add a subtask"
                  type="text"
                  placeholder="Add a subtask..."
                  value={newSubtaskTitle}
                  onChange={(e) => setNewSubtaskTitle(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      handleAddSubtaskLocal();
                    }
                  }}
                  style={{ flex: 1, minWidth: 0 }}
                />
                <button type="button" onClick={handleAddSubtaskLocal} className="btn btn-secondary" aria-label="Add subtask to task">
                  <Plus size={16} /> Add
                </button>
              </div>
            </div>
          )}

          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '0.75rem', marginTop: '0.5rem' }}>
            <button type="button" onClick={onClose} className="btn btn-secondary">
              Cancel
            </button>
            <button type="submit" className="btn btn-primary">
              {task ? 'Save Changes' : 'Create Task'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};

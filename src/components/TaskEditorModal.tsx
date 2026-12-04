import React, { useState, useEffect, useRef } from 'react';
import { useOrganiser } from '../context/useOrganiser';
import type { Task, RecurrenceFrequency, ReminderType } from '../types';
import { X, Calendar, Clock, Tag, Repeat, Bell, Flag, Folder, Trash2, Plus } from 'lucide-react';
import { format } from 'date-fns';
import { useModalFocus } from '../utils/useModalFocus';

interface TaskEditorModalProps {
  task: Task | null;
  isOpen: boolean;
  onClose: () => void;
  defaultDate?: string;
}

export const TaskEditorModal: React.FC<TaskEditorModalProps> = ({
  task,
  isOpen,
  onClose,
  defaultDate,
}) => {
  const titleInputRef = useRef<HTMLInputElement>(null);
  const modalRef = useModalFocus({ isOpen, onClose, initialFocusRef: titleInputRef });
  const {
    tasks,
    addTask,
    updateTask,
    priorities,
    categories,
    projects,
    selectedDate,
    addSubtask,
    toggleSubtask,
    deleteSubtask,
  } = useOrganiser();

  const currentTask = task ? tasks.find((t) => t.id === task.id) || task : null;

  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [dueDate, setDueDate] = useState('');
  const [dueTime, setDueTime] = useState('');
  const [duration, setDuration] = useState<number | ''>(30);
  const [priorityId, setPriorityId] = useState('p-med');
  const [categoryId, setCategoryId] = useState('c-work');
  const [projectId, setProjectId] = useState('');
  const [tagsInput, setTagsInput] = useState('');
  const [isTopPriority, setIsTopPriority] = useState(false);
  const [notes, setNotes] = useState('');
  const [reminder, setReminder] = useState<ReminderType>('none');
  const [hasRecurrence, setHasRecurrence] = useState(false);
  const [recFreq, setRecFreq] = useState<RecurrenceFrequency>('daily');
  const [newSubtaskTitle, setNewSubtaskTitle] = useState('');

  useEffect(() => {
    if (isOpen) {
      setTitle(task?.title || '');
      setDescription(task?.description || '');
      setDueDate(task ? task.dueDate : (defaultDate || selectedDate || format(new Date(), 'yyyy-MM-dd')));
      setDueTime(task?.dueTime || '');
      setDuration(task ? (task.duration ?? '') : 30);
      setPriorityId(task?.priorityId || priorities[0]?.id || 'p-med');
      setCategoryId(task?.categoryId || categories[0]?.id || 'c-work');
      setProjectId(task?.projectId || '');
      setTagsInput(task?.tags ? task.tags.join(', ') : '');
      setIsTopPriority(task?.isTopPriority || false);
      setNotes(task?.notes || '');
      setReminder(task?.reminder || 'none');
      setHasRecurrence(!!task?.recurrence);
      setRecFreq(task?.recurrence?.frequency || 'daily');
      setNewSubtaskTitle('');
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOpen, task?.id]);

  if (!isOpen) return null;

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

    const recurrence = hasRecurrence
      ? task?.recurrence?.frequency === recFreq ? task.recurrence : { frequency: recFreq }
      : undefined;

    if (task) {
      await updateTask({
        ...task,
        title: title.trim(),
        description,
        dueDate,
        dueTime: dueTime || undefined,
        duration: duration === '' ? undefined : duration,
        priorityId,
        categoryId,
        projectId: projectId || undefined,
        tags: parsedTags,
        isTopPriority,
        notes,
        reminder,
        recurrence,
      }, task);
    } else {
      await addTask({
        title: title.trim(),
        description,
        dueDate,
        dueTime: dueTime || undefined,
        duration: duration === '' ? undefined : duration,
        priorityId,
        categoryId,
        projectId: projectId || undefined,
        tags: parsedTags,
        isTopPriority,
        notes,
        reminder,
        recurrence,
      });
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

          <div className="task-editor-schedule">
            <div>
              <label htmlFor="task-edit-due-date" style={{ fontSize: '0.82rem', color: 'var(--text-secondary)', fontWeight: 600, display: 'flex', alignItems: 'center', gap: '0.3rem' }}>
                <Calendar size={14} /> DUE DATE
              </label>
              <input
                id="task-edit-due-date"
                type="date"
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

          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '0.75rem' }}>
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
                value={categoryId}
                onChange={(e) => setCategoryId(e.target.value)}
                style={{ width: '100%', marginTop: '0.25rem' }}
              >
                {categories.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '0.75rem' }}>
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
                {projects.map((pr) => (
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

          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '0.75rem' }}>
            <div>
              <label
                htmlFor="task-edit-recurrence-check"
                style={{
                  fontSize: '0.82rem',
                  color: 'var(--text-secondary)',
                  fontWeight: 600,
                  display: 'flex',
                  alignItems: 'center',
                  gap: '0.5rem',
                  cursor: 'pointer',
                }}
              >
                <input
                  id="task-edit-recurrence-check"
                  type="checkbox"
                  checked={hasRecurrence}
                  onChange={(e) => setHasRecurrence(e.target.checked)}
                />
                <Repeat size={14} /> RECURRING TASK
              </label>
              {hasRecurrence && (
                <select
                  id="task-edit-recurrence-freq"
                  aria-label="Recurrence frequency"
                  value={recFreq}
                  onChange={(e) => setRecFreq(e.target.value as RecurrenceFrequency)}
                  style={{ width: '100%', marginTop: '0.25rem' }}
                >
                  <option value="daily">Every day</option>
                  <option value="weekdays">Weekdays (Mon-Fri)</option>
                  <option value="weekly">Every week</option>
                  <option value="monthly">Every month</option>
                </select>
              )}
            </div>

            <div>
              <label htmlFor="task-edit-reminder" style={{ fontSize: '0.82rem', color: 'var(--text-secondary)', fontWeight: 600, display: 'flex', alignItems: 'center', gap: '0.3rem' }}>
                <Bell size={14} /> REMINDER
              </label>
              <select
                id="task-edit-reminder"
                value={reminder}
                onChange={(e) => setReminder(e.target.value as ReminderType)}
                style={{ width: '100%', marginTop: '0.25rem' }}
              >
                <option value="none">No reminder</option>
                <option value="at_due">At due time</option>
                <option value="5m">5 minutes before</option>
                <option value="15m">15 minutes before</option>
                <option value="30m">30 minutes before</option>
                <option value="1h">1 hour before</option>
                <option value="1d">1 day before</option>
              </select>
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
                  style={{ flex: 1 }}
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

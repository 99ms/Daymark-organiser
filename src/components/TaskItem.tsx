import React, { useState } from 'react';
import { useOrganiser } from '../context/useOrganiser';
import type { Task } from '../types';
import {
  Check,
  Calendar as CalendarIcon,
  Clock,
  Tag,
  Star,
  Trash2,
  Edit2,
  FolderKanban,
  ChevronDown,
  ChevronUp,
  Archive,
  ArchiveRestore,
} from 'lucide-react';
import { isTaskOverdue } from '../utils/taskUtils';
import { format } from 'date-fns';
import { TaskTimerControls } from './TaskTimerControls';

interface TaskItemProps {
  task: Task;
  onEdit: (task: Task) => void;
  showDate?: boolean;
}

export const TaskItem: React.FC<TaskItemProps> = ({ task, onEdit, showDate = false }) => {
  const {
    toggleCompleteTask,
    deleteTask,
    archiveTask,
    unarchiveTask,
    toggleTopPriority,
    priorities,
    categories,
    projects,
    rescheduleTask,
    toggleSubtask,
  } = useOrganiser();

  const [expanded, setExpanded] = useState(false);

  const priority = priorities.find((p) => p.id === task.priorityId) || priorities[0];
  const category = categories.find((c) => c.id === task.categoryId);
  const project = projects.find((p) => p.id === task.projectId);
  const overdue = isTaskOverdue(task);

  const completedSubtasksCount = (task.subtasks || []).filter((st) => st.completed).length;
  const totalSubtasksCount = (task.subtasks || []).length;

  return (
    <div
      className={`task-item ${task.completed ? 'completed' : ''}`}
      onClick={() => setExpanded(!expanded)}
    >
      <div className="task-item-main">
        {/* Checkbox */}
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            toggleCompleteTask(task.id);
          }}
          disabled={task.recurrenceSkipped}
          className={`task-checkbox ${task.completed ? 'checked' : ''}`}
          title={task.completed ? 'Mark uncompleted' : 'Mark complete'}
          aria-label={task.completed ? `Mark "${task.title}" as uncompleted` : `Mark "${task.title}" as complete`}
        >
          {task.completed && <Check size={15} strokeWidth={3} />}
        </button>

        {/* Primary Row Content */}
        <div style={{ flex: 1, minWidth: 0, display: 'flex', alignItems: 'center', gap: '0.85rem', flexWrap: 'wrap' }}>
          <span
            className="task-title"
            style={{
              fontSize: 'var(--font-lg)',
              fontWeight: 600,
              color: 'var(--text-primary)',
            }}
          >
            {task.title}
          </span>

          {/* Primary Details: Priority dot & date/time */}
          <div style={{ display: 'flex', alignItems: 'center', gap: '0.6rem', marginLeft: 'auto', fontSize: 'var(--font-sm)', color: 'var(--text-muted)' }}>
            {showDate && task.dueDate && (
              <span style={{ display: 'flex', alignItems: 'center', gap: '0.3rem', color: overdue ? '#ef4444' : 'inherit', fontWeight: overdue ? 700 : 500 }}>
                <CalendarIcon size={14} />
                {task.dueDate} {overdue && '(Overdue)'}
              </span>
            )}

            {task.dueTime && (
              <span style={{ display: 'flex', alignItems: 'center', gap: '0.3rem' }}>
                <Clock size={14} />
                {task.dueTime}
              </span>
            )}

            {task.recurrenceSkipped && <span>Skipped occurrence</span>}
            {priority && (
              <span
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: '0.35rem',
                  color: priority.color,
                  fontWeight: 600,
                  fontSize: 'var(--font-sm)',
                }}
              >
                <span className="priority-indicator" style={{ backgroundColor: priority.color }} />
                {priority.name}
              </span>
            )}

            {/* Task-Level Timed Tasks Control */}
            <TaskTimerControls task={task} />
          </div>
        </div>

        {/* Hover / Touch Actions */}
        <div className="task-item-actions" onClick={(e) => e.stopPropagation()}>
          <button
            onClick={() => toggleTopPriority(task.id)}
            className="btn-icon"
            style={{ width: 34, height: 34, color: task.isTopPriority ? '#f59e0b' : 'var(--text-muted)' }}
            title={task.isTopPriority ? 'Remove Top Priority' : 'Set as Top Priority'}
            aria-label={task.isTopPriority ? `Remove top priority from "${task.title}"` : `Set "${task.title}" as top priority`}
          >
            <Star size={18} fill={task.isTopPriority ? '#f59e0b' : 'none'} />
          </button>

          {overdue && !task.archived && !task.recurrence?.missed && !task.recurrenceSeriesId && (
            <button
              onClick={() => rescheduleTask(task.id, format(new Date(), 'yyyy-MM-dd'))}
              className="btn btn-secondary"
              style={{ padding: '0.35rem 0.75rem', fontSize: 'var(--font-sm)', color: '#ef4444', minHeight: '34px' }}
              title="Move overdue task to today"
              aria-label={`Move overdue task "${task.title}" to today`}
            >
              Move to Today
            </button>
          )}

          <button
            onClick={() => onEdit(task)}
            className="btn-icon"
            style={{ width: 34, height: 34 }}
            title="Edit task"
            aria-label={`Edit task "${task.title}"`}
          >
            <Edit2 size={16} />
          </button>

          {task.archived ? (
            <button
              onClick={() => unarchiveTask(task.id)}
              className="btn-icon"
              style={{ width: 34, height: 34, color: 'var(--accent-primary)' }}
              title="Restore task to active views"
              aria-label={`Restore task "${task.title}" to active views`}
            >
              <ArchiveRestore size={16} />
            </button>
          ) : (
            <button
              onClick={() => archiveTask(task.id)}
              className="btn-icon"
              style={{ width: 34, height: 34, color: 'var(--text-muted)' }}
              title="Archive task"
              aria-label={`Archive task "${task.title}"`}
            >
              <Archive size={16} />
            </button>
          )}

          <button
            onClick={() => deleteTask(task.id)}
            className="btn-icon"
            style={{ width: 34, height: 34, color: '#ef4444' }}
            title="Delete task"
            aria-label={`Delete task "${task.title}"`}
          >
            <Trash2 size={16} />
          </button>

          <button
            onClick={() => setExpanded(!expanded)}
            className="btn-icon"
            style={{ width: 30, height: 30 }}
            title={expanded ? 'Collapse task details' : 'Expand task details'}
            aria-label={expanded ? `Collapse details for "${task.title}"` : `Expand details for "${task.title}"`}
            aria-expanded={expanded}
            aria-controls={`task-expanded-${task.id}`}
          >
            {expanded ? <ChevronUp size={16} /> : <ChevronDown size={16} />}
          </button>
        </div>
      </div>

      {/* Expanded Progressive Disclosure Panel */}
      {expanded && (
        <div id={`task-expanded-${task.id}`} className="task-expanded-panel" onClick={(e) => e.stopPropagation()}>
          {task.description && (
            <div style={{ color: 'var(--text-secondary)', fontSize: 'var(--font-base)', lineHeight: 1.5, marginBottom: '0.75rem' }}>
              {task.description}
            </div>
          )}

          {totalSubtasksCount > 0 && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem', marginBottom: '1rem', marginTop: task.description ? '0' : '0.5rem' }}>
              {(task.subtasks || []).map((st) => (
                <label
                  key={st.id}
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: '0.5rem',
                    fontSize: 'var(--font-sm)',
                    color: st.completed ? 'var(--text-muted)' : 'var(--text-primary)',
                    textDecoration: st.completed ? 'line-through' : 'none',
                    cursor: 'pointer',
                    width: 'fit-content'
                  }}
                  onClick={(e) => e.stopPropagation()}
                >
                  <input
                    type="checkbox"
                    checked={st.completed}
                    onChange={() => toggleSubtask(task.id, st.id)}
                    style={{ cursor: 'pointer', margin: 0 }}
                    aria-label={`Toggle subtask: ${st.title}`}
                  />
                  <span>{st.title}</span>
                </label>
              ))}
            </div>
          )}

          <div style={{ display: 'flex', gap: '1rem', flexWrap: 'wrap', alignItems: 'center' }}>
            {category && (
              <span className="category-tag">
                <span style={{ width: 7, height: 7, borderRadius: '50%', backgroundColor: category.color }} />
                {category.name}
              </span>
            )}

            {project && (
              <span className="category-tag" style={{ borderColor: project.color }}>
                <FolderKanban size={14} style={{ color: project.color }} />
                {project.name}
              </span>
            )}

            {totalSubtasksCount > 0 && (
              <span style={{ color: 'var(--text-muted)' }}>
                Subtasks: {completedSubtasksCount} / {totalSubtasksCount} completed
              </span>
            )}

            {task.tags.map((tag) => (
              <span key={tag} style={{ display: 'inline-flex', alignItems: 'center', gap: '0.25rem' }}>
                <Tag size={13} /> #{tag}
              </span>
            ))}
          </div>

          {task.notes && (
            <div style={{ fontStyle: 'italic', color: 'var(--text-muted)', background: 'var(--bg-tertiary)', padding: '0.5rem 0.85rem', borderRadius: 'var(--radius-sm)' }}>
              Note: {task.notes}
            </div>
          )}
        </div>
      )}
    </div>
  );
};

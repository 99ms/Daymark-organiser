import type { Task } from '../types/index.ts';
import { isReminderTime, REMINDER_OPTIONS } from './reminderSchedule.ts';

export type TemplateTask = Pick<Task, 'title'> & Partial<Pick<Task, 'description' | 'notes' | 'priorityId' | 'categoryId' |
  'projectId' | 'duration' | 'dueTime' | 'tags' | 'reminder' | 'subtasks' | 'isTopPriority'>>;


function text(value: unknown) { return typeof value === 'string' ? value : undefined; }

/** Legacy template tasks may contain full task records. Copy planning fields only. */
export function templateTask(source: Partial<Task>): TemplateTask {
  const dueTime = isReminderTime(source.dueTime) ? source.dueTime : undefined;
  return {
    title: text(source.title)?.trim() ?? '',
    description: text(source.description), notes: text(source.notes),
    priorityId: text(source.priorityId), categoryId: text(source.categoryId), projectId: text(source.projectId),
    duration: typeof source.duration === 'number' && Number.isFinite(source.duration) && source.duration >= 0 ? source.duration : undefined,
    dueTime, reminder: dueTime && REMINDER_OPTIONS.some(([value]) => value === source.reminder) ? source.reminder : 'none',
    tags: Array.isArray(source.tags) ? source.tags.filter((tag) => typeof tag === 'string') : [],
    subtasks: Array.isArray(source.subtasks) ? source.subtasks.flatMap((step) =>
      typeof step?.title === 'string' && step.title.trim() ? [{ id: crypto.randomUUID(), title: step.title.trim(), completed: false }] : []) : [],
    isTopPriority: source.isTopPriority === true,
  };
}

export function templateTasks(items: readonly Partial<Task>[], allowLegacyUntitled = false) {
  if (!items.length) throw new Error('Add at least one task.');
  return items.map((source) => {
    const task = templateTask(source);
    if (!task.title && allowLegacyUntitled) task.title = 'Untitled Task';
    if (!task.title) throw new Error('Enter a title for every template task.');
    return task;
  });
}

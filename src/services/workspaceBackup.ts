import type { Task, TimerSession } from '../types';
import { DEFAULT_SETTINGS } from './sampleData.ts';
import type { WorkspaceData } from './db';
import { secondsToMinutes } from '../utils/timerUtils.ts';

type RecordData = Record<string, unknown>;

function record(value: unknown, label: string): RecordData {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error(`${label} must be an object.`);
  }
  return value as RecordData;
}

function records(value: unknown, label: string, legacyIds = false): RecordData[] {
  if (value === undefined) return [];
  if (!Array.isArray(value)) throw new Error(`${label} must be an array.`);
  const ids = new Set<string>();
  return value.map((entry, index) => {
    const item = record(entry, `${label}[${index}]`);
    const id = item.id === undefined && legacyIds ? crypto.randomUUID() : item.id;
    if (typeof id !== 'string' || !id.trim() || ids.has(id)) {
      throw new Error(`${label} contains a missing, invalid, or duplicate ID.`);
    }
    ids.add(id);
    return { ...item, id };
  });
}

function fields(item: RecordData, label: string, strings: string[], numbers: string[] = []) {
  for (const key of strings) {
    if (typeof item[key] !== 'string') throw new Error(`${label} requires a text ${key}.`);
  }
  for (const key of numbers) {
    if (typeof item[key] !== 'number' || !Number.isFinite(item[key])) {
      throw new Error(`${label} requires a numeric ${key}.`);
    }
  }
  return item;
}

function optionalText(item: RecordData, label: string, keys: string[]) {
  for (const key of keys) {
    if (item[key] != null && typeof item[key] !== 'string') {
      throw new Error(`${label} ${key} must be text.`);
    }
  }
  return item;
}

const validDate = (value: unknown): value is string =>
  typeof value === 'string' && Number.isFinite(Date.parse(value));
function backupDate(value: unknown, fallback: string): string {
  if (!validDate(value)) return fallback;
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) return value;
  return new Date(value).toISOString();
}

const nonnegative = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value) && value >= 0;

function normalizeTask(item: RecordData, now: string): Task {
  const sessions = records(item.timerSessions, 'Timer sessions', true).map((session) => {
    const { startTime, endTime, durationSeconds } = session;
    if (!validDate(startTime) || (endTime !== undefined &&
      (!validDate(endTime) || Date.parse(endTime) < Date.parse(startTime))) || !nonnegative(durationSeconds)) {
      throw new Error('A timer session has invalid timestamps or duration.');
    }
    return { ...session, durationSeconds: Math.floor(durationSeconds) } as unknown as TimerSession;
  });
  const represented = sessions.reduce((sum, session) => sum + session.durationSeconds, 0);
  const totalTrackedSeconds = Math.max(represented, nonnegative(item.totalTrackedSeconds)
    ? Math.floor(item.totalTrackedSeconds)
    : nonnegative(item.actualTime) ? Math.round(item.actualTime * 60) : 0);
  const subtasks = records(item.subtasks, 'Subtasks', true).map((subtask) => ({
    ...fields(subtask, 'Subtask', ['title']), completed: Boolean(subtask.completed),
  }));
  const { timerResetId: _reset, ...task } = item;
  const completed = Boolean(task.completed);
  if (task.tags !== undefined && (!Array.isArray(task.tags) || task.tags.some((tag) => typeof tag !== 'string'))) {
    throw new Error('Task tags must be an array of text values.');
  }
  if (task.recurrence !== undefined && task.recurrence !== null) {
    const rule = record(task.recurrence, 'Recurrence');
    if (!['daily', 'weekdays', 'weekly', 'monthly', 'custom'].includes(String(rule.frequency)) ||
      (rule.interval !== undefined && (!Number.isInteger(rule.interval) || Number(rule.interval) < 1)) ||
      (rule.endDate !== undefined && !validDate(rule.endDate)) ||
      (rule.daysOfWeek !== undefined && (!Array.isArray(rule.daysOfWeek) ||
        !rule.daysOfWeek.every((day) => Number.isInteger(day) && day >= 0 && day <= 6))) ||
      (rule.exceptions !== undefined && (!Array.isArray(rule.exceptions) || !rule.exceptions.every(validDate)))) {
      throw new Error('A task has an invalid recurrence rule.');
    }
  }
  optionalText(task, 'Task', ['description', 'notes', 'priorityId', 'categoryId', 'projectId', 'dueTime']);
  return {
    ...task,
    title: typeof task.title === 'string' ? task.title : 'Untitled Task',
    dueDate: backupDate(task.dueDate, '').slice(0, 10),
    priorityId: task.priorityId ?? '',
    categoryId: task.categoryId ?? '',
    tags: task.tags ?? [],
    createdAt: validDate(task.createdAt) ? task.createdAt : now,
    updatedAt: validDate(task.updatedAt) ? task.updatedAt : now,
    completed, completedAt: completed ? [task.completedAt, task.updatedAt, task.createdAt].find(validDate) ?? now : undefined,
    archived: Boolean(task.archived),
    duration: nonnegative(task.duration) ? task.duration : undefined,
    timerSessions: sessions,
    totalTrackedSeconds,
    actualTime: nonnegative(task.actualTime) ? task.actualTime : secondsToMinutes(totalTrackedSeconds),
    subtasks,
  } as Task;
}

/** Reads the existing unversioned backup shape, including tasks-only legacy files. */
export function normalizeWorkspace(value: unknown): WorkspaceData {
  const source = record(value, 'Backup');
  if (!Array.isArray(source.tasks)) throw new Error('Backup requires a tasks array.');
  const now = new Date().toISOString();
  const preferences = source.settings === undefined ? {} : record(source.settings, 'Settings');
  for (const [key, fallback] of Object.entries(DEFAULT_SETTINGS)) {
    if (preferences[key] !== undefined && typeof preferences[key] !== typeof fallback) {
      throw new Error(`Invalid settings value for ${key}.`);
    }
  }
  if (![undefined, 0, 1].includes(preferences.startOfWeek as number | undefined)) {
    throw new Error('Invalid first day of week.');
  }
  const settings: RecordData = { ...DEFAULT_SETTINGS, ...preferences };
  if (settings.customThemes !== undefined) {
    settings.customThemes = records(settings.customThemes, 'Custom themes').map((theme) => {
      const tokens = record(theme.tokens, 'Theme colors');
      const required = ['bgPrimary', 'bgSecondary', 'bgTertiary', 'bgCard', 'bgHover', 'textPrimary',
        'textSecondary', 'textMuted', 'borderColor', 'borderFocus', 'accentPrimary', 'accentHover', 'accentLight'];
      fields(tokens, 'Theme colors', required);
      return fields(theme, 'Custom theme', ['name']);
    });
  }
  if (settings.overviewLayout !== undefined) {
    settings.overviewLayout = records(settings.overviewLayout, 'Overview layout')
      .map((widget) => fields(widget, 'Overview widget', [], ['colSpan', 'order']));
  }
  if (settings.daysToEvent != null) {
    const event = fields(record(settings.daysToEvent, 'Countdown'), 'Countdown', ['title', 'targetDate']);
    if (!validDate(event.targetDate)) throw new Error('Countdown target date is invalid.');
    settings.daysToEvent = { ...event, targetDate: backupDate(event.targetDate, '').slice(0, 10) };
  }
  return {
    tasks: records(source.tasks, 'Tasks', true).map((item) => normalizeTask(item, now)),
    priorities: records(source.priorities, 'Priorities').map((item) => fields(item, 'Priority', ['name', 'color'], ['level'])),
    categories: records(source.categories, 'Categories').map((item) => fields(item, 'Category', ['name', 'color'])),
    projects: records(source.projects, 'Projects').map((item) => ({
      createdAt: now, ...optionalText(fields(item, 'Project', ['name', 'color']), 'Project', ['description', 'deadline', 'notes', 'createdAt']),
    })),
    goals: records(source.goals, 'Goals').map((item) => ({
      periodStart: '', unit: '', ...optionalText(fields(item, 'Goal', ['title', 'type'], ['targetCount', 'currentCount']), 'Goal', ['periodStart', 'unit']),
    })),
    notes: records(source.notes, 'Notes').map((item) => ({
      ...optionalText(fields(item, 'Note', ['title', 'content']), 'Note',
        ['categoryId', 'projectId', 'taskId', 'createdAt', 'updatedAt']),
      createdAt: backupDate(item.createdAt, now), updatedAt: backupDate(item.updatedAt, now),
    })),
    templates: records(source.templates, 'Templates').map((item) => {
      fields(item, 'Template', ['name']);
      if (!Array.isArray(item.tasks)) throw new Error('A template requires a tasks array.');
      return { ...item, tasks: item.tasks.map((task) => {
        const { timerResetId: _reset, ...template } = record(task, 'Template task');
        return optionalText(template, 'Template task', ['title', 'description', 'priorityId', 'categoryId', 'projectId']);
      }) };
    }),
    settings,
  } as unknown as WorkspaceData;
}

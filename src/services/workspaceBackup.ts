import { validateGoal, validateProject } from '../utils/projectGoals.ts';
import { validateReviews } from '../utils/reviewRecords.ts';
import { validateHabitData } from './habitBackup.ts';
import { validateRoutineData } from './routineBackup.ts';
import { validateMeasuredSessions } from './measuredBackup.ts';
import type { Goal, Project, RecurringSeries } from '../types/index.ts';
import { validateAvailability, validateInterval } from '../utils/plannerSchedule.ts';
import type { TimeBlock } from '../types/index.ts';
import { normalizeBlockLink, validBlockAssociation, validateTimeBlock } from '../utils/timeBlocks.ts';
import { validateHabitWidgetOptions } from '../utils/overviewWidgets.ts';
import { migrateSeries, slotId } from '../utils/recurringSeries.ts';
import { isCalendarDate } from '../utils/taskUtils.ts';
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
    if (session.blockId !== undefined && (typeof session.blockId !== 'string' || !session.blockId.trim())) {
      throw new Error('A timer session has invalid block attribution.');
    }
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
  const { timerResetId: _reset, projectDetachToken: _projectUndo, ...task } = item;
  const completed = Boolean(task.completed);
  if (task.tags !== undefined && (!Array.isArray(task.tags) || task.tags.some((tag) => typeof tag !== 'string'))) {
    throw new Error('Task tags must be an array of text values.');
  }
  if (task.recurrence !== undefined && task.recurrence !== null) {
    const rule = record(task.recurrence, 'Recurrence');
    if (!['daily', 'weekdays', 'weekly', 'monthly', 'custom'].includes(String(rule.frequency)) ||
      (rule.missed !== undefined && rule.missed !== 'skip' && rule.missed !== 'keep') ||
      (rule.interval !== undefined && (!Number.isInteger(rule.interval) || Number(rule.interval) < 1)) ||
      (rule.endDate !== undefined && !validDate(rule.endDate)) ||
      (rule.daysOfWeek !== undefined && (!Array.isArray(rule.daysOfWeek) ||
        !rule.daysOfWeek.every((day) => Number.isInteger(day) && day >= 0 && day <= 6))) ||
      (rule.exceptions !== undefined && (!Array.isArray(rule.exceptions) || !rule.exceptions.every(validDate)))) {
      throw new Error('A task has an invalid recurrence rule.');
    }
  }
  optionalText(task, 'Task', ['description', 'notes', 'priorityId', 'categoryId', 'projectId', 'dueTime', 'recurrenceSeriesId', 'recurrenceCursor']);
  return {
    ...task,
    title: typeof task.title === 'string' ? task.title : 'Untitled Task',
    dueDate: backupDate(task.dueDate, '').slice(0, 10),
    priorityId: task.priorityId ?? '',
    categoryId: task.categoryId ?? '',
    tags: task.tags ?? [],
    createdAt: validDate(task.createdAt) ? task.createdAt : now,
    updatedAt: validDate(task.updatedAt) ? task.updatedAt : now,
    completed, completedAt: completed && validDate(task.completedAt) ? task.completedAt : undefined,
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
  if (settings.overviewHabitWidgets !== undefined) validateHabitWidgetOptions(settings.overviewHabitWidgets);
  if (settings.overviewLayout !== undefined) {
    settings.overviewLayout = records(settings.overviewLayout, 'Overview layout')
      .map((widget) => fields(widget, 'Overview widget', [], ['colSpan', 'order']));
  }
  if (settings.overviewPriorities !== undefined) {
    const filters = record(settings.overviewPriorities, 'Overview priority filters');
    for (const levels of Object.values(filters)) {
      if (!Array.isArray(levels) || !levels.every((level) => [1, 2, 3, 4].includes(level))) {
        throw new Error('Invalid Overview priority filter.');
      }
    }
  }
  if (settings.daysToEvent != null) {
    const event = fields(record(settings.daysToEvent, 'Countdown'), 'Countdown', ['title', 'targetDate']);
    if (!validDate(event.targetDate)) throw new Error('Countdown target date is invalid.');
    settings.daysToEvent = { ...event, targetDate: backupDate(event.targetDate, '').slice(0, 10) };
  }
  const tasks = records(source.tasks, 'Tasks', true).map((item) => normalizeTask(item, now));
  const sessionOwners = new Map<string, boolean>();
  for (const task of tasks) {
    for (const session of task.timerSessions ?? []) {
      const attributed = Boolean(session.blockId);
      if (sessionOwners.has(session.id) && (attributed || sessionOwners.get(session.id))) {
        throw new Error('An attributed timer session is recorded on more than one task.');
      }
      sessionOwners.set(session.id, attributed);
    }
  }
  const migration = source.series === undefined && source.slots === undefined ? migrateSeries(tasks) : undefined;
  const { series, slots } = migration ?? validateRecurrence(source, tasks, now);
  const linked = new Map(migration?.links.map((task) => [task.id, task]));
  if (settings.weeklyAvailability !== undefined) validateAvailability(settings.weeklyAvailability);
  if (settings.timelineHours !== undefined) validateInterval(settings.timelineHours);
  if (settings.dayViewMode !== undefined && settings.dayViewMode !== 'list' && settings.dayViewMode !== 'timeline') {
    throw new Error('Invalid Day View mode.');
  }
  const taskIds = new Set(tasks.map((task) => task.id));
  const projects = records(source.projects, 'Projects');
  const projectIds = new Set(projects.map(({ id }) => id));
  const definitions = new Map((series as RecurringSeries[]).map((entry) => [entry.id, entry]));
  const nominalSlots = new Set(slots.map(({ id }) => id));

  const categories = records(source.categories, 'Categories').map((item) => fields(item, 'Category', ['name', 'color']));
  const habitData = validateHabitData(source, new Set(categories.map(({ id }) => id as string)));
  const routineData = validateRoutineData(source, habitData);
  const habitIds = new Set(habitData.habits.map(({ id }) => id));
  const routineIds = new Set(routineData.routines.map(({ id }) => id));
  const timeBlocks = records(source.timeBlocks, 'Time blocks').map((item) => {
    if (typeof item.revision !== 'string' || !item.revision.trim() || !validDate(item.createdAt) ||
      !validDate(item.updatedAt) || item.deleted !== undefined ||
      (item.detachedFrom !== undefined && (typeof item.detachedFrom !== 'string' || !item.detachedFrom.trim() ||
        item.taskId !== undefined || item.association !== undefined || item.detachedAssociation !== undefined)) ||
      (item.detachedAssociation !== undefined && (!validBlockAssociation(item.detachedAssociation) ||
        item.detachedAssociation.kind === 'task' || item.association !== undefined || item.taskId !== undefined))) {
      throw new Error('Invalid time block revision or history.');
    }
    const { detachment: _undo, detachedTitleOverride: _override, ...block } = item;
    const normalized = normalizeBlockLink(block as unknown as TimeBlock);
    validateTimeBlock(normalized, (id) => taskIds.has(id), false, ({ kind, id }) =>
      (kind === 'habit' ? habitIds : routineIds).has(id));
    return normalized;
  });
  const measuredSessions = validateMeasuredSessions(source.measuredSessions, habitData, routineData,
    new Set(tasks.flatMap((task) => task.timerSessions?.map(({ id }) => id) ?? [])));
  return {
    ...habitData, ...routineData, measuredSessions,
    tasks: tasks.map((task) => linked.get(task.id) ?? task), series, slots, timeBlocks,
    priorities: records(source.priorities, 'Priorities').map((item) => fields(item, 'Priority', ['name', 'color'], ['level'])),
    categories,
    projects: projects.map((item) => {
      const project = { createdAt: now, ...optionalText(item, 'Project', ['createdAt']) } as unknown as Project;
      if (project.deadline === '') delete project.deadline;
      validateProject(project);
      return project;
    }),
    goals: records(source.goals, 'Goals').map(({ linkUndo: _undo, ...item }) => {
      const goal = { periodStart: '', unit: '', ...item } as unknown as Goal;
      validateGoal(goal);
      if (goal.associations) {
        const links = goal.associations;
        if ([...links.taskIds, ...links.excludedTaskIds].some((id) => !taskIds.has(id)) ||
          links.habitIds?.some((id) => !habitIds.has(id)) || links.routineIds?.some((id) => !routineIds.has(id)) ||
          links.projectIds.some((id) => !projectIds.has(id)) || links.series.some((link) => {
            const definition = definitions.get(link.id);
            return !definition || link.from < definition.revisions[0].from || !nominalSlots.has(slotId(link.id, link.from));
          })) throw new Error('A goal references a missing task, project, series, habit or routine.');
      }
      return goal;
    }),
    notes: records(source.notes, 'Notes').map(({ projectDetachToken: _projectUndo, ...item }) => ({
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
    reviews: validateReviews(source.reviews),
  } as unknown as WorkspaceData;
}

function validateRecurrence(source: RecordData, tasks: Task[], now: string) {
  const date = (value: unknown): value is string => typeof value === 'string' && isCalendarDate(value);
  const series = records(source.series, 'Recurring series');
  const slots = records(source.slots, 'Occurrence slots');
  for (const entry of series) {
    if (typeof entry.version !== 'string' || !entry.version || !Array.isArray(entry.revisions) || !entry.revisions.length ||
      (entry.cursor !== undefined && !date(entry.cursor)) || (entry.endsAfter !== undefined && !date(entry.endsAfter)) ||
      !Array.isArray(entry.skipped)) throw new Error('Invalid recurring series.');
    let previous = '';
    for (const raw of entry.revisions) {
      const revision = record(raw, 'Series revision');
      if (!date(revision.from) || revision.from <= previous || (revision.anchor !== undefined && !date(revision.anchor))) throw new Error('Invalid series revision date.');
      previous = revision.from;
      const defaults = record(revision.defaults, 'Series defaults');
      if (typeof defaults.title !== 'string' || !revision.rule) throw new Error('Invalid recurring series defaults.');
      const normalized = normalizeTask({ ...defaults, id: entry.id, recurrence: revision.rule }, now);
      revision.defaults = {
        title: normalized.title, description: normalized.description, categoryId: normalized.categoryId,
        projectId: normalized.projectId, priorityId: normalized.priorityId, dueTime: normalized.dueTime,
        duration: normalized.duration, tags: normalized.tags, subtasks: normalized.subtasks, notes: normalized.notes,
        reminder: normalized.reminder, isTopPriority: normalized.isTopPriority,
      };
    }
    for (const raw of entry.skipped) {
      const range = record(raw, 'Skipped dates');
      if (!date(range.from) || !date(range.through) || range.from > range.through || !date(range.revision) ||
        range.revision > range.from || (range.anchor !== undefined && !date(range.anchor))) throw new Error('Invalid skipped date range.');
      if (range.rule !== undefined) {
        normalizeTask({ id: entry.id, recurrence: range.rule }, now);
        if (record(range.rule, 'Skipped schedule').missed !== 'skip') throw new Error('Invalid skipped schedule.');
      }
    }
  }
  const taskIds = new Set<string>();
  const taskMap = new Map(tasks.map((task) => [task.id, task]));
  const firstRevisionDates = new Map(series.map((entry) => [entry.id, (entry.revisions as RecordData[])[0].from as string]));
  const deletionTokens = new Set<string>();
  for (const slot of slots) {
    if (typeof slot.seriesId !== 'string' || !firstRevisionDates.has(slot.seriesId) || !date(slot.date) ||
      slot.date < firstRevisionDates.get(slot.seriesId)! ||
      slot.id !== slotId(slot.seriesId, slot.date) ||
      (slot.missed !== undefined && slot.missed !== 'skip' && slot.missed !== 'keep') ||
      (slot.deleted !== undefined && (slot.taskId !== undefined || typeof slot.deleted !== 'string' || !slot.deleted))) {
      throw new Error('Invalid occurrence slot.');
    }
    if (typeof slot.deleted === 'string') {
      if (deletionTokens.has(slot.deleted)) throw new Error('Duplicate occurrence deletion marker.');
      deletionTokens.add(slot.deleted);
    }
    if (slot.taskId !== undefined) {
      const task = typeof slot.taskId === 'string' ? taskMap.get(slot.taskId) : undefined;
      if (!task || taskIds.has(task.id) || task.recurrenceSeriesId !== slot.seriesId ||
        (task.occurrenceSlotId && task.occurrenceSlotId !== slot.id)) throw new Error('Invalid occurrence task reference.');
      taskIds.add(task.id);
    }
  }
  for (const task of tasks) {
    if (task.occurrenceSlotId && !taskIds.has(task.id)) throw new Error('Missing occurrence slot.');
  }
  return { series, slots };
}

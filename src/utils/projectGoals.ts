import { validateMilestones } from './milestones.ts';
import type { Goal, GoalConfiguration, GoalPeriod, Project } from '../types/index.ts';
import { isCalendarDate } from './taskUtils.ts';
import { GOAL_METHODS, goalDate, goalPeriodId, makeGoalPeriod } from './goalTracking.ts';
import { isEntityGoal } from './entityGoals.ts';

export const PROJECT_STATUSES = {
  'not-started': 'Not started', 'in-progress': 'In progress', 'on-hold': 'On hold', completed: 'Completed',
};

export const GOAL_PERIODS = { daily: 'Daily', weekly: 'Weekly', monthly: 'Monthly', 'long-term': 'Long term' };

function validateMetadata(record: Project | Goal) {
  for (const date of [record.startDate, record.deadline]) {
    if (date !== undefined && (typeof date !== 'string' || !isCalendarDate(date))) throw new Error('Enter valid start and deadline dates.');
  }
  if (record.startDate && record.deadline && record.startDate > record.deadline) throw new Error('Deadline cannot be before the start date.');
  if (record.revision !== undefined && (typeof record.revision !== 'string' || !record.revision.trim())) throw new Error('Invalid record revision.');
  if (record.archivedAt !== undefined && (typeof record.archivedAt !== 'string' || !Number.isFinite(Date.parse(record.archivedAt)))) {
    throw new Error('Invalid archival timestamp.');
  }
  if (record.description !== undefined && typeof record.description !== 'string') throw new Error('Description must be text.');
}

export function validateProject(project: Project) {
  validateMetadata(project);
  validateMilestones(project.milestones);
  if (typeof project.name !== 'string' || !project.name.trim()) throw new Error('Enter a project name.');
  if (typeof project.color !== 'string' || !project.color.trim()) throw new Error('Choose a project color.');
  if (project.notes !== undefined && typeof project.notes !== 'string') throw new Error('Project notes must be text.');
  if (project.status !== undefined && !Object.hasOwn(PROJECT_STATUSES, project.status)) throw new Error('Invalid project status.');
}

const nonnegative = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value) && value >= 0;
const identity = (value: unknown): value is string => typeof value === 'string' && Boolean(value.trim());
const date = (value: unknown): value is string => typeof value === 'string' && isCalendarDate(value);
const instant = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && Math.abs(value) <= 8_640_000_000_000_000;

export function validateGoalConfiguration(configuration: GoalConfiguration) {
  if (!configuration || typeof configuration !== 'object' || !Object.hasOwn(GOAL_PERIODS, configuration.type)) throw new Error('Invalid goal period.');
  const method = configuration.tracking === undefined ? 'manual' : configuration.tracking?.method;
  if (!method || !Object.hasOwn(GOAL_METHODS, method)) throw new Error('Invalid goal tracking method.');
  if (typeof configuration.unit !== 'string' ||
    ((method === 'tracked-time' || method === 'habit-duration') && !['minutes', 'hours'].includes(configuration.unit)) ||
    ((method === 'completion-percent' || method === 'habit-consistency') && configuration.unit !== '%') ||
    (method === 'habit-completions' && configuration.unit !== 'days') ||
    (method === 'routine-completions' && configuration.unit !== 'runs') ||
    (method === 'milestone-count' && configuration.unit !== 'milestones')) throw new Error('Invalid goal unit.');
  if (!Number.isFinite(configuration.targetCount) || configuration.targetCount <= 0 ||
    ((method === 'completion-percent' || method === 'habit-consistency') && configuration.targetCount > 100)) throw new Error('Enter a valid goal target greater than zero.');
  if ((method === 'task-count' || method === 'habit-completions' || method === 'routine-completions') &&
    !Number.isSafeInteger(configuration.targetCount)) throw new Error('Use a whole number as the target.');
  if (method === 'milestone-count' && !Number.isSafeInteger(configuration.targetCount)) {
    throw new Error('Use a whole number of milestones as the target.');
  }
  if (method === 'completion-percent' && configuration.type !== 'long-term') throw new Error('Completion percentage requires a long-term goal.');
  if (configuration.weekStart !== undefined && configuration.weekStart !== 0 && configuration.weekStart !== 1) throw new Error('Invalid goal week start.');
  if ((configuration.startDate !== undefined && !date(configuration.startDate)) ||
    (configuration.deadline !== undefined && !date(configuration.deadline)) ||
    (configuration.startDate && configuration.deadline && configuration.startDate > configuration.deadline)) {
    throw new Error('Enter valid goal dates with the deadline on or after the start.');
  }
}

function validatePeriod(period: GoalPeriod, checkpoint = false) {
  if (!period || !identity(period.id) || !identity(period.zone) || (period.weekStart !== 0 && period.weekStart !== 1) ||
    (period.start !== null && !instant(period.start)) || (period.end !== null && !instant(period.end)) ||
    (period.start !== null && period.end !== null && period.start >= period.end) ||
    (period.localStart !== null && !date(period.localStart)) || (period.localEnd !== null && !date(period.localEnd)) ||
    (period.floor !== undefined && (!instant(period.floor) || period.start === null || period.floor > period.start)) ||
    (period.start === null) !== (period.localStart === null) || (period.end === null) !== (period.localEnd === null) ||
    (period.closed !== undefined && (typeof period.closed !== 'boolean' || (period.closed && period.end === null)))) {
    throw new Error('Invalid goal period boundaries.');
  }
  const canonicalId = goalPeriodId(period.zone, period.start, period.end);
  if (period.id !== (checkpoint ? canonicalId + '/configuration-change' : canonicalId)) throw new Error('Invalid goal period identity.');
  const probe = period.start ?? period.end ?? 0;
  goalDate(probe, period.zone);
  if ((period.start !== null && goalDate(period.start, period.zone) !== period.localStart) ||
    (period.end !== null && goalDate(period.end, period.zone) !== period.localEnd)) throw new Error('Goal period dates do not match their timezone.');
}

function validateIds(ids: unknown) {
  if (!Array.isArray(ids) || !ids.every(identity) || new Set(ids).size !== ids.length) throw new Error('Invalid or duplicate goal associations.');
}

export function validateGoal(goal: Goal, persisted = true) {
  validateMetadata(goal);
  if (typeof goal.title !== 'string' || !goal.title.trim()) throw new Error('Enter a goal title.');
  validateGoalConfiguration(goal);
  if (!nonnegative(goal.currentCount)) throw new Error('Enter a finite, non-negative progress value.');
  if (typeof goal.periodStart !== 'string' || (goal.periodStart !== '' && !date(goal.periodStart))) throw new Error('Invalid goal period.');
  if (goal.status !== undefined && !(['active', 'on-hold', ...(goal.type === 'long-term' ? ['completed'] : [])]).includes(goal.status)) {
    throw new Error('Invalid goal status for this period.');
  }
  if (goal.completed !== undefined && typeof goal.completed !== 'boolean') throw new Error('Invalid goal completion value.');
  if (goal.associations !== undefined) {
    const links = goal.associations;
    if (!links) throw new Error('Invalid goal associations.');
    validateIds(links.taskIds);
    validateIds(links.projectIds);
    validateIds(links.excludedTaskIds);
    if (links.habitIds !== undefined) validateIds(links.habitIds);
    if (links.routineIds !== undefined) validateIds(links.routineIds);
    if (!Array.isArray(links.series) || !links.series.every((link) => link && identity(link.id) && date(link.from))) {
      throw new Error('Invalid recurring-series links.');
    }
    validateIds(links.series.map((link) => link.id));
  }
  if (!persisted) return;
  validateMilestones(goal.milestones);
  if (goal.period !== undefined) {
    validatePeriod(goal.period);
    if (goal.type !== 'long-term' && (goal.period.start === null || goal.period.end === null)) {
      throw new Error('Repeating goal periods require start and end dates.');
    }
  }
  if (goal.pending !== undefined) {
    if (!goal.pending || !instant(goal.pending.effectiveAt) || goal.pending.effectiveAt !== goal.period?.end ||
      goal.period.closed || goal.type === 'long-term') throw new Error('Invalid pending goal configuration date.');
    validateGoalConfiguration(goal.pending.configuration);
    const next = goal.pending.configuration;
    if (next.deadline && makeGoalPeriod(next, goal.pending.effectiveAt, goal.period.zone, goal.period.weekStart).end! <= goal.pending.effectiveAt) {
      throw new Error('The pending deadline expires before the new period.');
    }
  }
  if (goal.history !== undefined) {
    if (!Array.isArray(goal.history)) throw new Error('Invalid goal history.');
    const keys = new Set<string>();
    for (const summary of goal.history) {
      if (!summary) throw new Error('Invalid goal summary.');
      validatePeriod(summary.period, summary.reason === 'configuration-change');
      validateGoalConfiguration(summary.configuration);
      if (summary.configuration.tracking?.method === 'milestone-count' && !Number.isSafeInteger(summary.value)) {
        throw new Error('Invalid completed milestone count in goal history.');
      }
      const method = summary.configuration.tracking?.method;
      const hasCounts = method === 'completion-percent' || method === 'habit-consistency';
      if ((method === 'habit-completions' || method === 'routine-completions') && !Number.isSafeInteger(summary.value)) {
        throw new Error('Invalid completion count in goal history.');
      }
      if (summary.sources !== undefined) {
        const kind = method === 'routine-completions' ? 'routine' : 'habit';
        if (!isEntityGoal(method) || !Array.isArray(summary.sources) ||
          !summary.sources.every((source) => source && source.kind === kind && identity(source.id) && identity(source.label))) {
          throw new Error('Invalid goal history sources.');
        }
        validateIds(summary.sources.map(({ id }) => id));
      }
      if (keys.has(summary.period.id) || summary.period.end === null || !nonnegative(summary.value) ||
        summary.achieved !== (summary.value >= summary.configuration.targetCount) ||
        !['period-end', 'configuration-change'].includes(summary.reason) ||
        (hasCounts && (!nonnegative(summary.eligible) || !nonnegative(summary.completed) ||
          !Number.isInteger(summary.eligible) || !Number.isInteger(summary.completed) || summary.completed > summary.eligible ||
          summary.value !== (summary.eligible ? summary.completed / summary.eligible * 100 : 0))) ||
        (!hasCounts && (summary.eligible !== undefined || summary.completed !== undefined)) ||
        (method === 'habit-consistency' && (!summary.eligible) !== (summary.unavailable === true)) ||
        (summary.unavailable !== undefined && (method !== 'habit-consistency' || summary.unavailable !== true))) {
        throw new Error('Invalid or duplicate goal summary.');
      }
      if (goal.period?.id === summary.period.id && !goal.period.closed) throw new Error('An open goal period cannot already be in history.');
      keys.add(summary.period.id);
    }
  }
}

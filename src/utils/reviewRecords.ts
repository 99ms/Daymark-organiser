import type { Review, ReviewDetails, ReviewKey, ReviewMetrics, ReviewPeriod, ReviewReflections, ReviewSnapshot } from '../types/reviews.ts';
import { analyticsCalendar, type AnalyticsCalendar, type AnalyticsInterval } from './analyticsCalendar.ts';
import { isHabitDate } from './habitSchedule.ts';

export const EMPTY_REFLECTIONS: ReviewReflections = {
  wins: '', challenges: '', improvements: '', priorities: '', productivity: null, energy: null,
};

export const REVIEW_TEXT_LIMIT = 10_000;
export const REVIEW_UNDO_MS = 8_000;

export function resolveReviewPeriod(cadence: AnalyticsInterval, date: string, calendar: AnalyticsCalendar): ReviewPeriod {
  return { ...analyticsCalendar({ kind: cadence, date }, calendar, cadence).current, ...calendar };
}

export function reviewKey(cadence: AnalyticsInterval, period: Pick<ReviewPeriod, 'from' | 'until'>): ReviewKey {
  return [cadence, period.from, period.until];
}

export function validateReviewReflections(value: unknown): ReviewReflections {
  const fields = reviewObject(value);
  const result = { ...EMPTY_REFLECTIONS };
  for (const key of ['wins', 'challenges', 'improvements', 'priorities'] as const) {
    const text = fields[key];
    if (typeof text !== 'string' || text.length > REVIEW_TEXT_LIMIT) invalidReview();
    result[key] = text;
  }
  for (const key of ['productivity', 'energy'] as const) {
    const rating = fields[key];
    if (rating !== null && (!count(rating) || rating < 1 || rating > 5)) invalidReview();
    result[key] = rating;
  }
  return result;
}

function invalidReview(): never {
  throw new Error('Invalid review record in workspace.');
}

function reviewObject(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) invalidReview();
  return value as Record<string, unknown>;
}

function count(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

function seconds(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0;
}

function instant(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && Math.abs(value) <= 8.64e15;
}

function validateMetrics(value: unknown): ReviewMetrics {
  const snapshot = reviewObject(value);
  const habits = reviewObject(snapshot.habits);
  const routines = reviewObject(snapshot.routines);
  const coverage = reviewObject(snapshot.coverage);
  if (!count(snapshot.completedTasks) || !count(snapshot.carryoverTasks) ||
    !count(snapshot.plannedSeconds) || !seconds(snapshot.recordedSeconds) ||
    !count(habits.completed) || !count(habits.eligible) || habits.completed > habits.eligible ||
    habits.consistency !== (habits.eligible ? habits.completed / habits.eligible : null) ||
    !count(routines.complete) || !count(routines.incomplete) || !count(routines.interrupted) || !count(routines.terminal) ||
    routines.terminal !== routines.complete + routines.incomplete + routines.interrupted ||
    routines.completionRate !== (routines.terminal ? routines.complete / routines.terminal : null) ||
    !count(coverage.taskCompletionsWithoutDate) || !count(coverage.terminalRoutinesWithoutDate) ||
    !seconds(coverage.undatedTaskSeconds) || !seconds(coverage.undatedMeasuredSeconds)) invalidReview();
  return {
    completedTasks: snapshot.completedTasks, carryoverTasks: snapshot.carryoverTasks,
    plannedSeconds: snapshot.plannedSeconds, recordedSeconds: snapshot.recordedSeconds,
    habits: { completed: habits.completed, eligible: habits.eligible, consistency: habits.consistency as number | null },
    routines: { complete: routines.complete, incomplete: routines.incomplete, interrupted: routines.interrupted,
      terminal: routines.terminal, completionRate: routines.completionRate as number | null },
    coverage: { taskCompletionsWithoutDate: coverage.taskCompletionsWithoutDate,
      terminalRoutinesWithoutDate: coverage.terminalRoutinesWithoutDate,
      undatedTaskSeconds: coverage.undatedTaskSeconds, undatedMeasuredSeconds: coverage.undatedMeasuredSeconds },
  };
}

function validateRows(value: unknown, valid: (row: Record<string, unknown>) => boolean) {
  if (!Array.isArray(value) || !value.every((entry) => valid(reviewObject(entry)))) invalidReview();
  return value;
}

function validateDetails(value: unknown, cadence: Review['cadence'], period: ReviewPeriod): ReviewDetails {
  const details = reviewObject(value);
  const previous = reviewObject(details.previous);
  const calendar = analyticsCalendar({ kind: cadence, date: period.from }, period, cadence === 'monthly' ? 'weekly' : 'daily', period);
  if (previous.from !== calendar.previous.from || previous.until !== calendar.previous.until) invalidReview();
  const metrics = validateMetrics(previous.metrics);
  const workload = validateRows(details.workload, (row) => typeof row.from === 'string' && typeof row.until === 'string' &&
    count(row.plannedSeconds) && seconds(row.recordedSeconds) && count(row.completedTasks));
  if (workload.length !== calendar.buckets.length || calendar.buckets.some(({ from, until }, index) =>
    workload[index].from !== from || workload[index].until !== until)) invalidReview();
  const scheduled = reviewObject(details.scheduled);
  const estimates = reviewObject(details.estimates);
  const capacity = reviewObject(details.capacity);
  if (!count(capacity.occupiedSeconds) || !count(capacity.overlapSeconds) || capacity.overlapSeconds > capacity.occupiedSeconds ||
    !count(capacity.configuredDays) || (capacity.configuredDays ? !count(capacity.availableSeconds) : capacity.availableSeconds !== null)) invalidReview();
  if (!count(scheduled.total) || !count(scheduled.completed) || !count(scheduled.undated) ||
    scheduled.completed + scheduled.undated > scheduled.total ||
    !count(estimates.matched) || !seconds(estimates.estimatedSeconds) || !seconds(estimates.recordedSeconds) ||
    !count(estimates.underestimated) || !count(estimates.overestimated) ||
    estimates.underestimated + estimates.overestimated > estimates.matched ||
    (estimates.matched ? !seconds(estimates.meanErrorSeconds) : estimates.meanErrorSeconds !== null)) invalidReview();
  const activities = validateRows(details.activities, (row) =>
    (row.kind === 'task' || row.kind === 'habit' || row.kind === 'routine-step') && seconds(row.seconds));
  if (activities.length !== 3 || new Set(activities.map(({ kind }) => kind)).size !== 3) invalidReview();
  const projects = validateRows(details.projects, (row) => typeof row.name === 'string' && seconds(row.seconds) &&
    count(row.completedTasks) && count(row.completedMilestones) && (row.taskTotal === null ? row.openTasks === null :
      count(row.taskTotal) && count(row.openTasks) && row.openTasks + row.completedTasks <= row.taskTotal));
  const goals = validateRows(details.goals, (row) => typeof row.title === 'string' && typeof row.unit === 'string' &&
    typeof row.window === 'string' && typeof row.frozen === 'boolean' && seconds(row.target) &&
    (row.value === null || seconds(row.value)) && (row.completed === null || count(row.completed)) &&
    (row.eligible === null || count(row.eligible)));
  const unfinished = validateRows(details.unfinished, (row) => typeof row.title === 'string' && typeof row.topPriority === 'boolean' &&
    (row.dueDate === null || (typeof row.dueDate === 'string' && isHabitDate(row.dueDate))));
  if (!count(details.milestonesCompleted) || !count(details.unfinishedCount) ||
    unfinished.length !== Math.min(details.unfinishedCount, 20)) invalidReview();
  return { previous: { from: calendar.previous.from, until: calendar.previous.until, metrics }, workload,
    capacity: { occupiedSeconds: capacity.occupiedSeconds, overlapSeconds: capacity.overlapSeconds,
      configuredDays: capacity.configuredDays, availableSeconds: capacity.availableSeconds as number | null },
    scheduled: { total: scheduled.total, completed: scheduled.completed, undated: scheduled.undated },
    estimates: { matched: estimates.matched, estimatedSeconds: estimates.estimatedSeconds, recordedSeconds: estimates.recordedSeconds,
      meanErrorSeconds: estimates.meanErrorSeconds as number | null, underestimated: estimates.underestimated, overestimated: estimates.overestimated },
    activities, projects, goals, milestonesCompleted: details.milestonesCompleted, unfinished, unfinishedCount: details.unfinishedCount };
}

function validateSnapshot(value: unknown, cadence: Review['cadence'], period: ReviewPeriod): ReviewSnapshot {
  const snapshot = reviewObject(value);
  const { version, capturedAt } = snapshot;
  if ((version !== 1 && version !== 2) || !instant(capturedAt)) invalidReview();
  const metrics = validateMetrics(snapshot);
  return version === 1 ? { version, capturedAt, ...metrics }
    : { version, capturedAt, ...metrics, details: validateDetails(snapshot.details, cadence, period) };
}

export function validateReviews(value: unknown): Review[] {
  if (value === undefined) return [];
  if (!Array.isArray(value)) invalidReview();
  const keys = new Set<string>();
  return value.map((entry) => {
    const { cadence, state, revision, createdAt, updatedAt, finalizedAt, ...record } = reviewObject(entry);
    if ((cadence !== 'daily' && cadence !== 'weekly' && cadence !== 'monthly') ||
      (state !== 'draft' && state !== 'reopened' && state !== 'finalized') || typeof revision !== 'string' || !revision ||
      !instant(createdAt) || !instant(updatedAt) || updatedAt < createdAt ||
      (state === 'draft' ? finalizedAt !== null : !instant(finalizedAt) || finalizedAt < createdAt || finalizedAt > updatedAt)) invalidReview();
    const { from, until, start, end, zone, weekStart } = reviewObject(record.period);
    if (typeof from !== 'string' || typeof until !== 'string' || typeof zone !== 'string' ||
      (weekStart !== 0 && weekStart !== 1) || !instant(start) || !instant(end) || start >= end) invalidReview();
    // Validate nominal dates independently from the saved instants, which survive time zone rule updates.
    const nominal = resolveReviewPeriod(cadence, from, { zone: 'UTC', weekStart });
    new Intl.DateTimeFormat(undefined, { timeZone: zone });
    if (from !== nominal.from || until !== nominal.until ||
      Math.abs(start - nominal.start) > 86_400_000 || Math.abs(end - nominal.end) > 86_400_000) invalidReview();
    const period: ReviewPeriod = { from, until, start, end, zone, weekStart };
    const key = JSON.stringify(reviewKey(cadence, period));
    if (keys.has(key)) throw new Error('Duplicate review period in workspace.');
    keys.add(key);
    const snapshot = validateSnapshot(record.snapshot, cadence, period);
    if (snapshot.capturedAt < start || snapshot.capturedAt > updatedAt ||
      (instant(finalizedAt) && finalizedAt < end) ||
      (state === 'finalized' && (!instant(finalizedAt) || snapshot.capturedAt < end || snapshot.capturedAt > finalizedAt))) invalidReview();
    return { cadence, period, state, revision, createdAt, updatedAt, finalizedAt: finalizedAt as number | null,
      reflections: validateReviewReflections(record.reflections), snapshot };
  });
}

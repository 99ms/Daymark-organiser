import type { Review, ReviewKey, ReviewMetrics } from '../types/reviews.ts';
import { shiftHabitDate } from './habitSchedule.ts';

export const REVIEW_CADENCES = { daily: 'Daily', weekly: 'Weekly', monthly: 'Monthly' } as const;
export const REVIEW_STATES = { draft: 'Draft', reopened: 'Reopened', finalized: 'Finalized' } as const;
export const REVIEW_LIMITATIONS = 'Recorded work uses finalized timer sessions. Figures reflect the records, plans and assignments retained at capture. Earlier plans, estimates and classifications, exact past carryover, deleted activity and finalized Focus attribution are unavailable.';
export const REVIEW_RATINGS = ['Very low', 'Low', 'Moderate', 'High', 'Very high'];
const number = new Intl.NumberFormat(undefined, { maximumFractionDigits: 2 });
const percent = new Intl.NumberFormat(undefined, { style: 'percent', maximumFractionDigits: 1 });
export const reviewDuration = (seconds: number) => `${number.format(seconds / 60)} min`;

export function reviewRange(from: string, until: string) {
  return shiftHabitDate(from, 1) === until ? from : `${from} – ${shiftHabitDate(until, -1)}`;
}

export function reviewTitle([cadence, from, until]: ReviewKey) {
  return `${REVIEW_CADENCES[cadence]} · ${reviewRange(from, until)}`;
}

export function reviewCaptureTime(review: Review) {
  return new Intl.DateTimeFormat(undefined, { timeZone: review.period.zone, dateStyle: 'medium', timeStyle: 'short' })
    .format(review.snapshot.capturedAt);
}

export function reflectionLabels(cadence: Review['cadence']) {
  return [
    ['wins', cadence === 'monthly' ? 'Accomplishments' : 'Wins'],
    ['challenges', 'Challenges'],
    ['improvements', cadence === 'weekly' ? 'Lessons' : 'Improvement opportunities'],
    ['priorities', { daily: 'Tomorrow’s priorities', weekly: 'Next-week priorities', monthly: 'Next-month priorities' }[cadence]],
  ] as const;
}

export function reviewSummary(metrics: ReviewMetrics) {
  const { completedTasks, carryoverTasks, plannedSeconds, recordedSeconds, habits, routines } = metrics;
  return [
    { label: 'Completed tasks', value: String(completedTasks) },
    { label: 'Planned work', value: reviewDuration(plannedSeconds) },
    { label: 'Recorded work', value: reviewDuration(recordedSeconds) },
    { label: 'Habit consistency', value: habits.consistency === null ? 'Unavailable' : percent.format(habits.consistency),
      note: `${habits.completed} of ${habits.eligible} closed opportunities` },
    { label: 'Routine outcomes', value: routines.completionRate === null ? 'Unavailable' : percent.format(routines.completionRate),
      note: `${routines.complete} of ${routines.terminal} completed · ${routines.incomplete} incomplete · ${routines.interrupted} interrupted` },
    { label: 'Retained carryover', value: String(carryoverTasks), note: 'Open tasks due before this period' },
  ];
}

export function reviewCoverage(metrics: ReviewMetrics) {
  const coverage = metrics.coverage;
  return `Excluded from dated totals across the workspace: ${coverage.taskCompletionsWithoutDate} undated task completions, ${coverage.terminalRoutinesWithoutDate} undated routine outcomes, ${reviewDuration(coverage.undatedTaskSeconds)} undated task work and ${reviewDuration(coverage.undatedMeasuredSeconds)} undated habit or routine work.`;
}

export function reviewDetailSections(review: Review) {
  if (review.snapshot.version === 1) return [];
  const { previous, workload, capacity, scheduled, estimates, activities, projects, goals, milestonesCompleted, unfinished, unfinishedCount } = review.snapshot.details;
  const comparison = reviewSummary(previous.metrics).filter(({ label }) => label !== 'Retained carryover');
  const current = reviewSummary(review.snapshot);
  const completion = scheduled.total && !scheduled.undated ? percent.format(scheduled.completed / scheduled.total) : 'Unavailable';
  return [
    { title: 'Previous ' + { daily: 'day', weekly: 'week', monthly: 'month' }[review.cadence],
      note: `${reviewRange(previous.from, previous.until)} · Captured from the same retained workspace${review.snapshot.capturedAt < review.period.end ? ' · The selected period was still open at capture' : ''}.`,
      rows: comparison.map(({ label, value, note }, index) => [label, `${value} previous · ${current[index].value} selected`,
        note ? `Previous: ${note} · Selected: ${current[index].note}` : '']) },
    { title: 'Workload distribution', note: 'Planned work uses retained scheduled blocks. Recorded work uses dated finalized sessions.',
      rows: workload.map((row) => [reviewRange(row.from, row.until),
        `${reviewDuration(row.plannedSeconds)} planned · ${reviewDuration(row.recordedSeconds)} recorded`, `${row.completedTasks} completed tasks`]) },
    { title: 'Schedule and capacity', rows: [
      ['Calendar occupancy', reviewDuration(capacity.occupiedSeconds), `${reviewDuration(capacity.overlapSeconds)} overlapped`],
      ['Configured availability', capacity.availableSeconds === null ? 'Unavailable' : reviewDuration(capacity.availableSeconds),
        `${capacity.configuredDays} days configured in the selected period`],
    ] },
    { title: 'Task completion and estimates',
      note: 'Estimate comparisons use retained current estimates and finalized lifetime work for matched completed or due tasks.',
      rows: [
        ['Scheduled completion', completion, `${scheduled.completed} dated completions by period end of ${scheduled.total} scheduled · ${scheduled.undated} undated`],
        ['Matched estimates', String(estimates.matched), estimates.matched
          ? `${reviewDuration(estimates.estimatedSeconds)} estimated · ${reviewDuration(estimates.recordedSeconds)} recorded` : 'No matched tasks with positive estimated and recorded work'],
        ['Mean absolute estimate error', estimates.meanErrorSeconds === null ? 'Unavailable' : reviewDuration(estimates.meanErrorSeconds),
          `${estimates.underestimated} underestimated · ${estimates.overestimated} overestimated`],
      ] },
    { title: 'Time by activity', rows: activities.map(({ kind, seconds }) =>
      [{ task: 'Tasks', habit: 'Habits', 'routine-step': 'Routine steps' }[kind], reviewDuration(seconds), '']) },
    { title: 'Project progress and time', note: 'Uses project assignments retained at capture.',
      rows: projects.map((project) => [project.name, reviewDuration(project.seconds),
        project.taskTotal === null ? '' : `${project.completedTasks} task completions · ${project.completedMilestones} project milestones completed · ${project.openTasks} of ${project.taskTotal} retained tasks open`]) },
    { title: 'Goals and milestones',
      note: `${milestonesCompleted} project and goal milestones completed in the selected period. Open goal observations reflect their own goal windows at capture.`,
      rows: goals.map((goal) => [goal.title, `${goal.value === null ? 'Unavailable' : number.format(goal.value)} / ${number.format(goal.target)} ${goal.unit}`,
        [goal.frozen ? 'Frozen result' : 'Progress at capture', goal.window,
          goal.eligible === null ? '' : `${goal.completed ?? 0} of ${goal.eligible} eligible`].filter(Boolean).join(' · ')]) },
    { title: 'Unfinished priorities', note: `${unfinishedCount} open top priorities or tasks due by period end at capture${unfinishedCount > unfinished.length ? ` · Showing ${unfinished.length}` : ''}.`,
      rows: unfinished.map((item) => [item.title, item.dueDate ? `Due ${item.dueDate}` : 'Unscheduled', item.topPriority ? 'Top priority' : '']) },
  ];
}

export function priorityLines(text: string) {
  return text.split(/\r?\n/).map((line) => line.trim().replace(/^(?:[-*+]\s+|\d+[.)]\s+)(?:\[[ xX]\]\s+)?/, ''))
    .filter(Boolean);
}

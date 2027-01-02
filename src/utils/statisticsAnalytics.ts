import type { GoalSummary, Task } from '../types/index.ts';
import type { AnalyticsPeriod } from './analyticsCalendar.ts';
import { analyticsInstant } from './analyticsTime.ts';
import { shiftHabitDate } from './habitSchedule.ts';
import { indexTrackedSessions } from './plannerTracking.ts';
import { goalDate } from './goalTracking.ts';

export const trailingStatisticsRange = (today: string, days: 7 | 30 | 90) =>
  ({ kind: 'custom' as const, from: shiftHabitDate(today, 1 - days), through: today });

export function recordedTaskStreaks(tasks: readonly Task[], zone: string, today: string) {
  const dates = new Set<string>();
  for (const task of tasks) {
    const time = analyticsInstant(task.completedAt);
    if (!task.completed || task.recurrenceSkipped || !Number.isFinite(time)) continue;
    const date = goalDate(time, zone);
    if (date <= today) dates.add(date);
  }
  let previous = '';
  let streak = 0;
  let best = 0;
  for (const date of [...dates].sort()) {
    streak = previous && shiftHabitDate(previous, 1) === date ? streak + 1 : 1;
    best = Math.max(best, streak);
    previous = date;
  }
  const activeToday = dates.has(today);
  const current = activeToday || previous === shiftHabitDate(today, -1) ? streak : 0;
  return { current, best, activeToday };
}

export function estimationRows(tasks: readonly Task[], period: AnalyticsPeriod, now: number) {
  return tasks.flatMap((task) => {
    if (task.recurrenceSkipped || !Number.isFinite(task.duration) || task.duration! <= 0) return [];
    const completedAt = analyticsInstant(task.completedAt);
    if (task.completed ? !(completedAt >= period.start && completedAt < period.end && completedAt <= now)
      : task.dueDate < period.from || task.dueDate >= period.until) return [];
    const recorded = indexTrackedSessions(task).finalized;
    if (recorded <= 0) return []; // Older imports can initialize an untracked task's aggregate to zero.
    const estimated = task.duration! * 60;
    const difference = recorded - estimated;
    return [{ task, recorded, estimated, difference, percent: difference / estimated * 100 }];
  });
}

export function estimationSummary(rows: ReturnType<typeof estimationRows>) {
  const totals = rows.reduce((result, row) => {
    result.estimated += row.estimated;
    result.recorded += row.recorded;
    result.absolute += Math.abs(row.difference);
    result.under += Number(row.difference > 0);
    result.over += Number(row.difference < 0);
    return result;
  }, { estimated: 0, recorded: 0, absolute: 0, under: 0, over: 0 });
  return { ...totals, count: rows.length, meanError: rows.length ? totals.absolute / rows.length : null,
    weightedError: totals.estimated ? totals.absolute / totals.estimated * 100 : null };
}

export function frozenGoalObservation(summary: GoalSummary) {
  return { value: summary.unavailable ? null : summary.value, achieved: summary.unavailable ? null : summary.achieved };
}

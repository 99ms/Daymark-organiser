import type { Goal, Project, Task } from '../types/index.ts';
import type { HabitDefinition, HabitEntry, HabitPause, HabitVersion } from '../types/habits.ts';
import type { MeasuredSession } from '../types/measuredTime.ts';
import type { RoutineDefinition, RoutineRun } from '../types/routines.ts';
import type { AnalyticsPeriod } from './analyticsCalendar.ts';
import { isRetainedCarryover } from './analytics.ts';
import { analyticsInstant } from './analyticsTime.ts';
import { goalDate } from './goalTracking.ts';
import { habitConsistency, habitRate, type HabitCounts } from './habitConsistency.ts';
import { shiftHabitDate } from './habitSchedule.ts';

export interface ActivitySources {
  tasks: readonly Task[];
  habits: readonly HabitDefinition[];
  habitVersions: readonly HabitVersion[];
  habitPauses: readonly HabitPause[];
  habitEntries: readonly HabitEntry[];
  routineRuns: readonly RoutineRun[];
  routines: readonly RoutineDefinition[];
  measuredSessions: readonly MeasuredSession[];
  projects: readonly Project[];
  goals: readonly Goal[];
}

export interface ActivityQuery { current: AnalyticsPeriod; previous: AnalyticsPeriod; buckets: readonly AnalyticsPeriod[]; now: number; zone: string }

export interface ActivityPeriod {
  period: AnalyticsPeriod;
  completed: number;
  onTime: number;
  late: number;
  scheduled: number;
  overdue: number;
  carryover: number;
  byPriority: Map<string, number>;
  byCategory: Map<string | null, number>;
  byProject: Map<string | null, number>;
  habit: { eligible: number; completed: number; partial: number; consistency: number | null; dailyStreak: number; weeklyStreak: number };
  routines: { complete: number; incomplete: number; interrupted: number; required: number; requiredCompleted: number; estimatedSeconds: number | null; measuredSeconds: number; skippedSteps: Map<string, number>; skippedStepNames: Map<string, string> };
}

const emptyMap = <K>() => new Map<K, number>();
function completionDate(task: Task, zone: string, now: number) {
  const instant = analyticsInstant(task.completedAt);
  return task.completed && Number.isFinite(instant) && instant <= now ? goalDate(instant, zone) : undefined;
}
function makePeriod(period: AnalyticsPeriod): ActivityPeriod {
  return { period, completed: 0, onTime: 0, late: 0, scheduled: 0, overdue: 0, carryover: 0,
    byPriority: emptyMap(), byCategory: emptyMap(), byProject: emptyMap(),
    habit: { eligible: 0, completed: 0, partial: 0, consistency: null, dailyStreak: 0, weeklyStreak: 0 },
    routines: { complete: 0, incomplete: 0, interrupted: 0, required: 0, requiredCompleted: 0, estimatedSeconds: null, measuredSeconds: 0, skippedSteps: emptyMap(), skippedStepNames: new Map() } };
}
function add(map: Map<string | null, number>, key: string | null | undefined, value = 1) { map.set(key ?? null, (map.get(key ?? null) ?? 0) + value); }

/** Pure activity report. Current assignments are used for dimensions, while retained timestamps drive trends. */
export function calculateActivityAnalytics(sources: ActivitySources, query: ActivityQuery) {
  const summaries = [makePeriod(query.previous), makePeriod(query.current)];
  const buckets = query.buckets.map(makePeriod);
  const allPeriods = [...summaries, ...buckets];
  const versions = new Map<string, HabitVersion[]>();
  for (const version of sources.habitVersions) (versions.get(version.habitId) ?? (versions.set(version.habitId, []), versions.get(version.habitId)!)).push(version);
  const pauses = new Map<string, HabitPause[]>();
  for (const pause of sources.habitPauses) (pauses.get(pause.habitId) ?? (pauses.set(pause.habitId, []), pauses.get(pause.habitId)!)).push(pause);
  const entries = new Map<string, HabitEntry[]>();
  for (const entry of sources.habitEntries) (entries.get(entry.habitId) ?? (entries.set(entry.habitId, []), entries.get(entry.habitId)!)).push(entry);
  const assign = (date: string, fn: (row: ActivityPeriod) => void) => {
    const summary = date >= query.current.from ? summaries[1] : summaries[0];
    if (date >= summary.period.from && date < summary.period.until) fn(summary);
    let low = 0;
    let high = buckets.length;
    while (low < high) {
      const mid = (low + high) >>> 1;
      if (buckets[mid].period.until <= date) low = mid + 1;
      else high = mid;
    }
    if (low < buckets.length && date >= buckets[low].period.from) fn(buckets[low]);
  };
  let tasksWithReliableDue = 0;
  let measuredCompletedRuns = 0;
  let completedRunEstimate = 0;
  let completedRunMeasured = 0;
  const today = goalDate(query.now, query.zone);
  const wallTime = new Intl.DateTimeFormat('en-GB', { timeZone: query.zone, hourCycle: 'h23',
    hour: '2-digit', minute: '2-digit', second: '2-digit', fractionalSecondDigits: 3 });
  const pastDue = (task: Task, date: string, instant: number) => task.dueDate < date
    || (task.dueDate === date && !!task.dueTime && wallTime.format(instant) > task.dueTime + ':00.000');
  for (const task of sources.tasks) {
    if (task.recurrenceSkipped) continue;
    const date = completionDate(task, query.zone, query.now);
    const overdue = !task.completed && !!task.dueDate && pastDue(task, today, query.now);
    if (date) assign(date, (row) => {
      row.completed++;
      if (task.dueDate) {
        if (row === summaries[1]) tasksWithReliableDue++;
        const completed = analyticsInstant(task.completedAt);
        if (pastDue(task, date, completed)) row.late++; else row.onTime++;
      }
      add(row.byPriority, task.priorityId); add(row.byCategory, task.categoryId); add(row.byProject, task.projectId);
    });
    if (task.dueDate) {
      const dueDate = task.dueDate;
      assign(dueDate, (row) => { row.scheduled++; if (overdue && row !== summaries[1]) row.overdue++; });
    }
    if (overdue) summaries[1].overdue++;
    if (isRetainedCarryover(task, query.current.from)) summaries[1].carryover++;
  }
  const habitThrough = shiftHabitDate(query.current.until, -1);
  const addHabit = (row: ActivityPeriod, counts: HabitCounts) => {
    row.habit.eligible += counts.eligible;
    row.habit.completed += counts.completed;
    row.habit.partial += counts.partial;
  };
  for (const habit of sources.habits) {
    const result = habitConsistency(habit, versions.get(habit.id) ?? [], pauses.get(habit.id) ?? [], entries.get(habit.id) ?? [],
      goalDate(query.now, habit.timezone), shiftHabitDate(query.previous.from, -6), habitThrough, query.current.from);
    for (const opportunity of result.opportunities) assign(opportunity.date, (row) => addHabit(row, opportunity));
    summaries[1].habit.dailyStreak = Math.max(summaries[1].habit.dailyStreak, result.streaks.days.longest);
    summaries[1].habit.weeklyStreak = Math.max(summaries[1].habit.weeklyStreak, result.streaks.weeks.longest);
  }
  for (const row of allPeriods) row.habit.consistency = habitRate(row.habit);
  const measuredByRun = new Map<string, number>();
  const sessionIds = new Set<string>();
  for (const session of sources.measuredSessions) {
    if (sessionIds.has(session.id)) continue;
    sessionIds.add(session.id);
    if (session.owner.kind !== 'routine-step') continue;
    const { runId } = session.owner;
    measuredByRun.set(runId, (measuredByRun.get(runId) ?? 0) + session.durationSeconds);
  }
  const seenRuns = new Set<string>();
  for (const run of sources.routineRuns) {
    if (run.status === 'running' || run.status === 'paused' || seenRuns.has(run.id)) continue;
    seenRuns.add(run.id);
    const end = analyticsInstant(run.endedAt);
    if (!Number.isFinite(end) || end > query.now) continue;
    const date = goalDate(end, query.zone);
    const rows: ActivityPeriod[] = [];
    assign(date, (row) => rows.push(row));
    if (!rows.length) continue;
    for (const row of rows) row.routines[run.status]++;
    const required = run.template.steps.filter((step) => step.required);
    const requiredCompleted = required.filter((step) => run.outcomes.some((outcome) => outcome.stepId === step.id && outcome.status === 'complete')).length;
    const estimate = run.template.steps.reduce((sum, step) => sum + (step.estimatedSeconds ?? 0), 0);
    const measured = measuredByRun.get(run.id) ?? 0;
    if (rows.includes(summaries[1]) && run.status === 'complete' && estimate > 0 && measured > 0) {
      measuredCompletedRuns++;
      completedRunEstimate += estimate;
      completedRunMeasured += measured;
    }
    for (const row of rows) {
      row.routines.required += required.length; row.routines.requiredCompleted += requiredCompleted;
      if (estimate > 0) row.routines.estimatedSeconds = (row.routines.estimatedSeconds ?? 0) + estimate;
      row.routines.measuredSeconds += measured;
      for (const { stepId } of run.outcomes.filter(({ status }) => status === 'skipped')) {
        row.routines.skippedSteps.set(stepId, (row.routines.skippedSteps.get(stepId) ?? 0) + 1);
        const step = run.template.steps.find(({ id }) => id === stepId);
        if (step && !row.routines.skippedStepNames.has(stepId)) row.routines.skippedStepNames.set(stepId, step.name);
      }
    }
  }
  const current = summaries[1];
  const previous = summaries[0];
  const rate = (done: number, total: number) => total ? done / total : null;
  const completionChange = current.completed - previous.completed;
  const habitChange = current.habit.consistency === null || previous.habit.consistency === null ? null : current.habit.consistency - previous.habit.consistency;
  const insights: { text: string; metric: string; sampleSize: number; period: string }[] = [];
  if (tasksWithReliableDue >= 3 && current.late > current.onTime) insights.push({ text: 'More completed tasks were late than on time.', metric: `${current.late} late vs ${current.onTime} on time`, sampleSize: tasksWithReliableDue, period: `${current.period.from}–${shiftHabitDate(current.period.until, -1)}` });
  const habitImprovement = current.habit.completed * previous.habit.eligible - previous.habit.completed * current.habit.eligible;
  if (current.habit.eligible >= 5 && habitChange !== null && habitImprovement * 10 > current.habit.eligible * previous.habit.eligible) insights.push({ text: 'Habit consistency improved compared with the previous period.', metric: `${(current.habit.consistency! * 100).toFixed(0)}% (${(habitChange * 100).toFixed(0)} percentage points)`, sampleSize: current.habit.eligible, period: `${current.period.from}–${shiftHabitDate(current.period.until, -1)}` });
  if (measuredCompletedRuns >= 3 && completedRunMeasured * 5 > completedRunEstimate * 6) insights.push({ text: 'Measured time exceeded saved step estimates across matched completed runs.', metric: `${Math.round(completedRunMeasured / 60)} recorded minutes vs ${Math.round(completedRunEstimate / 60)} estimated`, sampleSize: measuredCompletedRuns, period: `${current.period.from}–${shiftHabitDate(current.period.until, -1)}` });
  if (!insights.length) insights.push({ text: 'There is not enough reliable activity data for a supported insight yet.', metric: `Completed tasks: ${current.completed}, habit opportunities: ${current.habit.eligible}`, sampleSize: 0, period: `${current.period.from}–${shiftHabitDate(current.period.until, -1)}` });
  const routineRate = ({ routines }: ActivityPeriod) => rate(routines.complete, routines.complete + routines.incomplete + routines.interrupted);
  const currentRoutineRate = routineRate(current);
  const previousRoutineRate = routineRate(previous);
  return { current, previous, buckets, currentRoutineRate, previousRoutineRate,
    comparisons: { completedTasks: completionChange, habitConsistency: habitChange,
      routineCompletionRate: currentRoutineRate === null || previousRoutineRate === null ? null : currentRoutineRate - previousRoutineRate }, insights,
    goals: sources.goals.map((goal) => ({ id: goal.id, title: goal.title, current: goal.currentCount, target: goal.targetCount, archived: !!goal.archivedAt, frozen: (goal.history ?? []).filter(({ period }) => period.end !== null && period.end <= query.now).length })),
    limitations: { focus: 'Finalized Focus provenance is unavailable in IndexedDB v8; only explicitly attributable current work is reportable.', historicalPlans: 'Completion, estimate, classification and rescheduling history reflects retained current records, not immutable past snapshots.' } };
}

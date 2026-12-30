import type { ActiveTimerState, Goal, GoalSummary, Project, Task, TimeBlock, Weekday, WeeklyAvailability } from '../types/index.ts';
import type { HabitCredit, HabitDefinition, HabitEntry, HabitPause, HabitVersion } from '../types/habits.ts';
import type { MeasuredSession } from '../types/measuredTime.ts';
import type { RoutineRun } from '../types/routines.ts';
import { analyticsCalendar, type AnalyticsCalendar, type AnalyticsInterval, type AnalyticsPeriod,
  type AnalyticsSelection } from './analyticsCalendar.ts';
import { analyticsInstant, analyticsTime, indexAnalyticsTime } from './analyticsTime.ts';
import type { FocusWorkflow } from './focusWorkflow.ts';
import { goalDate } from './goalTracking.ts';
import { habitConsistency, habitRate, type HabitCounts } from './habitConsistency.ts';
import { isHabitDate, resolveHabitVersion, shiftHabitDate } from './habitSchedule.ts';
import { measureSchedule } from './plannerSchedule.ts';
import { blockAssociation } from './timeBlocks.ts';

export interface AnalyticsSources {
  tasks: readonly Task[];
  timeBlocks: readonly TimeBlock[];
  projects: readonly Project[];
  goals: readonly Goal[];
  habits: readonly HabitDefinition[];
  habitVersions: readonly HabitVersion[];
  habitPauses: readonly HabitPause[];
  habitEntries: readonly HabitEntry[];
  habitCredits: readonly HabitCredit[];
  routineRuns: readonly RoutineRun[];
  measuredSessions: readonly MeasuredSession[];
  weeklyAvailability?: WeeklyAvailability;
  activeTimer?: ActiveTimerState | null;
  focus?: FocusWorkflow | null;
}

export interface AnalyticsQuery extends AnalyticsCalendar {
  selection: AnalyticsSelection;
  interval: AnalyticsInterval;
  pinnedPeriod?: AnalyticsPeriod;
  /** Capture time of the snapshot. Also caps provisional work and completion observations. */
  now: number;
  /** Time-only consumers can omit habit entry reads and the opportunity calculation. */
  includeHabitConsistency?: boolean;
}

function groupBy<T, K>(items: readonly T[], keyOf: (item: T) => K) {
  const index = new Map<K, T[]>();
  for (const item of items) {
    const key = keyOf(item);
    const rows = index.get(key);
    if (rows) rows.push(item);
    else index.set(key, [item]);
  }
  return index;
}

function bucketAt(periods: readonly AnalyticsPeriod[], date: string) {
  let low = 0;
  let high = periods.length;
  while (low < high) {
    const mid = (low + high) >>> 1;
    if (periods[mid].until <= date) low = mid + 1;
    else high = mid;
  }
  return low < periods.length && periods[low].from <= date ? low : -1;
}

function emptyBucket() {
  return {
    tasks: { scheduled: 0, completed: 0, scheduledCompletedByEnd: 0, scheduledCompletionsWithoutDate: 0 },
    estimates: { estimatedTasks: 0, missingEstimates: 0, estimatedSeconds: 0, comparedTasks: 0,
      comparedEstimateSeconds: 0, comparedRecordedSeconds: 0 },
    habits: { completed: 0, eligible: 0, partial: 0 } satisfies HabitCounts,
    durationCredits: { manualAddedSeconds: 0, manualCorrections: 0, routineAddedSeconds: 0, routineReversals: 0 },
    routines: { complete: 0, incomplete: 0, interrupted: 0 },
    milestonesCompleted: 0,
    frozenGoalResults: [] as { goalId: string; summary: GoalSummary }[],
  };
}

/** Calculates from one consistent, read-only snapshot. No clock, storage, or rendering side effects. */
export function calculateAnalytics(sources: AnalyticsSources, query: AnalyticsQuery) {
  if (!Number.isFinite(query.now)) throw new RangeError('Analytics requires a valid capture time.');
  const calendar = analyticsCalendar(query.selection, query, query.interval, query.pinnedPeriod);
  const tasks = new Map(sources.tasks.map((task) => [task.id, task]));
  const habits = new Map(sources.habits.map((habit) => [habit.id, habit]));
  const versions = groupBy(sources.habitVersions, ({ habitId }) => habitId);
  const pauses = groupBy(sources.habitPauses, ({ habitId }) => habitId);
  const blocks = sources.timeBlocks.filter((block) => !block.deleted && isHabitDate(block.localDate));
  const blocksByDate = groupBy(blocks, ({ localDate }) => localDate);
  const blockIndex = new Map(blocks.map((block) => [block.id, block]));
  const datedFrom = calendar.previous.from;
  const datedUntil = calendar.current.until;
  const habitFrom = shiftHabitDate(datedFrom, -6);
  const entries = groupBy(sources.habitEntries.filter(({ localDate }) =>
    localDate >= habitFrom && localDate < datedUntil), ({ habitId }) => habitId);
  const timeIndex = indexAnalyticsTime(tasks, habits, sources.measuredSessions, sources.activeTimer ?? null,
    sources.focus ?? null, query.now);
  const summaries = [calendar.previous, calendar.current];
  const summaryStats = summaries.map(emptyBucket);
  const bucketStats = calendar.buckets.map(emptyBucket);
  function update(date: string, apply: (stats: ReturnType<typeof emptyBucket>, period: AnalyticsPeriod) => void) {
    const summary = bucketAt(summaries, date);
    if (summary < 0) return;
    apply(summaryStats[summary], summaries[summary]);
    const bucket = bucketAt(calendar.buckets, date);
    if (bucket >= 0) apply(bucketStats[bucket], calendar.buckets[bucket]);
  }
  function dateOf(timestamp?: string) {
    const instant = analyticsInstant(timestamp);
    return Number.isFinite(instant) && instant <= query.now ? goalDate(instant, query.zone) : undefined;
  }

  let taskCompletionsWithoutDate = 0;
  for (const task of tasks.values()) {
    if (task.recurrenceSkipped) continue;
    const completion = task.completed ? analyticsInstant(task.completedAt) : NaN;
    if (task.completed && !Number.isFinite(completion)) taskCompletionsWithoutDate++;
    const date = task.completed ? dateOf(task.completedAt) : undefined;
    if (date) update(date, ({ tasks }) => tasks.completed++);
    if (!isHabitDate(task.dueDate)) continue;
    const recorded = timeIndex.taskTotals.get(task.id) ?? null;
    update(task.dueDate, ({ tasks, estimates }, period) => {
      tasks.scheduled++;
      if (task.completed && !Number.isFinite(completion)) tasks.scheduledCompletionsWithoutDate++;
      if (completion < period.end && completion <= query.now) tasks.scheduledCompletedByEnd++;
      if (task.duration === undefined || !Number.isFinite(task.duration) || task.duration < 0) {
        estimates.missingEstimates++;
        return;
      }
      estimates.estimatedTasks++;
      estimates.estimatedSeconds += task.duration * 60;
      if (recorded !== null) {
        estimates.comparedTasks++;
        estimates.comparedEstimateSeconds += task.duration * 60;
        estimates.comparedRecordedSeconds += recorded;
      }
    });
  }

  const habitThrough = shiftHabitDate(datedUntil, -1);
  for (const habit of query.includeHabitConsistency === false ? [] : habits.values()) {
    const today = goalDate(query.now, habit.timezone);
    const { opportunities } = habitConsistency(habit, versions.get(habit.id) ?? [], pauses.get(habit.id) ?? [],
      entries.get(habit.id) ?? [], today, habitFrom, habitThrough);
    for (const { date, completed, eligible, partial } of opportunities) {
      update(date, ({ habits }) => {
        habits.completed += completed;
        habits.eligible += eligible;
        habits.partial += partial;
      });
    }
  }
  const creditIds = new Set<string>();
  for (const credit of sources.habitCredits) {
    if (credit.measuredSessionId || credit.localDate < datedFrom || credit.localDate >= datedUntil || creditIds.has(credit.id) ||
      !habits.has(credit.habitId) || analyticsInstant(credit.createdAt) > query.now ||
      resolveHabitVersion(versions.get(credit.habitId) ?? [], credit.localDate)?.measurement.kind !== 'duration') continue;
    creditIds.add(credit.id);
    update(credit.localDate, ({ durationCredits }) => {
      if (credit.routine) {
        if (credit.kind === 'add') durationCredits.routineAddedSeconds += credit.value;
        else if (credit.kind === 'reverse') durationCredits.routineReversals++;
      } else if (credit.kind === 'add') durationCredits.manualAddedSeconds += credit.value;
      else if (credit.kind === 'set' || credit.kind === 'reverse') durationCredits.manualCorrections++;
    });
  }

  const runIds = new Set<string>();
  let terminalRoutinesWithoutDate = 0;
  for (const run of sources.routineRuns) {
    const { status } = run;
    if (status === 'running' || status === 'paused' || runIds.has(run.id)) continue;
    runIds.add(run.id);
    if (!Number.isFinite(analyticsInstant(run.endedAt))) terminalRoutinesWithoutDate++;
    const date = dateOf(run.endedAt);
    if (date) update(date, ({ routines }) => routines[status]++);
  }
  for (const owner of [...sources.projects, ...sources.goals]) {
    for (const milestone of owner.milestones ?? []) {
      const date = milestone.completed ? dateOf(milestone.completedAt) : undefined;
      if (date) update(date, (stats) => stats.milestonesCompleted++);
    }
  }
  for (const goal of sources.goals) {
    for (const summary of goal.history ?? []) {
      const end = summary.period.end;
      if (end !== null && Number.isFinite(end) && end <= query.now) {
        update(goalDate(end - 1, query.zone), ({ frozenGoalResults }) => frozenGoalResults.push({ goalId: goal.id, summary }));
      }
    }
  }

  // Each selected date is evaluated once. Scheduled wall minutes stay separate from elapsed time.
  const dailyPlan = new Map<string, ReturnType<typeof measureSchedule>>();
  function report(period: AnalyticsPeriod, stats: ReturnType<typeof emptyBucket>,
    time: ReturnType<typeof analyticsTime>[number]) {
    let workSeconds = 0;
    let reservedSeconds = 0;
    let occupiedSeconds = 0;
    let knownAvailabilitySeconds = 0;
    let knownAvailabilityDays = 0;
    let overlappingSeconds = 0;
    const plannedBlocks: TimeBlock[] = [];
    for (let date = period.from; date < period.until; date = shiftHabitDate(date, 1)) {
      const dayBlocks = blocksByDate.get(date) ?? [];
      plannedBlocks.push(...dayBlocks);
      let plan = dailyPlan.get(date);
      if (!plan) {
        const weekday = String(new Date(date + 'T00:00:00Z').getUTCDay()) as Weekday;
        plan = measureSchedule(dayBlocks, sources.weeklyAvailability?.[weekday]);
        dailyPlan.set(date, plan);
      }
      workSeconds += 60 * (plan.task + plan.general);
      reservedSeconds += 60 * plan.calendarReserved;
      occupiedSeconds += 60 * plan.occupied;
      overlappingSeconds += 60 * plan.overlapping;
      if (plan.available !== null) {
        knownAvailabilityDays++;
        knownAvailabilitySeconds += 60 * plan.available;
      }
    }
    const plannedIds = new Set(plannedBlocks.map(({ id }) => id));
    const blockIds = new Set([...plannedIds, ...time.byBlock.keys()]);
    const byBlock = [...blockIds].map((id) => {
      const block = blockIndex.get(id);
      const actual = time.byBlock.get(id);
      const plannedSeconds = block && plannedIds.has(id) ? (block.endMinute - block.startMinute) * 60 : null;
      const finalizedSeconds = actual?.finalizedSeconds ?? 0;
      return { id, plannedSeconds, currentAssociation: block ? blockAssociation(block) ?? null : null,
        planStatus: !block ? 'missing' as const : plannedSeconds === null ? 'outside-range' as const : 'in-range' as const,
        finalizedSeconds, provisionalSeconds: actual?.provisionalSeconds ?? 0,
        finalizedDifferenceSeconds: plannedSeconds === null ? null : finalizedSeconds - plannedSeconds };
    });
    const terminal = stats.routines.complete + stats.routines.incomplete + stats.routines.interrupted;
    return { period, time,
      plan: { workSeconds, reservedSeconds, occupiedSeconds, overlappingSeconds, knownAvailabilityDays,
        knownAvailabilitySeconds: knownAvailabilityDays ? knownAvailabilitySeconds : null,
        finalizedWorkDifferenceSeconds: time.finalizedSeconds - workSeconds, byBlock },
      tasks: { ...stats.tasks, completionRate: stats.tasks.scheduled && !stats.tasks.scheduledCompletionsWithoutDate
        ? stats.tasks.scheduledCompletedByEnd / stats.tasks.scheduled : null },
      estimates: { ...stats.estimates, estimatedSeconds: stats.estimates.estimatedTasks ? stats.estimates.estimatedSeconds : null,
        comparedEstimateSeconds: stats.estimates.comparedTasks ? stats.estimates.comparedEstimateSeconds : null,
        comparedRecordedSeconds: stats.estimates.comparedTasks ? stats.estimates.comparedRecordedSeconds : null },
      habits: { ...stats.habits, consistency: habitRate(stats.habits), durationCredits: stats.durationCredits },
      routines: { ...stats.routines, terminal, completionRate: terminal ? stats.routines.complete / terminal : null },
      milestonesCompleted: stats.milestonesCompleted, frozenGoalResults: stats.frozenGoalResults,
    };
  }
  const summaryTime = analyticsTime(timeIndex, summaries);
  const bucketTime = analyticsTime(timeIndex, calendar.buckets);
  const previous = report(summaries[0], summaryStats[0], summaryTime[0]);
  const current = report(summaries[1], summaryStats[1], summaryTime[1]);
  function difference(value: number | null, earlier: number | null) {
    return value === null || earlier === null ? null : value - earlier;
  }
  return {
    current, previous,
    comparison: { finalizedSeconds: current.time.finalizedSeconds - previous.time.finalizedSeconds,
      plannedWorkSeconds: current.plan.workSeconds - previous.plan.workSeconds,
      completedTasks: current.tasks.completed - previous.tasks.completed,
      taskCompletionRate: difference(current.tasks.completionRate, previous.tasks.completionRate),
      habitConsistency: difference(current.habits.consistency, previous.habits.consistency),
      routineCompletionRate: difference(current.routines.completionRate, previous.routines.completionRate),
    },
    buckets: calendar.buckets.map((period, index) => report(period, bucketStats[index], bucketTime[index])),
    coverage: { taskCompletionsWithoutDate, terminalRoutinesWithoutDate,
      undatedTaskSeconds: timeIndex.undatedTaskSeconds, undatedMeasuredSeconds: timeIndex.undatedMeasuredSeconds },
  };
}

export function isRetainedCarryover(task: Task, from: string) {
  return !task.recurrenceSkipped && !task.completed && !!task.dueDate && task.dueDate < from;
}

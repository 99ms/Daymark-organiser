import type { Goal, GoalMethod, GoalSummary, TimerSession } from '../types/index.ts';
import type { HabitData } from '../types/habits.ts';
import type { MeasuredSession } from '../types/measuredTime.ts';
import type { RoutineData } from '../types/routines.ts';
import type { GoalSources } from './goalTracking.ts';
import { habitConsistency } from './habitConsistency.ts';
import { habitDate, habitDayBounds, habitDayEligibility, habitQualification, resolveHabitVersion, shiftHabitDate } from './habitSchedule.ts';
import { focusTimerEnd } from './focusWorkflow.ts';
import { createFinalizedSession } from './timerUtils.ts';
import { sessionSecondsInDay } from './plannerTracking.ts';
import { routineProgress } from './routineSchedule.ts';

export type EntityGoalMethod = 'habit-completions' | 'habit-duration' | 'habit-consistency' | 'routine-completions';
export type EntityGoalData = Partial<Pick<HabitData, 'habits' | 'habitVersions' | 'habitPauses' | 'habitEntries'> & RoutineData &
  { measuredSessions: MeasuredSession[] }>;
export type EntityActivity = { from: number; through: number; session?: TimerSession; eligible?: number; completed?: number };

export const isHabitGoal = (method: GoalMethod | undefined) =>
  method === 'habit-completions' || method === 'habit-duration' || method === 'habit-consistency';
export function isEntityGoal(method: GoalMethod | undefined): method is EntityGoalMethod {
  return isHabitGoal(method) || method === 'routine-completions';
}

export function entityGoalLabels(goal: Goal, data: EntityGoalData): NonNullable<GoalSummary['sources']> {
  if (goal.tracking?.method === 'routine-completions') {
    return (data.routines ?? []).filter(({ id }) => goal.associations?.routineIds?.includes(id))
      .map(({ id, name }) => ({ id, kind: 'routine', label: name }));
  }
  return (data.habits ?? []).filter(({ id }) => goal.associations?.habitIds?.includes(id))
    .map(({ id, name }) => ({ id, kind: 'habit', label: name }));
}

export const measuredUnits = (seconds: number, unit: string) => seconds / (unit === 'hours' ? 3600 : 60);

export function measuredGoalLive(goal: Goal, sources: GoalSources, now: number) {
  const timer = sources.active;
  if (!timer?.owner || !timer.habitId || !goal.associations?.habitIds?.includes(timer.habitId)) return null;
  const live = createFinalizedSession(timer, focusTimerEnd(sources.focus ?? null, timer, now));
  return live && !sources.measuredSessions?.some(({ id }) => id === live.id) ? live : null;
}

function selectedSessions(goal: Goal, sources: EntityGoalData) {
  const linked = new Set(goal.associations?.habitIds ?? []);
  const distinct = new Map((sources.measuredSessions ?? []).filter(({ habitId }) => habitId && linked.has(habitId))
    .map((session) => [session.id, session]));
  return [...distinct.values()];
}

function instantEvents(goal: Goal, sources: EntityGoalData, now: number, start: number, end = Infinity, includeUndated = false): EntityActivity[] {
  const method = goal.tracking?.method;
  if (method === 'routine-completions') {
    const ids = new Set(goal.associations?.routineIds ?? []);
    const seen = new Set<string>();
    return (sources.routineRuns ?? []).flatMap((run) => {
      if (!ids.has(run.routineId) || run.status !== 'complete' || !run.endedAt || seen.has(run.id)) return [];
      const progress = routineProgress(run);
      const at = Date.parse(run.endedAt);
      if (progress.completed !== progress.required || !Number.isFinite(at) || at < start || at >= end || at > now) return [];
      seen.add(run.id);
      return [{ from: at, through: at }];
    });
  }
  const habits = new Set(goal.associations?.habitIds ?? []);
  const events: EntityActivity[] = [];
  const seen = new Set<string>();
  for (const habit of sources.habits ?? []) {
    if (!habits.has(habit.id)) continue;
    const versions = (sources.habitVersions ?? []).filter(({ habitId }) => habitId === habit.id);
    const pauses = (sources.habitPauses ?? []).filter(({ habitId }) => habitId === habit.id);
    const entries = (sources.habitEntries ?? []).filter(({ habitId }) => habitId === habit.id);
    if (method === 'habit-consistency') {
      const today = habitDate(Math.min(now, end), habit.timezone);
      // Include the full weekly quota when a goal starts partway through a habit week.
      const from = Number.isFinite(start) ? shiftHabitDate(habitDate(start, habit.timezone), -7) : undefined;
      for (const opportunity of habitConsistency(habit, versions, pauses, entries, today, from).opportunities) {
        const at = habitDayBounds(opportunity.date, habit.timezone)[1];
        if (at >= start && at < end && at <= now) {
          events.push({ from: at, through: at, eligible: opportunity.eligible, completed: opportunity.completed });
        }
      }
      continue;
    }
    for (const entry of entries) {
      const key = JSON.stringify([habit.id, entry.localDate]);
      const version = resolveHabitVersion(versions, entry.localDate);
      if (seen.has(key) || entry.skipped || !version || habitDayEligibility(habit, version, pauses, entry.localDate) !== 'eligible' ||
        !habitQualification(version.measurement, entry.value).qualifies) continue;
      seen.add(key);
      const at = entry.qualifiedAt ? Date.parse(entry.qualifiedAt) : NaN;
      if (Number.isFinite(at)) {
        if (at >= start && at < end && at <= now) events.push({ from: at, through: at });
      } else if (includeUndated) events.push({ from: now, through: now });
    }
  }
  return events;
}

export function entityGoalActivity(goal: Goal, sources: GoalSources, now: number): EntityActivity[] {
  if (goal.tracking?.method !== 'habit-duration') return instantEvents(goal, sources, now, goal.period?.start ?? -Infinity);
  const sessions: TimerSession[] = selectedSessions(goal, sources);
  const live = measuredGoalLive(goal, sources, now);
  if (live) sessions.push(live);
  return sessions.map((session) => {
    const from = Date.parse(session.startTime);
    return { from, through: from + session.durationSeconds * 1000, session };
  });
}

export function entityGoalProgress(goal: Goal, sources: GoalSources, start: number, end: number, now: number, live: boolean) {
  if (goal.tracking?.method === 'habit-duration') {
    const elapsed = selectedSessions(goal, sources).reduce((sum, session) => sum + sessionSecondsInDay(session, start, end), 0);
    const segment = live ? measuredGoalLive(goal, sources, now) : null;
    return { value: measuredUnits(elapsed, goal.unit), provisional: measuredUnits(segment ? sessionSecondsInDay(segment, start, end) : 0, goal.unit) };
  }
  const events = instantEvents(goal, sources, now, start, end, start === -Infinity && end === Infinity);
  if (goal.tracking?.method !== 'habit-consistency') return { value: events.length, provisional: 0 };
  const eligible = events.reduce((total, item) => total + (item.eligible ?? 0), 0);
  const completed = events.reduce((total, item) => total + (item.completed ?? 0), 0);
  return { value: eligible ? completed / eligible * 100 : 0, eligible, completed, provisional: 0 };
}

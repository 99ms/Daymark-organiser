import { milestoneTime } from './milestones.ts';
import type {
  ActiveTimerState, Goal, GoalAssociations, GoalConfiguration, GoalPeriod, GoalSummary,
  OccurrenceSlot, Task, TimerSession, UserSettings,
} from '../types/index.ts';
import { focusTimerEnd, type FocusWorkflow } from './focusWorkflow.ts';
import { createFinalizedSession } from './timerUtils.ts';
import { distinctSessions, sessionSecondsInDay } from './plannerTracking.ts';
import { entityGoalActivity, entityGoalLabels, entityGoalProgress, isEntityGoal, measuredGoalLive, measuredUnits,
  type EntityActivity, type EntityGoalData } from './entityGoals.ts';

type WeekStart = UserSettings['startOfWeek'];
const DAY = 86_400_000;
const calendars = new Map<string, Intl.DateTimeFormat>();
export const EMPTY_ASSOCIATIONS: GoalAssociations = { taskIds: [], projectIds: [], series: [], excludedTaskIds: [] };
export const GOAL_METHODS = {
  manual: 'Manual', 'task-count': 'Completed tasks', 'completion-percent': 'Task completion percentage', 'tracked-time': 'Tracked time', 'milestone-count': 'Completed milestones',
  'habit-completions': 'Qualifying habit completions', 'habit-duration': 'Recorded habit duration',
  'habit-consistency': 'Habit consistency percentage', 'routine-completions': 'Completed routines',
};

function calendar(zone: string) {
  let formatter = calendars.get(zone);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat('en-CA', { timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit' });
    // Imported records can use different zones. Limit only the formatter cache.
    if (calendars.size >= 64) calendars.clear();
    calendars.set(zone, formatter);
  }
  return formatter;
}

export function goalDate(time: number, zone: string) {
  return calendar(zone).format(time);
}

export const goalZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;
const utcDate = (date: string) => new Date(date + 'T00:00:00Z');
const dateText = (date: Date) => date.toISOString().slice(0, 10);
const plusDays = (date: string, days: number) => dateText(new Date(utcDate(date).getTime() + days * DAY));

// Locate the first instant of a local calendar date using the pinned zone, even across DST.
export function goalMidnight(date: string, zone: string) {
  const center = utcDate(date).getTime();
  let low = center - 2 * DAY;
  let high = center + 2 * DAY;
  while (high - low > 1) {
    const middle = Math.floor((low + high) / 2);
    if (goalDate(middle, zone) < date) low = middle;
    else high = middle;
  }
  return high;
}

function windowDates(type: GoalConfiguration['type'], date: string, first: WeekStart): [string, string] {
  if (type === 'daily') return [date, plusDays(date, 1)];
  const day = utcDate(date);
  if (type === 'weekly') {
    const start = plusDays(date, -(day.getUTCDay() - first + 7) % 7);
    return [start, plusDays(start, 7)];
  }
  day.setUTCDate(1);
  const start = dateText(day);
  day.setUTCMonth(day.getUTCMonth() + 1);
  return [start, dateText(day)];
}

export function goalConfiguration(goal: GoalConfiguration): GoalConfiguration {
  return { type: goal.type, targetCount: goal.targetCount, unit: goal.unit,
    tracking: { method: goal.tracking?.method ?? 'manual' },
    startDate: goal.startDate, deadline: goal.deadline, weekStart: goal.weekStart };
}

export const goalPeriodId = (zone: string, start: number | null, end: number | null) =>
  [zone, start ?? 'open', end ?? 'open'].join('/');

export function makeGoalPeriod(configuration: GoalConfiguration, at: number, zone: string, weekStart: WeekStart, floor?: number): GoalPeriod {
  const first = configuration.weekStart ?? weekStart;
  const cutoff = configuration.deadline ? plusDays(configuration.deadline, 1) : null;
  const today = goalDate(at, zone);
  let date = configuration.startDate && configuration.startDate > today ? configuration.startDate : today;
  if (configuration.deadline && date > configuration.deadline) date = configuration.deadline;
  const [windowStart, windowEnd] = configuration.type === 'long-term'
    ? [configuration.startDate ?? null, cutoff] : windowDates(configuration.type, date, first);
  let localStart = configuration.startDate && (!windowStart || configuration.startDate > windowStart) ? configuration.startDate : windowStart;
  const localEnd = cutoff && (!windowEnd || cutoff < windowEnd) ? cutoff : windowEnd;
  let start = localStart ? goalMidnight(localStart, zone) : null;
  const end = localEnd ? goalMidnight(localEnd, zone) : null;
  if (floor !== undefined && (start === null || floor > start) && (end === null || floor < end)) {
    start = floor;
    localStart = goalDate(floor, zone);
  }
  return { id: goalPeriodId(zone, start, end), start, end, localStart, localEnd, zone, weekStart: first,
    ...(floor !== undefined && start !== null && floor <= start ? { floor } : {}) };
}

export interface GoalSources extends EntityGoalData {
  tasks: Task[];
  slots: readonly OccurrenceSlot[];
  active?: ActiveTimerState | null;
  focus?: FocusWorkflow | null;
}

const indexSlots = (slots: readonly OccurrenceSlot[]) =>
  new Map(slots.flatMap((slot) => slot.taskId ? [[slot.taskId, slot] as const] : []));

export function goalMembership(goal: Goal, sources: GoalSources, slots = indexSlots(sources.slots)) {
  const links = goal.associations ?? EMPTY_ASSOCIATIONS;
  const direct = new Set(links.taskIds);
  const projects = new Set(links.projectIds);
  const excluded = new Set(links.excludedTaskIds);
  const series = new Map(links.series.map(({ id, from }) => [id, from]));
  return sources.tasks.filter((task) => {
    if (task.recurrenceSkipped || excluded.has(task.id)) return false;
    if (direct.has(task.id) || (task.projectId && projects.has(task.projectId))) return true;
    const slot = slots.get(task.id);
    const from = slot && series.get(slot.seriesId);
    return Boolean(slot && from && slot.date >= from);
  });
}

const completionTime = (task: Task) => {
  const stamp = task.completedAt;
  return stamp && /T\d{2}:\d{2}.*(?:Z|[+-]\d{2}:?\d{2})$/i.test(stamp) ? Date.parse(stamp) : NaN;
};
const secondsUnit = (unit: string) => unit === 'hours' ? 3600 : 60;

export function goalProgress(goal: Goal, sources: GoalSources, now?: number, period = goal.period, members?: Task[]) {
  const method = goal.tracking?.method ?? 'manual';
  const frozen = period?.closed && goal.history?.find((summary) => summary.period.id === period.id);
  const result = (value: number, eligible?: number, completed?: number, provisional = 0) => ({
    value, eligible, completed, provisional, unavailable: method === 'habit-consistency' && !eligible,
    percent: Math.round(value / goal.targetCount * 100),
    remaining: Math.max(0, goal.targetCount - value),
  });
  if (period?.closed) return result(frozen ? frozen.value : 0, frozen ? frozen.eligible : undefined, frozen ? frozen.completed : undefined);
  if (method === 'manual') return result(goal.currentCount);
  const start = period?.start ?? -Infinity;
  const end = period?.end ?? Infinity;
  if (isEntityGoal(method)) {
    const measured = entityGoalProgress(goal, sources, start, end, now ?? Date.now(), now !== undefined);
    return result(measured.value, measured.eligible, measured.completed, measured.provisional);
  }
  if (method === 'milestone-count') {
    return result((goal.milestones ?? []).filter((milestone) => {
      const at = milestoneTime(milestone);
      return at >= start && at < end;
    }).length);
  }
  const eligible = members ?? goalMembership(goal, sources);
  if (method === 'tracked-time') {
    let seconds = 0;
    let provisional = 0;
    const running = sources.active && now !== undefined
      ? createFinalizedSession(sources.active, focusTimerEnd(sources.focus ?? null, sources.active, now)) : null;
    for (const task of eligible) {
      const sessions = distinctSessions(task);
      for (const session of sessions) seconds += sessionSecondsInDay(session, start, end);
      if (task.id === sources.active?.taskId && running && !sessions.some(({ id }) => id === running.id)) {
        provisional = sessionSecondsInDay(running, start, end);
      }
    }
    return result(seconds / secondsUnit(goal.unit), undefined, undefined, provisional / secondsUnit(goal.unit));
  }
  let completed = 0;
  for (const task of eligible) {
    if (!task.completed) continue;
    const at = completionTime(task);
    if ((start === -Infinity && end === Infinity) || (at >= start && at < end)) completed++;
  }
  if (method === 'task-count') return result(completed);
  return result(eligible.length ? completed / eligible.length * 100 : 0, eligible.length, completed);
}

export function goalProgressMap(goals: Goal[], sources: GoalSources) {
  const slots = indexSlots(sources.slots);
  return new Map(goals.map((goal) => [goal.id, goalProgress(goal, sources, undefined, goal.period,
    goal.tracking?.method && !isEntityGoal(goal.tracking.method) && goal.tracking.method !== 'manual' &&
      goal.tracking.method !== 'milestone-count' ? goalMembership(goal, sources, slots) : [])]));
}

export function provisionalGoalTime(goal: Goal, active: ActiveTimerState, focus: FocusWorkflow | null, now: number) {
  if (goal.period?.closed) return 0;
  if (goal.tracking?.method === 'habit-duration') {
    const live = measuredGoalLive(goal, { tasks: [], slots: [], active, focus }, now);
    return measuredUnits(live ? sessionSecondsInDay(live, goal.period?.start ?? -Infinity, goal.period?.end ?? Infinity) : 0, goal.unit);
  }
  if (active.owner) return 0;
  const segment = createFinalizedSession(active, focusTimerEnd(focus, active, now));
  if (!segment) return 0;
  return sessionSecondsInDay(segment, goal.period?.start ?? -Infinity, goal.period?.end ?? Infinity) / secondsUnit(goal.unit);
}

export function summarizeGoal(goal: Goal, period: GoalPeriod, sources: GoalSources, now: number,
  reason: GoalSummary['reason'], members?: Task[], evaluationPeriod = period): GoalSummary {
  const current = goalProgress(goal, sources, now, evaluationPeriod, members);
  const value = current.value + current.provisional;
  return { period, configuration: goalConfiguration(goal), value, achieved: value >= goal.targetCount,
    ...(current.eligible === undefined ? {} : { eligible: current.eligible, completed: current.completed }),
    ...(current.unavailable ? { unavailable: true } : {}),
    ...(isEntityGoal(goal.tracking?.method) ? { sources: entityGoalLabels(goal, sources) } : {}), reason };
}

type Activity = EntityActivity;

/** Expired count/time periods can use a moving window over retained events. */
function periodActivity(goal: Goal, sources: GoalSources, now: number) {
  const events: Activity[] = [];
  const method = goal.tracking?.method;
  if (isEntityGoal(method)) return entityGoalActivity(goal, sources, now).sort((a, b) => a.from - b.from);
  if (method === 'milestone-count') {
    return (goal.milestones ?? []).flatMap((milestone) => {
      const time = milestoneTime(milestone);
      return Number.isFinite(time) ? [{ from: time, through: time }] : [];
    }).sort((a, b) => a.from - b.from);
  }
  if (method !== 'task-count' && method !== 'tracked-time') return events;
  const addSession = (session: TimerSession) => {
    const from = Date.parse(session.startTime);
    // The existing interval allocator assigns a whole second to the day where it finishes.
    const lastSecond = from + session.durationSeconds * 1000;
    const through = Math.min(session.endTime ? Date.parse(session.endTime) : lastSecond, lastSecond);
    if (Number.isFinite(from) && through > from) events.push({ from, through, session });
  };
  for (const task of goalMembership(goal, sources)) {
    if (method === 'tracked-time') {
      const sessions = distinctSessions(task);
      for (const session of sessions) addSession(session);
      if (sources.active?.taskId === task.id) {
        const live = createFinalizedSession(sources.active, focusTimerEnd(sources.focus ?? null, sources.active, now));
        if (live && !sessions.some(({ id }) => id === live.id)) addSession(live);
      }
    } else if (task.completed) {
      const time = completionTime(task);
      if (Number.isFinite(time)) events.push({ from: time, through: time });
    }
  }
  return events.sort((a, b) => a.from - b.from);
}

function expiredValue(goal: Goal, period: GoalPeriod, events: Activity[], cursor: { index: number; overlapping: Activity[] }) {
  const start = period.start ?? -Infinity;
  const end = period.end ?? Infinity;
  while (cursor.index < events.length && events[cursor.index].from < end) {
    cursor.overlapping.push(events[cursor.index++]);
  }
  let value = 0;
  let eligible = 0;
  let completed = 0;
  cursor.overlapping = cursor.overlapping.filter((event) => {
    if (event.session) value += sessionSecondsInDay(event.session, start, end);
    else if (event.from >= start) {
      value++;
      eligible += event.eligible ?? 0;
      completed += event.completed ?? 0;
    }
    return event.through >= end;
  });
  if (goal.tracking?.method === 'habit-consistency') {
    return { value: eligible ? completed / eligible * 100 : 0, eligible, completed,
      ...(!eligible ? { unavailable: true as const } : {}) };
  }
  return { value: goal.tracking?.method === 'tracked-time' || goal.tracking?.method === 'habit-duration'
    ? value / secondsUnit(goal.unit) : value };
}

export function goalNeedsReconcile(goal: Goal, now: number) {
  return !goal.period || (!goal.period.closed && goal.period.end !== null && goal.period.end <= now);
}

export function advanceGoal(record: Goal, sources: GoalSources, now: number, first: WeekStart, zone = goalZone(), limit = Infinity): Goal {
  if (!goalNeedsReconcile(record, now)) return record;
  let goal = record;
  const method = goal.tracking?.method ?? 'manual';
  if (!goal.period) {
    const anchor = goal.periodStart ? goalMidnight(goal.periodStart, zone) : now;
    const period = makeGoalPeriod(goal, anchor, zone, first);
    // A legacy repeating goal keeps the saved start even if it was created mid-period.
    if (method === 'manual' && goal.type !== 'long-term' && goal.periodStart &&
      (!goal.startDate || goal.periodStart >= goal.startDate) && (period.end === null || anchor < period.end)) {
      period.start = anchor;
      period.localStart = goal.periodStart;
      period.id = goalPeriodId(zone, anchor, period.end);
    }
    goal = { ...goal, period };
  }
  if (!goal.period || goal.period.end === null || goal.period.end > now) return goal;
  let remaining = limit;
  const newHistory: GoalSummary[] = [];
  const withHistory = (value: Goal) => newHistory.length ? { ...value, history: [...(value.history ?? []), ...newHistory] } : value;
  let events = periodActivity(goal, sources, now);
  let cursor = { index: 0, overlapping: [] as Activity[] };
  while (goal.period && !goal.period.closed && goal.period.end !== null && goal.period.end <= now && remaining-- > 0) {
    const period = goal.period;
    const boundary = period.end!;
    const method = goal.tracking?.method ?? 'manual';
    let summary: GoalSummary;
    if (method === 'task-count' || method === 'tracked-time' || method === 'milestone-count' || isEntityGoal(method)) {
      const counts = expiredValue(goal, period, events, cursor);
      summary = { period, configuration: goalConfiguration(goal), ...counts, achieved: counts.value >= goal.targetCount,
        ...(isEntityGoal(method) ? { sources: entityGoalLabels(goal, sources) } : {}), reason: 'period-end' };
    } else {
      summary = summarizeGoal(goal, period, sources, boundary, 'period-end');
    }
    const pending = goal.pending?.effectiveAt === boundary ? goal.pending.configuration : undefined;
    const configuration = pending ?? goalConfiguration(goal);
    const terminal = configuration.deadline && goalMidnight(plusDays(configuration.deadline, 1), period.zone) <= boundary;
    if (summary.value > 0 || summary.achieved || (summary.eligible ?? 0) > 0 || (terminal && summary.unavailable)) newHistory.push(summary);
    if (terminal) {
      return withHistory({ ...goal, period: { ...period, closed: true }, pending: undefined, revision: crypto.randomUUID() });
    }
    const next = { ...goal, ...configuration, currentCount: 0, completed: false, pending: undefined };
    if (pending) {
      events = periodActivity(next, sources, now);
      cursor = { index: 0, overlapping: [] };
    }
    while (cursor.index < events.length && events[cursor.index].from < boundary) {
      const event = events[cursor.index++];
      if (event.through >= boundary) cursor.overlapping.push(event);
    }
    const nextEvent = cursor.overlapping.some((event) => event.through > boundary)
      ? boundary : events[cursor.index]?.from;
    let jump = Math.min(now, nextEvent ?? now);
    if (configuration.type === 'long-term') jump = boundary;
    const nextPeriod = makeGoalPeriod(configuration, jump, period.zone, first, boundary);
    if (nextPeriod.end !== null && nextPeriod.end <= boundary) throw new Error('Goal period did not advance.');
    goal = { ...next, period: nextPeriod, periodStart: nextPeriod.localStart ?? '', revision: crypto.randomUUID() };
  }
  return withHistory(goal);
}

export function protectedGoalTasks(goals: Goal[]) {
  return goals.flatMap(({ associations }) => associations?.taskIds ?? []);
}

export function detachGoalLink(goal: Goal, taskId: string, token?: string): Goal {
  const links = goal.associations;
  if (!links) return goal;
  const direct = links.taskIds.includes(taskId);
  const excluded = links.excludedTaskIds.includes(taskId);
  if (!direct && !excluded) return goal;
  return { ...goal, revision: crypto.randomUUID(),
    associations: { ...links, taskIds: links.taskIds.filter((id) => id !== taskId), excludedTaskIds: links.excludedTaskIds.filter((id) => id !== taskId) },
    linkUndo: [...(goal.linkUndo ?? []).filter((entry) => entry.taskId !== taskId && entry.expiresAt > Date.now()),
      ...(token ? [{ taskId, token, direct, excluded, expiresAt: Date.now() + 60_000 }] : [])],
  };
}

export function restoreGoalLink(goal: Goal, taskId: string, token: string): Goal {
  const undo = goal.linkUndo?.find((entry) => entry.taskId === taskId && entry.token === token && entry.expiresAt > Date.now());
  if (!undo || !goal.associations) return goal;
  const { taskIds, excludedTaskIds } = goal.associations;
  return { ...goal, revision: crypto.randomUUID(), linkUndo: goal.linkUndo?.filter((entry) => entry !== undo),
    associations: { ...goal.associations, taskIds: undo.direct ? [...new Set([...taskIds, taskId])] : taskIds,
      excludedTaskIds: undo.excluded ? [...new Set([...excludedTaskIds, taskId])] : excludedTaskIds },
  };
}

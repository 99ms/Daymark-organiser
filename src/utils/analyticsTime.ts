import type { ActiveTimerState, Task, TimerSession } from '../types/index.ts';
import type { HabitDefinition } from '../types/habits.ts';
import type { MeasuredSession, TimerOwner } from '../types/measuredTime.ts';
import { focusTimerEnd, matchesFocusTimer, type FocusWorkflow } from './focusWorkflow.ts';
import { distinctSessions, sessionSecondsInDay } from './plannerTracking.ts';
import { createFinalizedSession, getFinalizedTrackedSeconds, timerOwner } from './timerUtils.ts';
import type { AnalyticsPeriod } from './analyticsCalendar.ts';

interface AnalyticsSession {
  session: TimerSession;
  owner: TimerOwner;
  recordedLabel?: string;
  categoryId: string | null;
  projectId: string | null;
  start: number;
  end: number;
}

export function analyticsInstant(value?: string) {
  return value && /T\d{2}:\d{2}.*(?:Z|[+-]\d{2}:?\d{2})$/i.test(value) ? Date.parse(value) : NaN;
}

function interval(session: TimerSession) {
  const start = analyticsInstant(session.startTime);
  const recordedEnd = start + session.durationSeconds * 1000;
  const savedEnd = analyticsInstant(session.endTime);
  // A valid timer can retain a fractional tail beyond its whole recorded seconds.
  const end = session.endTime === undefined || savedEnd >= recordedEnd + 1000 ? recordedEnd : savedEnd;
  return { start, end };
}

function classification(owner: TimerOwner, tasks: ReadonlyMap<string, Task>, habits: ReadonlyMap<string, HabitDefinition>) {
  const task = owner.kind === 'task' ? tasks.get(owner.taskId) : undefined;
  const habit = owner.kind === 'habit' ? habits.get(owner.habitId) : undefined;
  return { categoryId: (task?.categoryId || habit?.categoryId) || null, projectId: task?.projectId || null };
}

export function indexAnalyticsTime(tasks: ReadonlyMap<string, Task>, habits: ReadonlyMap<string, HabitDefinition>,
  measured: readonly MeasuredSession[], active: ActiveTimerState | null, focus: FocusWorkflow | null, now: number) {
  const taskTotals = new Map<string, number | null>();
  const records: AnalyticsSession[] = [];
  let undatedTaskSeconds = 0;
  let undatedMeasuredSeconds = 0;
  for (const task of tasks.values()) {
    const sessions = distinctSessions(task);
    const total = getFinalizedTrackedSeconds({ ...task, timerSessions: sessions });
    taskTotals.set(task.id, sessions.length || Number.isFinite(task.totalTrackedSeconds) || Number.isFinite(task.actualTime) ? total : null);
    let dated = 0;
    const owner: TimerOwner = { kind: 'task', taskId: task.id };
    const groups = classification(owner, tasks, habits);
    for (const session of sessions) {
      const { start, end } = interval(session);
      if (!(end > start)) continue;
      dated += sessionSecondsInDay(session, start, end);
      records.push({ session, owner, ...groups, start, end });
    }
    undatedTaskSeconds += Math.max(0, total - dated);
  }

  const measuredIds = new Set<string>();
  for (const session of measured) {
    if (measuredIds.has(session.id)) continue;
    measuredIds.add(session.id);
    const { start, end } = interval(session);
    const dated = end > start ? sessionSecondsInDay(session, start, end) : 0;
    undatedMeasuredSeconds += Math.max(0, session.durationSeconds - dated);
    if (dated) records.push({ session, owner: session.owner, recordedLabel: measuredLabel(session),
      ...classification(session.owner, tasks, habits), start, end });
  }

  let provisional: AnalyticsSession | undefined;
  const focusKnown = !!active && focus?.phase === 'work' && focus.status === 'running' && matchesFocusTimer(active, focus.timer);
  if (active) {
    const session = createFinalizedSession(active, focusTimerEnd(focus, active, now));
    const owner = timerOwner(active);
    const alreadyFinalized = session && (owner.kind === 'task'
      ? tasks.get(owner.taskId)?.timerSessions?.some(({ id }) => id === session.id)
      : measuredIds.has(session.id));
    if (session && !alreadyFinalized) {
      provisional = { session, owner, recordedLabel: active.owner ? measuredLabel(active) : undefined,
        ...classification(owner, tasks, habits), ...interval(session) };
    }
  }
  return { records, provisional, focusKnown, taskTotals, undatedTaskSeconds, undatedMeasuredSeconds, now };
}

type TimeIndex = ReturnType<typeof indexAnalyticsTime>;
export const analyticsOwnerKey = (owner: TimerOwner) => JSON.stringify(owner.kind === 'task' ? [owner.kind, owner.taskId]
  : owner.kind === 'habit' ? [owner.kind, owner.habitId] : [owner.kind, owner.runId, owner.stepId]);

function measuredLabel({ label, context }: Pick<MeasuredSession, 'label' | 'context'>) {
  return context ? context + ' / ' + label : label;
}

interface Elapsed {
  finalizedSeconds: number;
  provisionalSeconds: number;
}

const elapsed = (): Elapsed => ({ finalizedSeconds: 0, provisionalSeconds: 0 });

function timeBucket() {
  return { ...elapsed(), attributed: elapsed(), unattributed: elapsed(),
    byOwner: new Map<string, Elapsed & { owner: TimerOwner; recordedLabels: Set<string> }>(), byBlock: new Map<string, Elapsed>(),
    byCurrentCategory: new Map<string | null, Elapsed>(), byCurrentProject: new Map<string | null, Elapsed>(),
    intervals: [] as [number, number][] };
}

function addGroup<K>(groups: Map<K, Elapsed>, key: K, field: keyof Elapsed, seconds: number) {
  const group = groups.get(key) ?? elapsed();
  group[field] += seconds;
  groups.set(key, group);
}

function overlapSeconds(intervals: [number, number][]) {
  if (intervals.length < 2) return 0;
  const events = intervals.flatMap(([start, end]) => [{ at: start, delta: 1 }, { at: end, delta: -1 }])
    .sort((a, b) => a.at - b.at);
  let parallel = 0;
  let overlap = 0;
  let last = events[0].at;
  for (const { at, delta } of events) {
    if (parallel > 1) overlap += at - last;
    parallel += delta;
    last = at;
  }
  return overlap / 1000;
}

/** Periods here are chronological and disjoint, so each segment searches directly to its first overlapping bucket. */
export function analyticsTime(index: TimeIndex, periods: readonly AnalyticsPeriod[]) {
  const buckets = periods.map(timeBucket);
  function allocate(record: AnalyticsSession, field: keyof Elapsed) {
    let low = 0;
    let high = periods.length;
    while (low < high) {
      const mid = (low + high) >>> 1;
      if (periods[mid].end <= record.start) low = mid + 1;
      else high = mid;
    }
    for (let i = low; i < periods.length && periods[i].start < record.end; i++) {
      const period = periods[i];
      const end = Math.min(period.end, index.now);
      if (end <= period.start || end <= record.start) continue;
      const duration = sessionSecondsInDay(record.session, period.start, end);
      const totals = buckets[i];
      if (field === 'finalizedSeconds' && Math.min(end, record.end) > Math.max(period.start, record.start)) {
        totals.intervals.push([Math.max(period.start, record.start), Math.min(end, record.end)]);
      }
      if (!duration) continue;
      totals[field] += duration;
      const key = analyticsOwnerKey(record.owner);
      const owner = totals.byOwner.get(key) ?? { ...elapsed(), owner: record.owner, recordedLabels: new Set<string>() };
      owner[field] += duration;
      if (record.recordedLabel) owner.recordedLabels.add(record.recordedLabel);
      totals.byOwner.set(key, owner);
      addGroup(totals.byCurrentCategory, record.categoryId, field, duration);
      addGroup(totals.byCurrentProject, record.projectId, field, duration);
      const block = record.session.blockId;
      (block ? totals.attributed : totals.unattributed)[field] += duration;
      if (block) addGroup(totals.byBlock, block, field, duration);
    }
  }
  for (const record of index.records) allocate(record, 'finalizedSeconds');
  if (index.provisional) allocate(index.provisional, 'provisionalSeconds');
  return buckets.map(({ intervals, ...bucket }) => ({ ...bucket,
    overlappingFinalizedWallSeconds: overlapSeconds(intervals),
    focus: { finalizedSeconds: null, provisionalSeconds: index.focusKnown ? bucket.provisionalSeconds : null },
  }));
}

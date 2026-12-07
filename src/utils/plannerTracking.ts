import type { ActiveTimerState, Task, TimeBlock, TimerSession } from '../types/index.ts';
import type { MeasuredSession } from '../types/measuredTime.ts';
import { createFinalizedSession, getFinalizedTrackedSeconds } from './timerUtils.ts';

export function distinctSessions(task: Pick<Task, 'timerSessions'>): TimerSession[] {
  const seen = new Set<string>();
  return (task.timerSessions ?? []).filter(({ id }) => {
    if (seen.has(id)) return false;
    seen.add(id);
    return true;
  });
}

export function indexTrackedSessions(task?: Task) {
  const sessions = task ? distinctSessions(task) : [];
  const byBlock = new Map<string, number>();
  for (const session of sessions) {
    if (session.blockId) byBlock.set(session.blockId, (byBlock.get(session.blockId) ?? 0) + session.durationSeconds);
  }
  return {
    ids: new Set(sessions.map(({ id }) => id)), byBlock,
    finalized: task ? getFinalizedTrackedSeconds({ ...task, timerSessions: sessions }) : 0,
  };
}

export function taskTimeMetrics(task: Task, active: ActiveTimerState | null, now: number, history = indexTrackedSessions(task)) {
  const finalized = history.finalized;
  const segment = active?.taskId === task.id ? createFinalizedSession(active, now) : null;
  const live = segment && !history.ids.has(segment.id) ? segment.durationSeconds : 0;
  const estimated = task.duration === undefined || !Number.isFinite(task.duration) ? null : task.duration * 60;
  return { estimated, finalized, live, remaining: estimated === null ? null : Math.max(0, estimated - finalized - live) };
}

export function blockTimeMetrics(block: TimeBlock, task: Task | undefined, active: ActiveTimerState | null, now: number, history = indexTrackedSessions(task)) {
  const planned = (block.endMinute - block.startMinute) * 60;
  const finalized = history.byBlock.get(block.id) ?? 0;
  const segment = task && active?.taskId === task.id && active.blockId === block.id ? createFinalizedSession(active, now) : null;
  const live = segment && !history.ids.has(segment.id) ? segment.durationSeconds : 0;
  const actual = finalized + live;
  return { planned, finalized, live, actual, remaining: Math.max(0, planned - actual),
    difference: actual - planned, overtime: Math.max(0, actual - planned) };
}

// Use elapsed timestamps and allocate integer recorded seconds by cumulative offsets.
// A second straddling midnight belongs to the day where it finishes.
export function sessionSecondsInDay(session: TimerSession, start: number, end: number) {
  const from = Date.parse(session.startTime);
  if (!Number.isFinite(from)) return 0;
  const recordedEnd = session.endTime ? Date.parse(session.endTime) : from + session.durationSeconds * 1000;
  const cumulative = (time: number) => Math.max(0, Math.min(session.durationSeconds, Math.floor((time - from) / 1000)));
  if (!Number.isFinite(recordedEnd)) return 0;
  return cumulative(Math.min(recordedEnd, end)) - cumulative(Math.min(recordedEnd, start));
}

export function dailyTrackedTime(tasks: Task[], blocks: TimeBlock[], date: Date, active: ActiveTimerState | null, now: number) {
  const day = new Date(date.getFullYear(), date.getMonth(), date.getDate());
  const start = day.getTime();
  day.setDate(day.getDate() + 1);
  const end = day.getTime();
  const owners = new Map(blocks.map((block) => [block.id, block.taskId ?? block.detachedFrom]));
  let tracked = 0;
  let onDayBlocks = 0;
  let otherBlocks = 0;
  let unattributed = 0;
  let onDayBlocksAllDates = 0;
  let hasUndatedHistory = false;
  for (const task of tasks) {
    const sessions = distinctSessions(task);
    const represented = sessions.reduce((sum, session) => sum + session.durationSeconds, 0);
    if (getFinalizedTrackedSeconds({ ...task, timerSessions: sessions }) > represented) hasUndatedHistory = true;
    const live = active?.taskId === task.id ? createFinalizedSession(active, now) : null;
    if (live && !sessions.some(({ id }) => id === live.id)) sessions.push(live);
    for (const session of sessions) {
      const seconds = sessionSecondsInDay(session, start, end);
      tracked += seconds;
      if (!session.blockId) unattributed += seconds;
      else if (owners.get(session.blockId) === task.id) {
        onDayBlocks += seconds;
        onDayBlocksAllDates += session.durationSeconds;
      } else otherBlocks += seconds;
    }
  }
  return { tracked, onDayBlocks, otherBlocks, unattributed, onDayBlocksAllDates, hasUndatedHistory };
}

export function measuredBlockTime(block: TimeBlock, sessions: readonly MeasuredSession[], active: ActiveTimerState | null, now: number) {
  const saved = new Map(sessions.filter(({ blockId }) => blockId === block.id).map((session) => [session.id, session]));
  const finalized = [...saved.values()].reduce((total, session) => total + session.durationSeconds, 0);
  const segment = active?.owner && active.blockId === block.id ? createFinalizedSession(active, now) : null;
  const live = segment && !saved.has(segment.id) ? segment.durationSeconds : 0;
  const start = Date.parse(block.localDate + 'T00:00:00');
  const nextDate = new Date(Date.parse(block.localDate + 'T00:00:00Z') + 86_400_000).toISOString().split('T')[0];
  const end = Date.parse(nextDate + 'T00:00:00');
  const onDate = [...saved.values()].reduce((total, session) => total + sessionSecondsInDay(session, start, end), 0) +
    (segment && live ? sessionSecondsInDay(segment, start, end) : 0);
  const planned = (block.endMinute - block.startMinute) * 60;
  const actual = finalized + live;
  return { planned, finalized, live, actual, onDate, remaining: Math.max(0, planned - actual), overtime: Math.max(0, actual - planned) };
}

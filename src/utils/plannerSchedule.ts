import type { ActiveTimerState, MinuteInterval, Task, TimeBlock, WeeklyAvailability } from '../types/index.ts';
import { indexTrackedSessions, taskTimeMetrics } from './plannerTracking.ts';

export const DEFAULT_TIMELINE_HOURS: MinuteInterval = { startMinute: 480, endMinute: 1200 };
export const DAY_MINUTES = 1440;
export const SNAP_MINUTES = 15;

export function validateInterval(value: unknown): asserts value is MinuteInterval {
  if (!value || typeof value !== 'object') throw new Error('Enter a valid time range.');
  const { startMinute, endMinute } = value as MinuteInterval;
  if (!Number.isInteger(startMinute) || !Number.isInteger(endMinute) ||
      startMinute < 0 || endMinute > DAY_MINUTES || endMinute <= startMinute) {
    throw new Error('Enter a start and a later end on the same day. The latest end is 24:00.');
  }
}

export function validateAvailability(value: unknown): asserts value is WeeklyAvailability {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid weekly availability.');
  for (const [day, windows] of Object.entries(value)) {
    if (!/^[0-6]$/.test(day) || (windows !== null && !Array.isArray(windows))) throw new Error('Invalid availability day.');
    if (windows === null) continue;
    for (const window of windows) validateInterval(window);
    const sorted = [...windows].sort((a, b) => a.startMinute - b.startMinute);
    if (sorted.some((window, index) => index > 0 && sorted[index - 1].endMinute > window.startMinute)) {
      throw new Error('Availability windows for a day cannot overlap.');
    }
  }
}

export type ScheduleHandle = 'move' | 'start' | 'end';

export function proposeSchedule(original: MinuteInterval, handle: ScheduleHandle, deltaMinutes: number): MinuteInterval {
  if (Math.abs(deltaMinutes) < SNAP_MINUTES / 2) return original;
  const { startMinute, endMinute } = original;
  const snap = (minute: number) => Math.round(minute / SNAP_MINUTES) * SNAP_MINUTES;
  if (handle === 'move') {
    const duration = endMinute - startMinute;
    const start = Math.max(0, Math.min(DAY_MINUTES - duration, snap(startMinute + deltaMinutes)));
    return { startMinute: start, endMinute: start + duration };
  }
  if (handle === 'start') {
    const last = Math.floor((endMinute - 1) / SNAP_MINUTES) * SNAP_MINUTES;
    return { startMinute: Math.max(0, Math.min(last, snap(startMinute + deltaMinutes))), endMinute };
  }
  const first = Math.ceil((startMinute + 1) / SNAP_MINUTES) * SNAP_MINUTES;
  return { startMinute, endMinute: Math.min(DAY_MINUTES, Math.max(first, snap(endMinute + deltaMinutes))) };
}

export function scheduleChanged(original: MinuteInterval, proposal: MinuteInterval) {
  return original.startMinute !== proposal.startMinute || original.endMinute !== proposal.endMinute;
}

export interface BlockConflict {
  overlap: boolean;
  outside: boolean;
  reserved: boolean;
}

export function measureSchedule(blocks: TimeBlock[], availability: MinuteInterval[] | null | undefined) {
  const known = availability != null;
  const working = (block: TimeBlock) => block.type === 'task' || block.type === 'activity';
  const all = new Int32Array(DAY_MINUTES + 1);
  const work = new Int32Array(DAY_MINUTES + 1);
  const windows = new Int32Array(DAY_MINUTES + 1);
  const mark = (counts: Int32Array, interval: MinuteInterval) => {
    counts[interval.startMinute]++;
    counts[interval.endMinute]--;
  };
  let task = 0;
  let general = 0;
  for (const block of blocks) {
    mark(all, block);
    if (working(block)) {
      mark(work, block);
      const duration = block.endMinute - block.startMinute;
      if (block.type === 'task') task += duration;
      else general += duration;
    }
  }
  for (const range of availability ?? []) mark(windows, range);
  const overlap = new Uint16Array(DAY_MINUTES + 1);
  const outside = new Uint16Array(DAY_MINUTES + 1);
  const reservedPrefix = new Uint16Array(DAY_MINUTES + 1);
  let occupied = 0;
  let calendarReserved = 0;
  let available = 0;
  let free = 0;
  let workCapacity = 0;
  let workDemand = 0;
  let total = 0;
  let workCount = 0;
  let open = 0;
  for (let i = 0; i < DAY_MINUTES; i++) {
    total += all[i];
    workCount += work[i];
    open += windows[i];
    const reservation = total > workCount;
    if (total) occupied++;
    if (reservation) calendarReserved++;
    if (open) {
      available++;
      if (!total) free++;
      if (!reservation) workCapacity++;
      workDemand += workCount;
    }
    overlap[i + 1] = overlap[i] + Number(total > 1);
    outside[i + 1] = outside[i] + Number(known && !open && total > 0);
    reservedPrefix[i + 1] = reservedPrefix[i] + Number(reservation);
  }
  const conflicts = new Map<string, BlockConflict>();
  for (const block of blocks) {
    const { startMinute: start, endMinute: end } = block;
    conflicts.set(block.id, {
      overlap: overlap[end] > overlap[start],
      outside: outside[end] > outside[start],
      reserved: working(block) && reservedPrefix[end] > reservedPrefix[start],
    });
  }
  return {
    task, general, occupied, calendarReserved, reserved: known ? available - workCapacity : calendarReserved, available: known ? available : null, free: known ? free : null,
    overbooked: known ? Math.max(0, workDemand - workCapacity) : null,
    overlapping: overlap[DAY_MINUTES], outside: known ? outside[DAY_MINUTES] : null, conflicts,
  };
}

export function assignScheduleLanes(blocks: TimeBlock[]) {
  const placements = new Map<string, { lane: number; lanes: number }>();
  const ordered = [...blocks].sort((a, b) =>
    a.startMinute - b.startMinute || a.endMinute - b.endMinute || a.id.localeCompare(b.id));
  let group: { id: string; lane: number }[] = [];
  let laneEnds: number[] = [];
  let groupEnd = 0;
  let dense = false;
  function finishGroup() {
    for (const item of group) placements.set(item.id, { lane: item.lane, lanes: laneEnds.length });
    group = [];
    laneEnds = [];
  }
  for (const block of ordered) {
    if (block.startMinute >= groupEnd) finishGroup();
    let lane = laneEnds.findIndex((end) => end <= block.startMinute);
    if (lane < 0) lane = laneEnds.length;
    if (lane >= 4) { dense = true; break; }
    laneEnds[lane] = block.endMinute;
    group.push({ id: block.id, lane });
    groupEnd = Math.max(groupEnd, block.endMinute);
  }
  finishGroup();
  return { placements, dense };
}

export function remainingTaskMinutes(task: Task, active: ActiveTimerState | null = null, now = Date.now(),
  history?: ReturnType<typeof indexTrackedSessions>) {
  const { remaining } = taskTimeMetrics(task, active, now, history);
  return remaining === null ? null : remaining / 60;
}

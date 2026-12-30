import { goalMidnight } from './goalTracking.ts';
import { habitWeekStart, isHabitDate, shiftHabitDate } from './habitSchedule.ts';

export type AnalyticsInterval = 'daily' | 'weekly' | 'monthly';
export type AnalyticsSelection = { kind: AnalyticsInterval; date: string } |
  { kind: 'custom'; from: string; through: string };

export interface AnalyticsCalendar {
  zone: string;
  weekStart: 0 | 1;
}

/** Nominal dates and real instants are both half-open. */
export interface AnalyticsPeriod {
  from: string;
  until: string;
  start: number;
  end: number;
}

const MAX_DAYS = 3660;

function dayCount(from: string, until: string) {
  return (Date.parse(until + 'T00:00:00Z') - Date.parse(from + 'T00:00:00Z')) / 86_400_000;
}

function monthStart(date: string, offset = 0) {
  const month = new Date(date.slice(0, 7) + '-01T00:00:00Z');
  month.setUTCMonth(month.getUTCMonth() + offset);
  return month.toISOString().split('T')[0];
}

function nominalWindow(date: string, interval: AnalyticsInterval, weekStart: AnalyticsCalendar['weekStart']) {
  if (interval === 'monthly') return { from: monthStart(date), until: monthStart(date, 1) };
  const from = interval === 'weekly' ? habitWeekStart(date, weekStart) : date;
  return { from, until: shiftHabitDate(from, interval === 'weekly' ? 7 : 1) };
}

export function analyticsCalendar(selection: AnalyticsSelection, calendar: AnalyticsCalendar, interval: AnalyticsInterval, pinned?: AnalyticsPeriod) {
  const weekStart = calendar.weekStart;
  if (weekStart !== 0 && weekStart !== 1) throw new RangeError('Unsupported analytics week start.');
  const dates = selection.kind === 'custom' ? [selection.from, selection.through] : [selection.date];
  if (!dates.every(isHabitDate)) throw new RangeError('Analytics dates must be valid calendar dates.');
  const current = selection.kind === 'custom'
    ? { from: selection.from, until: shiftHabitDate(selection.through, 1) }
    : nominalWindow(selection.date, selection.kind, weekStart);
  const days = dayCount(current.from, current.until);
  if (!isHabitDate(current.until) || !Number.isInteger(days) || days < 1 || days > MAX_DAYS) {
    throw new RangeError('Analytics ranges must contain 1 to ' + MAX_DAYS + ' calendar days.');
  }
  const previous = selection.kind === 'custom'
    ? { from: shiftHabitDate(current.from, -days), until: current.from }
    : nominalWindow(shiftHabitDate(current.from, -1), selection.kind, weekStart);
  if (!isHabitDate(previous.from)) throw new RangeError('Previous analytics range is outside the calendar.');

  const boundaries = new Map<string, number>();
  if (pinned) {
    if (pinned.from !== current.from || pinned.until !== current.until) throw new RangeError('Saved analytics dates do not match the selection.');
    boundaries.set(pinned.from, pinned.start);
    boundaries.set(pinned.until, pinned.end);
  }
  function boundary(date: string) {
    let value = boundaries.get(date);
    if (value === undefined) {
      value = goalMidnight(date, calendar.zone);
      boundaries.set(date, value);
    }
    return value;
  }
  function period(from: string, until: string): AnalyticsPeriod {
    return { from, until, start: boundary(from), end: boundary(until) };
  }
  const buckets: AnalyticsPeriod[] = [];
  for (let from = current.from; from < current.until;) {
    const boundary = nominalWindow(from, interval, weekStart).until;
    const until = boundary < current.until ? boundary : current.until;
    buckets.push(period(from, until));
    from = until;
  }
  return { current: period(current.from, current.until), previous: period(previous.from, previous.until), buckets };
}

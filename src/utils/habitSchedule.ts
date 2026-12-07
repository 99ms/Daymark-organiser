import type {
  HabitConfiguration, HabitCredit, HabitDefinition, HabitEntry, HabitMeasurement, HabitPause, HabitSchedule, HabitVersion,
} from '../types/habits.ts';
import { goalDate, goalMidnight } from './goalTracking.ts';

const dayMs = 86_400_000;
const utcDay = (date: string) => Date.parse(date + 'T00:00:00Z');
const weekday = (date: string) => new Date(utcDay(date)).getUTCDay();

export function isHabitDate(date: unknown): date is string {
  return typeof date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(date) &&
    !date.startsWith('0000') && Number.isFinite(utcDay(date)) &&
    new Date(utcDay(date)).toISOString().slice(0, 10) === date;
}

export const habitDate = goalDate;
export const shiftHabitDate = (date: string, days: number) =>
  new Date(utcDay(date) + days * dayMs).toISOString().split('T')[0];

export function habitDayBounds(date: string, zone: string) {
  return [goalMidnight(date, zone), goalMidnight(shiftHabitDate(date, 1), zone)] as const;
}

export function nextPinnedDay(now: number, zones: readonly string[]) {
  let next = Infinity;
  for (const zone of new Set(zones)) next = Math.min(next, habitDayBounds(habitDate(now, zone), zone)[1]);
  return next;
}

export function habitWeekStart(date: string, first: HabitDefinition['weekStart']) {
  return shiftHabitDate(date, -((weekday(date) - first + 7) % 7));
}

export function resolveHabitVersion(versions: readonly HabitVersion[], date: string) {
  return versions.reduce<HabitVersion | undefined>((active, version) =>
    version.effectiveDate <= date && (!active || version.effectiveDate > active.effectiveDate) ? version : active, undefined);
}

export function nextHabitVersionDate(date: string, first: HabitDefinition['weekStart'],
  current: HabitConfiguration, next: HabitConfiguration | HabitSchedule['kind']) {
  return current.schedule.kind === 'weekly' || (typeof next === 'string' ? next : next.schedule.kind) === 'weekly'
    ? shiftHabitDate(habitWeekStart(date, first), 7) : shiftHabitDate(date, 1);
}

export function habitScheduleLabel(schedule: HabitSchedule) {
  if (schedule.kind === 'daily') return 'Every day';
  if (schedule.kind === 'weekly') return schedule.quota + ' days per week';
  const days = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  return schedule.days.map((day) => days[day]).join(', ');
}

export function habitTarget(measurement: HabitMeasurement) {
  if (measurement.kind === 'duration') return measurement.targetSeconds;
  if (measurement.kind === 'amount') return measurement.target;
  return 1;
}

export function validHabitValue(measurement: HabitMeasurement, value: number) {
  return Number.isSafeInteger(value) && value >= 0 && (measurement.kind !== 'binary' || value <= 1);
}

export function habitQualification(measurement: HabitMeasurement, value: number) {
  const target = habitTarget(measurement);
  return { qualifies: value >= target, fraction: Math.min(value / target, 1) };
}

// Replayed for backup validation too. A correction can keep or clear a genuine
// timestamp. A correction that newly qualifies a day leaves the timestamp absent.
export function applyHabitCredit(
  previous: Pick<HabitEntry, 'value' | 'qualifiedAt'>,
  credit: HabitCredit,
  measurement: HabitMeasurement,
  timezone: string,
) {
  const value = credit.kind === 'add' ? previous.value + credit.value : credit.value;
  if (!validHabitValue(measurement, value)) throw new Error('Invalid total habit progress.');
  let qualifiedAt: string | undefined;
  const target = habitTarget(measurement);
  if (value >= target) {
    if (previous.value >= target) qualifiedAt = previous.qualifiedAt;
    else if (credit.kind !== 'set' && habitDate(Date.parse(credit.createdAt), timezone) === credit.localDate) {
      qualifiedAt = credit.createdAt;
    }
  }
  return { value, qualifiedAt };
}

export function replayHabitCredits(credits: readonly HabitCredit[], measurement: HabitMeasurement, timezone: string) {
  const sources = new Map<string, HabitCredit>();
  const reversed = new Set<string>();
  const ordered = [...credits].sort((a, b) => a.sequence - b.sequence);
  for (const [index, credit] of ordered.entries()) {
    if (credit.sequence !== index + 1) throw new Error('Invalid habit credit sequence.');
    if (credit.kind === 'reverse') {
      const source = credit.reverses ? sources.get(credit.reverses) : undefined;
      if (!source?.routine || reversed.has(source.id) || source.routine.runId !== credit.routine?.runId ||
        source.routine.stepId !== credit.routine?.stepId) throw new Error('Invalid routine credit reversal.');
      reversed.add(source.id);
    } else sources.set(credit.id, credit);
  }
  let total: Pick<HabitEntry, 'value' | 'qualifiedAt'> = { value: 0 };
  for (const credit of sources.values()) {
    if (!reversed.has(credit.id)) total = applyHabitCredit(total, credit, measurement, timezone);
  }
  return total;
}

export function habitDayEligibility(habit: HabitDefinition, version: HabitVersion | undefined,
  pauses: readonly HabitPause[], date: string) {
  if (!version || date < version.startDate || (version.endDate && date > version.endDate) ||
    (version.schedule.kind === 'weekdays' && !version.schedule.days.includes(weekday(date)))) return 'rest';
  if (habit.archiveRanges.some(({ from, until }) => date >= from && (!until || date < until))) return 'archived';
  if (pauses.some(({ startDate, endDate }) => date >= startDate && date <= endDate)) return 'paused';
  // Most dates can be confirmed with one formatter call. Resolve real boundaries
  // for unusual zone transitions, including a calendar date skipped entirely.
  const noon = utcDay(date) + dayMs / 2;
  if (habitDate(noon, habit.timezone) !== date &&
    habitDate(noon - dayMs / 2, habit.timezone) !== date &&
    habitDate(noon + dayMs / 2, habit.timezone) !== date) {
    const [start, end] = habitDayBounds(date, habit.timezone);
    if (start === end) return 'rest';
  }
  return 'eligible';
}

export function habitDayState(habit: HabitDefinition, version: HabitVersion | undefined,
  pauses: readonly HabitPause[], date: string, entry: HabitEntry | undefined, now: number) {
  const eligibility = habitDayEligibility(habit, version, pauses, date);
  if (eligibility !== 'eligible' || !version) return eligibility;
  if (entry?.skipped) return 'skipped';
  if (entry && habitQualification(version.measurement, entry.value).qualifies) return 'complete';
  if (now < habitDayBounds(date, habit.timezone)[1]) return 'open';
  return version.schedule.kind === 'weekly' ? 'uncredited' : 'missed';
}

export function habitWeeklyQuota(habit: HabitDefinition, versions: readonly HabitVersion[],
  pauses: readonly HabitPause[], entries: readonly HabitEntry[], date: string) {
  const start = habitWeekStart(date, habit.weekStart);
  const entriesByDate = new Map(entries.map((entry) => [entry.localDate, entry]));
  let eligible = 0;
  let qualifying = 0;
  let configured = 0;
  for (let i = 0; i < 7; i++) {
    const day = shiftHabitDate(start, i);
    const version = resolveHabitVersion(versions, day);
    if (version?.schedule.kind !== 'weekly') continue;
    configured = version.schedule.quota;
    const entry = entriesByDate.get(day);
    if (entry?.skipped || habitDayEligibility(habit, version, pauses, day) !== 'eligible') continue;
    eligible++;
    if (entry && habitQualification(version.measurement, entry.value).qualifies) qualifying++;
  }
  return { start, end: shiftHabitDate(start, 7), eligible, qualifying, quota: Math.min(eligible, configured) };
}

export function mergeHabitPauses(ranges: readonly Pick<HabitPause, 'startDate' | 'endDate'>[]) {
  const merged: Pick<HabitPause, 'startDate' | 'endDate'>[] = [];
  for (const range of [...ranges].sort((a, b) => a.startDate.localeCompare(b.startDate))) {
    const last = merged.at(-1);
    if (last && utcDay(range.startDate) - utcDay(last.endDate) <= dayMs) {
      if (range.endDate > last.endDate) last.endDate = range.endDate;
    } else merged.push({ startDate: range.startDate, endDate: range.endDate });
  }
  return merged;
}

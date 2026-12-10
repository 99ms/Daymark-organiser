import type { HabitDefinition, HabitEntry, HabitMeasurement, HabitPause, HabitVersion } from '../types/habits.ts';
import { habitDayEligibility, habitQualification, habitWeekStart, shiftHabitDate } from './habitSchedule.ts';

type StreakUnit = 'days' | 'weeks';
interface Opportunity { date: string; unit: StreakUnit; eligible: number; completed: number; partial: number }
export interface HabitCounts { completed: number; eligible: number; partial: number }

export function habitConsistency(habit: HabitDefinition, versions: readonly HabitVersion[], pauses: readonly HabitPause[],
  entries: readonly HabitEntry[], today: string, from?: string, through = shiftHabitDate(today, -1), streakFrom = from) {
  const rules = [...versions].sort((a, b) => a.effectiveDate.localeCompare(b.effectiveDate));
  const daily = new Map(entries.map((entry) => [entry.localDate, entry]));
  const opportunities: Opportunity[] = [];
  const streaks = { days: { current: 0, longest: 0 }, weeks: { current: 0, longest: 0 } };
  const first = rules[0]?.effectiveDate;
  if (!first) return { opportunities, streaks };
  let week = { eligible: 0, completed: 0, partial: 0, quota: 0 };
  let lastUnit: StreakUnit | undefined;
  let rule = -1;
  function add(opportunity: Opportunity) {
    if (!opportunity.eligible) return;
    opportunities.push(opportunity);
    if (streakFrom && opportunity.date < streakFrom) return;
    const streak = streaks[opportunity.unit];
    streak.current = opportunity.completed === opportunity.eligible ? streak.current + 1 : 0;
    streak.longest = Math.max(streak.longest, streak.current);
  }
  for (let date = from && from > first ? from : first; date <= through && date < today; date = shiftHabitDate(date, 1)) {
    while (rule + 1 < rules.length && rules[rule + 1].effectiveDate <= date) rule++;
    const version = rules[rule];
    if (!version) continue;
    const unit = version.schedule.kind === 'weekly' ? 'weeks' : 'days';
    if (lastUnit && unit !== lastUnit) {
      streaks[lastUnit].current = 0;
      week = { eligible: 0, completed: 0, partial: 0, quota: 0 };
    }
    lastUnit = unit;
    const entry = daily.get(date);
    const eligible = !entry?.skipped && habitDayEligibility(habit, version, pauses, date) === 'eligible';
    const value = entry?.value ?? 0;
    const qualifies = eligible && habitQualification(version.measurement, value).qualifies;
    const partial = eligible && !qualifies && value > 0 ? 1 : 0;
    if (version.schedule.kind === 'weekly') {
      week.quota = version.schedule.quota;
      week.eligible += Number(eligible);
      week.completed += Number(qualifies);
      week.partial += partial;
      const tomorrow = shiftHabitDate(date, 1);
      if (habitWeekStart(tomorrow, habit.weekStart) !== tomorrow) continue;
      const quota = Math.min(week.quota, week.eligible);
      add({ date, unit, eligible: quota, completed: Math.min(week.completed, quota), partial: week.partial });
      week = { eligible: 0, completed: 0, partial: 0, quota: 0 };
    } else {
      add({ date, unit, eligible: Number(eligible), completed: Number(qualifies), partial });
    }
  }
  // The current scheme may start today. Its open period contributes no new streak.
  const current = rules.findLast(({ effectiveDate }) => effectiveDate <= today);
  if (current?.schedule.kind === 'weekly') streaks.days.current = 0;
  else if (current) streaks.weeks.current = 0;
  return { opportunities, streaks };
}

export function habitCounts(opportunities: readonly Opportunity[], from: string, through: string): HabitCounts {
  const totals = { eligible: 0, completed: 0, partial: 0 };
  for (const row of opportunities) {
    if (row.date < from || row.date > through) continue;
    totals.eligible += row.eligible;
    totals.completed += row.completed;
    totals.partial += row.partial;
  }
  return totals;
}

export function combineHabitCounts(values: readonly HabitCounts[]): HabitCounts {
  return values.reduce((total, value) => ({
    eligible: total.eligible + value.eligible, completed: total.completed + value.completed, partial: total.partial + value.partial,
  }), { eligible: 0, completed: 0, partial: 0 });
}

export function habitRate(counts: HabitCounts) {
  return counts.eligible ? counts.completed / counts.eligible : null;
}

export function parseHabitAmount(input: string, precision: number) {
  const match = /^(\d*)(?:\.(\d+))?$/.exec(input.trim());
  if (!match || (!match[1] && !match[2]) || (match[2]?.length ?? 0) > precision) {
    throw new Error('Enter a nonnegative amount with at most ' + precision + ' decimal places.');
  }
  const amount = Number((match[1] || '0') + (match[2] ?? '').padEnd(precision, '0'));
  if (!Number.isSafeInteger(amount)) throw new Error('Enter a smaller amount.');
  return amount;
}

export function parseHabitDuration(minuteText: string, hourText: string, secondText = '') {
  const minutes = parseHabitAmount(minuteText || '0', 0);
  const hours = parseHabitAmount(hourText || '0', 0);
  const seconds = hours * 3600 + minutes * 60 + parseHabitAmount(secondText || '0', 0);
  if (!Number.isSafeInteger(seconds)) throw new Error('Enter a shorter duration.');
  return seconds;
}

export function formatHabitValue(measurement: HabitMeasurement, value: number) {
  if (measurement.kind === 'binary') return value ? 'Complete' : 'Incomplete';
  if (measurement.kind === 'amount') {
    const digits = String(value).padStart(measurement.precision + 1, '0');
    const decimal = measurement.precision ? digits.slice(-measurement.precision).replace(/0+$/, '') : '';
    const integer = measurement.precision ? digits.slice(0, -measurement.precision) : digits;
    return integer + (decimal ? '.' + decimal : '') + ' ' + measurement.unit;
  }
  const hours = Math.floor(value / 3600);
  const minutes = Math.floor(value % 3600 / 60);
  const seconds = value % 60;
  return [hours ? hours + ' h' : '', minutes || (!hours && !seconds) ? minutes + ' min' : '', seconds ? seconds + ' s' : '']
    .filter(Boolean).join(' ');
}

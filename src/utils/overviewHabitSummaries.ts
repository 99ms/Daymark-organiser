import { readHabitDashboard, type HabitDashboardRow } from '../services/habits.ts';
import { combineHabitCounts, habitConsistency, habitCounts, habitRate } from './habitConsistency.ts';
import { habitDate, habitDayEligibility, habitQualification, habitWeekStart,
  habitWeeklyQuota, resolveHabitVersion, shiftHabitDate } from './habitSchedule.ts';

export async function readOverviewHabits(generation: string, now: number, range: 'week' | 'summary') {
  const data = await readHabitDashboard(generation, now, range);
  return { data, zones: data.map(({ habit }) => habit.timezone) };
}

export async function overviewBinaryReceipt(id: string, date: string, revision: string | null) {
  const input = new TextEncoder().encode(JSON.stringify([id, date, revision]));
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', input));
  return 'overview-check:' + Array.from(digest, (byte) => byte.toString(16).padStart(2, '0')).join('');
}

export function overviewHabitsToday(rows: HabitDashboardRow[], now: number, categoryId: string) {
  return rows.flatMap((row) => {
    const { habit, versions, pauses, entries } = row;
    if (habit.archivedAt || (categoryId && habit.categoryId !== categoryId)) return [];
    const date = habitDate(now, habit.timezone);
    const version = resolveHabitVersion(versions, date);
    const entry = entries.find(({ localDate }) => localDate === date);
    if (!version || entry?.skipped || habitDayEligibility(habit, version, pauses, date) !== 'eligible') return [];
    return [{ habit, date, version, entry, complete: habitQualification(version.measurement, entry?.value ?? 0).qualifies,
      quota: version.schedule.kind === 'weekly' ? habitWeeklyQuota(habit, versions, pauses, entries, date) : undefined }];
  });
}

export function overviewHabitConsistency(rows: HabitDashboardRow[], now: number, categoryId: string) {
  const days = Array.from({ length: 7 }, () => ({ complete: 0, partial: 0, missed: 0, neutral: 0 }));
  const totals = rows.flatMap(({ habit, versions, pauses, entries }) => {
    if (habit.archivedAt || (categoryId && habit.categoryId !== categoryId)) return [];
    const today = habitDate(now, habit.timezone);
    const week = habitWeekStart(today, habit.weekStart);
    const month = today.slice(0, 7) + '-01';
    const start = shiftHabitDate(week < month ? week : month, -6);
    const { opportunities } = habitConsistency(habit, versions, pauses, entries, today, start);
    const entryByDate = new Map(entries.map((entry) => [entry.localDate, entry]));
    days.forEach((counts, index) => {
      const date = shiftHabitDate(today, index - days.length);
      const version = resolveHabitVersion(versions, date);
      const entry = entryByDate.get(date);
      if (!version || entry?.skipped || habitDayEligibility(habit, version, pauses, date) !== 'eligible') counts.neutral++;
      else if (habitQualification(version.measurement, entry?.value ?? 0).qualifies) counts.complete++;
      else if (entry?.value) counts.partial++;
      else if (version.schedule.kind === 'weekly') counts.neutral++;
      else counts.missed++;
    });
    return [{ week: habitCounts(opportunities, week, today), month: habitCounts(opportunities, month, today) }];
  });
  const week = combineHabitCounts(totals.map((row) => row.week));
  const month = combineHabitCounts(totals.map((row) => row.month));
  return { week, month, weekRate: habitRate(week), monthRate: habitRate(month), days };
}

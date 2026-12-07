import test from 'node:test';
import assert from 'node:assert/strict';
import type { HabitDefinition, HabitEntry, HabitPause, HabitVersion } from '../types/habits.ts';
import {
  habitDate, habitDayBounds, habitDayState, habitQualification, habitWeeklyQuota, isHabitDate,
  mergeHabitPauses, nextHabitVersionDate, resolveHabitVersion,
} from './habitSchedule.ts';

const stamp = '2024-02-28T12:00:00.000Z';
const record = { createdAt: stamp, updatedAt: stamp, revision: 'rev' };
const habit: HabitDefinition = {
  ...record, id: 'read', name: 'Read', timezone: 'America/New_York', weekStart: 1, archiveRanges: [],
};
const daily: HabitVersion = {
  ...record, habitId: habit.id, effectiveDate: '2024-02-01', startDate: '2024-02-28',
  schedule: { kind: 'daily' }, measurement: { kind: 'amount', target: 2000, precision: 2, unit: 'pages' },
};

test('daily and weekday eligibility distinguish neutral dates from misses and retain partial measurements', () => {
  const now = Date.parse('2024-03-02T20:00:00Z');
  const entry: HabitEntry = {
    ...record, habitId: habit.id, localDate: '2024-02-29', versionDate: daily.effectiveDate,
    value: 1500, creditCount: 1, skipped: false,
  };
  const state = (date: string, version = daily, pauses: HabitPause[] = [], value?: HabitEntry) =>
    habitDayState(habit, version, pauses, date, value, now);
  assert.equal(state('2024-02-27'), 'rest');
  assert.equal(state('2024-02-29', daily, [], entry), 'missed');
  assert.deepEqual(habitQualification(daily.measurement, entry.value), { qualifies: false, fraction: .75 });
  assert.equal(state('2024-02-29', daily, [], { ...entry, skipped: true }), 'skipped');
  assert.equal(state('2024-02-29', daily, [{ ...record, habitId: habit.id,
    startDate: '2024-02-29', endDate: '2024-03-01' }], { ...entry, skipped: true }), 'paused');
  assert.equal(state('2024-03-02'), 'open');
  assert.equal(state('2024-03-02', { ...daily, schedule: { kind: 'weekdays', days: [1, 3, 5] } }), 'rest');
});

test('flexible quotas respect partial opening and final weeks, pauses, skips, and daily qualification', () => {
  const weekly: HabitVersion = { ...daily, endDate: '2024-03-05', schedule: { kind: 'weekly', quota: 4 } };
  const pause: HabitPause = { ...record, habitId: habit.id, startDate: '2024-02-29', endDate: '2024-03-01' };
  const entry = (localDate: string, value: number, skipped: boolean): HabitEntry => ({
    ...record, habitId: habit.id, localDate, value, skipped, creditCount: 1, versionDate: weekly.effectiveDate,
  });
  const entries = [entry('2024-02-28', 3000, false), entry('2024-03-02', 0, true), entry('2024-03-03', 1999, false)];
  assert.deepEqual(habitWeeklyQuota(habit, [weekly], [pause], entries, '2024-02-28'),
    { start: '2024-02-26', end: '2024-03-04', eligible: 2, qualifying: 1, quota: 2 });
  assert.deepEqual(habitWeeklyQuota(habit, [weekly], [], [], '2024-03-05'),
    { start: '2024-03-04', end: '2024-03-11', eligible: 2, qualifying: 0, quota: 2 });
  assert.equal(habitDayState(habit, weekly, [pause], '2024-02-28', undefined, Date.parse('2024-03-05')), 'uncredited');
});

test('future version boundaries preserve prior targets and weekly changes take effect at the pinned week start', () => {
  const weekly: HabitVersion = { ...daily, effectiveDate: '2024-03-04', measurement: { kind: 'duration', targetSeconds: 120 },
    schedule: { kind: 'weekly', quota: 3 } };
  assert.equal(nextHabitVersionDate('2024-02-28', 1, daily, daily), '2024-02-29');
  assert.equal(nextHabitVersionDate('2024-02-28', 1, daily, weekly), '2024-03-04');
  assert.equal(nextHabitVersionDate('2024-03-04', 1, weekly, daily), '2024-03-11');
  assert.equal(resolveHabitVersion([weekly, daily], '2024-03-03')?.measurement.kind, 'amount');
  assert.equal(resolveHabitVersion([weekly, daily], '2024-03-04')?.measurement.kind, 'duration');
});

test('pause intervals merge across adjacent calendar dates including leap day', () => {
  assert.deepEqual(mergeHabitPauses([
    { startDate: '2024-03-01', endDate: '2024-03-02' }, { startDate: '2024-02-27', endDate: '2024-02-29' },
    { startDate: '2024-02-28', endDate: '2024-02-28' }, { startDate: '2024-03-04', endDate: '2024-03-05' },
  ]), [{ startDate: '2024-02-27', endDate: '2024-03-02' }, { startDate: '2024-03-04', endDate: '2024-03-05' }]);
  assert.equal(isHabitDate('2024-02-29'), true);
  assert.equal(isHabitDate('2025-02-29'), false);
});

test('pinned local dates and half-open day boundaries survive DST and a nonexistent local day', () => {
  const duration = (date: string, zone: string) => {
    const [start, end] = habitDayBounds(date, zone);
    return (end - start) / 3_600_000;
  };
  assert.equal(duration('2024-03-10', habit.timezone), 23);
  assert.equal(duration('2024-11-03', habit.timezone), 25);
  assert.equal(duration('2011-12-30', 'Pacific/Apia'), 0);
  assert.equal(habitDate(Date.parse('2024-03-10T04:59:59Z'), habit.timezone), '2024-03-09');
  assert.equal(habitDate(Date.parse('2024-03-10T05:00:00Z'), habit.timezone), '2024-03-10');
});

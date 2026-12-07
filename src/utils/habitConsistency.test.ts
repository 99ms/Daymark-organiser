import test from 'node:test';
import assert from 'node:assert/strict';
import type { HabitDefinition, HabitEntry, HabitPause, HabitVersion } from '../types/habits.ts';
import { combineHabitCounts, formatHabitValue, habitConsistency, habitCounts, habitRate, parseHabitAmount, parseHabitDuration } from './habitConsistency.ts';
import { habitDate, shiftHabitDate } from './habitSchedule.ts';

const start = '2024-02-26';
const stamp = '2024-02-26T12:00:00.000Z';
const record = { revision: 'a', createdAt: stamp, updatedAt: stamp };
const habit: HabitDefinition = { ...record, id: 'h', name: 'Practice', timezone: 'America/New_York', weekStart: 1, archiveRanges: [] };
const daily: HabitVersion = { ...record, habitId: 'h', effectiveDate: start, startDate: start,
  schedule: { kind: 'daily' }, measurement: { kind: 'amount', target: 125, precision: 2, unit: 'pages' } };
const day = (date: string, value = 125, skipped = false): HabitEntry => ({
  ...record, habitId: 'h', localDate: date, versionDate: start, value, skipped, creditCount: value ? 1 : 0,
});
const pause: HabitPause = { ...record, habitId: 'h', startDate: '2024-02-29', endDate: '2024-02-29' };

test('closed fixed streaks skip neutral dates and split on a partial or unlogged eligible day', () => {
  const weekdays: HabitVersion = { ...daily, schedule: { kind: 'weekdays', days: [1, 2, 3, 4, 5] } };
  const entries = [
    day(start), day('2024-02-27'), day('2024-02-28', 0, true), day('2024-03-01'),
    day('2024-03-04', 124), day('2024-03-05'), day('2024-03-06'),
  ];
  const result = habitConsistency(habit, [weekdays], [pause], entries, '2024-03-06');
  assert.deepEqual(result.streaks.days, { current: 1, longest: 3 });
  assert.deepEqual(habitCounts(result.opportunities, '2024-02-01', '2024-02-29'), { eligible: 2, completed: 2, partial: 0 });
  assert.deepEqual(habitCounts(result.opportunities, '2024-03-04', '2024-03-10'), { eligible: 2, completed: 1, partial: 1 });
  assert.deepEqual(habitConsistency(habit, [weekdays], [pause], entries, '2024-03-08').streaks.days, { current: 0, longest: 3 });
});

test('flex streaks use closed weeks and assign cross-month weeks to their last nominal date', () => {
  const weekly: HabitVersion = {
    ...daily, startDate: '2024-02-28', endDate: '2024-03-14', schedule: { kind: 'weekly', quota: 3 },
  };
  const extendedPause = { ...pause, startDate: '2024-02-28', endDate: '2024-02-29' };
  const entries = [day('2024-03-01', 125, true), day('2024-03-02'), day('2024-03-03'),
    day('2024-03-04'), day('2024-03-08'), day('2024-03-10'), day('2024-03-11')];
  const open = habitConsistency(habit, [weekly], [extendedPause], entries, '2024-03-13');
  assert.deepEqual(open.streaks.weeks, { current: 2, longest: 2 });
  assert.deepEqual(habitCounts(open.opportunities, '2024-02-01', '2024-02-29'), { eligible: 0, completed: 0, partial: 0 });
  assert.deepEqual(habitCounts(open.opportunities, '2024-03-01', '2024-03-31'), { eligible: 5, completed: 5, partial: 0 });
  const closed = habitConsistency(habit, [weekly], [extendedPause], entries, '2024-03-25');
  assert.deepEqual(closed.streaks.weeks, { current: 0, longest: 2 });
  assert.deepEqual(habitCounts(closed.opportunities, '2024-03-11', '2024-03-17'), { eligible: 3, completed: 1, partial: 0 });
});

test('historical target changes and new streak units preserve old counts; weighted rates handle empty periods', () => {
  const weekly: HabitVersion = { ...daily, effectiveDate: '2024-03-04', schedule: { kind: 'weekly', quota: 2 },
    measurement: { kind: 'duration', targetSeconds: 180 } };
  const result = habitConsistency(habit, [daily, weekly], [], [
    day(start), day(shiftHabitDate(start, 1)), day('2024-03-04', 180), day('2024-03-05', 200),
  ], habitDate(Date.parse('2024-03-11T04:00:00Z'), habit.timezone));
  assert.deepEqual(result.streaks, { days: { current: 0, longest: 2 }, weeks: { current: 1, longest: 1 } });
  const a = habitCounts(result.opportunities, start, '2024-03-03');
  const b = habitCounts(result.opportunities, '2024-03-04', '2024-03-10');
  assert.equal(habitRate(combineHabitCounts([a, b])), 4 / 9);
  assert.equal(habitRate(combineHabitCounts([])), null);
});

test('scaled input is exact and elapsed duration preserves whole seconds', () => {
  assert.equal(parseHabitAmount('1.25', 2), 125);
  assert.equal(parseHabitAmount('.005', 3), 5);
  assert.throws(() => parseHabitAmount('1.001', 2));
  assert.throws(() => parseHabitAmount('1e3', 0));
  assert.throws(() => parseHabitAmount('9007199254740992', 0));
  assert.equal(parseHabitDuration('35', '1', '17'), 5717);
  assert.equal(formatHabitValue({ kind: 'duration', targetSeconds: 60 }, 5717), '1 h 35 min 17 s');
  assert.equal(formatHabitValue(daily.measurement, 155), '1.55 pages');
});

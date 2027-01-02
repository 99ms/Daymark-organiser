import test from 'node:test';
import assert from 'node:assert/strict';
import type { GoalSummary, Task } from '../types/index.ts';
import { analyticsCalendar } from './analyticsCalendar.ts';
import { recordedTaskStreaks, estimationRows, estimationSummary, frozenGoalObservation, trailingStatisticsRange } from './statisticsAnalytics.ts';

test('Statistics presets include today and compare an adjacent equal date span across DST', () => {
  for (const size of [7, 30, 90] as const) {
    const selection = trailingStatisticsRange('2026-03-10', size);
    const result = analyticsCalendar(selection, { zone: 'America/New_York', weekStart: 1 }, 'daily');
    assert.equal(result.buckets.length, size);
    assert.equal(result.previous.until, result.current.from);
    assert.equal(result.current.until, '2026-03-11');
    assert.equal(result.current.end - result.current.start, (size * 24 - 1) * 3_600_000);
  }
});

test('estimation separates completed and ongoing cohorts and excludes empty legacy aggregates', () => {
  const period = analyticsCalendar({ kind: 'daily', date: '2026-03-08' }, { zone: 'UTC', weekStart: 0 }, 'daily').current;
  const task = (id: string, fields: Partial<Task>): Task => ({
    id, title: id, dueDate: '2026-03-08', duration: 10, completed: true, completedAt: '2026-03-08T00:00:00Z',
    categoryId: '', priorityId: '', tags: [], subtasks: [], createdAt: '', updatedAt: '', ...fields,
  });
  const rows = estimationRows([
    task('under', { totalTrackedSeconds: 900, archived: true }), task('over', { totalTrackedSeconds: 300 }),
    task('imported-zero', { totalTrackedSeconds: 0 }),
    task('omitted', {}), task('no-estimate', { duration: undefined, totalTrackedSeconds: 90 }),
    task('ongoing', { completed: false, completedAt: undefined, totalTrackedSeconds: 90 }),
    task('exclusive', { completedAt: '2026-03-09T00:00:00Z', totalTrackedSeconds: 90 }),
    task('undated', { completedAt: '2026-03-08', totalTrackedSeconds: 90 }),
  ], period, period.end);
  assert.deepEqual(rows.map((row) => [row.task.id, row.difference, row.percent]), [
    ['under', 300, 50], ['over', -300, -50], ['ongoing', -510, -85],
  ]);
  const summary = estimationSummary(rows.filter(({ task }) => task.completed));
  assert.equal(summary.count, 2);
  assert.equal(summary.meanError, 300);
  assert.equal(summary.weightedError, 50);
  assert.equal(estimationSummary([]).weightedError, null);
  assert.equal(recordedTaskStreaks([
    task('day-1', {}), task('day-1-repeat', {}), task('day-2', { completedAt: '2026-03-09T00:00:00Z' }),
    task('undated', { completedAt: '2026-03-10' }),
  ], 'UTC', '2026-03-10').best, 2);
});

test('recorded task streaks use unique local completion days and expire after a missed day', () => {
  const completion = (completedAt: string, fields: Partial<Task> = {}) => ({
    completedAt, completed: true, ...fields,
  } as Task);
  const tasks = [
    completion('2026-03-08T04:45:00Z', { archived: true }), // March 7 locally
    completion('2026-03-09T03:30:00Z'),
    completion('2026-03-09T03:45:00Z'),
    completion('2026-03-09T23:00:00Z', { recurrenceSkipped: true }),
    completion('2026-03-10T03:00:00Z', { completed: false }),
    completion('2026-03-10'),
    completion('2026-03-11T05:00:00Z'),
  ];
  const zone = 'America/New_York';
  assert.deepEqual(recordedTaskStreaks(tasks, zone, '2026-03-08'), { current: 2, best: 2, activeToday: true });
  assert.deepEqual(recordedTaskStreaks(tasks, zone, '2026-03-09'), { current: 2, best: 2, activeToday: false });
  assert.deepEqual(recordedTaskStreaks(tasks, zone, '2026-03-10'), { current: 0, best: 2, activeToday: false });
  assert.deepEqual(recordedTaskStreaks([], zone, '2026-03-10'), { current: 0, best: 0, activeToday: false });
});

test('unavailable frozen goal observations are distinct from observed zeroes', () => {
  const observation: GoalSummary = {
    period: { id: 'saved', zone: 'UTC', start: 0, end: 86_400_000, weekStart: 1,
      localStart: '1970-01-01', localEnd: '1970-01-02' },
    configuration: { type: 'daily', targetCount: 80, unit: '%', tracking: { method: 'habit-consistency' } },
    reason: 'period-end', value: 0, eligible: 0, completed: 0, achieved: false, unavailable: true,
  };
  assert.deepEqual(frozenGoalObservation(observation), { value: null, achieved: null });
  assert.deepEqual(frozenGoalObservation({ ...observation, eligible: 1, unavailable: undefined }), { value: 0, achieved: false });
});

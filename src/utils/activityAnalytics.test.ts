import test from 'node:test';
import assert from 'node:assert/strict';
import { analyticsCalendar } from './analyticsCalendar.ts';
import { calculateActivityAnalytics } from './activityAnalytics.ts';

const task = (id: string, fields: Record<string, unknown> = {}) => ({ id, title: id, dueDate: '2026-12-07', priorityId: 'high', categoryId: 'work', tags: [], completed: false, subtasks: [], createdAt: '2026-12-01T00:00:00.000Z', updatedAt: '2026-12-01T00:00:00.000Z', ...fields }) as any;
const query = () => {
  const selection = { kind: 'custom' as const, from: '2026-12-01', through: '2026-12-07' };
  const calendar = { zone: 'UTC', weekStart: 1 as const };
  return { ...calendar, ...analyticsCalendar(selection, calendar, 'daily'), now: Date.parse('2026-12-08T00:00:00.000Z') };
};
const sources = (extra: Record<string, unknown> = {}) => ({ tasks: [], habits: [], habitVersions: [], habitPauses: [], habitEntries: [], routineRuns: [], routines: [], measuredSessions: [], projects: [], goals: [], ...extra }) as any;

test('activity aggregation counts retained task completion dimensions and overdue carryover', () => {
  const result = calculateActivityAnalytics(sources({ tasks: [
    task('on-time', { completed: true, completedAt: '2026-12-03T12:00:00.000Z' }),
    task('late', { dueDate: '2026-12-02', completed: true, completedAt: '2026-12-04T12:00:00.000Z', priorityId: 'critical', projectId: 'p' }),
    task('open', { dueDate: '2026-11-30' }),
  ] }), query());
  assert.equal(result.current.completed, 2);
  assert.equal(result.current.onTime, 1);
  assert.equal(result.current.late, 1);
  assert.equal(result.current.overdue, 1);
  assert.equal(result.current.carryover, 1);
  assert.equal(result.current.byPriority.get('critical'), 1);
  assert.equal(result.current.byProject.get('p'), 1);
});

test('activity excludes open routine runs and reports required and skipped steps', () => {
  const result = calculateActivityAnalytics(sources({ routineRuns: [{ id: 'run', routineId: 'r', nominalDate: '2026-12-05', status: 'complete', endedAt: '2026-12-05T08:00:00.000Z', startedAt: '2026-12-05T07:00:00.000Z', updatedAt: '2026-12-05T08:00:00.000Z', revision: '1', template: { name: 'Morning', timezone: 'UTC', activation: { kind: 'manual' }, steps: [{ id: 'a', name: 'A', required: true, estimatedSeconds: 60 }, { id: 'b', name: 'B', required: false }] }, outcomes: [{ stepId: 'a', status: 'complete', at: '2026-12-05T07:30:00.000Z' }, { stepId: 'b', status: 'skipped', at: '2026-12-05T07:40:00.000Z' }] }, { id: 'open', routineId: 'r', nominalDate: '2026-12-05', status: 'running', startedAt: '2026-12-05T09:00:00.000Z', updatedAt: '2026-12-05T09:00:00.000Z', revision: '1', template: { name: 'Morning', timezone: 'UTC', activation: { kind: 'manual' }, steps: [] }, outcomes: [] }] }), query());
  assert.equal(result.current.routines.complete, 1);
  assert.equal(result.current.routines.required, 1);
  assert.equal(result.current.routines.requiredCompleted, 1);
  assert.equal(result.current.routines.skippedSteps.get('b'), 1);
});

test('insights remain evidence-based and show an insufficient-data state', () => {
  const result = calculateActivityAnalytics(sources(), query());
  assert.equal(result.insights.length, 1);
  assert.equal(result.insights[0].sampleSize, 0);
  assert.match(result.insights[0].text, /not enough reliable/i);
});

test('activity compares floating deadlines in the reporting zone and keeps undated completions out of carryover', () => {
  const result = calculateActivityAnalytics(sources({ tasks: [
    task('before-local-deadline', { completed: true, dueDate: '2026-12-03', dueTime: '18:00', completedAt: '2026-12-03T22:45:00Z' }),
    task('after-local-deadline', { completed: true, dueDate: '2026-12-03', dueTime: '18:00', completedAt: '2026-12-03T23:15:00Z' }),
    task('undated', { completed: true }),
    task('overdue-today', { dueTime: '17:00' }),
  ] }), { ...query(), zone: 'America/New_York' });
  assert.deepEqual([result.current.completed, result.current.onTime, result.current.late, result.current.overdue, result.current.carryover], [2, 1, 1, 1, 0]);
  assert.equal(result.buckets.at(-1)?.overdue, 1);
});

test('a completion just after the deadline is late even in the same wall-clock second', () => {
  const result = calculateActivityAnalytics(sources({ tasks: [
    task('at-deadline', { dueTime: '18:00', completed: true, completedAt: '2026-12-07T18:00:00.000Z' }),
    task('after-deadline', { dueTime: '18:00', completed: true, completedAt: '2026-12-07T18:00:00.001Z' }),
  ] }), query());
  assert.deepEqual([result.current.onTime, result.current.late], [1, 1]);
});

test('habit comparison includes the leading flexible week and excludes open and future days', () => {
  const calendar = { zone: 'UTC', weekStart: 1 as const };
  const range = analyticsCalendar({ kind: 'custom', from: '2026-12-07', through: '2026-12-10' }, calendar, 'daily');
  const effectiveDate = '2026-11-30';
  const result = calculateActivityAnalytics(sources({
    habits: [{ id: 'weekly', timezone: 'UTC', weekStart: 1, archiveRanges: [] },
      { id: 'daily', timezone: 'UTC', weekStart: 1, archiveRanges: [] }],
    habitVersions: [{ habitId: 'weekly', effectiveDate, startDate: effectiveDate, schedule: { kind: 'weekly', quota: 2 }, measurement: { kind: 'binary' } },
      { habitId: 'daily', effectiveDate, startDate: effectiveDate, schedule: { kind: 'daily' }, measurement: { kind: 'binary' } }],
    habitEntries: [{ habitId: 'weekly', localDate: '2026-11-30', value: 1 },
      { habitId: 'weekly', localDate: '2026-12-01', value: 1 }, { habitId: 'daily', localDate: '2026-12-07', value: 1 }],
  }), { ...calendar, ...range, now: Date.parse('2026-12-08T12:00:00Z') });
  assert.deepEqual([result.previous.habit.completed, result.previous.habit.eligible, result.previous.habit.consistency], [2, 6, 1 / 3]);
  assert.deepEqual([result.current.habit.completed, result.current.habit.eligible, result.current.habit.consistency], [1, 1, 1]);
  assert.equal(result.current.habit.dailyStreak, 1);
  assert.equal(result.current.habit.weeklyStreak, 0);
});

test('current habit streaks exclude consecutive completions from the previous period', () => {
  const effectiveDate = '2026-11-24';
  const result = calculateActivityAnalytics(sources({
    habits: [{ id: 'daily', timezone: 'UTC', weekStart: 1, archiveRanges: [] }],
    habitVersions: [{ habitId: 'daily', effectiveDate, startDate: effectiveDate, schedule: { kind: 'daily' }, measurement: { kind: 'binary' } }],
    habitEntries: ['2026-11-28', '2026-11-29', '2026-11-30', '2026-12-01'].map((localDate) => ({ habitId: 'daily', localDate, value: 1 })),
  }), query());
  assert.deepEqual([result.previous.habit.completed, result.current.habit.completed, result.current.habit.dailyStreak], [3, 1, 1]);
  assert.equal(result.buckets.reduce((sum, row) => sum + row.habit.eligible, 0), 7);
});

test('routine analytics keeps unavailable estimates distinct and reports the saved skipped step name', () => {
  const endedAt = '2026-12-04T10:00:00Z';
  const result = calculateActivityAnalytics(sources({
    routineRuns: [{ id: 'run', status: 'incomplete', endedAt,
      template: { steps: [{ id: 's', name: 'Retained step', required: false }] },
      outcomes: [{ stepId: 's', status: 'skipped', at: endedAt }] }],
  }), query());
  assert.equal(result.currentRoutineRate, 0);
  assert.equal(result.current.routines.estimatedSeconds, null);
  assert.equal(result.current.routines.skippedStepNames.get('s'), 'Retained step');
});

test('routine rate is a terminal cohort comparison and ignores invalid and future endings', () => {
  const template = { steps: [] };
  const run = (id: string, status: string, endedAt?: string) => ({ id, status, endedAt, template, outcomes: [] });
  const result = calculateActivityAnalytics(sources({ routineRuns: [
    run('a', 'complete', '2026-12-04T10:00:00Z'), run('b', 'incomplete', '2026-12-04T10:00:00Z'),
    run('c', 'complete', '2026-11-29T10:00:00Z'), run('unknown', 'interrupted'),
    run('future', 'complete', '2026-12-07T20:00:00Z'),
  ] }), { ...query(), now: Date.parse('2026-12-07T12:00:00Z') });
  assert.equal(result.currentRoutineRate, 0.5);
  assert.equal(result.previousRoutineRate, 1);
  assert.equal(result.comparisons.routineCompletionRate, -0.5);
});

test('routine insight requires three matched completed runs and excludes interrupted work from its threshold', () => {
  const template = { steps: [{ id: 's', estimatedSeconds: 100, required: true }] };
  const runs = Array.from({ length: 4 }, (_, i) => ({ id: 'r' + i, status: i === 3 ? 'interrupted' : 'complete',
    endedAt: '2026-12-04T10:00:00Z', template, outcomes: [] }));
  const sessions = runs.map(({ id }, i) => ({ id: 's' + i, durationSeconds: i === 3 ? 400 : 120,
    owner: { kind: 'routine-step', runId: id, stepId: 's' } }));
  const below = calculateActivityAnalytics(sources({ routineRuns: runs, measuredSessions: [...sessions, sessions[0]] }), query());
  assert.equal(below.current.routines.measuredSeconds, 760);
  assert.equal(below.insights[0].sampleSize, 0);
  const above = calculateActivityAnalytics(sources({ routineRuns: runs,
    measuredSessions: [{ ...sessions[0], durationSeconds: 121 }, ...sessions.slice(1)] }), query());
  assert.equal(above.insights[0].sampleSize, 3);
});

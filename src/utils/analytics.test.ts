import assert from 'node:assert/strict';
import test from 'node:test';
import type { ActiveTimerState, Goal, Project, Task, TimeBlock, TimerSession } from '../types/index.ts';
import type { HabitDefinition, HabitEntry, HabitVersion } from '../types/habits.ts';
import type { MeasuredSession } from '../types/measuredTime.ts';
import type { RoutineRun } from '../types/routines.ts';
import { calculateAnalytics, type AnalyticsQuery, type AnalyticsSources } from './analytics.ts';
import { analyticsCalendar } from './analyticsCalendar.ts';
import { analyticsOwnerKey } from './analyticsTime.ts';
import { shiftHabitDate } from './habitSchedule.ts';

const stamp = '2026-03-01T00:00:00Z';
const metadata = { revision: 'revision', createdAt: stamp, updatedAt: stamp };
const sources = (fields: Partial<AnalyticsSources> = {}): AnalyticsSources => ({
  tasks: [], timeBlocks: [], projects: [], goals: [], habits: [], habitVersions: [], habitPauses: [], habitEntries: [],
  habitCredits: [], routineRuns: [], measuredSessions: [], ...fields,
});
const query = (from = '2026-03-07', through = '2026-03-09', fields: Partial<AnalyticsQuery> = {}): AnalyticsQuery => ({
  zone: 'America/New_York', weekStart: 1, interval: 'daily', now: Date.parse('2026-04-01T00:00:00Z'),
  selection: { kind: 'custom', from, through }, ...fields,
});
const task = (id: string, fields: Partial<Task> = {}): Task => ({
  id, title: id, priorityId: 'low', categoryId: '', tags: [], subtasks: [], dueDate: '', completed: false,
  createdAt: stamp, updatedAt: stamp, ...fields,
});
const session = (id: string, startTime: string, durationSeconds: number, fields: Partial<TimerSession> = {}): TimerSession =>
  ({ id, startTime, endTime: new Date(Date.parse(startTime) + durationSeconds * 1000).toISOString(), durationSeconds, ...fields });
const habit = (id: string, fields: Partial<HabitDefinition> = {}): HabitDefinition =>
  ({ ...metadata, id, name: id, timezone: 'America/New_York', weekStart: 1, archiveRanges: [], ...fields });
const version = (habitId: string, fields: Partial<HabitVersion> = {}): HabitVersion =>
  ({ ...metadata, habitId, effectiveDate: '2026-03-01', startDate: '2026-03-01', schedule: { kind: 'daily' },
    measurement: { kind: 'binary' }, ...fields });
const entry = (habitId: string, localDate: string, value = 1): HabitEntry =>
  ({ ...metadata, habitId, localDate, value, versionDate: '2026-03-01', creditCount: 1, skipped: false });
const block = (id: string, fields: Partial<TimeBlock> = {}): TimeBlock =>
  ({ ...metadata, id, localDate: '2026-03-08', startMinute: 540, endMinute: 600, type: 'activity', ...fields });
const run = (id: string, status: RoutineRun['status'], endedAt?: string): RoutineRun =>
  ({ id, revision: 'revision', routineId: 'deleted-routine', status, endedAt, nominalDate: '2026-03-08',
    startedAt: stamp, updatedAt: endedAt ?? stamp, outcomes: [],
    template: { name: 'Retained routine', timezone: 'UTC', activation: { kind: 'manual' }, steps: [] } });

test('analytics calendar honors calendar comparisons, clipped buckets, and range limits', () => {
  const calendar = { zone: 'America/New_York', weekStart: 1 } as const;
  const monthly = analyticsCalendar({ kind: 'monthly', date: '2024-03-20' }, calendar, 'monthly');
  assert.deepEqual([monthly.previous.from, monthly.previous.until, monthly.current.until],
    ['2024-02-01', '2024-03-01', '2024-04-01']);
  assert.equal((monthly.previous.end - monthly.previous.start) / 3_600_000, 29 * 24);
  assert.equal((monthly.current.end - monthly.current.start) / 3_600_000, 31 * 24 - 1);
  const weekly = analyticsCalendar({ kind: 'weekly', date: '2026-03-08' }, calendar, 'daily');
  assert.equal(weekly.current.from, '2026-03-02');
  assert.equal(weekly.previous.from, '2026-02-23');
  const sunday = analyticsCalendar({ kind: 'weekly', date: '2026-03-08' }, { ...calendar, weekStart: 0 }, 'weekly');
  assert.equal(sunday.current.from, '2026-03-08');
  const custom = analyticsCalendar({ kind: 'custom', from: '2026-03-04', through: '2026-03-09' }, calendar, 'weekly');
  assert.equal(custom.previous.from, '2026-02-26');
  assert.deepEqual(custom.buckets.map(({ from, until }) => [from, until]),
    [['2026-03-04', '2026-03-09'], ['2026-03-09', '2026-03-10']]);
  assert.throws(() => analyticsCalendar({ kind: 'daily', date: '2026-02-30' }, calendar, 'daily'), RangeError);
  assert.throws(() => analyticsCalendar({ kind: 'custom', from: '2000-01-01', through: '2026-01-01' }, calendar, 'daily'), RangeError);
});

test('analytics splits elapsed time at real midnight, with DST gaps, folds, and skipped dates', () => {
  const spring = session('spring', '2026-03-08T04:59:59.500Z', 10);
  const spanning = session('long', '2026-03-08T05:00:00Z', 24 * 3600);
  const output = calculateAnalytics(sources({ tasks: [task('spring', { timerSessions: [spring, spanning] })] }), query());
  assert.deepEqual(output.buckets.map((bucket) => bucket.time.finalizedSeconds), [0, 23 * 3600 + 10, 3600]);
  assert.equal(output.current.time.finalizedSeconds, 24 * 3600 + 10);
  assert.equal(output.current.time.overlappingFinalizedWallSeconds, 9.5);
  const fall = session('fall', '2026-11-01T04:00:00Z', 25 * 3600 + 1);
  const folded = calculateAnalytics(sources({ tasks: [task('fall', { timerSessions: [fall] })] }),
    query('2026-11-01', '2026-11-02', { now: Date.parse('2026-11-03T00:00:00Z') }));
  assert.deepEqual(folded.buckets.map((bucket) => bucket.time.finalizedSeconds), [25 * 3600, 1]);
  const skipped = analyticsCalendar({ kind: 'daily', date: '2011-12-30' }, { zone: 'Pacific/Apia', weekStart: 1 }, 'daily');
  assert.equal(skipped.current.start, skipped.current.end);
});

test('analytics deduplicates canonical measured sessions and keeps work and provisional Focus separate', () => {
  const finalized = session('saved', '2026-03-08T10:00:00Z', 120);
  const owner = { kind: 'routine-step', runId: 'deleted-run', stepId: 'step' } as const;
  const measured: MeasuredSession = { ...session('measured', '2026-03-08T10:00:30Z', 60),
    endTime: '2026-03-08T10:01:30Z', blockId: 'deleted-block', label: 'Old step', owner, habitId: 'old-habit', credits: [] };
  const active: ActiveTimerState = { taskId: 'archived', sessionId: 'live', isRunning: true, startTime: '2026-03-08T10:04:00Z' };
  const q = query('2026-03-08', '2026-03-08', { now: Date.parse('2026-03-08T10:10:00Z') });
  const data = sources({ tasks: [task('archived', { archived: true, categoryId: 'current-cat', projectId: 'current-project',
    timerSessions: [finalized, finalized] })], measuredSessions: [measured, measured], activeTimer: active,
    focus: { taskId: 'archived', phase: 'work', status: 'running', timer: active, revision: 'focus',
      remainingMs: 0, deadline: Date.parse('2026-03-08T10:05:00Z') } });
  const { current } = calculateAnalytics(data, q);
  assert.equal(current.time.finalizedSeconds, 180);
  assert.equal(current.time.provisionalSeconds, 60);
  assert.deepEqual(current.time.focus, { finalizedSeconds: null, provisionalSeconds: 60 });
  assert.equal(current.time.overlappingFinalizedWallSeconds, 60);
  assert.equal(current.time.byOwner.get(analyticsOwnerKey(owner))?.finalizedSeconds, 60);
  assert.deepEqual([...current.time.byOwner.get(analyticsOwnerKey(owner))!.recordedLabels], ['Old step']);
  assert.deepEqual(current.time.byCurrentCategory.get('current-cat'), { finalizedSeconds: 120, provisionalSeconds: 60 });
  assert.equal(current.time.byCurrentProject.get(null)?.finalizedSeconds, 60);
  assert.equal(current.plan.byBlock[0].planStatus, 'missing');
  assert.equal(current.plan.byBlock[0].plannedSeconds, null);
  const stale = calculateAnalytics({ ...data, activeTimer: { ...active, startTime: finalized.startTime, sessionId: finalized.id } }, q);
  assert.equal(stale.current.time.provisionalSeconds, 0);
  const onBreak = calculateAnalytics({ ...data, activeTimer: null, focus: { ...data.focus!, phase: 'break', timer: null } }, q);
  assert.deepEqual(onBreak.current.time.focus, { finalizedSeconds: null, provisionalSeconds: null });
  assert.equal(onBreak.current.time.finalizedSeconds, 180);
});

test('wall-clock overlap includes the fractional part of a saved timer interval', () => {
  const first = session('first', '2026-03-08T10:00:00.000Z', 1, { endTime: '2026-03-08T10:00:01.750Z' });
  const second = session('second', '2026-03-08T10:00:01.250Z', 1);
  const { current } = calculateAnalytics(sources({ tasks: [task('t', { timerSessions: [first, second] })] }), query());
  assert.equal(current.time.finalizedSeconds, 2);
  assert.equal(current.time.overlappingFinalizedWallSeconds, 0.5);
});

test('analytics keeps current plans distinct from actual attribution and reuses planner availability', () => {
  const work = block('work', { association: { kind: 'habit', id: 'new-link' } });
  const reserved = block('break', { type: 'break', startMinute: 570, endMinute: 585 });
  const monday = block('moved', { localDate: '2026-03-09' });
  const data = sources({ timeBlocks: [work, reserved, monday, block('deleted', { deleted: 'undo-token' })],
    tasks: [task('task', { timerSessions: [
      session('work', '2026-03-08T12:00:00Z', 90, { blockId: 'work' }),
      session('moved', '2026-03-08T12:02:00Z', 30, { blockId: 'moved' }),
      session('deleted', '2026-03-08T12:03:00Z', 30, { blockId: 'deleted' }),
      session('unlinked', '2026-03-08T12:04:00Z', 20),
    ] })], weeklyAvailability: { '0': [{ startMinute: 540, endMinute: 660 }], '1': [] } });
  const { current, previous } = calculateAnalytics(data, query('2026-03-08', '2026-03-08'));
  assert.equal(current.plan.workSeconds, 3600);
  assert.equal(current.plan.reservedSeconds, 900);
  assert.equal(current.plan.occupiedSeconds, 3600);
  assert.equal(current.plan.overlappingSeconds, 900);
  assert.equal(current.plan.knownAvailabilitySeconds, 7200);
  assert.equal(previous.plan.knownAvailabilitySeconds, null);
  assert.equal(current.time.finalizedSeconds, 170);
  assert.equal(current.time.attributed.finalizedSeconds, 150);
  assert.equal(current.time.unattributed.finalizedSeconds, 20);
  const blocks = new Map(current.plan.byBlock.map((b) => [b.id, b]));
  assert.equal(blocks.get('work')?.finalizedSeconds, 90);
  assert.equal(blocks.get('work')?.finalizedDifferenceSeconds, -3510);
  assert.deepEqual(blocks.get('work')?.currentAssociation, work.association);
  assert.equal(blocks.get('moved')?.planStatus, 'outside-range');
  assert.equal(blocks.get('deleted')?.planStatus, 'missing');
  assert.equal(calculateAnalytics(data, query('2026-03-09', '2026-03-09')).current.plan.knownAvailabilitySeconds, 0);
});

test('analytics exposes missing history, compares matching estimate cohorts, and keeps zero denominators unavailable', () => {
  const dueDate = '2026-03-08';
  const data = sources({ tasks: [
    task('undated', { dueDate, completed: true, completedAt: '2026-03-08', totalTrackedSeconds: 120 }),
    task('estimate', { dueDate, duration: 25, archived: true, completed: true, completedAt: '2026-03-08T15:00:00Z',
      totalTrackedSeconds: 0 }),
    task('estimate-no-record', { dueDate, duration: 5 }),
    task('nonscheduled', { completed: true, completedAt: '2026-03-08T16:00:00Z' }),
    task('skipped', { dueDate, completed: true, completedAt: '2026-03-08T16:00:00Z', recurrenceSkipped: true }),
    task('unplaceable-session', { timerSessions: [{ id: 'no-instant', durationSeconds: 30, startTime: dueDate }] }),
  ], routineRuns: [
    run('complete', 'complete', '2026-03-08T16:00:00Z'), run('interrupted', 'interrupted', '2026-03-08T16:00:00Z'),
    run('paused', 'paused'), run('undated', 'incomplete'),
  ] });
  const { current, previous, coverage } = calculateAnalytics(data, query(dueDate, dueDate));
  assert.equal(current.tasks.completed, 2);
  assert.equal(current.tasks.scheduled, 3);
  assert.equal(current.tasks.scheduledCompletedByEnd, 1);
  assert.equal(current.tasks.completionRate, null);
  assert.equal(current.estimates.estimatedSeconds, 1800);
  assert.equal(current.estimates.missingEstimates, 1);
  assert.equal(current.estimates.comparedTasks, 1);
  assert.equal(current.estimates.comparedEstimateSeconds, 1500);
  assert.equal(current.estimates.comparedRecordedSeconds, 0);
  assert.equal(coverage.undatedTaskSeconds, 150);
  assert.equal(coverage.taskCompletionsWithoutDate, 1);
  assert.equal(coverage.terminalRoutinesWithoutDate, 1);
  assert.equal(current.time.finalizedSeconds, 0);
  assert.equal(current.routines.completionRate, 0.5);
  assert.equal(previous.routines.completionRate, null);
  assert.equal(previous.tasks.completionRate, null);
  assert.equal(previous.estimates.estimatedSeconds, null);
  assert.equal(previous.habits.consistency, null);
  const observedMiss = calculateAnalytics(sources({ tasks: [task('open', { dueDate })] }), query(dueDate, dueDate));
  assert.equal(observedMiss.current.tasks.completionRate, 0);
});

test('analytics weights closed habit opportunities, retains archived history and separates duration receipts', () => {
  const date = '2026-03-08';
  const data = sources({
    habits: [habit('week'), habit('daily', { archivedAt: '2026-03-09T20:00:00Z', archiveRanges: [{ from: '2026-03-10' }] })],
    habitVersions: [version('week', { schedule: { kind: 'weekly', quota: 3 } }),
      version('daily', { startDate: date, measurement: { kind: 'duration', targetSeconds: 60 } })],
    habitEntries: [entry('week', '2026-03-02'), entry('week', '2026-03-03'), entry('daily', date, 30)],
    habitCredits: [
      { id: 'manual', habitId: 'daily', localDate: date, createdAt: '2026-03-08T12:00:00Z', sequence: 1, kind: 'add', value: 20 },
      { id: 'timer-credit', habitId: 'daily', localDate: date, createdAt: '2026-03-08T12:03:00Z', sequence: 2, kind: 'add',
        value: 10, measuredSessionId: 'timer' },
    ],
  });
  const { current } = calculateAnalytics(data, query(date, date));
  assert.equal(current.habits.completed, 2);
  assert.equal(current.habits.eligible, 4);
  assert.equal(current.habits.partial, 1);
  assert.equal(current.habits.consistency, 0.5);
  assert.equal(current.habits.durationCredits.manualAddedSeconds, 20);
  assert.equal(current.time.finalizedSeconds, 0);
  const open = calculateAnalytics(data, query(date, date, { now: Date.parse('2026-03-08T20:00:00Z') }));
  assert.equal(open.current.habits.consistency, null);
});

test('analytics reports calendar comparisons and retained project milestones and frozen goal outcomes', () => {
  const start = Date.parse('2026-03-07T05:00:00Z');
  const end = Date.parse('2026-03-08T05:00:00Z');
  const goal: Goal = { id: 'goal', title: 'Archived goal', archivedAt: '2026-03-09T00:00:00Z',
    type: 'daily', targetCount: 1, unit: 'days', currentCount: 0, periodStart: '',
    history: [{ reason: 'period-end', achieved: true, value: 1, configuration: { type: 'daily', targetCount: 1, unit: 'days' },
      period: { zone: 'America/New_York', id: 'snapshot', start, end, localStart: '2026-03-07', localEnd: '2026-03-08', weekStart: 1 } }] };
  const project: Project = { id: 'archived', name: 'Archived', color: '#000000', createdAt: stamp, archivedAt: stamp,
    milestones: [{ ...metadata, id: 'milestone', title: 'Done', order: 0, completed: true, completedAt: '2026-03-08T05:00:00Z' }] };
  const result = calculateAnalytics(sources({ goals: [goal], projects: [project],
    tasks: [task('done', { dueDate: '2026-03-07', completed: true, completedAt: '2026-03-07T06:00:00Z' })] }),
  query('2026-03-08','2026-03-08'));
  assert.equal(result.previous.tasks.completionRate, 1);
  assert.equal(result.current.tasks.completed, 0);
  assert.equal(result.current.milestonesCompleted, 1);
  assert.equal(result.comparison.completedTasks, -1);
  assert.equal(result.comparison.taskCompletionRate, null);
  assert.deepEqual(result.previous.frozenGoalResults, [{ goalId: goal.id, summary: goal.history![0] }]);
  assert.equal(result.current.frozenGoalResults.length, 0);
});

test('analytics aggregates a large mixed snapshot without duplicating totals across daily buckets', () => {
  const tasks = Array.from({ length: 1000 }, (_, i) => task('task-' + i, {
    dueDate: shiftHabitDate('2026-03-01', i % 31),
    timerSessions: Array.from({ length: 20 }, (_, s) =>
      session('session-' + s, shiftHabitDate('2026-03-01', s) + 'T12:00:00Z', 60)),
  }));
  const habits = Array.from({ length: 100 }, (_, i) => habit('habit-' + i));
  const measuredSessions: MeasuredSession[] = habits.map(({ id }, index) => ({
    ...session('measured-' + index, '2026-03-20T13:00:00Z', 120, { blockId: 'b-' + index % 5 }),
    owner: { kind: 'habit', habitId: id }, endTime: '2026-03-20T13:02:00Z', label: id, habitId: id, credits: [],
  }));
  const data = sources({ tasks, habits, measuredSessions, habitVersions: habits.map(({ id }) => version(id)),
    habitEntries: habits.flatMap(({ id }) => Array.from({ length: 15 }, (_, i) => entry(id, shiftHabitDate('2026-03-01', i)))),
    timeBlocks: Array.from({ length: 5 }, (_, i) => block('b-' + i)) });
  const q = query('2026-03-01', '2026-03-31', { now: Date.parse('2026-04-02T00:00:00Z') });
  const result = calculateAnalytics(data, q);
  assert.equal(result.current.time.finalizedSeconds, 20_000 * 60 + 100 * 120);
  assert.equal(result.buckets.reduce((sum, bucket) => sum + bucket.time.finalizedSeconds, 0), result.current.time.finalizedSeconds);
  assert.equal(result.current.tasks.scheduled, 1000);
  assert.equal(result.current.habits.consistency, 15 / 31);
  assert.deepEqual(calculateAnalytics(data, q), result);
});

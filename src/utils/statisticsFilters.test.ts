import test from 'node:test';
import assert from 'node:assert/strict';
import { filterStatisticsTasks, scopeStatistics, type StatisticsFilterValues } from './statisticsFilters.ts';

const task = (id: string, fields: Record<string, unknown> = {}) => ({ id, title: id, categoryId: 'work', projectId: 'p1', priorityId: 'high', archived: false, ...fields }) as any;
test('statistics task filters narrow applicable dimensions without changing unfiltered totals', () => {
  const tasks = [task('a'), task('b', { categoryId: 'home', priorityId: 'low' }), task('archived', { archived: true })];
  const all = filterStatisticsTasks(tasks, { category: '', project: '', priority: '', activity: 'all', archived: true });
  const scoped = filterStatisticsTasks(tasks, { category: 'home', project: '', priority: '', activity: 'all', archived: false });
  assert.equal(all.length, 3);
  assert.deepEqual(scoped.map(({ id }) => id), ['b']);
});

test('activity-owner filter leaves task metrics empty for habit-only reports', () => {
  const tasks = [task('a')];
  assert.equal(filterStatisticsTasks(tasks, { category: '', project: '', priority: '', activity: 'habit', archived: true }).length, 0);
});

test('combined report filters apply consistently to planned blocks and live and finalized owners', () => {
  const primary = { kind: 'task', taskId: 'a' };
  const habit = { kind: 'habit', habitId: 'h' };
  const retainedRoutine = { kind: 'routine-step', runId: 'deleted-owner', stepId: 's' };
  const archivedRoutine = { kind: 'routine-step', runId: 'archived-owner', stepId: 's' };
  const input = {
    tasks: [task('a'), task('b', { projectId: 'p2' }), task('c', { priorityId: 'low' }), task('d', { archived: true })],
    habits: [{ id: 'h', categoryId: 'work' }, { id: 'h2', categoryId: 'home' }],
    habitCredits: [{ habitId: 'h' }, { habitId: 'h2' }],
    routines: [{ id: 'r', archivedAt: '2026-01-01' }],
    routineRuns: [{ id: 'deleted-owner', routineId: 'deleted' }, { id: 'archived-owner', routineId: 'r' }],
    measuredSessions: [{ id: 'habit', owner: habit }, { id: 'retained', owner: retainedRoutine }, { id: 'archived', owner: archivedRoutine }],
    timeBlocks: [{ id: 'task-match', taskId: 'a' }, { id: 'task-other', taskId: 'b' },
      { id: 'habit-match', association: { kind: 'habit', id: 'h' } }, { id: 'standalone' }],
    goals: [{ id: 'archived-goal', archivedAt: '2026-01-01' }],
  } as Parameters<typeof scopeStatistics>[0];
  const filters: StatisticsFilterValues = { category: 'work', project: 'p1', priority: 'high', activity: 'all', archived: false };
  const included = scopeStatistics(input, filters);
  assert.deepEqual(included.tasks.map(({ id }) => id), ['a']);
  assert.deepEqual(included.timeBlocks.map(({ id }) => id), ['task-match', 'habit-match', 'standalone']);
  assert.deepEqual(included.measuredSessions.map(({ id }) => id), ['habit', 'retained']);
  assert.equal(included.habitCredits.length, 1);
  assert.equal(included.goals.length, 0);
  const routines = scopeStatistics(input, { ...filters, activity: 'routine' });
  assert.deepEqual(routines.measuredSessions.map(({ id }) => id), ['retained']);
  assert.deepEqual(routines.timeBlocks.map(({ id }) => id), ['standalone']);
  assert.deepEqual([primary, habit, retainedRoutine, archivedRoutine].map((owner) => routines.ownerMatches(owner as Parameters<typeof routines.ownerMatches>[0])), [false, false, true, false]);
});

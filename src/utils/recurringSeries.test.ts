import { hasConflictingTaskEdit } from './taskUtils.ts';
import test from 'node:test';
import assert from 'node:assert/strict';
import type { Task } from '../types/index.ts';
import { normalizeWorkspace } from '../services/workspaceBackup.ts';
import { createSeries, definition, linkedSuccessors, migrateSeries, nextSeriesDate, planSeries, planSeriesCompletion, revisionForEdit, slotId } from './recurringSeries.ts';

const now = '2028-03-02T12:00:00Z';
const seed: Task = {
  id: 'root', title: 'Shared title', dueDate: '2028-02-26', priorityId: 'p-med', categoryId: '', tags: [],
  completed: false, createdAt: now, updatedAt: now, recurrence: { frequency: 'daily', missed: 'keep' },
  subtasks: [{ id: 'step', title: 'Step', completed: true }],
};

test('series generation survives removal of the original task and respects deletion reservations', () => {
  const { series, slot } = createSeries(seed);
  const date = '2028-02-27';
  const tombstone = { id: slotId(series.id, date), seriesId: series.id, date, deleted: 'operation' };
  const result = planSeries([], [series], [{ ...slot, taskId: undefined, deleted: 'initial' }, tombstone], '2028-02-29', now);
  assert.deepEqual(result.plan.additions?.map(({ dueDate }) => dueDate), ['2028-02-28', '2028-02-29']);
  assert.ok(result.plan.additions?.every((task) => task.title === seed.title && !task.completed && !task.subtasks?.[0].completed));
  assert.equal(planSeries(result.plan.additions!, result.plan.series!, [slot, tombstone, ...result.plan.slots!], '2028-02-29', now).plan.additions?.length, 0);
});

test('nominal slots and occurrence overrides do not become shared defaults', () => {
  const { series, slot } = createSeries(seed);
  const local = { ...seed, title: 'Only here', dueDate: '2028-02-28', recurrenceSeriesId: series.id, occurrenceOverrides: ['title', 'dueDate'] as (keyof Task)[] };
  const result = planSeries([local], [series], [slot], '2028-02-29', now);
  assert.deepEqual(result.plan.additions?.map(({ dueDate, title }) => [dueDate, title]), [
    ['2028-02-27', seed.title], ['2028-02-29', seed.title],
  ]);
});

test('effective revisions and ending a series constrain generation, with compact skip history', () => {
  const { series, slot } = createSeries({ ...seed, recurrence: { frequency: 'daily', missed: 'skip' } });
  series.revisions.push(definition({ ...seed, title: 'New', recurrence: { frequency: 'daily', missed: 'keep' } }, '2028-03-01'));
  series.endsAfter = '2028-03-01';
  const result = planSeries([], [series], [slot], '2028-03-02', now);
  assert.deepEqual(result.plan.additions?.map(({ dueDate, title }) => [dueDate, title]), [['2028-03-01', 'New']]);
  assert.deepEqual(result.plan.series?.[0].skipped, [{ from: '2028-02-27', through: '2028-02-29', revision: '2028-02-26',
    rule: { frequency: 'daily', missed: 'skip' }, anchor: undefined }]);
});

test('monthly cadence clamps to the last calendar day without losing the original anchor', () => {
  for (const day of [29, 30, 31]) {
    const revision = definition({ ...seed, recurrence: { frequency: 'monthly' } }, `2028-01-${day}`);
    assert.equal(nextSeriesDate(revision.from, revision), '2028-02-29');
    assert.equal(nextSeriesDate('2028-02-29', revision), `2028-03-${day}`);
  }
  const daily = definition(seed, '2028-12-31');
  assert.equal(nextSeriesDate('2028-12-31', daily), '2029-01-01');
  const settings = definition(seed, '2028-03-11');
  assert.equal(nextSeriesDate('2028-03-11', settings), '2028-03-12');
  assert.equal(nextSeriesDate('2028-03-12', settings), '2028-03-13');
});

test('one transaction has a global generation budget', () => {
  const a = createSeries(seed);
  const b = createSeries({ ...seed, id: 'second' });
  const result = planSeries([], [a.series, b.series], [a.slot, b.slot], '2030-01-01', now);
  assert.equal(result.plan.additions?.length, 128);
  assert.equal(result.more, true);
});

test('completion-driven series protects a tracked or focused successor during reopen', () => {
  const task = { ...seed, recurrence: { frequency: 'daily' } as const };
  const { series, slot } = createSeries(task);
  const first = planSeriesCompletion(task, true, now, series, [slot], [task]);
  const successor = first.additions![0];
  const slots = [slot, ...first.slots!];
  assert.equal(planSeriesCompletion(task, true, now, series, slots, [task, successor]).additions, undefined);
  assert.equal(planSeriesCompletion(task, false, now, series, slots, [task, successor], successor.id).changes.length, 1);
  assert.equal(planSeriesCompletion(task, false, now, series, slots, [task, successor], undefined, successor.id).changes.length, 1);
  assert.equal(planSeriesCompletion(task, false, now, series, slots, [task, successor]).slots?.[0].taskId, undefined);
});

test('migration preserves task IDs and ignores ambiguous legacy successors', () => {
  const first = { ...seed, recurrenceSeriesId: 'existing' };
  const derived = { ...seed, id: 'child', dueDate: '2028-02-27', recurrenceSourceId: seed.id };
  assert.equal(linkedSuccessors(seed, [derived, { ...derived, id: 'ambiguous' }]).length, 0);
  assert.equal(linkedSuccessors(seed, [derived])[0].id, derived.id);
  const migrated = migrateSeries([first, derived]);
  assert.equal(migrated.slots[0].taskId, seed.id);
  assert.equal(migrated.series.length, 1);
  assert.equal(migrateSeries([]).series.length, 0);
});

test('backup validation preserves deletion markers and rejects duplicate and missing slots', () => {
  const { series, slot } = createSeries(seed);
  const task = { ...seed, recurrenceSeriesId: series.id, occurrenceSlotId: slot.id };
  const date = '2028-02-27';
  const marker = { id: slotId(series.id, date), seriesId: series.id, date, deleted: 'undo-token' };
  const backup = { tasks: [task], series: [series], slots: [slot, marker] };
  assert.deepEqual(normalizeWorkspace(JSON.parse(JSON.stringify(backup))).slots, backup.slots);
  assert.throws(() => normalizeWorkspace({ ...backup, slots: [slot, slot] }), /duplicate/);
  assert.throws(() => normalizeWorkspace({ ...backup, slots: [marker] }), /Missing occurrence slot/);
});

test('future title edits on a clamped monthly occurrence retain the original calendar anchor', () => {
  const task = { ...seed, recurrence: { frequency: 'monthly', missed: 'keep' } as const };
  const prior = definition(task, '2027-01-31');
  const edited = revisionForEdit({ ...task, title: 'Renamed' }, '2027-02-28', prior);
  assert.equal(nextSeriesDate('2027-02-28', edited), '2027-03-31');
  assert.equal(nextSeriesDate('2027-03-31', edited), '2027-04-30');
  const changedCadence = revisionForEdit({ ...task, recurrence: { frequency: 'monthly', interval: 2 } }, '2027-02-28', edited);
  assert.equal(nextSeriesDate('2027-02-28', changedCadence), '2027-04-28');
});

test('reconciliation protects imported subtask progress and continues an archive-only backlog', () => {
  const initial = { ...seed, recurrence: { frequency: 'daily', missed: 'skip' } as const };
  const { series, slot } = createSeries(initial);
  const today = '2028-03-02';
  const protectedTask = initial;
  const rows = Array.from({ length: 130 }, (_, index) => {
    const id = `untouched-${index}`;
    return { ...initial, id, subtasks: [], dueDate: '2028-02-27' };
  });
  const slots = [slot, ...rows.map((row, index) => ({
    id: `test-slot-${index}`, date: row.dueDate, taskId: row.id, seriesId: series.id,
  }))];
  const batch = planSeries([protectedTask, ...rows], [{ ...series, cursor: today }], slots, today, now);
  assert.equal(batch.plan.changes.length, 128);
  assert.equal(batch.more, true);
  assert.ok(batch.plan.changes.every(({ id }) => id !== protectedTask.id));
});

test('backup validation rejects pre-definition slots and reused deletion markers', () => {
  const { series, slot } = createSeries(seed);
  const task = { ...seed, recurrenceSeriesId: series.id, occurrenceSlotId: slot.id };
  const marker = (date: string) => ({ id: slotId(series.id, date), seriesId: series.id, date, deleted: 'same-operation' });
  assert.throws(() => normalizeWorkspace({ tasks: [task], series: [series], slots: [slot, marker('2028-02-25')] }), /Invalid occurrence slot/);
  assert.throws(() => normalizeWorkspace({ tasks: [task], series: [series], slots: [slot, marker('2028-02-27'), marker('2028-02-28')] }), /Duplicate occurrence deletion/);
});

test('skipped weekly ranges do not suppress newly scheduled days after a switch to daily', () => {
  const original = { ...seed, dueDate: '2028-02-13', recurrence: { frequency: 'weekly', missed: 'skip' } as const };
  const { series, slot } = createSeries(original);
  const first = planSeries([], [series], [slot], '2028-03-02', now);
  const saved = first.plan.series![0];
  const edit = revisionForEdit({ ...original, recurrence: { frequency: 'daily', missed: 'keep' } }, original.dueDate, saved.revisions[0]);
  const revisited = planSeries([], [{ ...saved, cursor: original.dueDate, revisions: [edit] }], [slot], '2028-02-28', now);
  const dates = revisited.plan.additions?.map(({ dueDate }) => dueDate);
  assert.ok(dates?.includes('2028-02-21'));
  assert.ok(!dates?.includes('2028-02-20'));
  assert.ok(!dates?.includes('2028-02-27'));
});

test('stale occurrence edits reject overlapping fields while independent timer changes merge', () => {
  const current = { ...seed, title: 'Newer title', totalTrackedSeconds: 36 };
  assert.equal(hasConflictingTaskEdit(seed, current, { title: 'Stale replacement' }), true);
  assert.equal(hasConflictingTaskEdit(seed, current, { title: current.title }), false);
  assert.equal(hasConflictingTaskEdit(seed, current, { description: 'Independent change' }), false);
});

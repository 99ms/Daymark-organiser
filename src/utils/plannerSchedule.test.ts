import test from 'node:test';
import assert from 'node:assert/strict';
import type { Task, TimeBlock } from '../types/index.ts';
import { assignScheduleLanes, measureSchedule, proposeSchedule, remainingTaskMinutes, scheduleChanged, validateAvailability, validateInterval } from './plannerSchedule.ts';

const range = (startMinute: number, endMinute: number) => ({ startMinute, endMinute });
const block = (id: string, start: number, end: number, type: TimeBlock['type'] = 'activity'): TimeBlock => ({
  ...range(start, end), id, type, localDate: '2028-02-29', revision: id, createdAt: '', updatedAt: '',
});

test('gesture proposals preserve duration, snap, respect boundaries, and leave an unchanged click unmodified', () => {
  const original = range(547, 607);
  assert.equal(scheduleChanged(original, proposeSchedule(original, 'move', 3)), false);
  assert.deepEqual(proposeSchedule(original, 'move', 23), range(570, 630));
  assert.deepEqual(proposeSchedule(original, 'move', 9999), range(1380, 1440));
  assert.deepEqual(proposeSchedule(original, 'start', 9999), range(600, 607));
  assert.deepEqual(proposeSchedule(original, 'end', -9999), range(547, 555));
  assert.deepEqual(proposeSchedule(original, 'end', 9999), range(547, 1440));
  assert.deepEqual(original, range(547, 607));
});

test('weekly availability validates split shifts, days off, back-to-back windows, and invalid ranges', () => {
  assert.doesNotThrow(() => validateAvailability({ '0': null, '1': [], '2': [range(450, 660), range(660, 700), range(795, 1440)] }));
  assert.throws(() => validateAvailability({ '2': [range(10, 30), range(20, 40)] }), /overlap/);
  assert.throws(() => validateAvailability({ '7': [] }), /day/);
  assert.throws(() => validateAvailability({ '2': [range(10, 10)] }), /later end/);
  assert.throws(() => validateInterval(range(30, 1500)), /24:00/);
});

test('workload separates work demand, occupied and reserved unions, free capacity and conflicts', () => {
  const blocks = [block('task', 480, 590, 'task'), block('work', 540, 660),
    block('break', 550, 575, 'break'), block('personal', 565, 590, 'personal'), block('late', 690, 730)];
  const result = measureSchedule(blocks, [range(510, 600), range(720, 750)]);
  assert.deepEqual({
    task: result.task, general: result.general, occupied: result.occupied, reserved: result.reserved,
    available: result.available, free: result.free, outside: result.outside, overbooked: result.overbooked,
    overlapping: result.overlapping,
  }, { task: 110, general: 160, occupied: 220, reserved: 40, available: 120, free: 20, outside: 120, overbooked: 70, overlapping: 50 });
  assert.deepEqual(result.conflicts.get('task'), { overlap: true, outside: true, reserved: true });
  assert.deepEqual(result.conflicts.get('break'), { overlap: true, outside: false, reserved: false });
});

test('back-to-back time is not a conflict and unknown availability differs from a day off', () => {
  const input = [block('a', 540, 600), block('b', 600, 660)];
  const unknown = measureSchedule(input, null);
  assert.equal(unknown.overlapping, 0);
  assert.equal(unknown.available, null);
  assert.equal(unknown.outside, null);
  assert.equal(unknown.free, null);
  const off = measureSchedule(input, []);
  assert.equal(off.available, 0);
  assert.equal(off.free, 0);
  assert.equal(off.outside, 120);
  assert.equal(off.overbooked, 0);
});

test('nested groups get deterministic adjacent lanes and dense groups request the agenda', () => {
  const input = [block('b', 555, 620), block('c', 570, 590), block('a', 540, 630), block('next', 630, 690)];
  const allocation = assignScheduleLanes(input);
  assert.deepEqual([...allocation.placements.values()], [{ lane: 0, lanes: 3 }, { lane: 1, lanes: 3 }, { lane: 2, lanes: 3 }, { lane: 0, lanes: 1 }]);
  assert.deepEqual(assignScheduleLanes([...input].reverse()), allocation);
  assert.equal(assignScheduleLanes([...input, block('d', 575, 580), block('e', 578, 588)]).dense, true);
});

test('remaining effort uses deduplicated tracked history with a legacy aggregate fallback', () => {
  const segment = { id: 'one', startTime: '2028-02-29T12:00:00Z', durationSeconds: 600 };
  const task = { id: 't', duration: 30, timerSessions: [segment, segment] } as Task;
  assert.equal(remainingTaskMinutes(task), 20);
  assert.equal(remainingTaskMinutes({ ...task, totalTrackedSeconds: 900 }), 15);
  assert.equal(remainingTaskMinutes({ ...task, duration: 5 }), 0);
  assert.equal(remainingTaskMinutes({ ...task, duration: undefined }), null);
});

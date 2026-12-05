import assert from 'node:assert/strict';
import test from 'node:test';
import type { Task, TimeBlock } from '../types/index.ts';
import { blockTimeMetrics, dailyTrackedTime, taskTimeMetrics } from './plannerTracking.ts';

test('block metrics deduplicate attributed sessions and distinguish overtime from clock time', () => {
  const session = { id: 'one', blockId: 'b', startTime: '2028-02-29T09:00:00Z', durationSeconds: 90 };
  const task = { id: 't', duration: 3, timerSessions: [session, session, { ...session, id: 'ordinary', blockId: undefined, durationSeconds: 30 }] } as Task;
  const block = { id: 'b', startMinute: 540, endMinute: 541 } as TimeBlock;
  const active = { taskId: 't', blockId: 'b', sessionId: 'live', isRunning: true, startTime: '2028-02-29T10:00:00Z' };
  const now = Date.parse('2028-02-29T10:00:10Z');
  assert.deepEqual(blockTimeMetrics(block, task, active, now),
    { planned: 60, finalized: 90, live: 10, actual: 100, remaining: 0, difference: 40, overtime: 40 });
  assert.deepEqual(taskTimeMetrics(task, active, now), { estimated: 180, finalized: 120, live: 10, remaining: 50 });
  assert.equal(blockTimeMetrics({ ...block, id: 'copy' }, task, active, now).overtime, 0);
});

test('daily time splits midnight without counting other dates or untimed history twice', () => {
  const day = new Date(2028, 1, 29);
  const before = new Date(day.getTime() - 2000).toISOString();
  const after = new Date(day.getTime() + 4000).toISOString();
  const task = { id: 't', totalTrackedSeconds: 40, timerSessions: [
    { id: 'a', startTime: before, endTime: after, durationSeconds: 6, blockId: 'b' },
    { id: 'ordinary', startTime: after, durationSeconds: 5 },
  ] } as Task;
  const block = { id: 'b', taskId: 't' } as TimeBlock;
  assert.deepEqual(dailyTrackedTime([task], [block], day, null, 0),
    { tracked: 9, onDayBlocks: 4, otherBlocks: 0, unattributed: 5, onDayBlocksAllDates: 6, hasUndatedHistory: true });
  assert.equal(dailyTrackedTime([task], [{ ...block, taskId: 'other' }], day, null, 0).otherBlocks, 4);
});

test('daily totals use local midnight bounds on a daylight-saving transition', () => {
  const prior = process.env.TZ;
  process.env.TZ = 'America/New_York';
  try {
    const day = new Date(2028, 2, 12);
    const tomorrow = new Date(2028, 2, 13);
    const seconds = (tomorrow.getTime() - day.getTime()) / 1000;
    const task = { id: 't', timerSessions: [
      { id: 'whole', startTime: day.toISOString(), endTime: tomorrow.toISOString(), durationSeconds: seconds },
    ] } as Task;
    assert.equal(seconds, 23 * 3600);
    assert.equal(dailyTrackedTime([task], [], day, null, 0).tracked, seconds);
    assert.equal(dailyTrackedTime([task], [], tomorrow, null, 0).tracked, 0);
  } finally {
    if (prior === undefined) delete process.env.TZ;
    else process.env.TZ = prior;
  }
});

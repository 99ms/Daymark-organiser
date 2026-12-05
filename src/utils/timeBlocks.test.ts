import assert from 'node:assert/strict';
import test from 'node:test';
import { blockClockNotice, parseBlockTime, validateTimeBlock } from './timeBlocks.ts';

test('planner validates local DST endpoints without projecting floating backup times', () => {
  const original = process.env.TZ;
  process.env.TZ = 'America/New_York';
  try {
    const gap = { type: 'break', title: 'Break', localDate: '2028-03-12', startMinute: 150, endMinute: 210 } as const;
    const repeated = { ...gap, localDate: '2028-11-05', startMinute: 90, endMinute: 150 };
    assert.throws(() => validateTimeBlock(gap, () => false), /does not exist/);
    assert.doesNotThrow(() => validateTimeBlock(gap, () => false, false));
    assert.equal(blockClockNotice(repeated)?.invalid, false);
    assert.match(blockClockNotice(repeated)?.message ?? '', /occurs twice/);
    assert.equal(parseBlockTime('24:00'), 1440);
    assert.ok(Number.isNaN(parseBlockTime('24:01')));
  } finally {
    if (original === undefined) delete process.env.TZ;
    else process.env.TZ = original;
  }
});

import assert from 'node:assert/strict';
import test from 'node:test';
import { SAMPLE_TASKS } from '../services/sampleData.ts';
import type { HabitDefinition } from '../types/habits.ts';
import { habitReminder, taskReminder } from './reminderSchedule.ts';

test('clock transitions skip missing reminder times and use the earlier repeated minute', () => {
  const habit = { id: 'habit', name: 'Mindful start', timezone: 'America/New_York', reminderTime: '02:30' } as HabitDefinition;
  assert.equal(habitReminder(habit, '2026-03-08'), undefined);
  assert.equal(habitReminder({ ...habit, reminderTime: '03:30' }, '2026-03-08')?.at, Date.parse('2026-03-08T07:30:00Z'));
  assert.equal(habitReminder({ ...habit, reminderTime: '01:30' }, '2026-11-01')?.at, Date.parse('2026-11-01T05:30:00Z'));
  assert.equal(habitReminder({ ...habit, timezone: 'Pacific/Apia' }, '2011-12-30'), undefined);
});

test('task reminders use local deadlines, apply elapsed offsets and ignore inactive or untimed tasks', () => {
  const previous = process.env.TZ;
  process.env.TZ = 'America/New_York';
  try {
    const task = { ...SAMPLE_TASKS[0], dueDate: '2026-03-08', dueTime: '09:00', reminder: '1d' as const };
    assert.equal(taskReminder(task)?.at, Date.parse('2026-03-07T13:00:00Z'));
    assert.equal(taskReminder({ ...task, dueTime: '02:30' }), undefined);
    assert.equal(taskReminder({ ...task, dueTime: undefined }), undefined);
    assert.equal(taskReminder({ ...task, completed: true }), undefined);
    assert.equal(taskReminder({ ...task, archived: true }), undefined);
    assert.equal(taskReminder({ ...task, recurrenceSkipped: true }), undefined);
  } finally {
    if (previous === undefined) delete process.env.TZ;
    else process.env.TZ = previous;
  }
});

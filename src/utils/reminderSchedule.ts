import type { ReminderType, Task } from '../types/index.ts';
import type { HabitDefinition } from '../types/habits.ts';
import { habitDayBounds, isHabitDate } from './habitSchedule.ts';

export const REMINDER_OPTIONS: readonly [ReminderType, string][] = [
  ['none', 'No reminder'], ['at_due', 'At due time'], ['5m', '5 minutes before'], ['15m', '15 minutes before'],
  ['30m', '30 minutes before'], ['1h', '1 hour before'], ['1d', '24 hours before'],
];
const offsets = { at_due: 0, '5m': 5, '15m': 15, '30m': 30, '1h': 60, '1d': 1440 } as const;
const minute = 60_000;
export const REMINDER_GRACE_MS = 15 * minute;
export const REMINDER_RECEIPT_MS = 48 * 60 * minute;

export interface Reminder {
  key: string;
  kind: 'task' | 'habit';
  id: string;
  title: string;
  date: string;
  at: number;
}

export const isReminderTime = (value: unknown): value is string =>
  typeof value === 'string' && /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(value);

export function taskReminder(task: Task): Reminder | undefined {
  if (task.completed || task.archived || task.recurrenceSkipped || !isHabitDate(task.dueDate) ||
    !isReminderTime(task.dueTime) || !task.reminder || !Object.hasOwn(offsets, task.reminder)) return;
  const due = new Date(task.dueDate + 'T' + task.dueTime + ':00');
  const [year, month, day] = task.dueDate.split('-').map(Number);
  const [hours, minutes] = task.dueTime.split(':').map(Number);
  if (due.getFullYear() !== year || due.getMonth() + 1 !== month || due.getDate() !== day ||
    due.getHours() !== hours || due.getMinutes() !== minutes) return; // Missing local time during a clock change.
  return { key: JSON.stringify(['task', task.id, task.dueDate, task.dueTime, task.reminder]), kind: 'task', id: task.id,
    title: task.title, date: task.dueDate, at: due.getTime() - offsets[task.reminder as keyof typeof offsets] * minute };
}

const formatters = new Map<string, Intl.DateTimeFormat>();

function zonedMinute(at: number, zone: string) {
  let formatter = formatters.get(zone);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat('en-CA', { timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit',
      hourCycle: 'h23', hour: '2-digit', minute: '2-digit' });
    if (formatters.size >= 32) formatters.clear();
    formatters.set(zone, formatter);
  }
  const { year, month, day, hour, minute } = Object.fromEntries(formatter.formatToParts(at).map(({ type, value }) => [type, value]));
  return Date.parse(`${year.padStart(4, '0')}-${month}-${day}T${hour}:${minute}:00Z`);
}

export function habitReminder(habit: HabitDefinition, date: string,
  bounds = habitDayBounds(date, habit.timezone)): Reminder | undefined {
  if (habit.archivedAt || !isReminderTime(habit.reminderTime)) return;
  const [start, end] = bounds;
  if (start >= end) return; // A skipped calendar date has no reminder.
  const nominal = Date.parse(date + 'T' + habit.reminderTime + ':00Z');
  // Check the offsets at both ends of the local day. A repeated time uses its earlier occurrence.
  const at = Math.min(...[start, end - minute].map((probe) => {
    const rounded = Math.floor(probe / minute) * minute;
    return nominal - (zonedMinute(rounded, habit.timezone) - rounded);
  }).filter((candidate) => candidate >= start && candidate < end && zonedMinute(candidate, habit.timezone) === nominal));
  if (!Number.isFinite(at)) return;
  return { key: JSON.stringify(['habit', habit.id, date, habit.reminderTime]), kind: 'habit', id: habit.id,
    title: habit.name, date, at };
}

export const reminderIsDue = ({ at }: Reminder, now: number) => at <= now && now - at <= REMINDER_GRACE_MS;

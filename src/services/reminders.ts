import type { IDBPDatabase } from 'idb';
import type { Task } from '../types/index.ts';
import { habitDate, habitDayBounds, habitDayEligibility, habitQualification, habitWeeklyQuota, habitWeekStart,
  resolveHabitVersion, shiftHabitDate } from '../utils/habitSchedule.ts';
import { habitReminder, isReminderTime, REMINDER_GRACE_MS, REMINDER_RECEIPT_MS, reminderIsDue, taskReminder,
  type Reminder } from '../utils/reminderSchedule.ts';
import { assertWorkspaceGeneration, finishTransaction, getDB, INITIAL_GENERATION, type OrganiserDB } from './db.ts';

const scheduleStores = ['settings', 'habits'] as const;
const claimStores = [...scheduleStores, 'tasks', 'habitVersions', 'habitPauses', 'habitEntries'] as const;

function checkGeneration(record: OrganiserDB['settings']['value'] | undefined, generation: string) {
  assertWorkspaceGeneration(record?.id === 'workspace_generation' ? record.generation : INITIAL_GENERATION, generation);
}

export async function readReminderSchedule(generation: string, tasks: readonly Task[], now = Date.now(), database?: IDBPDatabase<OrganiserDB>) {
  const db = database ?? await getDB();
  const tx = db.transaction(scheduleStores);
  return finishTransaction(tx, async () => {
    const settings = tx.objectStore('settings');
    checkGeneration(await settings.get('workspace_generation'), generation);
    const preferences = await settings.get('user_settings');
    if (preferences?.id !== 'user_settings' || !preferences.notificationsEnabled) return { due: [], next: Infinity };
    const [habits, receipts] = await Promise.all([
      tx.objectStore('habits').getAll(), settings.get('reminder_receipts'),
    ]);
    const seen = new Set(receipts?.id === 'reminder_receipts' && receipts.generation === generation ? receipts.entries.filter(({ at }) =>
      at >= now - REMINDER_RECEIPT_MS).map(({ key }) => key) : []);
    const due: Reminder[] = [];
    let next = Infinity;
    function consider(reminder: Reminder | undefined) {
      if (!reminder || seen.has(reminder.key)) return;
      if (reminderIsDue(reminder, now)) due.push(reminder);
      else if (reminder.at > now) next = Math.min(next, reminder.at);
    }
    for (const task of tasks) consider(taskReminder(task));
    const calendars = new Map<string, { date: string; bounds: ReturnType<typeof habitDayBounds> }>();
    for (const habit of habits) {
      if (habit.archivedAt || !isReminderTime(habit.reminderTime)) continue;
      const zone = habit.timezone;
      let calendar = calendars.get(zone);
      if (!calendar) {
        const date = habitDate(now, zone);
        calendar = { date, bounds: habitDayBounds(date, zone) };
        calendars.set(zone, calendar);
      }
      next = Math.min(next, calendar.bounds[1]);
      consider(habitReminder(habit, calendar.date, calendar.bounds));
      if (now - calendar.bounds[0] < REMINDER_GRACE_MS) {
        consider(habitReminder(habit, shiftHabitDate(calendar.date, -1)));
      }
    }
    return { due: due.sort((a, b) => a.at - b.at || a.key.localeCompare(b.key)), next };
  });
}

export async function claimReminders(generation: string, candidates: readonly Reminder[], database?: IDBPDatabase<OrganiserDB>,
  clock: () => number = Date.now) {
  if (!candidates.length) return [];
  const db = database ?? await getDB();
  const tx = db.transaction(claimStores, 'readwrite');
  return finishTransaction(tx, async () => {
    const settings = tx.objectStore('settings');
    checkGeneration(await settings.get('workspace_generation'), generation);
    const preferences = await settings.get('user_settings');
    if (preferences?.id !== 'user_settings' || !preferences.notificationsEnabled) return [];
    const now = clock();
    const receipts = await settings.get('reminder_receipts');
    const entries = receipts?.id === 'reminder_receipts' && receipts.generation === generation
      ? receipts.entries.filter(({ at }) => at >= now - REMINDER_RECEIPT_MS) : [];
    const seen = new Set(entries.map(({ key }) => key));
    const claimed: Reminder[] = [];
    const habitEntries = tx.objectStore('habitEntries');

    for (const candidate of candidates) {
      if (seen.has(candidate.key) || !reminderIsDue(candidate, now)) continue;
      let actual: Reminder | undefined;
      if (candidate.kind === 'task') {
        const task = await tx.objectStore('tasks').get(candidate.id);
        actual = task ? taskReminder(task) : undefined;
      } else {
        const habit = await tx.objectStore('habits').get(candidate.id);
        actual = habit ? habitReminder(habit, candidate.date) : undefined;
        if (!habit || !actual || actual.key !== candidate.key || actual.at !== candidate.at) continue;
        const [versions, pauses, entry] = await Promise.all([
          tx.objectStore('habitVersions').index('by-habit').getAll(habit.id),
          tx.objectStore('habitPauses').index('by-habit').getAll(habit.id),
          habitEntries.get([habit.id, candidate.date]),
        ]);
        const version = resolveHabitVersion(versions, candidate.date);
        if (!version || entry?.skipped || habitDayEligibility(habit, version, pauses, candidate.date) !== 'eligible' ||
          (entry && habitQualification(version.measurement, entry.value).qualifies)) continue;
        if (version.schedule.kind === 'weekly') {
          const start = habitWeekStart(candidate.date, habit.weekStart);
          const week = (await Promise.all(Array.from({ length: 7 }, (_, index) =>
            habitEntries.get([habit.id, shiftHabitDate(start, index)])))).filter((row) => row !== undefined);
          const quota = habitWeeklyQuota(habit, versions, pauses, week, candidate.date);
          if (quota.qualifying >= quota.quota) continue;
        }
      }
      if (!actual || actual.key !== candidate.key || actual.at !== candidate.at) continue;
      seen.add(actual.key);
      entries.push({ key: actual.key, at: actual.at });
      claimed.push(actual);
    }
    if (claimed.length) await settings.put({ id: 'reminder_receipts', generation, entries });
    return claimed;
  });
}

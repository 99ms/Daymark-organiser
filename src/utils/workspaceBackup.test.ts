import { projectProgress } from './projectProgress.ts';
import { advanceGoal, goalMidnight, goalProgress, goalZone, makeGoalPeriod } from './goalTracking.ts';
import type { Goal, Task } from '../types/index.ts';
import { createSeries, planSeries } from './recurringSeries.ts';
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  INITIAL_GENERATION, createSafetySnapshot, exportWorkspaceJSON, getSafetySnapshots,
  addReviewsStore,
  initializeDatabaseWithSeedData, readWorkspaceSnapshot, replaceWorkspace, writeWorkspaceRecord, writeCategory, patchWorkspaceSettings, writeTimeBlock, writeProject, writeGoal, writeMilestones, rolloverManualGoals, reconcileGoals, patchNoteText,
} from '../services/db.ts';
import { captureReview, listReviews, readReview, undoReviewDelete, writeReview } from '../services/reviews.ts';
import { applyTaskTemplate, writeTaskTemplate } from '../services/taskTemplates.ts';
import { claimReminders, readReminderSchedule } from '../services/reminders.ts';
import { ROUTINE_PRESETS, routineFromPreset } from './routinePresets.ts';
import { EMPTY_REFLECTIONS, resolveReviewPeriod, reviewKey, validateReviews } from './reviewRecords.ts';
import type { Review } from '../types/reviews.ts';
import { reviewMarkdown } from './reviewExport.ts';
import { TimerCoordinator, setDefaultDbGetter } from './timerCoordinator.ts';
import { readHabitDashboard, readHabitDefinitions, readHabitHistory, writeHabit, type HabitOperation } from '../services/habits.ts';
import { habitDayState, nextPinnedDay, resolveHabitVersion } from './habitSchedule.ts';
import { readRoutineDashboard, readRoutineOverview, writeRoutine, type RoutineOperation } from '../services/routines.ts';
import type { RoutineRun, RoutineTemplate } from '../types/routines.ts';
import { parseActiveTimerState, timerOwner, timerSegmentId } from './timerUtils.ts';
import { measuredDayParts } from './measuredTime.ts';
import { SAMPLE_TASKS } from '../services/sampleData.ts';
import { measuredBlockTime } from './plannerTracking.ts';
import { measureSchedule } from './plannerSchedule.ts';
import { mergeOverviewLayout } from './overviewWidgets.ts';
import { overviewBinaryReceipt, overviewHabitConsistency, overviewHabitsToday } from './overviewHabitSummaries.ts';
import { routineMeasuredSeconds } from './routineSchedule.ts';

type Database = NonNullable<Parameters<typeof readWorkspaceSnapshot>[0]>;

type CompositeKey = (string | [])[];
class TestKeyRange {
  readonly lower: CompositeKey;
  readonly upper: CompositeKey;
  private constructor(lower: CompositeKey, upper: CompositeKey) { this.lower = lower; this.upper = upper; }
  static bound(lower: CompositeKey, upper: CompositeKey) { return new TestKeyRange(lower, upper); }
  includes(key: CompositeKey) { return compareKeys(key, this.lower) >= 0 && compareKeys(key, this.upper) <= 0; }
}
function compareKeys(a: CompositeKey, b: CompositeKey) {
  for (let i = 0; i < Math.min(a.length, b.length); i++) {
    if (Array.isArray(a[i])) return Array.isArray(b[i]) ? 0 : 1;
    if (Array.isArray(b[i])) return -1;
    if (a[i] !== b[i]) return a[i] < b[i] ? -1 : 1;
  }
  return a.length - b.length;
}
Object.defineProperty(globalThis, 'IDBKeyRange', { value: TestKeyRange, configurable: true });

/** Transaction harness with isolated staging and a queue shared by simulated connections. */
function database() {
  type Row = { id: string; habitId?: string; effectiveDate?: string; startDate?: string; localDate?: string; categoryId?: string;
    activeKey?: string; scheduledKey?: string; routineId?: string; blockId?: string; association?: { kind: string; id: string };
    cadence?: string; period?: { from: string; until: string } };
  const stores = new Map<string, Map<string, Row>>();
  function entryKey(name: string, row: Row): string | string[] {
    if (name === 'habitVersions') return [row.habitId!, row.effectiveDate!];
    if (name === 'habitPauses') return [row.habitId!, row.startDate!];
    if (name === 'habitEntries') return [row.habitId!, row.localDate!];
    if (name === 'reviews') return [row.cadence!, row.period!.from, row.period!.until];
    return row.id;
  }
  const storageKey = (key: string | string[]) => typeof key === 'string' ? key : JSON.stringify(key);
  let queue = Promise.resolve();
  let failedWrite: { store: string; skip: number } | undefined;
  const db = {
    transaction(names: string[]) {
      const ready = queue;
      const completion = Promise.withResolvers<void>();
      queue = completion.promise.catch(() => undefined);
      const working = new Map<string, Map<string, Row>>();
      let finish: ReturnType<typeof setImmediate> | undefined;
      let aborted = false;

      function scheduleCommit() {
        if (finish) clearImmediate(finish);
        finish = setImmediate(() => {
          if (aborted) return;
          for (const [name, data] of working) stores.set(name, data);
          completion.resolve();
        });
      }

      const snapshot = ready.then(() => {
        for (const name of names) working.set(name, structuredClone(stores.get(name) ?? new Map()));
        scheduleCommit();
      });
      return {
        done: completion.promise,
        abort() {
          aborted = true;
          if (finish) clearImmediate(finish);
          completion.reject(new Error('Transaction aborted'));
        },
        objectStore(name: string) {
          async function access<T>(operation: (data: Map<string, Row>) => T) {
            await snapshot;
            if (aborted) throw new Error('Transaction aborted');
            const data = working.get(name);
            if (!data) throw new Error('Unknown store');
            scheduleCommit();
            return operation(data);
          }
          const matching = (data: Map<string, Row>, range?: TestKeyRange) => [...data.values()]
            .filter((row) => !range || range.includes(entryKey(name, row) as string[]));
          const indexed = (data: Map<string, Row>, index: string, key: string | string[]) => [...data.values()].filter((row) => {
            if (index === 'by-entity') return JSON.stringify([row.association?.kind, row.association?.id]) === JSON.stringify(key);
            if (index === 'by-block') return row.blockId === key;
            if (index === 'by-date') return row.localDate === key;
            if (index === 'by-entry') return JSON.stringify([row.habitId, row.localDate]) === JSON.stringify(key);
            if (index === 'by-category') return row.categoryId === key;
            if (index === 'by-active') return row.activeKey === key;
            if (index === 'by-slot') return row.scheduledKey === key;
            if (index === 'by-routine') return row.routineId === key;
            return row.habitId === key;
          });
          const write = (entry: Row, add: boolean) => access((data) => {
            if (failedWrite?.store === name && failedWrite.skip-- === 0) {
              failedWrite = undefined;
              throw new Error('Injected write failure');
            }
            const key = storageKey(entryKey(name, entry));
            if (add && data.has(key)) throw new Error('Duplicate index key');
            if (name === 'routineRuns' && [...data.values()].some((other) => other.id !== entry.id &&
              ((entry.activeKey && other.activeKey === entry.activeKey) || (entry.scheduledKey && other.scheduledKey === entry.scheduledKey)))) {
              throw new Error('Duplicate routine index key');
            }
            data.set(key, structuredClone(entry));
          });
          return {
            get: (id: string | string[]) => access((data) => structuredClone(data.get(storageKey(id)))),
            getAll: (range?: TestKeyRange) => access((data) => structuredClone(matching(data, range))),
            index: (index: string) => ({
              getAll: (id: string | string[]) => access((data) => structuredClone(indexed(data, index, id))),
              get: (id: string | string[]) => access((data) => structuredClone(indexed(data, index, id)[0])),
            }),
            openCursor: (range: TestKeyRange) => access((data) => {
              const row = matching(data, range).sort((a, b) =>
                compareKeys(entryKey(name, a) as string[], entryKey(name, b) as string[])).at(-1);
              return row ? { value: structuredClone(row) } : null;
            }),
            count: (range?: TestKeyRange) => access((data) => matching(data, range).length),
            clear: () => access((data) => data.clear()),
            delete: (id: string | string[] | TestKeyRange) => access((data) => {
              if (id instanceof TestKeyRange) {
                for (const row of matching(data, id)) data.delete(storageKey(entryKey(name, row)));
              } else {
                data.delete(storageKey(id));
              }
            }),
            put: (entry: Row) => write(entry, false),
            add: (entry: Row) => write(entry, true),
          };
        },
      };
    },
    async getAll(name: string) {
      await queue;
      return structuredClone([...(stores.get(name)?.values() ?? [])]);
    },
  };
  return { db: db as unknown as Database, failNextWrite: (store: string, skip = 0) => { failedWrite = { store, skip }; } };
}

test('applying a task template is atomic and creates fresh tasks without copying history', async () => {
  const { db, failNextWrite } = database();
  const template = (await writeTaskTemplate(INITIAL_GENERATION, { kind: 'create', fields: {
    name: 'Launch checklist', tasks: [
      { id: 'old', title: ' Prepare launch ', dueDate: '2026-01-01', dueTime: '09:30', reminder: '15m', completed: true,
        actualTime: 20, timerSessions: [{ id: 'old-session', startTime: '2026-01-01T10:00:00Z', durationSeconds: 60 }],
        recurrence: { frequency: 'daily', missed: 'keep' }, isOnboarding: true, projectId: 'missing', categoryId: 'missing',
        subtasks: [{ id: 'old-subtask', title: 'Review checklist', completed: true }] },
      { title: 'Send announcement', duration: 5 },
    ],
  } }, db))!;
  failNextWrite('tasks', 1);
  await assert.rejects(applyTaskTemplate(INITIAL_GENERATION, template, '2026-08-09', db), /Injected write failure/);
  assert.equal((await readWorkspaceSnapshot(db)).data.tasks.length, 0);
  const scheduled = await applyTaskTemplate(INITIAL_GENERATION, template, '2026-08-09', db);
  const unscheduled = await applyTaskTemplate(INITIAL_GENERATION, template, '', db);
  assert.equal(new Set([...scheduled, ...unscheduled].map(({ id }) => id)).size, 4);
  const [first] = scheduled;
  assert.equal(first.title, 'Prepare launch');
  assert.equal(first.dueDate, '2026-08-09');
  assert.equal(first.dueTime, '09:30');
  assert.equal(first.reminder, '15m');
  assert.equal(first.categoryId, '');
  assert.equal(first.projectId, undefined);
  assert.equal(first.completed, false);
  assert.equal(first.timerSessions, undefined);
  assert.equal(first.actualTime, undefined);
  assert.equal(first.recurrence, undefined);
  assert.equal(first.isOnboarding, undefined);
  assert.deepEqual(first.subtasks.map(({ title, completed }) => ({ title, completed })), [{ title: 'Review checklist', completed: false }]);
  assert.notEqual(first.subtasks[0].id, unscheduled[0].subtasks[0].id);
  assert.equal(unscheduled[0].dueTime, undefined);
  assert.equal(unscheduled[0].reminder, 'none');
  await writeTaskTemplate(INITIAL_GENERATION, { kind: 'delete', previous: template }, db);
  assert.equal((await readWorkspaceSnapshot(db)).data.tasks.length, 4);
});

test('task templates reject stale application and editing and round-trip with legacy templates', async () => {
  const { db } = database();
  const legacy = { id: 'legacy', name: 'Legacy checklist', tasks: [{ duration: 6 }] };
  await replaceWorkspace({ kind: 'import', json: JSON.stringify({ tasks: [], templates: [legacy] }) }, INITIAL_GENERATION, db);
  const { generation, data } = await readWorkspaceSnapshot(db);
  assert.deepEqual(data.templates, [legacy]);
  const [task] = await applyTaskTemplate(generation, legacy, '', db);
  assert.equal(task.title, 'Untitled Task');
  const edited = (await writeTaskTemplate(generation, { kind: 'edit', previous: legacy,
    fields: { name: 'Updated', tasks: [{ title: 'First' }] } }, db))!;
  await assert.rejects(applyTaskTemplate(generation, legacy, '', db), /changed or was deleted/);
  await assert.rejects(writeTaskTemplate(generation, { kind: 'delete', previous: legacy }, db), /changed or was deleted/);
  const exact = await exportWorkspaceJSON(db);
  await replaceWorkspace({ kind: 'import', json: exact }, generation, db);
  await assert.rejects(applyTaskTemplate(generation, edited, '', db), /workspace changed/i);
  assert.deepEqual((await readWorkspaceSnapshot(db)).data.templates, JSON.parse(exact).templates);
});

test('the single-key shortcut preference survives backup and defaults on for legacy imports', async () => {
  const { db } = database();
  await replaceWorkspace({ kind: 'import', json: JSON.stringify({ tasks: [] }) }, INITIAL_GENERATION, db);
  const legacy = await readWorkspaceSnapshot(db);
  assert.equal(legacy.data.settings.singleKeyShortcuts, true);
  await patchWorkspaceSettings(legacy.generation, { singleKeyShortcuts: false }, db);
  const backup = await exportWorkspaceJSON(db);
  await replaceWorkspace({ kind: 'import', json: backup }, legacy.generation, db);
  const restored = await readWorkspaceSnapshot(db);
  assert.equal(restored.data.settings.singleKeyShortcuts, false);
  await assert.rejects(replaceWorkspace({ kind: 'import',
    json: JSON.stringify({ tasks: [], settings: { singleKeyShortcuts: 'false' } }) }, restored.generation, db),
  /Invalid settings value for singleKeyShortcuts/);
  assert.equal((await readWorkspaceSnapshot(db)).data.settings.singleKeyShortcuts, false);
});

test('routine presets create independent editable routines with no execution history', async () => {
  const { db } = database();
  const preset = ROUTINE_PRESETS[0];
  const first = routineFromPreset(preset, 'Europe/London');
  const second = routineFromPreset(preset, 'Europe/London');
  first.steps[0].name = 'My first step';
  assert.notEqual(first.steps[0].id, second.steps[0].id);
  assert.equal(second.steps[0].name, preset.steps[0][0]);
  assert.equal(first.activation.kind, 'manual');
  const saved = (await writeRoutine(INITIAL_GENERATION, { kind: 'create', template: first }, db)).routine!;
  assert.equal(saved.steps[0].name, 'My first step');
  const exact = JSON.parse(await exportWorkspaceJSON(db));
  assert.equal(exact.routines[0].id, saved.id);
  assert.deepEqual(exact.routineRuns, []);
});

test('task reminders are claimed once across tabs and rechecked against task edits and workspace replacement', async () => {
  const { db } = database();
  async function putTask(task: Task) {
    const tx = db.transaction(['tasks'], 'readwrite');
    await tx.objectStore('tasks').put(task);
    await tx.done;
  }
  const now = Date.parse('2026-08-09T12:00:00');
  const task = { ...SAMPLE_TASKS[0], id: 'due-reminder', dueDate: '2026-08-09', dueTime: '12:00', completed: false,
    reminder: 'at_due' as const };
  await putTask(task);
  assert.deepEqual((await readReminderSchedule(INITIAL_GENERATION, [task], now, db)).due, []);
  await patchWorkspaceSettings(INITIAL_GENERATION, { notificationsEnabled: true }, db);
  assert.equal((await readReminderSchedule(INITIAL_GENERATION, [task], now - 1, db)).next, now);
  const captured = (await readReminderSchedule(INITIAL_GENERATION, [task], now, db)).due;
  const claims = await Promise.all([claimReminders(INITIAL_GENERATION, captured, db, () => now),
    claimReminders(INITIAL_GENERATION, captured, db, () => now)]);
  assert.deepEqual(claims.map((items) => items.length).sort(), [0, 1]);
  assert.deepEqual((await readReminderSchedule(INITIAL_GENERATION, [task], now, db)).due, []);
  const next = { ...task, dueTime: '12:10' };
  await putTask(next);
  const newTime = now + 600_000;
  const rescheduled = (await readReminderSchedule(INITIAL_GENERATION, [next], newTime, db)).due;
  assert.equal(rescheduled.length, 1);
  await putTask({ ...next, completed: true });
  assert.deepEqual(await claimReminders(INITIAL_GENERATION, rescheduled, db, () => newTime), []);
  await putTask(task);
  const exact = await exportWorkspaceJSON(db);
  assert.ok(!exact.includes('reminder_receipts'));
  await replaceWorkspace({ kind: 'import', json: exact }, INITIAL_GENERATION, db);
  const { generation } = await readWorkspaceSnapshot(db);
  await assert.rejects(claimReminders(INITIAL_GENERATION, captured, db, () => now), /workspace changed/i);
  assert.equal((await readReminderSchedule(generation, [task], now, db)).due.length, 1);
  // An older v9 tab replaces the workspace without knowing about the newer receipt key.
  const settings = db.transaction(['settings'], 'readwrite');
  await settings.objectStore('settings').put({ id: 'reminder_receipts', generation: INITIAL_GENERATION,
    entries: [{ key: captured[0].key, at: now }] });
  await settings.done;
  assert.equal((await readReminderSchedule(generation, [task], now, db)).due.length, 1);
  assert.deepEqual(await claimReminders(generation, captured, db, () => now + 900_001), []);
});

test('habit reminders use the pinned time and suppress paused, skipped and qualifying days', async () => {
  const { db } = database();
  const date = '2026-08-09';
  const now = Date.parse(date + 'T16:00:00Z');
  await patchWorkspaceSettings(INITIAL_GENERATION, { notificationsEnabled: true }, db);
  for (const name of ['Open', 'Paused', 'Skipped', 'Complete', 'Quota met']) {
    const { habit } = await writeHabit(INITIAL_GENERATION, { kind: 'create', timezone: 'America/New_York',
      metadata: { name, reminderTime: '12:00' }, configuration: {
        schedule: name === 'Quota met' ? { kind: 'weekly', quota: 1 } : { kind: 'daily' }, measurement: { kind: 'binary' },
        startDate: '2026-08-01',
      } }, db, () => Date.parse('2026-08-01T16:00:00Z'));
    assert.ok(habit);
    if (name === 'Paused') await writeHabit(INITIAL_GENERATION, { kind: 'pause', id: habit.id, revision: habit.revision,
      from: date, until: date }, db, () => now);
    if (name === 'Skipped') await writeHabit(INITIAL_GENERATION, { kind: 'skip', id: habit.id, date,
      skipped: true, revision: null }, db, () => now);
    if (name === 'Complete' || name === 'Quota met') await writeHabit(INITIAL_GENERATION, { kind: 'log', id: habit.id,
      date: name === 'Quota met' ? '2026-08-08' : date, operationId: habit.id, value: 1 }, db,
    () => name === 'Quota met' ? now - 86_400_000 : now);
  }
  const schedule = await readReminderSchedule(INITIAL_GENERATION, [], now, db);
  assert.equal(schedule.due.length, 5);
  assert.deepEqual((await claimReminders(INITIAL_GENERATION, schedule.due, db, () => now)).map(({ title }) => title), ['Open']);
});

const custom = { id: 'custom', title: 'My task', duration: 42 };
const backup = (task = custom) => JSON.stringify({ tasks: [task] });

const reviewDate = '2026-03-08';
const dailyReview = { kind: 'create', cadence: 'daily', date: reviewDate, zone: 'America/New_York' } as const;

test('the v9 review store uses the compound nominal period key', () => {
  const createObjectStore = test.mock.fn();
  addReviewsStore({ createObjectStore } as unknown as Parameters<typeof addReviewsStore>[0]);
  assert.deepEqual(createObjectStore.mock.calls.map(({ arguments: args }) => args), [
    ['reviews', { keyPath: ['cadence', 'period.from', 'period.until'] }],
  ]);
});

test('review periods pin DST boundaries and distinguish week starts across month boundaries', () => {
  const zone = 'America/New_York';
  const spring = resolveReviewPeriod('daily', reviewDate, { zone, weekStart: 0 });
  const fall = resolveReviewPeriod('daily', '2026-11-01', { zone, weekStart: 0 });
  assert.equal(spring.end - spring.start, 23 * 3_600_000);
  assert.equal(fall.end - fall.start, 25 * 3_600_000);
  assert.deepEqual(reviewKey('daily', spring), reviewKey('daily', resolveReviewPeriod('daily', reviewDate, { zone: 'Asia/Kolkata', weekStart: 1 })));
  assert.deepEqual(reviewKey('weekly', resolveReviewPeriod('weekly', reviewDate, { zone, weekStart: 0 })), ['weekly', '2026-03-08', '2026-03-15']);
  assert.deepEqual(reviewKey('weekly', resolveReviewPeriod('weekly', reviewDate, { zone, weekStart: 1 })), ['weekly', '2026-03-02', '2026-03-09']);
  assert.deepEqual(reviewKey('monthly', resolveReviewPeriod('monthly', '2024-02-29', { zone, weekStart: 1 })), ['monthly', '2024-02-01', '2024-03-01']);
});

test('racing review creation returns a single pinned record and stale writes reject', async () => {
  const { db } = database();
  const [first, second] = await Promise.all([
    captureReview(INITIAL_GENERATION, dailyReview, db),
    captureReview(INITIAL_GENERATION, { ...dailyReview, zone: 'Asia/Kolkata' }, db),
  ]);
  assert.deepEqual(first, second);
  const key = reviewKey(first.cadence, first.period);
  const date = dailyReview.date;
  const weekly = await captureReview(INITIAL_GENERATION, { ...dailyReview, cadence: 'weekly', date }, db);
  const monthly = await captureReview(INITIAL_GENERATION, { ...dailyReview, cadence: 'monthly', date }, db);
  assert.equal(weekly.period.weekStart, 1);
  assert.equal(monthly.period.from, '2026-03-01');
  assert.equal((await db.getAll('reviews')).length, 3);
  await writeReview(INITIAL_GENERATION, key, first.revision, { kind: 'save', reflections: { ...EMPTY_REFLECTIONS, wins: 'Saved', energy: 3 } }, db);
  await assert.rejects(writeReview(INITIAL_GENERATION, key, second.revision, { kind: 'delete' }, db), /changed in another tab/);
  await assert.rejects(captureReview(INITIAL_GENERATION, { kind: 'refresh', key, revision: second.revision }, db), /changed in another tab/);
  assert.equal((await readReview(INITIAL_GENERATION, key, db))?.reflections.wins, 'Saved');
});

test('review finalization requires post-close capture and reopening keeps the saved metrics', async (t) => {
  const { db } = database();
  let clock = Date.parse('2026-03-08T15:00:00Z');
  t.mock.method(Date, 'now', () => clock);
  const tx = db.transaction(['tasks', 'settings'], 'readwrite');
  await tx.objectStore('tasks').put({ ...SAMPLE_TASKS[0], id: 'review-task', completed: true,
    completedAt: '2026-03-08T13:00:00Z', actualTime: 0.504, totalTrackedSeconds: undefined, timerSessions: [] });
  await tx.objectStore('settings').put({ id: 'active_task_timer', state: { taskId: 'review-task', isRunning: true,
    startTime: new Date(clock - 60_000).toISOString(), sessionId: 'review-provisional' } });
  await tx.done;
  const draft = await captureReview(INITIAL_GENERATION, dailyReview, db);
  const key = reviewKey(draft.cadence, draft.period);
  const reflections = { ...EMPTY_REFLECTIONS, priorities: 'Continue tomorrow' };
  assert.equal(draft.snapshot.completedTasks, 1);
  assert.equal(draft.snapshot.recordedSeconds, 0);
  assert.equal(draft.snapshot.habits.consistency, null);
  assert.equal(draft.snapshot.routines.completionRate, null);
  assert.deepEqual(validateReviews([draft]), [draft]);
  await assert.rejects(writeReview(INITIAL_GENERATION, key, draft.revision, { kind: 'finalize', reflections }, db), /still open/);
  clock = draft.period.end;
  await assert.rejects(writeReview(INITIAL_GENERATION, key, draft.revision, { kind: 'finalize', reflections }, db), /Refresh metrics/);
  const refreshed = await captureReview(INITIAL_GENERATION, { kind: 'refresh', key, revision: draft.revision }, db);
  const final = (await writeReview(INITIAL_GENERATION, key, refreshed.revision, { kind: 'finalize', reflections }, db)).review!;
  const edit = db.transaction(['tasks'], 'readwrite');
  await edit.objectStore('tasks').delete('review-task');
  await edit.done;
  assert.deepEqual(await captureReview(INITIAL_GENERATION, { ...dailyReview, zone: 'Asia/Kolkata' }, db), final);
  await assert.rejects(captureReview(INITIAL_GENERATION, { kind: 'refresh', key, revision: final.revision }, db), /Reopen/);
  const reopened = (await writeReview(INITIAL_GENERATION, key, final.revision, { kind: 'reopen' }, db)).review!;
  assert.equal(reopened.state, 'reopened');
  assert.deepEqual(reopened.snapshot, final.snapshot);
  assert.deepEqual(reopened.reflections, final.reflections);
  const changed = await captureReview(INITIAL_GENERATION, { kind: 'refresh', key, revision: reopened.revision }, db);
  assert.equal(changed.snapshot.completedTasks, 0);
  assert.deepEqual(changed.period, final.period);
  assert.deepEqual(changed.reflections, reflections);
});

test('weekly and monthly captures directly aggregate zoned work, previous periods, estimates and saved progress', async (t) => {
  const { db } = database();
  t.mock.method(Date, 'now', () => Date.parse('2026-04-02T12:00:00Z'));
  const tx = db.transaction(['tasks', 'projects', 'goals', 'timeBlocks'], 'readwrite');
  const milestone = { id: 'mile', title: 'Release', order: 0, completed: true, createdAt: '2026-03-01T12:00:00Z',
    updatedAt: '2026-03-09T12:00:00Z', completedAt: '2026-03-09T12:00:00Z' };
  await tx.objectStore('projects').put({ id: 'build', name: 'Build', color: '#ffffff', createdAt: milestone.createdAt, milestones: [milestone] });
  await tx.objectStore('goals').put({ id: 'goal', title: 'Review progress', type: 'long-term', unit: 'items',
    targetCount: 5, currentCount: 2, periodStart: '2026-03-01' });
  await tx.objectStore('tasks').put({ ...SAMPLE_TASKS[0], id: 'march-task', projectId: 'build', completed: true,
    dueDate: '2026-03-09', completedAt: '2026-03-09T12:00:00Z', duration: 15,
    timerSessions: [{ id: 'dst-work', startTime: '2026-03-08T04:50:00Z', endTime: '2026-03-08T05:20:00Z', durationSeconds: 1800 }] });
  await tx.objectStore('tasks').put({ ...SAMPLE_TASKS[0], id: 'unfinished', title: 'Follow up', projectId: 'build',
    dueDate: '2026-03-06', completed: false, isTopPriority: true });
  await tx.objectStore('timeBlocks').put({ id: 'work', localDate: '2026-03-09', startMinute: 600, endMinute: 660,
    type: 'task', taskId: 'march-task', createdAt: milestone.createdAt, updatedAt: milestone.createdAt, revision: 'a' });
  await tx.done;
  await patchWorkspaceSettings(INITIAL_GENERATION, { startOfWeek: 0 }, db);
  const weekly = await captureReview(INITIAL_GENERATION, { ...dailyReview, cadence: 'weekly' }, db);
  const monthly = await captureReview(INITIAL_GENERATION, { ...dailyReview, cadence: 'monthly' }, db);
  assert.equal(weekly.period.end - weekly.period.start, 167 * 3_600_000);
  assert.equal(monthly.snapshot.recordedSeconds, 1800);
  assert.equal(weekly.snapshot.recordedSeconds, 1200);
  assert.equal(weekly.snapshot.plannedSeconds, 3600);
  assert.equal(weekly.snapshot.completedTasks, 1);
  assert.equal(weekly.snapshot.carryoverTasks, 1);
  assert.equal(weekly.snapshot.version, 2);
  assert.equal(monthly.snapshot.version, 2);
  assert.equal(weekly.snapshot.details.previous.metrics.recordedSeconds, 600);
  assert.equal(weekly.snapshot.details.workload.length, 7);
  assert.equal(monthly.snapshot.details.workload.reduce((total, row) => total + row.recordedSeconds, 0), 1800);
  assert.equal(monthly.snapshot.details.estimates.meanErrorSeconds, 900);
  assert.deepEqual(monthly.snapshot.details.projects, [{ name: 'Build', seconds: 1800, completedTasks: 1, completedMilestones: 1,
    taskTotal: 2, openTasks: 1 }]);
  assert.deepEqual(weekly.snapshot.details.capacity, { occupiedSeconds: 3600, overlapSeconds: 0, configuredDays: 0, availableSeconds: null });
  assert.equal(monthly.snapshot.details.goals[0].value, 2);
  assert.equal(monthly.snapshot.details.milestonesCompleted, 1);
  assert.equal(monthly.snapshot.details.unfinished[0].title, 'Follow up');
  assert.deepEqual(validateReviews([weekly, monthly]), [weekly, monthly]);
  assert.throws(() => validateReviews([{ ...monthly, snapshot: { ...monthly.snapshot,
    details: { ...monthly.snapshot.details, workload: [] } } }]), /Invalid review/);
});

test('saved review history preserves both week starts, legacy snapshots, and workspace generation', async () => {
  const { db } = database();
  const request = { ...dailyReview, cadence: 'weekly' } as const;
  const monday = await captureReview(INITIAL_GENERATION, request, db);
  const mondayKey = reviewKey(monday.cadence, monday.period);
  await patchWorkspaceSettings(INITIAL_GENERATION, { startOfWeek: 0 }, db);
  await assert.rejects(captureReview(INITIAL_GENERATION, { ...request, expectedKey: mondayKey }, db), /week start changed/);
  const sunday = await captureReview(INITIAL_GENERATION, { ...request, zone: 'Asia/Kolkata' }, db);
  assert.equal(sunday.period.weekStart, 0);
  assert.equal(monday.period.weekStart, 1);
  assert.deepEqual(await readReview(INITIAL_GENERATION, mondayKey, db), monday);
  assert.deepEqual(await listReviews(INITIAL_GENERATION, db), [monday, sunday]);
  assert.equal(monday.snapshot.version, 2);
  const { details: _details, ...metrics } = monday.snapshot;
  const legacy: Review = { ...monday, snapshot: { ...metrics, version: 1 } };
  const exported = JSON.parse(await exportWorkspaceJSON(db));
  await replaceWorkspace({ kind: 'import', json: JSON.stringify({ ...exported, reviews: [legacy, sunday] }) }, INITIAL_GENERATION, db);
  const { generation } = await readWorkspaceSnapshot(db);
  await assert.rejects(listReviews(INITIAL_GENERATION, db), /workspace changed/i);
  assert.deepEqual(await listReviews(generation, db), [legacy, sunday]);
  assert.match(reviewMarkdown(legacy), /predates the detailed breakdowns/);
});

test('Markdown export uses saved metrics and treats reflection formatting as literal text', async () => {
  const { db } = database();
  const draft = await captureReview(INITIAL_GENERATION, { ...dailyReview, cadence: 'monthly' }, db);
  const reflection = 'Résumé <script>danger</script>\n````\n[link](https://example.com)';
  const saved = (await writeReview(INITIAL_GENERATION, reviewKey(draft.cadence, draft.period), draft.revision, {
    kind: 'finalize', reflections: { ...EMPTY_REFLECTIONS, wins: reflection, priorities: 'A task', energy: 2 },
  }, db)).review!;
  const md = reviewMarkdown(saved);
  assert.match(md, /Daymark Organiser Monthly Review/);
  assert.match(md, /2026-03-01 – 2026-03-31/);
  assert.match(md, /Previous month/);
  assert.match(md, /Unavailable/);
  assert.match(md, /finalized timer sessions/);
  assert.ok(md.includes('`````text\n' + reflection + '\n`````'));
  assert.match(md, /Energy: Low/);
  assert.equal((await readWorkspaceSnapshot(db)).data.tasks.length, 0);
});

test('review delete undo is revision-bound, single use, and stops at period recreation', async () => {
  const { db } = database();
  const draft = await captureReview(INITIAL_GENERATION, dailyReview, db);
  const key = reviewKey(draft.cadence, draft.period);
  const deleted = await writeReview(INITIAL_GENERATION, key, draft.revision, { kind: 'delete' }, db);
  assert.equal(await readReview(INITIAL_GENERATION, key, db), undefined);
  assert.deepEqual(JSON.parse(await exportWorkspaceJSON(db)).reviews, []);
  const restored = await undoReviewDelete(INITIAL_GENERATION, deleted.deletion!, db);
  assert.notEqual(restored.revision, draft.revision);
  assert.deepEqual(restored.snapshot, draft.snapshot);
  await assert.rejects(undoReviewDelete(INITIAL_GENERATION, deleted.deletion!, db), /no longer be undone/);
  const removedAgain = await writeReview(INITIAL_GENERATION, key, restored.revision, { kind: 'delete' }, db);
  const replacement = await captureReview(INITIAL_GENERATION, dailyReview, db);
  assert.notEqual(replacement.revision, restored.revision);
  await assert.rejects(undoReviewDelete(INITIAL_GENERATION, removedAgain.deletion!, db), /no longer be undone/);
});

test('review recovery round-trips frozen data and rejects invalid backups atomically', async () => {
  const { db, failNextWrite } = database();
  const draft = await captureReview(INITIAL_GENERATION, dailyReview, db);
  const key = reviewKey(draft.cadence, draft.period);
  const final = (await writeReview(INITIAL_GENERATION, key, draft.revision, {
    kind: 'finalize', reflections: { ...EMPTY_REFLECTIONS, challenges: 'One challenge', productivity: 2 },
  }, db)).review!;
  const manual = await createSafetySnapshot('manual', db);
  const exported = await exportWorkspaceJSON(db);
  const importReviews = (reviews: Review[]) => replaceWorkspace({
    kind: 'import', json: JSON.stringify({ ...JSON.parse(exported), reviews }),
  }, INITIAL_GENERATION, db);
  await assert.rejects(importReviews([final, { ...final, period: { ...final.period, zone: 'Asia/Kolkata' } }]), /Duplicate review period/);
  await assert.rejects(importReviews([{ ...final, snapshot: { ...final.snapshot, capturedAt: final.period.start } }]), /Invalid review/);
  await assert.rejects(importReviews([{ ...final, snapshot: { ...final.snapshot, habits: { completed: 0, eligible: 0, consistency: 0 } } }]), /Invalid review/);
  failNextWrite('reviews');
  await assert.rejects(replaceWorkspace({ kind: 'import', json: exported }, INITIAL_GENERATION, db), /Injected write failure/);
  assert.deepEqual(await readReview(INITIAL_GENERATION, key, db), final);
  await replaceWorkspace({ kind: 'reset' }, INITIAL_GENERATION, db);
  const reset = await readWorkspaceSnapshot(db);
  assert.equal(await readReview(reset.generation, key, db), undefined);
  await assert.rejects(writeReview(INITIAL_GENERATION, key, final.revision, { kind: 'reopen' }, db), /workspace changed/);
  await replaceWorkspace({ kind: 'restore', id: manual.id }, reset.generation, db);
  const restored = await readWorkspaceSnapshot(db);
  assert.deepEqual(await readReview(restored.generation, key, db), final);
  await replaceWorkspace({ kind: 'import', json: exported }, restored.generation, db);
  const imported = await readWorkspaceSnapshot(db);
  assert.deepEqual(await readReview(imported.generation, key, db), final);
  await replaceWorkspace({ kind: 'import', json: backup() }, imported.generation, db);
  const legacy = await readWorkspaceSnapshot(db);
  assert.equal(await readReview(legacy.generation, key, db), undefined);
});

const habitDay = '2024-02-28';
const habitNow = Date.parse(habitDay + 'T12:00:00Z');
const durationHabit = {
  kind: 'create', metadata: { name: 'Read' }, timezone: 'UTC',
  configuration: { schedule: { kind: 'daily' }, measurement: { kind: 'duration', targetSeconds: 60 } },
} as const;
function habitHarness() {
  const { db, failNextWrite } = database();
  const write = (op: HabitOperation, now = habitNow, generation = INITIAL_GENERATION) =>
    writeHabit(generation, op, db, () => now);
  const history = (id: string, generation = INITIAL_GENERATION) =>
    readHabitHistory(id, '2024-02-01', '2024-04-01', generation, db);
  return { db, failNextWrite, write, history };
}

function routineHarness() {
  const harness = habitHarness();
  const operate = (operation: RoutineOperation, now = habitNow, generation = INITIAL_GENERATION) =>
    writeRoutine(generation, operation, harness.db, () => now);
  const dashboard = (now = habitNow, generation = INITIAL_GENERATION) => readRoutineDashboard(generation, now, harness.db);
  const template: RoutineTemplate = { name: 'Morning', timezone: 'UTC', activation: { kind: 'manual' },
    steps: [{ id: 'one', name: 'First', required: true }, { id: 'two', name: 'Second', required: false }] };
  const create = async (draft: RoutineTemplate = template) => (await operate({ kind: 'create', template: draft })).routine!;
  const start = async (routine: Awaited<ReturnType<typeof create>>, nominalDate = habitDay, time = habitNow) =>
    (await operate({ kind: 'start', id: routine.id, revision: routine.revision, nominalDate }, time)).run!;
  const step = (run: RoutineRun, action: 'complete' | 'skip' | 'reopen', stepId = 'one',
    credit?: { localDate: string; version: string; value: number }, now = habitNow) =>
    operate({ kind: 'step', id: run.id, revision: run.revision, stepId, action, credit }, now);
  return { ...harness, operate, dashboard, template, create, start, step };
}

test('Overview registry keeps all three new cards hidden and merges independent layout and options across tabs', async () => {
  const { db } = database();
  const legacy = [
    { id: 'upcoming-schedule', order: 1, colSpan: 3, visible: true },
    { id: 'today-progress', order: 2, colSpan: 12, visible: false },
    { id: 'overdue-tasks', order: 28, colSpan: 6, visible: true },
  ];
  await patchWorkspaceSettings(INITIAL_GENERATION, { overviewLayout: legacy, overviewPriorities: { 'overdue-tasks': [2] } }, db);
  const added = mergeOverviewLayout(legacy);
  assert.deepEqual(added.filter(({ id }) => legacy.some((entry) => entry.id === id)), legacy);
  assert.deepEqual(added.filter(({ id }) => ['todays-habits', 'habit-consistency', 'todays-routines'].includes(id)).map(({ id, visible }) => [id, visible]), [
    ['todays-habits', false], ['habit-consistency', false], ['todays-routines', false],
  ]);
  await Promise.all([
    patchWorkspaceSettings(INITIAL_GENERATION, { overviewHabitWidgets: { 'todays-habits': { limit: 2 } } }, db,
      { kind: 'visibility', id: 'todays-habits', visible: true }),
    patchWorkspaceSettings(INITIAL_GENERATION, { overviewHabitWidgets: { 'todays-habits': { compact: true }, 'todays-routines': { limit: 7 } } }, db,
      { kind: 'resize', id: 'upcoming-schedule', colSpan: 6 }),
    patchWorkspaceSettings(INITIAL_GENERATION, { overviewHabitWidgets: { 'habit-consistency': { categoryId: 'category' } } }, db,
      { kind: 'visibility', id: 'todays-routines', visible: true }),
  ]);
  let status = await readWorkspaceSnapshot(db);
  assert.equal(status.data.settings.overviewLayout?.find(({ id }) => id === 'upcoming-schedule')?.colSpan, 6);
  assert.equal(status.data.settings.overviewLayout?.find(({ id }) => id === 'todays-habits')?.visible, true);
  assert.equal(status.data.settings.overviewLayout?.find(({ id }) => id === 'today-progress')?.visible, false);
  assert.deepEqual(status.data.settings.overviewHabitWidgets, {
    'todays-habits': { limit: 2, compact: true }, 'todays-routines': { limit: 7 }, 'habit-consistency': { categoryId: 'category' },
  });
  const exact = await exportWorkspaceJSON(db);
  await replaceWorkspace({ kind: 'import', json: exact }, INITIAL_GENERATION, db);
  status = await readWorkspaceSnapshot(db);
  assert.deepEqual(status.data.settings.overviewPriorities?.['overdue-tasks'], [2]);
  assert.equal(status.data.settings.overviewHabitWidgets?.['todays-habits']?.limit, 2);
  await assert.rejects(patchWorkspaceSettings(INITIAL_GENERATION, {}, db, { kind: 'reset' }), /workspace changed/i);
  await assert.rejects(patchWorkspaceSettings(status.generation, { overviewHabitWidgets: { 'todays-habits': { limit: 30 } } }, db), /invalid/i);
});

test('Overview Reviews starts hidden and round-trips its layout without replacing existing widgets', async () => {
  const { db } = database();
  assert.equal(mergeOverviewLayout().find(({ id }) => id === 'reviews')?.visible, false);
  await patchWorkspaceSettings(INITIAL_GENERATION, {}, db, { kind: 'visibility', id: 'reviews', visible: true });
  await patchWorkspaceSettings(INITIAL_GENERATION, {}, db, { kind: 'resize', id: 'reviews', colSpan: 3 });
  await patchWorkspaceSettings(INITIAL_GENERATION, {}, db, { kind: 'move', id: 'reviews', target: 'today-progress' });
  const json = await exportWorkspaceJSON(db);
  await replaceWorkspace({ kind: 'import', json }, INITIAL_GENERATION, db);
  const { data } = await readWorkspaceSnapshot(db);
  const layout = mergeOverviewLayout(data.settings.overviewLayout);
  assert.deepEqual(layout[0], { id: 'reviews', visible: true, colSpan: 3, order: 1 });
  assert.equal(layout[1].id, 'today-progress');
});

test('widget habit reads are bounded and respect pinned dates, eligibility, separate quotas and weighted completion', async () => {
  const { db, write } = habitHarness();
  const binary = { kind: 'binary' } as const;
  const date = '2024-03-04';
  const now = Date.parse(date + 'T12:00:00Z');
  const fixed = (await write({ ...durationHabit, configuration: { schedule: { kind: 'daily' }, measurement: binary, startDate: '2024-01-01' } })).habit!;
  const weekly = (await write({ ...durationHabit, metadata: { name: 'Weekly practice' },
    configuration: { schedule: { kind: 'weekly', quota: 3 }, measurement: binary } })).habit!;
  const future = (await write({ ...durationHabit, metadata: { name: 'Future' }, timezone: 'Pacific/Auckland',
    configuration: { ...durationHabit.configuration, startDate: '2024-03-06' } })).habit!;
  await write({ kind: 'log', id: fixed.id, date: '2024-01-07', value: 1, operationId: 'old' });
  await write({ kind: 'log', id: fixed.id, date: '2024-03-02', value: 1, operationId: 'recent' }, now);
  await write({ kind: 'log', id: weekly.id, date: '2024-02-29', value: 1, operationId: 'weekly' }, now);
  await write({ kind: 'skip', id: fixed.id, date, skipped: true, revision: null }, now);
  const today = await readHabitDashboard(INITIAL_GENERATION, now, 'week', db);
  const eligible = overviewHabitsToday(today, now, '');
  assert.deepEqual(eligible.map(({ habit }) => habit.id), [weekly.id]);
  assert.deepEqual([eligible[0].complete, eligible[0].quota?.qualifying, eligible[0].quota?.quota], [false, 0, 3]);
  assert.ok(today.every(({ entries }) => entries.every(({ localDate }) => localDate >= '2024-03-03')));
  assert.ok(today.find(({ habit }) => habit.id === future.id));
  const summary = await readHabitDashboard(INITIAL_GENERATION, now, 'summary', db);
  assert.ok(summary.every(({ entries }) => entries.every(({ localDate }) => localDate !== '2024-01-07')));
  const result = overviewHabitConsistency(summary, now, '');
  assert.equal(result.monthRate, result.month.completed / result.month.eligible);
  assert.deepEqual([result.month.completed, result.month.eligible], [2, 6]);
  assert.equal(overviewHabitConsistency(summary, now, 'missing-category').monthRate, null);
  assert.equal(nextPinnedDay(now, ['UTC', 'Pacific/Auckland']), Date.parse('2024-03-05T00:00:00Z'));
});

test('Overview binary commands are idempotent, use the captured entry and reject a stale pinned date or workspace', async () => {
  const { db, history, write } = habitHarness();
  const habit = (await write({ ...durationHabit, configuration: { schedule: { kind: 'daily' }, measurement: { kind: 'binary' } } })).habit!;
  const version = (await history(habit.id)).versions[0].revision;
  const operationId = await overviewBinaryReceipt(habit.id, habitDay, null);
  assert.equal(await overviewBinaryReceipt(habit.id, habitDay, null), operationId);
  assert.notEqual(await overviewBinaryReceipt(habit.id, habitDay, 'new-revision'), operationId);
  assert.ok((await overviewBinaryReceipt('h'.repeat(200), habitDay, 'r'.repeat(200))).length <= 200);
  const log = { kind: 'log', id: habit.id, date: habitDay, operationId, value: 1,
    todayGuard: { version, revision: null } } as const;
  await Promise.all([write(log), write(log)]);
  const [entry] = (await history(habit.id)).entries;
  assert.equal(entry.creditCount, 1);
  const stale = { kind: 'correct', id: habit.id, date: habitDay, operationId: 'changed', value: 0,
    revision: entry.revision, todayGuard: { version, revision: entry.revision } } as const;
  await write({ ...log, todayGuard: undefined, operationId: 'independent' });
  await assert.rejects(write(stale), /changed/);
  const current = (await history(habit.id)).entries[0];
  const reopen = { ...stale, revision: current.revision, todayGuard: { version, revision: current.revision } };
  await assert.rejects(write(reopen, habitNow + 86_400_000), /today/);
  await write(reopen);
  assert.equal((await history(habit.id)).entries[0].value, 0);
  await replaceWorkspace({ kind: 'reset' }, INITIAL_GENERATION, db);
  await assert.rejects(write({ ...log, operationId: 'outdated-workspace' }), /workspace changed/i);
});

test('Overview routine selection retains a paused prior-date run and reports only today’s scheduled runs', async () => {
  const { db, create, operate, start, template } = routineHarness();
  const routine = await create({ ...template, activation: { kind: 'daily' } });
  await create({ ...template, name: 'Manual only' });
  const run = await start(routine);
  const paused = (await operate({ kind: 'pause', id: run.id, revision: run.revision }, habitNow + 1000)).run!;
  const tomorrow = habitNow + 86_400_000;
  const next = await readRoutineOverview(INITIAL_GENERATION, tomorrow, db);
  assert.equal(next.active?.nominalDate, habitDay);
  assert.equal(next.active?.status, 'paused');
  assert.deepEqual(next.rows.map((row) => [row.today, row.run]), [['2024-02-29', undefined]]);
  await assert.rejects(operate({ kind: 'start', id: routine.id, revision: routine.revision, nominalDate: '2024-02-29' }, tomorrow), /in progress/);
  await operate({ kind: 'resume', id: paused.id, revision: paused.revision }, tomorrow);
  assert.equal((await readRoutineOverview(INITIAL_GENERATION, habitNow, db)).rows[0].run?.id, paused.id);
  assert.equal(routineMeasuredSeconds([{ id: 'shared', durationSeconds: 45 }, { id: 'shared', durationSeconds: 45 },
    { id: 'other', durationSeconds: 20 }]), 65);
});

test('every supported goal method and cadence opens an authoritative period and round-trips, with task percentages restricted to long term', async () => {
  const { db } = database();
  const methods = [
    ['manual', 'tasks'], ['task-count', 'tasks'], ['completion-percent', '%'], ['tracked-time', 'minutes'],
    ['milestone-count', 'milestones'], ['habit-completions', 'days'], ['habit-duration', 'minutes'],
    ['habit-consistency', '%'], ['routine-completions', 'runs'],
  ] as const;
  const cadences = ['daily', 'weekly', 'monthly', 'long-term'] as const;
  for (const [method, unit] of methods) for (const type of cadences) {
    const record: Goal = { id: method + '-' + type, title: method + ' ' + type, type, targetCount: 5,
      currentCount: 0, unit, periodStart: '', tracking: { method }, weekStart: 1 };
    const create = () => writeGoal(INITIAL_GENERATION, { kind: 'create', record }, db, habitNow);
    if (method === 'completion-percent' && type !== 'long-term') {
      await assert.rejects(create(), /requires a long-term goal/);
    } else {
      let saved = (await create())!;
      if (!saved.period) {
        assert.equal(method, 'manual');
        await reconcileGoals(INITIAL_GENERATION, habitNow, db);
        saved = (await readWorkspaceSnapshot(db)).data.goals.find(({ id }) => id === record.id)!;
      }
      assert.ok(saved.period);
      assert.equal(saved.period.weekStart, 1);
      assert.equal(saved.period.end === null, type === 'long-term');
      const computed = goalProgress(saved, { tasks: [], slots: [] }, habitNow);
      assert.equal(computed.unavailable, method === 'habit-consistency');
      assert.equal(computed.value, 0);
    }
  }
  const json = await exportWorkspaceJSON(db);
  await replaceWorkspace({ kind: 'import', json }, INITIAL_GENERATION, db);
  assert.equal((await readWorkspaceSnapshot(db)).data.goals.length, 33);
});

test('legacy task timer ownership keeps its original segment and block identity', () => {
  const legacy = { taskId: 'legacy', startTime: '2024-02-28T12:00:00.000Z', isRunning: true, blockId: 'block' };
  const parsed = parseActiveTimerState(JSON.stringify(legacy))!;
  assert.deepEqual(parsed, legacy);
  assert.deepEqual(timerOwner(parsed), { kind: 'task', taskId: 'legacy' });
  assert.equal(timerSegmentId(parsed), timerSegmentId(legacy));
  assert.equal(parseActiveTimerState(JSON.stringify({ ...legacy, owner: { kind: 'habit', habitId: 'h' } })), null);
});

test('one timer slot protects every task, habit and routine switch, stale controls, and the task-only history', async () => {
  const { db, write, create, start } = routineHarness();
  setDefaultDbGetter(async () => db);
  const tx = db.transaction(['tasks'], 'readwrite');
  await tx.objectStore('tasks').put({ ...SAMPLE_TASKS[0], id: 'task', completed: false, archived: false });
  await tx.done;
  const habit = (await write(durationHabit)).habit!;
  const routine = await create();
  const run = await start(routine);
  const coordinator = new TimerCoordinator().forWorkspace(INITIAL_GENERATION);
  const habitOwner = { kind: 'habit', habitId: habit.id } as const;
  const stepOwner = { kind: 'routine-step', runId: run.id, stepId: 'one' } as const;
  let active = (await coordinator.startTimer('task', habitNow)).activeTimer!;
  await assert.rejects(coordinator.startMeasured(habitOwner, active, false, habitNow + 4000), /Confirm/);
  assert.deepEqual((await readWorkspaceSnapshot(db)).activeTimer, active);
  const stale = active;
  active = (await coordinator.startMeasured(habitOwner, active, true, habitNow + 5000)).activeTimer!;
  assert.deepEqual((await coordinator.stopTimer(habitNow + 6000, stale)).activeTimer, active);
  await assert.rejects(coordinator.startTimer('task', habitNow + 8000, active), /Confirm/);
  active = (await coordinator.startMeasured(stepOwner, active, true, habitNow + 9000)).activeTimer!;
  active = (await coordinator.startTimer('task', habitNow + 12_000, active, true)).activeTimer!;
  active = (await coordinator.startMeasured(stepOwner, active, true, habitNow + 16_000)).activeTimer!;
  active = (await coordinator.startMeasured(habitOwner, active, true, habitNow + 19_000)).activeTimer!;
  active = (await coordinator.startTimer('task', habitNow + 24_000, active, true)).activeTimer!;
  await coordinator.stopTimer(habitNow + 28_000, active);
  const saved = await readWorkspaceSnapshot(db);
  assert.equal(saved.activeTimer, null);
  assert.deepEqual(saved.data.tasks[0].timerSessions?.map(({ durationSeconds }) => durationSeconds), [5, 4, 4]);
  const portable = JSON.parse(await exportWorkspaceJSON(db));
  assert.deepEqual(portable.measuredSessions.map((session: { durationSeconds: number }) => session.durationSeconds).sort(), [3, 3, 4, 5]);
});

test('routine-linked timing creates one canonical session and reopening preserves measured credit', async () => {
  const { db, write, create, start, step, history, operate } = routineHarness();
  setDefaultDbGetter(async () => db);
  const habit = (await write(durationHabit)).habit!;
  const routine = await create({ name: 'Read', timezone: 'UTC', activation: { kind: 'manual' },
    steps: [{ id: 'one', name: 'Read a chapter', required: true, habitId: habit.id, estimatedSeconds: 60 }] });
  const run = await start(routine);
  const coordinator = new TimerCoordinator().forWorkspace(INITIAL_GENERATION);
  const owner = { kind: 'routine-step', runId: run.id, stepId: 'one' } as const;
  const first = (await coordinator.startMeasured(owner, null, false, habitNow)).activeTimer!;
  await write({ kind: 'log', id: habit.id, date: habitDay, operationId: 'manual', value: 10 }, habitNow + 1000);
  const paused = (await operate({ kind: 'pause', id: run.id, revision: run.revision }, habitNow + 20_000)).run!;
  const saved = (await readWorkspaceSnapshot(db)).activeTimer!;
  assert.equal(saved.isRunning, false);
  assert.equal(saved.owner && saved.trackedSeconds, 20);
  assert.equal((await history(habit.id)).entries[0].value, 30);
  const resumed = (await operate({ kind: 'resume', id: run.id, revision: paused.revision }, habitNow + 30_000)).run!;
  assert.ok((await readWorkspaceSnapshot(db)).activeTimer?.isRunning);
  const done = (await step(resumed, 'complete', 'one', undefined, habitNow + 70_000)).run!;
  await step(done, 'reopen', 'one', undefined, habitNow + 72_000);
  assert.equal((await readWorkspaceSnapshot(db)).activeTimer, null);
  assert.equal((await history(habit.id)).entries[0].value, 70);
  const backup = JSON.parse(await exportWorkspaceJSON(db));
  assert.equal(backup.measuredSessions.length, 2);
  assert.equal(backup.habitCredits.filter((credit: { measuredSessionId?: string }) => credit.measuredSessionId).length, 2);
  assert.equal(backup.measuredSessions.find((session: { id: string }) => session.id === first.sessionId).runId, run.id);
  await replaceWorkspace({ kind: 'import', json: JSON.stringify(backup) }, INITIAL_GENERATION, db);
});

test('midnight and daylight saving split genuine seconds without crediting changed or skipped habit dates', async () => {
  const { db, write, history } = routineHarness();
  setDefaultDbGetter(async () => db);
  const habit = (await write(durationHabit)).habit!;
  const coordinator = new TimerCoordinator().forWorkspace(INITIAL_GENERATION);
  await write({ kind: 'configure', id: habit.id, revision: habit.revision, configuration: {
    startDate: habitDay, schedule: { kind: 'daily' }, measurement: { kind: 'binary' },
  } });
  const start = Date.parse('2024-02-28T23:59:45Z');
  const active = (await coordinator.startMeasured({ kind: 'habit', habitId: habit.id }, null, false, start)).activeTimer!;
  await coordinator.stopTimer(start + 30_000, active);
  assert.deepEqual((await history(habit.id)).entries.map(({ localDate, value }) => [localDate, value]), [[habitDay, 15]]);
  const portable = JSON.parse(await exportWorkspaceJSON(db));
  assert.equal(portable.measuredSessions[0].durationSeconds, 30);
  assert.equal(portable.measuredSessions[0].credits.length, 1);
  assert.deepEqual(measuredDayParts('2024-03-10T04:59:50Z', '2024-03-11T04:00:10Z',
    'America/New_York').map(({ seconds }) => seconds), [10, 23 * 3600, 10]);
  assert.deepEqual(measuredDayParts('2024-11-03T03:59:50Z', '2024-11-04T05:00:10Z',
    'America/New_York').map(({ seconds }) => seconds), [10, 25 * 3600, 10]);
  const skipHabit = (await write(durationHabit)).habit!;
  await coordinator.startMeasured({ kind: 'habit', habitId: skipHabit.id }, null, false, habitNow);
  await write({ kind: 'skip', id: skipHabit.id, date: habitDay, revision: null, skipped: true }, habitNow + 12_000);
  assert.equal((await readWorkspaceSnapshot(db)).activeTimer, null);
  assert.equal((await history(skipHabit.id)).entries[0].value, 0);
  assert.ok(JSON.parse(await exportWorkspaceJSON(db)).measuredSessions.some((s: { habitId: string; credits: unknown[] }) =>
    s.habitId === skipHabit.id && !s.credits.length));
});

test('measured Focus adopts the existing segment, caps portable and committed history, and keeps breaks separate', async () => {
  const { db, write, history } = routineHarness();
  setDefaultDbGetter(async () => db);
  const habit = (await write(durationHabit)).habit!;
  const coordinator = new TimerCoordinator().forWorkspace(INITIAL_GENERATION);
  const owner = { kind: 'habit', habitId: habit.id } as const;
  const active = (await coordinator.startMeasured(owner, null, false, habitNow)).activeTimer!;
  await coordinator.runFocusAction({ type: 'select-measured', owner }, null, habitNow + 10_000);
  const ready = (await readWorkspaceSnapshot(db)).focus!;
  await coordinator.runFocusAction({ type: 'start', expectedTimer: active }, ready.revision, habitNow + 10_000);
  const focused = await readWorkspaceSnapshot(db);
  assert.equal(focused.focus?.timer?.sessionId, active.sessionId);
  const copy = JSON.parse(await exportWorkspaceJSON(db));
  assert.equal(copy.measuredSessions[0].durationSeconds, 1510);
  assert.equal((await history(habit.id)).entries.length, 0);
  await Promise.all([coordinator.reconcileFocusDeadline(habitNow + 8_000_000), coordinator.reconcileFocusDeadline(habitNow + 9_000_000)]);
  const readyBreak = await readWorkspaceSnapshot(db);
  assert.equal(readyBreak.focus?.phase, 'break');
  assert.equal(readyBreak.activeTimer, null);
  await coordinator.runFocusAction({ type: 'start' }, readyBreak.focus!.revision, habitNow + 9_000_000);
  await coordinator.reconcileFocusDeadline(habitNow + 10_000_000);
  assert.equal((await history(habit.id)).entries[0].value, 1510);
  assert.equal(JSON.parse(await exportWorkspaceJSON(db)).measuredSessions.length, 1);
});

test('measured finalization rolls back with its credits and workspace replacement retains capped outgoing history', async () => {
  const { db, write, history, failNextWrite } = routineHarness();
  setDefaultDbGetter(async () => db);
  const habit = (await write(durationHabit)).habit!;
  const coordinator = new TimerCoordinator().forWorkspace(INITIAL_GENERATION);
  const owner = { kind: 'habit', habitId: habit.id } as const;
  const started = (await coordinator.startMeasured(owner, null, false, habitNow)).activeTimer!;
  failNextWrite('measuredSessions');
  await assert.rejects(coordinator.stopTimer(habitNow + 20_000, started), /Injected/);
  assert.equal((await history(habit.id)).entries.length, 0);
  assert.equal((await readWorkspaceSnapshot(db)).activeTimer?.sessionId, started.sessionId);
  await coordinator.runFocusAction({ type: 'select-measured', owner }, null, habitNow);
  const ready = (await readWorkspaceSnapshot(db)).focus!;
  await coordinator.runFocusAction({ type: 'start', expectedTimer: started }, ready.revision, habitNow);
  const snapshot = await createSafetySnapshot('manual', db);
  assert.equal(snapshot.data.measuredSessions?.[0].durationSeconds, 1500);
  const malformed = structuredClone(snapshot.data);
  malformed.measuredSessions![0].credits[0].seconds++;
  await assert.rejects(replaceWorkspace({ kind: 'import', json: JSON.stringify(malformed) }, INITIAL_GENERATION, db), /measured session/i);
  await replaceWorkspace({ kind: 'reset' }, INITIAL_GENERATION, db);
  const reset = await readWorkspaceSnapshot(db);
  assert.equal(reset.activeTimer, null);
  assert.equal((await getSafetySnapshots(db)).find(({ trigger }) => trigger === 'before_reset')?.data.measuredSessions?.[0].durationSeconds, 1500);
  await replaceWorkspace({ kind: 'restore', id: snapshot.id }, reset.generation, db);
  const restored = await readWorkspaceSnapshot(db);
  assert.equal(restored.activeTimer, null);
  assert.equal(JSON.parse(await exportWorkspaceJSON(db)).measuredSessions.length, 1);
  await assert.rejects(coordinator.stopTimer(habitNow + 30_000, started), /workspace changed/);
});

test('routine Focus follows routine pause and resume, and a changed timer owner cannot be stopped by the old Focus phase', async () => {
  const { db, create, start, operate, write } = routineHarness();
  setDefaultDbGetter(async () => db);
  const habit = (await write(durationHabit)).habit!;
  const routine = await create();
  const run = await start(routine);
  const timer = new TimerCoordinator().forWorkspace(INITIAL_GENERATION);
  const owner = { kind: 'routine-step', runId: run.id, stepId: 'one' } as const;
  await timer.runFocusAction({ type: 'select-measured', owner }, null, habitNow);
  let snapshot = await readWorkspaceSnapshot(db);
  await timer.runFocusAction({ type: 'start', expectedTimer: null }, snapshot.focus!.revision, habitNow);
  const paused = (await operate({ kind: 'pause', id: run.id, revision: run.revision }, habitNow + 15_000)).run!;
  snapshot = await readWorkspaceSnapshot(db);
  assert.equal(snapshot.focus?.status, 'paused');
  assert.equal(snapshot.focus?.remainingMs, 1_485_000);
  assert.equal(snapshot.activeTimer?.isRunning, false);
  await operate({ kind: 'resume', id: run.id, revision: paused.revision }, habitNow + 30_000);
  snapshot = await readWorkspaceSnapshot(db);
  assert.equal(snapshot.focus?.deadline, habitNow + 1_515_000);
  const oldFocus = snapshot.focus!;
  const next = (await timer.startMeasured({ kind: 'habit', habitId: habit.id },
    snapshot.activeTimer, true, habitNow + 40_000)).activeTimer!;
  await timer.runFocusAction({ type: 'stop' }, oldFocus.revision, habitNow + 45_000);
  assert.deepEqual((await readWorkspaceSnapshot(db)).activeTimer, next);
  await timer.stopTimer(habitNow + 50_000, next);
  const data = JSON.parse(await exportWorkspaceJSON(db));
  assert.equal(data.measuredSessions.filter((item: { runId?: string }) => item.runId === run.id).length, 2);
});

test('archiving and deleting a timed habit settle only related work and undo keeps sessions without restarting', async () => {
  const { db, create, start, operate, write, history } = routineHarness();
  setDefaultDbGetter(async () => db);
  const habit = (await write(durationHabit)).habit!;
  const routine = await create();
  const run = await start(routine);
  const timer = new TimerCoordinator().forWorkspace(INITIAL_GENERATION);
  const owner = { kind: 'habit', habitId: habit.id } as const;
  const starting = (await timer.startMeasured(owner, null, false, habitNow)).activeTimer;
  await operate({ kind: 'end', id: run.id, revision: run.revision }, habitNow + 5000);
  assert.deepEqual((await readWorkspaceSnapshot(db)).activeTimer, starting);
  const archived = (await write({ kind: 'archive', id: habit.id, revision: habit.revision }, habitNow + 25_000)).habit!;
  assert.equal((await readWorkspaceSnapshot(db)).activeTimer, null);
  assert.equal((await history(habit.id)).entries[0].value, 25);
  const restored = (await write({ kind: 'restore', id: habit.id, revision: archived.revision }, habitNow + 30_000)).habit!;
  await timer.startMeasured(owner, null, false, habitNow + 32_000);
  const deleted = (await write({ kind: 'delete', id: habit.id, revision: restored.revision, confirmed: true }, habitNow + 45_000)).deletion!;
  assert.equal((await readWorkspaceSnapshot(db)).activeTimer, null);
  assert.equal(JSON.parse(await exportWorkspaceJSON(db)).measuredSessions.length, 2);
  await write({ kind: 'undo-delete', deletion: deleted }, habitNow + 49_000);
  assert.equal((await readWorkspaceSnapshot(db)).activeTimer, null);
  assert.equal((await history(habit.id)).entries[0].value, 38);
});

test('routine edits and duplication retain stable order and snapshots across pause, reload and finish', async () => {
  const { template, create, start, operate, dashboard, step } = routineHarness();
  const routine = await create();
  const run = await start(routine);
  const changed = (await operate({ kind: 'edit', id: routine.id, revision: routine.revision,
    template: { ...template, name: 'Renamed', steps: [...template.steps].reverse() } })).routine!;
  const copy = (await operate({ kind: 'duplicate', id: changed.id, revision: changed.revision })).routine!;
  assert.notEqual(copy.id, changed.id);
  assert.deepEqual(copy.steps.map(({ id }) => id), ['two', 'one']);
  assert.equal((await dashboard()).active?.template.name, 'Morning');
  assert.deepEqual((await dashboard()).active?.template.steps.map(({ id }) => id), ['one', 'two']);
  const optional = (await step(run, 'skip', 'two')).run!;
  await assert.rejects(operate({ kind: 'finish', id: run.id, revision: optional.revision }), /required/);
  const paused = (await operate({ kind: 'pause', id: run.id, revision: optional.revision })).run!;
  assert.equal((await dashboard()).active?.status, 'paused');
  await assert.rejects(step(paused, 'complete'), /Resume/);
  const resumed = (await operate({ kind: 'resume', id: run.id, revision: paused.revision })).run!;
  const done = (await step(resumed, 'complete')).run!;
  const finished = (await operate({ kind: 'finish', id: run.id, revision: done.revision })).run!;
  assert.equal(finished.status, 'complete');
  assert.equal(finished.outcomes.find(({ stepId }) => stepId === 'two')?.status, 'skipped');
  assert.notEqual((await start(changed)).id, run.id);
});

test('competing and stale routine starts honor the pinned scheduled slot and explicit switch confirmation', async () => {
  const { template, create, start, operate, dashboard, step } = routineHarness();
  const scheduled = await create({ ...template, activation: { kind: 'weekdays', days: [3] } });
  const daily = await create({ ...template, name: 'Daily', activation: { kind: 'daily' } });
  await assert.rejects(start(scheduled, '2024-02-29', Date.parse('2024-02-29T12:00Z')), /scheduled today/);
  const competing = await Promise.allSettled([start(scheduled), start(daily)]);
  assert.equal(competing.filter(({ status }) => status === 'fulfilled').length, 1);
  const active = (await dashboard()).active!;
  const other = active.routineId === scheduled.id ? daily : scheduled;
  const next = { kind: 'start', id: other.id, revision: other.revision, nominalDate: habitDay } as const;
  await assert.rejects(operate(next), /already in progress/);
  assert.equal((await dashboard()).active?.id, active.id);
  const skip = (await step(active, 'skip')).run!;
  await assert.rejects(operate({ ...next, replace: { id: active.id, revision: active.revision } }), /already in progress/);
  await operate({ ...next, replace: { id: skip.id, revision: skip.revision } });
  await assert.rejects(step(skip, 'reopen'), /another tab/);
  assert.equal((await dashboard()).rows.find(({ routine }) => routine.id === active.routineId)?.run?.status, 'incomplete');
  await assert.rejects(start(active.routineId === scheduled.id ? scheduled : daily), /already exists/);
});

test('linked habit add and reversal preserve independent contributions and intervening absolute corrections', async () => {
  const { write, history, template, create, start, step, dashboard, db } = routineHarness();
  const habit = (await write({ ...durationHabit, configuration: { schedule: { kind: 'daily' },
    measurement: { kind: 'amount', unit: 'pages', precision: 1, target: 50 } } })).habit!;
  const routine = await create({ ...template, steps: template.steps.map((row) => ({ ...row, habitId: habit.id })) });
  let run = await start(routine);
  const version = (await dashboard()).offers[habit.id].definition!.revision;
  const selected = { localDate: habitDay, version, value: 35 };
  const logged = await Promise.all([
    step(run, 'complete', 'one', selected),
    write({ kind: 'log', id: habit.id, date: habitDay, operationId: 'independent', value: 15 }),
  ]);
  assert.equal((await history(habit.id)).entries[0].value, 50);
  await assert.rejects(step(run, 'complete', 'one', selected), /another tab/);
  run = logged[0].run!;
  const next = (await step(run, 'complete', 'two', { ...selected, value: 20 })).run!;
  run = (await step(next, 'reopen', 'one')).run!;
  assert.equal((await history(habit.id)).entries[0].value, 35);
  const entry = (await history(habit.id)).entries[0];
  await write({ kind: 'correct', id: habit.id, date: habitDay, operationId: 'corrected', value: 60, revision: entry.revision });
  await step(run, 'reopen', 'two');
  assert.equal((await history(habit.id)).entries[0].value, 60);
  await replaceWorkspace({ kind: 'import', json: await exportWorkspaceJSON(db) }, INITIAL_GENERATION, db);
});

test('binary and duration routine receipts use the habit day across midnight and preserve unrelated checks', async () => {
  const { write, history, template, create, start, step, dashboard } = routineHarness();
  const checked = (await write({ ...durationHabit, configuration: { schedule: { kind: 'daily' }, measurement: { kind: 'binary' } } })).habit!;
  const duration = (await write(durationHabit)).habit!;
  const routine = await create({ ...template, timezone: 'America/Los_Angeles', activation: { kind: 'daily' },
    steps: [{ ...template.steps[0], habitId: checked.id }, { ...template.steps[1], habitId: duration.id }] });
  const run = await start(routine);
  const later = Date.parse('2024-02-29T00:30:00Z');
  const offers = (await dashboard(later)).offers;
  const binary = (await step(run, 'complete', 'one', { localDate: '2024-02-29',
    version: offers[checked.id].definition!.revision, value: 1 }, later)).run!;
  await write({ kind: 'log', id: checked.id, date: '2024-02-29', operationId: 'manual-check', value: 1 }, later);
  const second = (await step(binary, 'complete', 'two', { localDate: '2024-02-29',
    version: offers[duration.id].definition!.revision, value: 75 }, later)).run!;
  assert.equal(second.nominalDate, habitDay);
  assert.equal(second.outcomes[1].contribution?.localDate, '2024-02-29');
  assert.equal((await history(duration.id)).entries[0].value, 75);
  await step(second, 'reopen', 'one', undefined, later);
  assert.equal((await history(checked.id)).entries[0].value, 1);
});

test('changed habit versions and unavailable dates require a fresh explicit credit choice', async () => {
  const { write, template, create, start, step, dashboard } = routineHarness();
  const habit = (await write(durationHabit)).habit!;
  const routine = await create({ ...template, steps: [{ ...template.steps[0], habitId: habit.id }] });
  const run = await start(routine);
  const oldOffer = (await dashboard()).offers[habit.id];
  const changed = (await write({ kind: 'configure', id: habit.id, revision: habit.revision, configuration: {
    startDate: habitDay, schedule: { kind: 'daily' }, measurement: { kind: 'binary' },
  } })).habit!;
  const tomorrow = Date.parse('2024-02-29T12:00Z');
  await assert.rejects(step(run, 'complete', 'one', { localDate: habitDay, version: oldOffer.definition!.revision, value: 65 }, tomorrow),
    /date or measurement/);
  await write({ kind: 'archive', id: habit.id, revision: changed.revision }, tomorrow);
  assert.match((await dashboard(tomorrow)).offers[habit.id].reason!, /archived/);
  const independent = (await step(run, 'complete', 'one', undefined, tomorrow)).run!;
  assert.equal(independent.outcomes[0].contribution, undefined);
});

test('competing same-step operations commit only one receipt, and paused or skipped habit days decline credit', async () => {
  const { write, template, create, start, step, dashboard, history } = routineHarness();
  const habit = (await write(durationHabit)).habit!;
  const routine = await create({ ...template, steps: [{ ...template.steps[0], habitId: habit.id }] });
  const run = await start(routine);
  const version = (await dashboard()).offers[habit.id].definition!.revision;
  const selection = { localDate: habitDay, version, value: 75 };
  const pause = (await write({ kind: 'pause', id: habit.id, revision: habit.revision, from: habitDay, until: habitDay })).habit!;
  await assert.rejects(step(run, 'complete', 'one', selection), /paused/);
  await write({ kind: 'remove-pause', id: habit.id, revision: pause.revision, from: habitDay });
  const skipped = (await write({ kind: 'skip', id: habit.id, date: habitDay, revision: null, skipped: true })).entry!;
  await assert.rejects(step(run, 'complete', 'one', selection), /skipped/);
  await write({ kind: 'skip', id: habit.id, date: habitDay, revision: skipped.revision, skipped: false });
  const results = await Promise.allSettled([step(run, 'complete', 'one', selection), step(run, 'complete', 'one', selection)]);
  assert.equal(results.filter(({ status }) => status === 'fulfilled').length, 1);
  const entry = (await history(habit.id)).entries[0];
  assert.equal(entry.value, 75);
  assert.equal(entry.creditCount, 1);
});

test('routine and habit deletions preserve readable snapshots and undo refuses intervening changes', async () => {
  const { write, template, create, start, step, operate, dashboard, history, db } = routineHarness();
  const habit = (await write(durationHabit)).habit!;
  const routine = await create({ ...template, steps: [{ ...template.steps[0], habitId: habit.id }] });
  let run = await start(routine);
  const version = (await dashboard()).offers[habit.id].definition!.revision;
  run = (await step(run, 'complete', 'one', { localDate: habitDay, version, value: 70 })).run!;
  const deletedHabit = (await write({ kind: 'delete', id: habit.id, revision: habit.revision, confirmed: true })).deletion!;
  const detached = (await dashboard()).rows[0].routine;
  assert.equal(detached.steps[0].habitId, undefined);
  assert.equal((await dashboard()).active?.template.steps[0].habitId, habit.id);
  await assert.rejects(step(run, 'reopen'), /undo window/);
  const edited = (await operate({ kind: 'edit', id: detached.id, revision: detached.revision,
    template: { ...detached, name: 'Independent edit' } })).routine!;
  await write({ kind: 'undo-delete', deletion: deletedHabit });
  assert.equal((await dashboard()).rows[0].routine.steps[0].habitId, undefined);
  const deletion = (await operate({ kind: 'delete', id: edited.id, revision: edited.revision, confirmed: true })).deletion!;
  assert.equal((await dashboard()).active, undefined);
  assert.equal((await history(habit.id)).entries[0].value, 70);
  const exported = JSON.parse(await exportWorkspaceJSON(db));
  assert.equal(exported.routineRuns[0].status, 'incomplete');
  assert.equal(exported.routineRuns[0].template.name, 'Morning');
  await operate({ kind: 'undo-delete', deletion });
  await assert.rejects(operate({ kind: 'undo-delete', deletion }), /no longer/);
  assert.equal((await dashboard()).active, undefined);
});

test('routine credit and run writes roll back together and imports interrupt active runs without occupying the slot', async () => {
  const { db, write, failNextWrite, history, template, create, start, step, dashboard, operate } = routineHarness();
  const habit = (await write(durationHabit)).habit!;
  const routine = await create({ ...template, activation: { kind: 'daily' }, steps: [{ ...template.steps[0], habitId: habit.id }] });
  const run = await start(routine);
  const version = (await dashboard()).offers[habit.id].definition!.revision;
  const selection = { localDate: habitDay, version, value: 60 };
  failNextWrite('routineRuns');
  await assert.rejects(step(run, 'complete', 'one', selection), /Injected write failure/);
  assert.deepEqual((await history(habit.id)).entries, []);
  await step(run, 'complete', 'one', selection);
  const stored = await createSafetySnapshot('manual', db);
  const json = await exportWorkspaceJSON(db);
  const corrupt = JSON.parse(json);
  corrupt.habitCredits[0].routine.stepId = 'wrong';
  await assert.rejects(replaceWorkspace({ kind: 'import', json: JSON.stringify(corrupt) }, INITIAL_GENERATION, db), /routine|contribution/i);
  const conflict = JSON.parse(json);
  conflict.routineRuns.push({ ...conflict.routineRuns[0], id: 'competing-active' });
  await assert.rejects(replaceWorkspace({ kind: 'import', json: JSON.stringify(conflict) }, INITIAL_GENERATION, db), /state|slot/i);
  const invalid = JSON.parse(json);
  const invalidRun = invalid.routineRuns[0];
  invalidRun.outcomes = [];
  invalidRun.status = 'complete';
  invalidRun.endedAt = invalidRun.updatedAt;
  delete invalidRun.activeKey;
  await assert.rejects(replaceWorkspace({ kind: 'import', json: JSON.stringify(invalid) }, INITIAL_GENERATION, db), /required/i);
  await replaceWorkspace({ kind: 'import', json }, INITIAL_GENERATION, db);
  assert.equal(JSON.parse(await exportWorkspaceJSON(db)).routineRuns[0].status, 'interrupted');
  await assert.rejects(operate({ kind: 'pause', id: run.id, revision: run.revision }), /workspace changed/);
  const generation = (await readRoutineDashboard((await readWorkspaceSnapshot(db)).generation, habitNow, db));
  assert.equal(generation.active, undefined);
  assert.equal(generation.rows[0].run, undefined);
  const currentGeneration = (await readWorkspaceSnapshot(db)).generation;
  await replaceWorkspace({ kind: 'restore', id: stored.id }, currentGeneration, db);
  assert.equal(JSON.parse(await exportWorkspaceJSON(db)).routineRuns[0].status, 'interrupted');
});

test('habit creation pins workspace week start, duplicates with empty history, and leaves tasks alone', async () => {
  const { db, write, history } = habitHarness();
  await patchWorkspaceSettings(INITIAL_GENERATION, { startOfWeek: 1 }, db);
  const { habit } = await write(durationHabit);
  assert.equal(habit!.weekStart, 1);
  assert.equal(habit!.timezone, 'UTC');
  await write({ kind: 'log', id: habit!.id, date: habitDay, operationId: 'start', value: 23 });
  const copy = (await write({ kind: 'duplicate', id: habit!.id, revision: habit!.revision })).habit!;
  assert.notEqual(copy.id, habit!.id);
  assert.deepEqual((await history(copy.id)).entries, []);
  assert.deepEqual((await history(copy.id)).versions[0].measurement, durationHabit.configuration.measurement);
  assert.equal((await history(habit!.id)).entries[0].value, 23);
  assert.deepEqual((await readWorkspaceSnapshot(db)).data.tasks, []);
});

test('habit credits compose concurrently, retry once, and roll back with their aggregates', async () => {
  const { write, failNextWrite, history } = habitHarness();
  const id = (await write(durationHabit)).habit!.id;
  const log = (operationId: string, value: number) => write({ kind: 'log', id, date: habitDay, operationId, value });
  const first = await log('one', 15);
  await Promise.all([log('two', 20), log('three', 25), log('two', 20)]);
  const [entry] = (await history(id)).entries;
  assert.equal(entry.value, 60);
  assert.equal(entry.creditCount, 3);
  assert.equal(entry.qualifiedAt, new Date(habitNow).toISOString());
  await assert.rejects(log('one', 999), /already in use/);
  await assert.rejects(write({ kind: 'correct', id, date: habitDay, operationId: 'stale', value: 0,
    revision: first.entry!.revision }), /changed in another tab/);
  failNextWrite('habitEntries');
  await assert.rejects(log('rollback', 10), /Injected write failure/);
  assert.equal((await history(id)).entries[0].value, 60);
  await log('rollback', 10);
  assert.equal((await history(id)).entries[0].value, 70);
});

test('binary logs, amount units and historical duration corrections retain trustworthy timestamps', async () => {
  const { write, history } = habitHarness();
  const make = async (measurement: typeof durationHabit.configuration.measurement |
    { kind: 'binary' } | { kind: 'amount'; target: number; precision: number; unit: string }) =>
    (await write({ ...durationHabit, configuration: { ...durationHabit.configuration, startDate: '2024-02-27', measurement } })).habit!.id;
  const binary = await make({ kind: 'binary' });
  for (const operationId of ['check', 'check-again']) {
    await write({ kind: 'log', id: binary, date: habitDay, operationId, value: 1 });
  }
  assert.equal((await history(binary)).entries[0].value, 1);
  const pages = await make({ kind: 'amount', target: 125, precision: 2, unit: 'pages' });
  await write({ kind: 'log', id: pages, date: habitDay, operationId: 'pages', value: 75 });
  assert.equal((await history(pages)).entries[0].value, 75);
  const duration = await make(durationHabit.configuration.measurement);
  const correction = await write({ kind: 'correct', id: duration, date: '2024-02-27', operationId: 'correct',
    value: 90, revision: null });
  assert.equal(correction.entry!.qualifiedAt, undefined);
  assert.equal((await history(duration)).entries[0].value, 90);
  const check = (await history(binary)).entries[0];
  const corrected = await write({ kind: 'correct', id: binary, date: habitDay, operationId: 'keep-check',
    value: 1, revision: check.revision });
  assert.equal(corrected.entry!.qualifiedAt, check.qualifiedAt);
});

test('habit version changes, pauses, skips and archive preserve saved measurements', async () => {
  const { write, history } = habitHarness();
  const habit = (await write(durationHabit)).habit!;
  const previous = (await write({ kind: 'log', id: habit.id, date: habitDay, operationId: 'work', value: 60 })).entry!;
  const set = await write({ kind: 'configure', id: habit.id, revision: habit.revision, configuration: {
    startDate: habitDay, schedule: { kind: 'weekly', quota: 4 }, measurement: { kind: 'binary' },
  } });
  let revision = set.habit!.revision;
  for (const [from, until] of [[habitDay, habitDay], ['2024-02-29', '2024-03-01']]) {
    revision = (await write({ kind: 'pause', id: habit.id, revision, from, until })).habit!.revision;
  }
  await write({ kind: 'skip', id: habit.id, date: habitDay, skipped: true, revision: previous.revision });
  const snapshot = await history(habit.id);
  assert.equal(snapshot.pauses.length, 1);
  assert.equal(snapshot.pauses[0].endDate, '2024-03-01');
  const version = resolveHabitVersion(snapshot.versions, habitDay);
  assert.deepEqual(version?.measurement, durationHabit.configuration.measurement);
  assert.equal(resolveHabitVersion(snapshot.versions, '2024-03-04')?.measurement.kind, 'binary');
  assert.equal(snapshot.entries[0].value, 60);
  assert.equal(habitDayState(snapshot.habit!, version, snapshot.pauses, habitDay, snapshot.entries[0], habitNow), 'paused');
  const unpaused = await write({ kind: 'remove-pause', id: habit.id, revision, from: habitDay });
  const archived = await write({ kind: 'archive', id: habit.id, revision: unpaused.habit!.revision });
  const restored = await write({ kind: 'restore', id: habit.id, revision: archived.habit!.revision },
    Date.parse('2024-03-03T12:00Z'));
  assert.deepEqual(restored.habit!.archiveRanges, [{ from: '2024-02-29', until: '2024-03-03' }]);
  assert.equal((await history(habit.id)).entries[0].skipped, true);
});

test('pending habit configuration can be revised or cancelled without stale saves or rewritten history', async () => {
  const { write, history } = habitHarness();
  const original = (await write(durationHabit)).habit!;
  await write({ kind: 'log', id: original.id, date: habitDay, operationId: 'saved-day', value: 60 });
  const configuration = { ...durationHabit.configuration, startDate: habitDay, measurement: { kind: 'binary' } as const };
  const edited = (await write({ kind: 'edit', id: original.id, revision: original.revision, metadata: { reminderTime: '09:20' }, configuration })).habit!;
  await assert.rejects(write({ kind: 'cancel-configuration', id: original.id, revision: original.revision, effectiveDate: '2024-02-29' }), /changed in another tab/);
  const revised = (await write({ kind: 'configure', id: original.id, revision: edited.revision, configuration: {
    ...configuration, schedule: { kind: 'weekly', quota: 3 },
  } })).habit!;
  const before = await history(original.id);
  const pending = before.versions.find(({ effectiveDate }) => effectiveDate > habitDay)!;
  await assert.rejects(write({ kind: 'cancel-configuration', id: original.id, revision: revised.revision, effectiveDate: '2024-02-29' }), /already effective or was changed/);
  await write({ kind: 'cancel-configuration', id: original.id, revision: revised.revision, effectiveDate: pending.effectiveDate });
  const after = await history(original.id);
  assert.equal(after.versions.length, 1);
  assert.equal(after.habit?.reminderTime, '09:20');
  assert.deepEqual(after.entries, before.entries);
});

test('habit dashboard rereads concurrent contributions and excludes history from metadata-only queries', async () => {
  const { db, write } = habitHarness();
  const id = (await write(durationHabit)).habit!.id;
  const dashboard = (include: boolean) => readHabitDashboard(INITIAL_GENERATION, habitNow, include, db);
  assert.deepEqual((await dashboard(true))[0].entries, []);
  const add = (value: number) => write({ kind: 'log', id, date: habitDay, operationId: 'value-' + value, value });
  await Promise.all([add(20), add(40)]);
  assert.equal((await dashboard(true))[0].entries[0].value, 60);
  assert.deepEqual((await dashboard(false))[0].entries, []);
});

test('habit delete undo is bound to one generation and safely handles category removal and stale corrections', async () => {
  const { db, write, history } = habitHarness();
  await writeCategory(INITIAL_GENERATION, { put: { id: 'reading', name: 'Reading', color: '#333333' } }, db);
  const habit = (await write({ ...durationHabit, metadata: { ...durationHabit.metadata, categoryId: 'reading' } })).habit!;
  const recorded = (await write({ kind: 'log', id: habit.id, date: habitDay, operationId: 'log', value: 60 })).entry!;
  const { deletion } = await write({ kind: 'delete', id: habit.id, revision: habit.revision, confirmed: true });
  assert.equal((await history(habit.id)).habit, undefined);
  assert.deepEqual((await history(habit.id)).entries, []);
  await writeCategory(INITIAL_GENERATION, { delete: 'reading' }, db);
  const restored = await write({ kind: 'undo-delete', deletion: deletion! });
  assert.equal(restored.habit!.categoryId, undefined);
  assert.equal((await history(habit.id)).entries[0].value, 60);
  await assert.rejects(write({ kind: 'correct', id: habit.id, date: habitDay, operationId: 'old', value: 0,
    revision: recorded.revision }), /changed in another tab/);
  await assert.rejects(write({ kind: 'undo-delete', deletion: deletion! }), /no longer/);
  const removed = await write({ kind: 'delete', id: habit.id, revision: restored.habit!.revision, confirmed: true });
  await assert.rejects(write({ kind: 'undo-delete', deletion: removed.deletion! }, habitNow + 30_000), /no longer/);
  await replaceWorkspace({ kind: 'import', json: '{"tasks":[]}' }, INITIAL_GENERATION, db);
  await assert.rejects(write({ kind: 'undo-delete', deletion: removed.deletion! }), /workspace changed/);
});

test('habit backup, snapshot and category cleanup preserve measurements and reject inconsistent data before replacement', async () => {
  const { db, write, history, failNextWrite } = habitHarness();
  await writeCategory(INITIAL_GENERATION, { put: { id: 'cat', name: 'Cat', color: '#333333' } }, db);
  const id = (await write({ ...durationHabit, metadata: { ...durationHabit.metadata, categoryId: 'cat' } })).habit!.id;
  await write({ kind: 'log', id, date: habitDay, operationId: 'measure', value: 150 });
  await writeCategory(INITIAL_GENERATION, { delete: 'cat' }, db);
  assert.equal((await history(id)).habit!.categoryId, undefined);
  const exact = await exportWorkspaceJSON(db);
  const corruptions = [
    { change: (data: ReturnType<typeof JSON.parse>) => { data.habitEntries[0].value++; }, error: /credits/ },
    { change: (data: ReturnType<typeof JSON.parse>) => { data.habitEntries.push(data.habitEntries[0]); }, error: /duplicate/i },
    { change: (data: ReturnType<typeof JSON.parse>) => { data.habitCredits[0].habitId = 'missing'; }, error: /reference/ },
    { change: (data: ReturnType<typeof JSON.parse>) => { data.habits[0].timezone = '+05:30'; }, error: /timezone/ },
    { change: (data: ReturnType<typeof JSON.parse>) => { data.habitVersions[0].measurement.targetSeconds = 0; }, error: /measurement/ },
    { change: (data: ReturnType<typeof JSON.parse>) => { data.habitEntries[0].versionDate = '2024-02-27'; }, error: /version/ },
    { change: (data: ReturnType<typeof JSON.parse>) => { data.habits[0].revision = ''; }, error: /revision/ },
  ];
  for (const { change, error } of corruptions) {
    const malformed = JSON.parse(exact);
    change(malformed);
    await assert.rejects(replaceWorkspace({ kind: 'import', json: JSON.stringify(malformed) }, INITIAL_GENERATION, db), error);
  }
  failNextWrite('habitCredits');
  await assert.rejects(replaceWorkspace({ kind: 'import', json: exact }, INITIAL_GENERATION, db), /Injected write failure/);
  assert.equal((await history(id)).entries[0].value, 150);
  const snapshot = await createSafetySnapshot('manual', db);
  const loading = replaceWorkspace({ kind: 'import', json: '{"tasks":[]}' }, INITIAL_GENERATION, db);
  const queued = write({ kind: 'log', id, date: habitDay, operationId: 'queued', value: 1 });
  await loading;
  await assert.rejects(queued, /workspace changed/);
  const empty = await readHabitDefinitions(db);
  assert.deepEqual(empty.habits, []);
  await replaceWorkspace({ kind: 'restore', id: snapshot.id }, empty.generation, db);
  const restored = await readHabitDefinitions(db);
  assert.equal((await history(id, restored.generation)).entries[0].value, 150);
  await replaceWorkspace({ kind: 'import', json: exact }, restored.generation, db);
  const reimported = await readHabitDefinitions(db);
  assert.deepEqual((await history(id, reimported.generation)).entries, JSON.parse(exact).habitEntries);
});

test('legacy, empty and custom-ID imports survive initialization without sample records', async () => {
  const { db } = database();
  const first = await initializeDatabaseWithSeedData(db);
  assert.ok(first.data.tasks.length);
  await replaceWorkspace({ kind: 'import', json: backup() }, first.generation, db);
  const imported = await initializeDatabaseWithSeedData(db);
  assert.deepEqual(imported.data.tasks.map(({ id }) => id), ['custom']);
  assert.equal(imported.data.tasks[0].duration, 42);
  assert.equal(imported.data.notes.length, 0);
  assert.equal(imported.data.projects.length, 0);
  assert.equal(imported.data.settings.defaultDuration, 30);
  await replaceWorkspace({ kind: 'import', json: '{"tasks":[],"priorities":[],"categories":[]}' }, imported.generation, db);
  const empty = await initializeDatabaseWithSeedData(db);
  assert.deepEqual(empty.data.tasks, []);
  assert.deepEqual(empty.data.priorities, []);
  assert.deepEqual(empty.data.categories, []);
});

test('invalid imports and a failed required write preserve the complete workspace and snapshots', async () => {
  const { db, failNextWrite } = database();
  const original = await initializeDatabaseWithSeedData(db);
  for (const json of ['{', '{"tasks":[null]}', '{"tasks":[{"id":"a"},{"id":"a"}]}',
    '{"tasks":[{"timerSessions":[{"startTime":"bad","durationSeconds":20}]}]}']) {
    await assert.rejects(replaceWorkspace({ kind: 'import', json }, original.generation, db));
    assert.deepEqual((await readWorkspaceSnapshot(db)).data, original.data);
    assert.equal((await readWorkspaceSnapshot(db)).generation, original.generation);
  }
  failNextWrite('settings');
  await assert.rejects(replaceWorkspace({ kind: 'import', json: backup() }, original.generation, db), /Injected/);
  assert.deepEqual((await readWorkspaceSnapshot(db)).data, original.data);
    assert.equal((await readWorkspaceSnapshot(db)).generation, original.generation);
  assert.deepEqual(await getSafetySnapshots(db), []);
});

test('export round-trips preferences, task estimates, and finalized timer history', async () => {
  const { db } = database();
  const startTime = '2026-10-01T08:00:00Z';
  await replaceWorkspace({ kind: 'import', json: JSON.stringify({
    tasks: [{ ...custom, actualTime: 2, timerSessions: [{ id: 'segment', startTime, durationSeconds: 120 }] }],
    settings: { theme: 'light', defaultDuration: 50 },
  }) }, INITIAL_GENERATION, db);
  const first = await readWorkspaceSnapshot(db);
  const json = await exportWorkspaceJSON(db);
  await replaceWorkspace({ kind: 'import', json }, first.generation, db);
  assert.deepEqual((await readWorkspaceSnapshot(db)).data, first.data);
});

test('export and manual snapshots capture elapsed work without interrupting or duplicating it', async () => {
  const { db } = database();
  setDefaultDbGetter(async () => db);
  await replaceWorkspace({ kind: 'import', json: backup() }, INITIAL_GENERATION, db);
  const { generation } = await readWorkspaceSnapshot(db);
  const coordinator = new TimerCoordinator().forWorkspace(generation);
  const started = await coordinator.startTimer('custom', Date.now() - 60_000);
  const exported = JSON.parse(await exportWorkspaceJSON(db));
  const safety = await createSafetySnapshot('manual', db);
  assert.equal(exported.tasks[0].timerSessions[0].id, started.activeTimer?.sessionId);
  assert.equal(safety.data.tasks[0].timerSessions[0].id, started.activeTimer?.sessionId);
  const persisted = await readWorkspaceSnapshot(db);
  assert.deepEqual(persisted.activeTimer, started.activeTimer);
  assert.deepEqual(persisted.data.tasks[0].timerSessions, []);
  await coordinator.stopTimer();
  assert.equal((await readWorkspaceSnapshot(db)).data.tasks[0].timerSessions?.length, 1);
});

test('import and reset isolate the outgoing running segment and reject stale writes and undo', async () => {
  const { db } = database();
  setDefaultDbGetter(async () => db);
  await replaceWorkspace({ kind: 'import', json: backup() }, INITIAL_GENERATION, db);
  const { generation } = await readWorkspaceSnapshot(db);
  const old = new TimerCoordinator().forWorkspace(generation);
  const now = Date.now();
  await old.startTimer('custom', now - 120_000);
  const { history } = await old.resetTimer('custom', now - 60_000);
  assert.ok(history);
  await old.startTimer('custom', now - 30_000);
  const replaced = replaceWorkspace({ kind: 'import', json: backup({ ...custom, title: 'Replacement' }) }, generation, db);
  const staleStart = assert.rejects(old.startTimer('custom'), /workspace changed/);
  await Promise.all([replaced, staleStart]);
  const current = await readWorkspaceSnapshot(db);
  assert.equal(current.activeTimer, null);
  assert.deepEqual(current.data.tasks[0].timerSessions, []);
  assert.equal((await getSafetySnapshots(db)).find((snap) => snap.data.tasks[0]?.title === custom.title)
    ?.data.tasks[0].timerSessions?.length, 1);
  await assert.rejects(old.undoReset(history), /workspace changed/);
  await assert.rejects(old.mutateTasks([{ id: 'custom', patch: () => ({ title: 'stale' }) }]), /workspace changed/);
  await assert.rejects(writeWorkspaceRecord('settings', generation, { put: {
    ...current.data.settings, id: 'user_settings', theme: 'stale',
  } }, db), /workspace changed/);
  const currentTimer = new TimerCoordinator().forWorkspace(current.generation);
  await currentTimer.startTimer('custom', now - 30_000);
  await replaceWorkspace({ kind: 'reset' }, current.generation, db);
  const reset = await readWorkspaceSnapshot(db);
  assert.equal(reset.activeTimer, null);
  assert.ok(!reset.data.tasks.some(({ id }) => id === 'custom'));
  assert.equal((await getSafetySnapshots(db)).find((snap) => snap.trigger === 'before_reset')
    ?.data.tasks[0].timerSessions?.length, 1);
});

test('restore rolls back on failure and keeps the selected snapshot in the five-entry rotation', async () => {
  const { db, failNextWrite } = database();
  await replaceWorkspace({ kind: 'import', json: backup() }, INITIAL_GENERATION, db);
  const source = await createSafetySnapshot('manual', db);
  const before = await readWorkspaceSnapshot(db);
  await replaceWorkspace({ kind: 'import', json: '{"tasks":[]}' }, before.generation, db);
  for (let index = 0; index < 2; index++) await createSafetySnapshot('manual', db);
  const empty = await readWorkspaceSnapshot(db);
  const snapshots = await getSafetySnapshots(db);
  assert.equal(snapshots.length, 5);
  failNextWrite('tasks');
  await assert.rejects(replaceWorkspace({ kind: 'restore', id: source.id }, empty.generation, db), /Injected/);
  assert.deepEqual((await readWorkspaceSnapshot(db)).data, empty.data);
  assert.equal((await readWorkspaceSnapshot(db)).generation, empty.generation);
  assert.deepEqual(await getSafetySnapshots(db), snapshots);
  await replaceWorkspace({ kind: 'restore', id: source.id }, empty.generation, db);
  assert.deepEqual((await readWorkspaceSnapshot(db)).data, before.data);
  const kept = await getSafetySnapshots(db);
  assert.equal(kept.length, 5);
  assert.ok(kept.some((snap) => snap.id === source.id));
  assert.ok(kept.some((snap) => snap.trigger === 'before_restore'));
});

test('workspace replacement caps expired Focus work and invalidates workflow and stale actions', async () => {
  const { db } = database();
  setDefaultDbGetter(async () => db);
  await replaceWorkspace({ kind: 'import', json: backup() }, INITIAL_GENERATION, db);
  const { generation } = await readWorkspaceSnapshot(db);
  const scoped = new TimerCoordinator().forWorkspace(generation);
  const previously = Date.now() - 1_800_000;
  await scoped.runFocusAction({ type: 'select', taskId: 'custom' }, null, previously);
  const ready = (await readWorkspaceSnapshot(db)).focus;
  await scoped.runFocusAction({ type: 'start' }, ready?.revision ?? null, previously);
  const expired = (await readWorkspaceSnapshot(db)).focus;
  assert.equal(expired?.status, 'running');
  await replaceWorkspace({ kind: 'import', json: backup() }, generation, db);
  const snapshot = (await getSafetySnapshots(db)).find((item) => item.data.tasks.length === 1);
  assert.equal(snapshot?.data.tasks[0].timerSessions?.[0].durationSeconds, 1500);
  const current = await readWorkspaceSnapshot(db);
  assert.equal(current.focus, null);
  assert.equal(current.activeTimer, null);
  assert.deepEqual(current.data.tasks[0].timerSessions, []);
  await assert.rejects(scoped.runFocusAction({ type: 'pause' }, expired?.revision ?? null), /workspace changed/);
});

test('import normalizes supported legacy date representations before rendering', async () => {
  const { db } = database();
  await replaceWorkspace({ kind: 'import', json: JSON.stringify({
    tasks: [{ id: 'dated', title: 'Dated task', dueDate: '2026-10-28T08:30:00Z' }],
    notes: [{ id: 'note', title: 'Kept', content: 'Original text', updatedAt: 'not a date' }],
  }) }, INITIAL_GENERATION, db);
  const { data } = await readWorkspaceSnapshot(db);
  assert.equal(data.tasks[0].dueDate, '2026-10-28');
  assert.equal(data.notes[0].content, 'Original text');
  assert.ok(Number.isFinite(Date.parse(data.notes[0].updatedAt)));
});

test('category mutations are generation checked and preserve related task history', async () => {
  const { db, failNextWrite } = database();
  const category = { id: 'custom-category', name: '  Studio  ', color: '#112233' };
  await writeCategory(INITIAL_GENERATION, { put: category }, db);
  await assert.rejects(writeCategory(INITIAL_GENERATION, { put: { ...category, id: 'duplicate', name: 'STUDIO' } }, db), /already exists/);
  await assert.rejects(writeCategory(INITIAL_GENERATION, { put: { ...category, name: ' ' } }, db), /category name/);
  const { data } = await readWorkspaceSnapshot(db);
  assert.equal(data.categories[0].name, 'Studio');
  const history = [{ id: 'segment', startedAt: 1000, endedAt: 3000, durationSeconds: 2 }];
  const task = {
    id: 'task', title: 'Track', categoryId: category.id, tags: [], priorityId: '',
    completed: true, createdAt: '2026-11-01T00:00:00Z', updatedAt: '2026-11-01T00:00:00Z',
    dueDate: '2026-11-01', recurrence: { frequency: 'daily', missed: 'keep' } as const,
    recurrenceSeriesId: 'series', timerSessions: history, totalTrackedSeconds: 2,
  };
  await writeWorkspaceRecord('tasks', INITIAL_GENERATION, { put: task }, db);
  failNextWrite('tasks');
  await assert.rejects(writeCategory(INITIAL_GENERATION, { delete: category.id }, db));
  assert.equal((await readWorkspaceSnapshot(db)).data.tasks[0].categoryId, category.id);
  await writeCategory(INITIAL_GENERATION, { delete: category.id }, db);
  const snapshot = await readWorkspaceSnapshot(db);
  assert.deepEqual(snapshot.data.tasks[0], { ...task, categoryId: '' });
  assert.equal(snapshot.data.categories.length, 0);
  await replaceWorkspace({ kind: 'import', json: '{"tasks":[]}' }, INITIAL_GENERATION, db);
  await assert.rejects(writeCategory(INITIAL_GENERATION, { put: category }, db));
});

test('independent Overview filters merge concurrently and survive workspace export and restore', async () => {
  const { db } = database();
  await Promise.all([
    patchWorkspaceSettings(INITIAL_GENERATION, { overviewPriorities: { priorities: [] } }, db),
    patchWorkspaceSettings(INITIAL_GENERATION, { overviewPriorities: { upcoming: [1, 2, 3, 4] } }, db),
  ]);
  const expected = { priorities: [], upcoming: [1, 2, 3, 4] };
  const exported = await exportWorkspaceJSON(db);
  const saved = await createSafetySnapshot('manual', db);
  assert.deepEqual(JSON.parse(exported).settings.overviewPriorities, expected);
  await replaceWorkspace({ kind: 'import', json: '{"tasks":[]}' }, INITIAL_GENERATION, db);
  const { generation } = await readWorkspaceSnapshot(db);
  await replaceWorkspace({ kind: 'restore', id: saved.id }, generation, db);
  assert.deepEqual((await readWorkspaceSnapshot(db)).data.settings.overviewPriorities, expected);
});

test('series writes, slots and generated tasks roll back together and serialize competing tabs', async () => {
  const { db, failNextWrite } = database();
  setDefaultDbGetter(async () => db);
  const date = '2028-02-28';
  const now = '2028-02-29T12:00:00Z';
  await replaceWorkspace({ kind: 'import', json: backup({ ...custom, dueDate: date } as typeof custom) }, INITIAL_GENERATION, db);
  const original = await readWorkspaceSnapshot(db);
  const task = { ...original.data.tasks[0], recurrence: { frequency: 'daily', missed: 'keep' } as const };
  const { series, slot } = createSeries(task);
  const a = new TimerCoordinator().forWorkspace(original.generation);
  const b = new TimerCoordinator().forWorkspace(original.generation);
  await a.mutateTasks(() => ({ changes: [{ id: task.id, patch: () => ({
    recurrence: task.recurrence, recurrenceSeriesId: series.id, occurrenceSlotId: slot.id,
  }) }], series: [series], slots: [slot] }));
  const reconcile = (coordinator: TimerCoordinator) => coordinator.mutateTasks((tasks, series, slots) =>
    planSeries(tasks, series, slots, '2028-02-29', now).plan);
  failNextWrite('tasks');
  await assert.rejects(reconcile(a), /Injected write failure/);
  assert.equal((await readWorkspaceSnapshot(db)).data.slots?.length, 1);
  await Promise.all([reconcile(a), reconcile(b)]);
  const saved = await readWorkspaceSnapshot(db);
  assert.equal(saved.data.tasks.length, 2);
  assert.equal(saved.data.slots?.length, 2);
  const exported = await exportWorkspaceJSON(db);
  await replaceWorkspace({ kind: 'import', json: exported }, saved.generation, db);
  assert.equal((await readWorkspaceSnapshot(db)).data.series?.[0].id, series.id);
  await assert.rejects(reconcile(a), /workspace/i);
});

const workBlock = { type: 'task', taskId: 'custom', localDate: '2028-02-29', startMinute: 1380, endMinute: 1440 } as const;

test('planner creates multiple sessions independently of due dates and safely edits, deletes and undoes', async () => {
  const { db } = database();
  await replaceWorkspace({ kind: 'import', json: backup() }, INITIAL_GENERATION, db);
  const { generation, data } = await readWorkspaceSnapshot(db);
  const first = await writeTimeBlock(generation, { kind: 'create', draft: workBlock }, db);
  const second = await writeTimeBlock(generation, { kind: 'create', draft: { ...workBlock, startMinute: 1320, endMinute: 1380 } }, db);
  const edit = { kind: 'edit', id: first.id, revision: first.revision, draft: { ...workBlock, localDate: '2028-03-01' } } as const;
  const parallel = await Promise.allSettled([writeTimeBlock(generation, edit, db), writeTimeBlock(generation, edit, db)]);
  assert.equal(parallel.filter(({ status }) => status === 'fulfilled').length, 1);
  const changed = (await readWorkspaceSnapshot(db)).data.timeBlocks!.find(({ id }) => id === first.id)!;
  assert.equal(changed.localDate, '2028-03-01');
  const removal = await writeTimeBlock(generation, { kind: 'delete', id: first.id, revision: changed.revision }, db);
  assert.deepEqual((await readWorkspaceSnapshot(db)).data.timeBlocks, [second]);
  await writeTimeBlock(generation, { kind: 'undo', id: first.id, revision: removal.revision }, db);
  await assert.rejects(writeTimeBlock(generation, { kind: 'undo', id: first.id, revision: removal.revision }, db), /changed/);
  assert.deepEqual((await readWorkspaceSnapshot(db)).data.tasks, data.tasks);
  for (const draft of [{ ...workBlock, localDate: '2027-02-29' }, { ...workBlock, startMinute: 1440 },
    { ...workBlock, endMinute: 1441 }, { ...workBlock, startMinute: 1380, endMinute: 1380 }]) {
    await assert.rejects(writeTimeBlock(generation, { kind: 'create', draft }, db));
  }
});

test('task lifecycle preserves blocks, with transactional detachment and revision-safe restoration', async () => {
  const { db, failNextWrite } = database();
  setDefaultDbGetter(async () => db);
  await replaceWorkspace({ kind: 'import', json: backup() }, INITIAL_GENERATION, db);
  const { generation } = await readWorkspaceSnapshot(db);
  const coordinator = new TimerCoordinator().forWorkspace(generation);
  const first = await writeTimeBlock(generation, { kind: 'create', draft: { ...workBlock, notes: 'Leave notes intact' } }, db);
  const second = await writeTimeBlock(generation, { kind: 'create', draft: { ...workBlock, title: 'My task' } }, db);
  await coordinator.mutateTasks([{ id: 'custom', patch: () => ({ completed: true, archived: true, dueDate: '2028-03-01' }) }]);
  assert.deepEqual((await readWorkspaceSnapshot(db)).data.timeBlocks, [first, second]);
  const detachTimeBlocks = { taskId: 'custom', token: 'delete-operation' };
  const remove = () => coordinator.mutateTasks(() => ({ changes: [{ id: 'custom', patch: () => null }], detachTimeBlocks }));
  failNextWrite('timeBlocks');
  await assert.rejects(remove(), /Injected/);
  assert.equal((await readWorkspaceSnapshot(db)).data.tasks.length, 1);
  assert.deepEqual((await readWorkspaceSnapshot(db)).data.timeBlocks, [first, second]);
  const { deletedTasks } = await remove();
  const detached = (await readWorkspaceSnapshot(db)).data.timeBlocks!;
  assert.equal(detached[0].taskId, undefined);
  assert.equal(detached[0].title, 'My task');
  assert.equal(detached[0].notes, 'Leave notes intact');
  await writeTimeBlock(generation, { kind: 'edit', id: first.id, revision: detached[0].revision,
    draft: { ...detached[0], title: 'Edited detachment' } }, db);
  await coordinator.mutateTasks(() => ({ changes: [], additions: deletedTasks, restoreTimeBlocks: detachTimeBlocks }));
  const restored = (await readWorkspaceSnapshot(db)).data.timeBlocks!;
  assert.equal(restored[0].taskId, undefined);
  assert.equal(restored[0].title, 'Edited detachment');
  assert.equal(restored[1].taskId, 'custom');
  assert.equal(restored[1].title, 'My task');
});

test('calendar skip and automatic cleanup preserve planned recurrence occurrences', async () => {
  const { db } = database();
  setDefaultDbGetter(async () => db);
  await replaceWorkspace({ kind: 'import', json: JSON.stringify({ tasks: [{
    ...custom, dueDate: '2028-02-29', recurrenceSeriesId: 'series', recurrence: { frequency: 'daily', missed: 'skip' },
  }] }) }, INITIAL_GENERATION, db);
  const { generation } = await readWorkspaceSnapshot(db);
  await writeTimeBlock(generation, { kind: 'create', draft: workBlock }, db);
  const coordinator = new TimerCoordinator().forWorkspace(generation);
  await coordinator.mutateTasks((tasks, series, slots, focus, _active, scheduled) =>
    planSeries(tasks, series, slots, '2028-03-01', '2028-03-01T12:00:00Z', focus?.taskId, scheduled).plan);
  await coordinator.mutateTasks([{ id: 'custom', patch: () => null }]);
  const { data } = await readWorkspaceSnapshot(db);
  assert.equal(data.tasks.find(({ id }) => id === 'custom')?.archived, false);
  assert.equal(data.tasks.length, 2);
  assert.deepEqual(data.timeBlocks?.map(({ taskId }) => taskId), ['custom']);
});

test('planner data round-trips through backup and restore, and replacement rejects stale block actions', async () => {
  const { db } = database();
  await replaceWorkspace({ kind: 'import', json: backup() }, INITIAL_GENERATION, db);
  const { generation } = await readWorkspaceSnapshot(db);
  const block = await writeTimeBlock(generation, { kind: 'create', draft: workBlock }, db);
  await patchWorkspaceSettings(generation, { dayViewMode: 'timeline' }, db);
  const snapshot = await createSafetySnapshot('manual', db);
  const json = await exportWorkspaceJSON(db);
  const portable = JSON.parse(json);
  for (const timeBlocks of [[block, block], [{ ...block, revision: '' }], [{ ...block, taskId: 'missing' }], [{ ...block, type: 'break', taskId: undefined }]]) {
    await assert.rejects(replaceWorkspace({ kind: 'import', json: JSON.stringify({ ...portable, timeBlocks }) }, generation, db));
  }
  assert.equal((await readWorkspaceSnapshot(db)).generation, generation);
  await replaceWorkspace({ kind: 'reset' }, generation, db);
  const reset = await readWorkspaceSnapshot(db);
  assert.deepEqual(reset.data.timeBlocks, []);
  await assert.rejects(writeTimeBlock(generation, { kind: 'delete', id: block.id, revision: block.revision }, db), /workspace/i);
  await replaceWorkspace({ kind: 'restore', id: snapshot.id }, reset.generation, db);
  const restored = await readWorkspaceSnapshot(db);
  assert.deepEqual(restored.data.timeBlocks, [block]);
  assert.equal(restored.data.settings.dayViewMode, 'timeline');
  await replaceWorkspace({ kind: 'import', json }, restored.generation, db);
  assert.deepEqual((await readWorkspaceSnapshot(db)).data.timeBlocks, portable.timeBlocks);
});

test('schedule writes and undo are revision checked, duplicates have new identities, and replacement invalidates gestures', async () => {
  const { db } = database();
  await replaceWorkspace({ kind: 'import', json: backup() }, INITIAL_GENERATION, db);
  const initial = await readWorkspaceSnapshot(db);
  const block = await writeTimeBlock(initial.generation, { kind: 'create', draft: { ...workBlock, startMinute: 540, endMinute: 600, title: 'Override', notes: 'Notes' } }, db);
  const proposal = { kind: 'schedule', id: block.id, revision: block.revision, startMinute: 555, endMinute: 615 } as const;
  const updated = await writeTimeBlock(initial.generation, proposal, db);
  assert.equal(updated.id, block.id);
  assert.equal(updated.taskId, block.taskId);
  assert.equal(updated.endMinute - updated.startMinute, 60);
  await assert.rejects(writeTimeBlock(initial.generation, proposal, db), /changed/);
  await assert.rejects(writeTimeBlock(initial.generation, { ...proposal, revision: updated.revision, endMinute: 555 }, db), /later|end time/);
  const resized = await writeTimeBlock(initial.generation, { ...proposal, revision: updated.revision, startMinute: 570, endMinute: 630 }, db);
  await assert.rejects(writeTimeBlock(initial.generation, { ...proposal, revision: updated.revision, startMinute: 540 }, db), /changed/);
  const copy = await writeTimeBlock(initial.generation, { kind: 'duplicate', id: resized.id, revision: resized.revision,
    draft: { ...resized, title: 'Do not use unsaved title', localDate: '2028-03-01' } }, db);
  assert.notEqual(copy.id, resized.id);
  assert.notEqual(copy.revision, resized.revision);
  assert.equal(copy.title, 'Override');
  assert.equal(copy.notes, 'Notes');
  assert.equal(copy.taskId, 'custom');
  assert.deepEqual((await readWorkspaceSnapshot(db)).data.tasks, initial.data.tasks);
  await replaceWorkspace({ kind: 'import', json: await exportWorkspaceJSON(db) }, initial.generation, db);
  await assert.rejects(writeTimeBlock(initial.generation, { ...proposal, revision: resized.revision }, db), /workspace/i);
});

test('concurrent settings patches preserve independent days and timeline hours through backup, reset and restore', async () => {
  const { db } = database();
  await replaceWorkspace({ kind: 'import', json: backup() }, INITIAL_GENERATION, db);
  const { generation } = await readWorkspaceSnapshot(db);
  const timelineHours = { startMinute: 435, endMinute: 1260 };
  const shifts = [{ startMinute: 510, endMinute: 720 }, { startMinute: 810, endMinute: 1065 }];
  await Promise.all([
    patchWorkspaceSettings(generation, { weeklyAvailability: { '1': shifts, '4': shifts }, dayViewMode: 'timeline' }, db),
    patchWorkspaceSettings(generation, { weeklyAvailability: { '2': [], '3': null }, timelineHours }, db),
  ]);
  const exported = JSON.parse(await exportWorkspaceJSON(db));
  assert.deepEqual(exported.settings.weeklyAvailability, { '1': shifts, '2': [], '3': null, '4': shifts });
  assert.deepEqual(exported.settings.timelineHours, timelineHours);
  assert.equal(exported.settings.dayViewMode, 'timeline');
  const snapshot = await createSafetySnapshot('manual', db);
  await replaceWorkspace({ kind: 'reset' }, generation, db);
  const reset = await readWorkspaceSnapshot(db);
  assert.equal(reset.data.settings.weeklyAvailability, undefined);
  await replaceWorkspace({ kind: 'restore', id: snapshot.id }, reset.generation, db);
  const restored = await readWorkspaceSnapshot(db);
  assert.deepEqual(restored.data.settings.weeklyAvailability, exported.settings.weeklyAvailability);
  exported.settings.weeklyAvailability['1'] = [{ startMinute: 60, endMinute: 30 }];
  await assert.rejects(replaceWorkspace({ kind: 'import', json: JSON.stringify(exported) }, restored.generation, db), /later end/);
  assert.equal((await readWorkspaceSnapshot(db)).generation, restored.generation);
});

test('block timer boundaries require explicit consent and matching snapshots, and preserve both task and block segments', async () => {
  const { db } = database();
  setDefaultDbGetter(async () => db);
  await replaceWorkspace({ kind: 'import', json: JSON.stringify({ tasks: [custom, { ...custom, id: 'other' }] }) }, INITIAL_GENERATION, db);
  const { generation } = await readWorkspaceSnapshot(db);
  const a = new TimerCoordinator().forWorkspace(generation);
  const b = new TimerCoordinator().forWorkspace(generation);
  const one = await writeTimeBlock(generation, { kind: 'create', draft: workBlock }, db);
  const two = await writeTimeBlock(generation, { kind: 'duplicate', id: one.id, revision: one.revision, draft: workBlock }, db);
  const three = await writeTimeBlock(generation, { kind: 'create', draft: { ...workBlock, taskId: 'other' } }, db);
  const now = Date.parse('2028-02-29T12:00:00Z');
  const ordinary = (await a.startTimer('custom', now)).activeTimer!;
  assert.equal(ordinary.blockId, undefined);
  await assert.rejects(a.startBlockTimer('custom', one.id, one.revision, ordinary, false, now + 3000), /Confirm/);
  const active = (await a.startBlockTimer('custom', one.id, one.revision, ordinary, true, now + 3000)).activeTimer!;
  assert.equal(active.blockId, one.id);
  await assert.rejects(b.startBlockTimer('custom', two.id, two.revision, ordinary, true, now + 5000), /changed/);
  const paused = (await a.pauseTimer(now + 6000, active)).activeTimer!;
  const resumed = (await b.resumeTimer(now + 9000, paused)).activeTimer!;
  assert.equal(paused.blockId, one.id);
  assert.equal(resumed.blockId, one.id);
  assert.notEqual(resumed.sessionId, active.sessionId);
  const switched = (await b.startBlockTimer('custom', two.id, two.revision, resumed, true, now + 12_000)).activeTimer!;
  const otherTask = (await a.startBlockTimer('other', three.id, three.revision, switched, false, now + 15_000)).activeTimer!;
  await a.stopTimer(now + 18_000, otherTask);
  const { data, activeTimer } = await readWorkspaceSnapshot(db);
  assert.equal(activeTimer, null);
  assert.deepEqual(data.tasks[0].timerSessions?.map(({ blockId, durationSeconds }) => [blockId, durationSeconds]),
    [[undefined, 3], [one.id, 3], [one.id, 3], [two.id, 3]]);
  assert.deepEqual(data.tasks[1].timerSessions?.map(({ blockId, durationSeconds }) => [blockId, durationSeconds]), [[three.id, 3]]);
});

test('Focus adopts attributed work, resumes it, settles at the deadline and keeps the break free of task time', async () => {
  const { db } = database();
  setDefaultDbGetter(async () => db);
  await replaceWorkspace({ kind: 'import', json: backup() }, INITIAL_GENERATION, db);
  const { generation } = await readWorkspaceSnapshot(db);
  const coordinator = new TimerCoordinator().forWorkspace(generation);
  const block = await writeTimeBlock(generation, { kind: 'create', draft: workBlock }, db);
  const now = Date.parse('2028-02-29T12:00:00Z');
  const initial = (await coordinator.startBlockTimer('custom', block.id, block.revision, null, false, now)).activeTimer!;
  await coordinator.runFocusAction({ type: 'select', taskId: 'custom', blockId: block.id, blockRevision: block.revision }, null, now);
  const focus = async () => (await readWorkspaceSnapshot(db)).focus!;
  await coordinator.runFocusAction({ type: 'start', expectedTimer: initial }, (await focus()).revision, now);
  assert.equal((await focus()).timer?.sessionId, initial.sessionId);
  await coordinator.runFocusAction({ type: 'pause' }, (await focus()).revision, now + 2000);
  await coordinator.runFocusAction({ type: 'start' }, (await focus()).revision, now + 7000);
  assert.equal((await focus()).timer?.blockId, block.id);
  const deadline = (await focus()).deadline!;
  await coordinator.reconcileFocusDeadline(deadline + 100_000);
  assert.equal((await focus()).phase, 'break');
  const before = (await readWorkspaceSnapshot(db)).data.tasks[0].timerSessions!;
  assert.equal(before.length, 2);
  assert.equal(before.reduce((total, session) => total + session.durationSeconds, 0), 1500);
  assert.ok(before.every(({ blockId }) => blockId === block.id));
  await coordinator.runFocusAction({ type: 'start' }, (await focus()).revision, deadline + 100_000);
  assert.equal((await readWorkspaceSnapshot(db)).activeTimer, null);
  await coordinator.reconcileFocusDeadline((await focus()).deadline!);
  assert.deepEqual((await readWorkspaceSnapshot(db)).data.tasks[0].timerSessions, before);
});

test('block relink or deletion settles live work without transferring historical ownership, and rolls back together', async () => {
  const { db, failNextWrite } = database();
  setDefaultDbGetter(async () => db);
  await replaceWorkspace({ kind: 'import', json: JSON.stringify({ tasks: [custom, { ...custom, id: 'other' }] }) }, INITIAL_GENERATION, db);
  const { generation } = await readWorkspaceSnapshot(db);
  const c = new TimerCoordinator().forWorkspace(generation);
  const block = await writeTimeBlock(generation, { kind: 'create', draft: workBlock }, db);
  const initial = (await c.startBlockTimer('custom', block.id, block.revision, null, false, Date.now() - 10_000)).activeTimer;
  const relink = { kind: 'edit', id: block.id, revision: block.revision, draft: { ...workBlock, taskId: 'other' } } as const;
  failNextWrite('timeBlocks');
  await assert.rejects(writeTimeBlock(generation, relink, db), /Injected/);
  assert.deepEqual((await readWorkspaceSnapshot(db)).activeTimer, initial);
  const linked = await writeTimeBlock(generation, relink, db);
  assert.equal((await readWorkspaceSnapshot(db)).activeTimer, null);
  await assert.rejects(c.startBlockTimer('custom', block.id, block.revision, null, false), /changed|unavailable/);
  await c.startBlockTimer('other', linked.id, linked.revision, null, false, Date.now() - 8000);
  await writeTimeBlock(generation, { kind: 'delete', id: linked.id, revision: linked.revision }, db);
  await assert.rejects(c.startBlockTimer('other', linked.id, linked.revision, null, false), /changed|unavailable/);
  const { data, activeTimer } = await readWorkspaceSnapshot(db);
  assert.equal(activeTimer, null);
  assert.equal(data.timeBlocks?.length, 0);
  assert.deepEqual(data.tasks.map((task) => task.timerSessions?.map(({ blockId }) => blockId)), [[block.id], [block.id]]);
  const exported = await exportWorkspaceJSON(db);
  await replaceWorkspace({ kind: 'import', json: exported }, generation, db);
  const imported = await readWorkspaceSnapshot(db);
  assert.deepEqual(imported.data.tasks.map((task) => task.timerSessions?.map(({ blockId }) => blockId)), [[block.id], [block.id]]);
  const malformed = JSON.parse(exported);
  malformed.tasks[0].timerSessions[0].blockId = 42;
  await assert.rejects(replaceWorkspace({ kind: 'import', json: JSON.stringify(malformed) }, imported.generation, db), /attribution/);
  assert.equal((await readWorkspaceSnapshot(db)).generation, imported.generation);
});

test('reset undo merges attributed history and newer work, and snapshots settle attributed segments without resuming them', async () => {
  const { db } = database();
  setDefaultDbGetter(async () => db);
  await replaceWorkspace({ kind: 'import', json: backup() }, INITIAL_GENERATION, db);
  const { generation } = await readWorkspaceSnapshot(db);
  const c = new TimerCoordinator().forWorkspace(generation);
  const block = await writeTimeBlock(generation, { kind: 'create', draft: workBlock }, db);
  const start = Date.now() - 30_000;
  const before = (await c.startBlockTimer('custom', block.id, block.revision, null, false, start)).activeTimer!;
  const { history } = await c.resetTimer('custom', start + 5000);
  const later = (await c.startBlockTimer('custom', block.id, block.revision, null, false, start + 10_000)).activeTimer!;
  await c.undoReset(history!);
  const snapshot = await createSafetySnapshot('manual', db);
  assert.equal((await readWorkspaceSnapshot(db)).activeTimer?.sessionId, later.sessionId);
  assert.deepEqual(snapshot.data.tasks[0].timerSessions?.map(({ id, blockId }) => [id, blockId]),
    [[before.sessionId, block.id], [later.sessionId, block.id]]);
  await replaceWorkspace({ kind: 'reset' }, generation, db);
  const reset = await readWorkspaceSnapshot(db);
  await assert.rejects(c.startBlockTimer('custom', block.id, block.revision, null, false), /workspace/);
  await replaceWorkspace({ kind: 'restore', id: snapshot.id }, reset.generation, db);
  const restored = await readWorkspaceSnapshot(db);
  assert.equal(restored.activeTimer, null);
  assert.equal(restored.focus, null);
  assert.deepEqual(restored.data.tasks[0].timerSessions?.map(({ blockId }) => blockId), [block.id, block.id]);
});

test('a start racing block deletion cannot leave an invalid active association', async () => {
  const { db } = database();
  setDefaultDbGetter(async () => db);
  await replaceWorkspace({ kind: 'import', json: backup() }, INITIAL_GENERATION, db);
  const { generation } = await readWorkspaceSnapshot(db);
  const coordinator = new TimerCoordinator().forWorkspace(generation);
  const block = await writeTimeBlock(generation, { kind: 'create', draft: workBlock }, db);
  const results = await Promise.allSettled([
    coordinator.startBlockTimer('custom', block.id, block.revision, null, false, Date.now() - 5000),
    writeTimeBlock(generation, { kind: 'delete', id: block.id, revision: block.revision }, db),
  ]);
  assert.equal(results[1].status, 'fulfilled');
  const state = await readWorkspaceSnapshot(db);
  assert.equal(state.activeTimer, null);
  assert.deepEqual(state.data.timeBlocks, []);
  if (results[0].status === 'fulfilled') assert.equal(state.data.tasks[0].timerSessions?.[0]?.blockId, block.id);
});

test('task deletion settles attributed work and undo restores history without restarting the segment', async () => {
  const { db } = database();
  setDefaultDbGetter(async () => db);
  await replaceWorkspace({ kind: 'import', json: backup() }, INITIAL_GENERATION, db);
  const { generation } = await readWorkspaceSnapshot(db);
  const coordinator = new TimerCoordinator().forWorkspace(generation);
  const block = await writeTimeBlock(generation, { kind: 'create', draft: workBlock }, db);
  const now = Date.parse('2028-02-29T12:00:00Z');
  const initial = (await coordinator.startBlockTimer('custom', block.id, block.revision, null, false, now)).activeTimer!;
  const attachment = { taskId: 'custom', token: 'session-task-delete' };
  const { deletedTasks } = await coordinator.mutateTasks(
    () => ({ changes: [{ id: 'custom', patch: () => null }], detachTimeBlocks: attachment }), [], now + 5000);
  assert.equal((await readWorkspaceSnapshot(db)).data.timeBlocks?.[0].taskId, undefined);
  await coordinator.mutateTasks(() => ({ changes: [], additions: deletedTasks, restoreTimeBlocks: attachment }), [], now + 6000);
  const restored = await readWorkspaceSnapshot(db);
  assert.equal(restored.activeTimer, null);
  assert.equal(restored.data.timeBlocks?.[0].taskId, 'custom');
  assert.equal(restored.data.tasks[0].timerSessions?.[0]?.id, initial.sessionId);
  assert.equal(restored.data.tasks[0].timerSessions?.[0]?.blockId, block.id);
});

test('Focus expiry racing a block switch finalizes at the deadline and rejects the stale segment', async () => {
  const { db } = database();
  setDefaultDbGetter(async () => db);
  await replaceWorkspace({ kind: 'import', json: backup() }, INITIAL_GENERATION, db);
  const { generation } = await readWorkspaceSnapshot(db);
  const first = new TimerCoordinator().forWorkspace(generation);
  const second = new TimerCoordinator().forWorkspace(generation);
  const one = await writeTimeBlock(generation, { kind: 'create', draft: workBlock }, db);
  const two = await writeTimeBlock(generation, { kind: 'duplicate', id: one.id, revision: one.revision, draft: workBlock }, db);
  const now = Date.parse('2028-02-29T12:00:00Z');
  await first.runFocusAction({ type: 'select', taskId: 'custom', blockId: one.id, blockRevision: one.revision }, null, now);
  await first.runFocusAction({ type: 'start', expectedTimer: null }, (await readWorkspaceSnapshot(db)).focus!.revision, now);
  const before = await readWorkspaceSnapshot(db);
  const deadline = before.focus!.deadline!;
  const [expiry, switchResult] = await Promise.allSettled([
    first.reconcileFocusDeadline(deadline + 1000),
    second.startBlockTimer('custom', two.id, two.revision, before.activeTimer, true, deadline + 1000),
  ]);
  assert.equal(expiry.status, 'fulfilled');
  assert.equal(switchResult.status, 'rejected');
  const result = await readWorkspaceSnapshot(db);
  assert.equal(result.activeTimer, null);
  assert.equal(result.focus?.phase, 'break');
  assert.deepEqual(result.data.tasks[0].timerSessions?.map(({ blockId, durationSeconds }) => [blockId, durationSeconds]), [[one.id, 1500]]);
});

test('expired attributed Focus uses its deadline if the block is deleted or relinked before reconciliation', async () => {
  for (const kind of ['delete', 'edit'] as const) {
    const { db } = database();
    setDefaultDbGetter(async () => db);
    const payload = JSON.stringify({ tasks: [custom, { ...custom, id: 'new-owner' }] });
    await replaceWorkspace({ kind: 'import', json: payload }, INITIAL_GENERATION, db);
    const { generation } = await readWorkspaceSnapshot(db);
    const coordinator = new TimerCoordinator().forWorkspace(generation);
    const block = await writeTimeBlock(generation, { kind: 'create', draft: workBlock }, db);
    const now = Date.now() - 26 * 60_000;
    await coordinator.runFocusAction({ type: 'select', taskId: 'custom', blockId: block.id, blockRevision: block.revision }, null, now);
    const selected = await readWorkspaceSnapshot(db);
    await coordinator.runFocusAction({ type: 'start', expectedTimer: null }, selected.focus!.revision, now);
    const running = await readWorkspaceSnapshot(db);
    const proposal = { id: block.id, revision: block.revision };
    await writeTimeBlock(generation, kind === 'delete'
      ? { kind, ...proposal }
      : { kind, ...proposal, draft: { ...workBlock, taskId: 'new-owner' } }, db);
    const finished = await readWorkspaceSnapshot(db);
    assert.equal(finished.activeTimer, null);
    assert.equal(finished.focus?.phase, 'break');
    assert.equal(finished.focus?.status, 'ready');
    assert.deepEqual(finished.data.tasks[0].timerSessions?.map(({ id, blockId, durationSeconds }) => [id, blockId, durationSeconds]),
      [[running.activeTimer?.sessionId, block.id, 1500]]);
    assert.equal(finished.data.tasks[1].timerSessions?.length, 0);
  }
});

const legacyProject = { id: 'project', name: 'Original', color: '#345678', notes: 'Project notes', createdAt: '2028-02-29' };
const legacyGoal = { id: 'goal', title: 'Original goal', currentCount: 4, targetCount: 4, unit: 'pages',
  type: 'daily', periodStart: '2028-02-29', completed: true } as const;

test('project metadata edits and archive/restore preserve identity and reject stale revisions', async () => {
  const { db } = database();
  const generation = INITIAL_GENERATION;
  const original = (await writeProject(generation, { kind: 'create', record: legacyProject }, db)).project!;
  const completed = (await writeProject(generation, { kind: 'edit', record: { ...original, name: 'Renamed',
    startDate: '2028-02-29', deadline: '2028-03-31', description: 'Details', status: 'completed' } }, db)).project!;
  await assert.rejects(writeProject(generation, { kind: 'archive', id: original.id, revision: original.revision }, db), /changed/);
  const archived = (await writeProject(generation, { kind: 'archive', id: completed.id, revision: completed.revision }, db)).project!;
  assert.ok(archived.archivedAt);
  const restored = (await writeProject(generation, { kind: 'restore', id: archived.id, revision: archived.revision }, db)).project!;
  assert.equal(restored.status, 'completed');
  assert.equal(restored.notes, original.notes);
  assert.equal(restored.archivedAt, undefined);
  assert.equal(restored.id, original.id);
  await assert.rejects(writeProject(generation, { kind: 'edit', record: { ...restored, deadline: '2028-02-28' } }, db), /Deadline/);
});

test('project deletion rolls back as a unit and keeps timer, planner, notes and recurrence intact', async () => {
  const { db, failNextWrite } = database();
  setDefaultDbGetter(async () => db);
  await replaceWorkspace({ kind: 'import', json: JSON.stringify({
    projects: [legacyProject, { ...legacyProject, id: 'other' }],
    tasks: [{ ...custom, projectId: 'project', actualTime: 2, timerSessions: [
      { id: 'history', startTime: '2028-02-29T07:00:00Z', durationSeconds: 120 },
    ] }, { id: 'recurring', title: 'Repeat', projectId: 'project', dueDate: '2028-02-29',
      recurrenceSeriesId: 'series', recurrence: { frequency: 'daily', missed: 'keep' } }],
    notes: [{ id: 'note', title: 'Notes', content: 'Keep the content', projectId: 'project' }],
    templates: [{ id: 'template', name: 'Template', tasks: [{ title: 'Task template', projectId: 'project' }] }],
  }) }, INITIAL_GENERATION, db);
  const { generation } = await readWorkspaceSnapshot(db);
  const coordinator = new TimerCoordinator().forWorkspace(generation);
  const block = await writeTimeBlock(generation, { kind: 'create', draft: workBlock }, db);
  await coordinator.startBlockTimer('custom', block.id, block.revision, null, false);
  const original = await readWorkspaceSnapshot(db);
  const operation = { kind: 'delete', id: 'project', expected: legacyProject } as const;

  failNextWrite('series');
  await assert.rejects(writeProject(generation, operation, db), /Injected/);
  assert.deepEqual((await readWorkspaceSnapshot(db)).data, original.data);
  const { deletion } = await writeProject(generation, operation, db);
  assert.ok(deletion);
  const after = await readWorkspaceSnapshot(db);
  assert.deepEqual(after.data.projects.map(({ id }) => id), ['other']);
  assert.ok(after.data.tasks.every((task) => !task.projectId));
  assert.equal(after.data.notes[0].projectId, undefined);
  assert.equal(after.data.notes[0].content, original.data.notes[0].content);
  assert.ok(after.data.series!.every((entry) => entry.revisions.every((revision) => !revision.defaults.projectId)));
  assert.equal(after.data.templates[0].tasks[0].projectId, undefined);
  assert.deepEqual(after.data.slots, original.data.slots);
  assert.deepEqual(after.data.timeBlocks, [block]);
  assert.deepEqual(after.activeTimer, original.activeTimer);
  assert.deepEqual(after.focus, original.focus);
  assert.deepEqual(after.data.tasks.find(({ id }) => id === 'custom')!.timerSessions,
    original.data.tasks.find(({ id }) => id === 'custom')!.timerSessions);
  const exported = JSON.parse(await exportWorkspaceJSON(db));
  assert.ok(exported.tasks.every((task: { projectDetachToken?: string }) => !task.projectDetachToken));
  assert.equal(exported.notes[0].projectDetachToken, undefined);
  await assert.rejects(writeWorkspaceRecord('notes', generation, { put: original.data.notes[0] }, db), /project was deleted/);
  await coordinator.mutateTasks((tasks, series, slots) =>
    planSeries(tasks, series, slots, '2028-03-01', '2028-03-01T08:00:00Z').plan);
  assert.ok((await readWorkspaceSnapshot(db)).data.tasks.every((task) => !task.projectId));

  await coordinator.mutateTasks([{ id: 'custom', patch: () => ({ projectId: 'other' }) }]);
  await patchNoteText(generation, 'note', { content: 'Changed independently' }, '2028-03-01', db);
  const undo = { kind: 'undo', deletion } as const;
  await writeProject(generation, undo, db);
  const restored = (await readWorkspaceSnapshot(db)).data;
  assert.equal(restored.tasks.find(({ id }) => id === 'custom')!.projectId, 'other');
  assert.equal(restored.tasks.find(({ id }) => id === 'recurring')!.projectId, 'project');
  assert.equal(restored.notes[0].projectId, 'project');
  assert.equal(restored.notes[0].content, 'Changed independently');
  assert.equal(restored.templates[0].tasks[0].projectId, 'project');
  assert.equal(restored.series![0].revisions[0].defaults.projectId, 'project');
  await assert.rejects(writeProject(generation, undo, db), /no longer/);
});

test('manual goal deltas compose, while absolute progress corrections and lifecycle actions check revisions', async () => {
  const { db } = database();
  const generation = INITIAL_GENERATION;
  const record = { ...legacyGoal, type: 'long-term', status: 'active' } as const;
  const opened = (await writeGoal(generation, { kind: 'create', record }, db))!;
  const change = { kind: 'increment', id: record.id, periodStart: record.periodStart, delta: 1 } as const;
  await Promise.all([writeGoal(generation, change, db), writeGoal(generation, change, db)]);
  const advanced = (await readWorkspaceSnapshot(db)).data.goals[0];
  assert.equal(advanced.currentCount, 6);
  assert.equal(advanced.status, 'active');
  await assert.rejects(writeGoal(generation, { kind: 'edit', record: { ...opened, currentCount: 1 } }, db), /changed/);
  await assert.rejects(writeGoal(generation, { kind: 'edit', record: { ...advanced, type: 'monthly' } }, db), /period/);
  await assert.rejects(writeGoal(generation, { kind: 'edit', record: { ...advanced, currentCount: Infinity } }, db), /finite/);
  const corrected = (await writeGoal(generation, { kind: 'edit', record: { ...advanced, currentCount: 2.5 } }, db))!;
  const completed = (await writeGoal(generation, { kind: 'edit',
    record: { ...corrected, targetCount: 9, description: 'Still at 2.5', status: 'completed' } }, db))!;
  assert.equal(completed.currentCount, 2.5);
  assert.equal(completed.completed, false);
  await assert.rejects(writeGoal(generation, change, db), /no longer available/);
  const reopened = (await writeGoal(generation, { kind: 'edit', record: { ...completed, status: 'active' } }, db))!;
  const archived = (await writeGoal(generation, { kind: 'archive', id: record.id, revision: reopened.revision }, db))!;
  assert.ok(archived.archivedAt);
  await assert.rejects(writeGoal(generation, change, db), /no longer available/);
  const restored = (await writeGoal(generation, { kind: 'restore', id: record.id, revision: archived.revision }, db))!;
  assert.equal(restored.currentCount, 2.5);
  const decremented = (await writeGoal(generation, { ...change, delta: -3 }, db))!;
  assert.equal(decremented.currentCount, 0);
  await writeGoal(generation, { kind: 'delete', id: record.id, expected: decremented }, db);
  assert.deepEqual((await readWorkspaceSnapshot(db)).data.goals, []);
});

test('legacy manual values, project links and new metadata survive backup and snapshot recovery', async () => {
  const { db } = database();
  await replaceWorkspace({ kind: 'import', json: JSON.stringify({
    projects: [legacyProject], goals: [legacyGoal], tasks: [{ ...custom, projectId: 'project' }],
    settings: { theme: 'light', defaultDuration: 48 },
  }) }, INITIAL_GENERATION, db);
  const { generation, data } = await readWorkspaceSnapshot(db);
  assert.deepEqual(data.goals[0], legacyGoal);
  assert.equal(data.tasks[0].projectId, legacyProject.id);

  await writeProject(generation, { kind: 'edit', record: { ...legacyProject, status: 'on-hold', startDate: '2028-02-29' } }, db);
  const goal = (await writeGoal(generation, { kind: 'edit', record: { ...legacyGoal, description: 'Manual reading', deadline: '2028-03-31' } }, db))!;
  assert.equal(goal.currentCount, legacyGoal.currentCount);
  assert.equal(goal.completed, true);
  const manual = await createSafetySnapshot('manual', db);
  const exact = await exportWorkspaceJSON(db);
  const portable = JSON.parse(exact);
  for (const invalid of [{ ...goal, targetCount: -1 }, { ...goal, startDate: '2028-02-30' }, { ...goal, status: 'broken' }]) {
    await assert.rejects(replaceWorkspace({ kind: 'import', json: JSON.stringify({ ...portable, goals: [invalid] }) }, generation, db));
  }
  await assert.rejects(replaceWorkspace({ kind: 'import', json: JSON.stringify({ ...portable, goals: [goal, goal] }) }, generation, db), /duplicate/i);
  await replaceWorkspace({ kind: 'reset' }, generation, db);
  const reset = await readWorkspaceSnapshot(db);
  await assert.rejects(writeGoal(generation, { kind: 'edit', record: goal }, db), /workspace changed/i);
  await assert.rejects(writeProject(generation, { kind: 'delete', id: legacyProject.id }, db), /workspace changed/i);
  const automatic = (await getSafetySnapshots(db)).find((snapshot) => snapshot.trigger === 'before_reset');
  assert.deepEqual(automatic?.data.goals, manual.data.goals);
  assert.deepEqual(automatic?.data.projects, manual.data.projects);
  await replaceWorkspace({ kind: 'restore', id: manual.id }, reset.generation, db);
  const restored = await readWorkspaceSnapshot(db);
  assert.equal(restored.data.settings.defaultDuration, 48);
  assert.deepEqual(restored.data.goals, manual.data.goals);
  assert.deepEqual(restored.data.projects, manual.data.projects);
  await replaceWorkspace({ kind: 'import', json: exact }, restored.generation, db);
  assert.deepEqual((await readWorkspaceSnapshot(db)).data.goals, portable.goals);
});

test('startup rolls repeating manual progress at most once and old-period actions cannot add to the new period', async () => {
  const { db } = database();
  await replaceWorkspace({ kind: 'import', json: JSON.stringify({ tasks: [], goals: [legacyGoal] }) }, INITIAL_GENERATION, db);
  const { generation } = await readWorkspaceSnapshot(db);
  const today = '2028-03-01';
  await rolloverManualGoals(generation, today, db);
  const change = { kind: 'increment', id: legacyGoal.id, periodStart: today, delta: 1 } as const;
  await Promise.all([writeGoal(generation, change, db), rolloverManualGoals(generation, today, db)]);
  await assert.rejects(writeGoal(generation, { ...change, periodStart: legacyGoal.periodStart }, db), /this period/);
  const goal = (await readWorkspaceSnapshot(db)).data.goals[0];
  assert.equal(goal.currentCount, 1);
  assert.equal(goal.completed, false);
  assert.equal(goal.periodStart, today);
});

const goalDay = (date: string) => goalMidnight(date, goalZone());
const stamp = (time: number) => new Date(time).toISOString();
const goalFixture = (overrides: Partial<Goal> = {}): Goal => ({
  id: 'linked-goal', title: 'Linked goal', type: 'daily', targetCount: 2,
  unit: 'tasks', periodStart: '2028-03-01', currentCount: 0, tracking: { method: 'task-count' },
  associations: { taskIds: [], projectIds: [], series: [], excludedTaskIds: [] }, ...overrides,
});
const resolvedGoal = async (db: Database, id = 'linked-goal') => {
  const { data } = await readWorkspaceSnapshot(db);
  const goal = data.goals.find((entry) => entry.id === id)!;
  return { goal, progress: goalProgress(goal, { tasks: data.tasks, slots: data.slots ?? [] }) };
};

const linkedGoal = (id: string, method: NonNullable<Goal['tracking']>['method'], links: Pick<NonNullable<Goal['associations']>, 'habitIds' | 'routineIds'>,
  unit: string, overrides: Partial<Goal> = {}) => goalFixture({ id, title: id, type: 'long-term', periodStart: '', unit,
  targetCount: method === 'habit-consistency' ? 80 : 2, tracking: { method }, associations: { ...goalFixture().associations!, ...links }, ...overrides });
const portableGoal = async (db: Database, id: string, now: number) => {
  const { data } = await readWorkspaceSnapshot(db);
  for (const store of ['habits', 'habitVersions', 'habitPauses', 'habitEntries', 'routineRuns', 'routines', 'measuredSessions'] as const) {
    Object.assign(data, { [store]: await db.getAll(store) });
  }
  const goal: Goal = data.goals.find((entry: Goal) => entry.id === id);
  return { goal, progress: goalProgress(goal, { ...data, slots: data.slots ?? [] }, now) };
};

test('typed planner blocks explicitly attribute two routine steps once, retain history through edits and round-trip', async () => {
  const { db, write, create, operate, step, history } = routineHarness();
  setDefaultDbGetter(async () => db);
  const habit = (await write(durationHabit)).habit!;
  const routine = await create({ name: 'Reading routine', timezone: 'UTC', activation: { kind: 'manual' },
    steps: [{ id: 'one', name: 'Read', habitId: habit.id, required: true }, { id: 'two', name: 'Review', required: true }] });
  const draft = { type: 'activity', localDate: habitDay, startMinute: 720, endMinute: 780,
    association: { kind: 'routine', id: routine.id } } as const;
  const mutate = (mutation: Parameters<typeof writeTimeBlock>[1], now = habitNow) => writeTimeBlock(INITIAL_GENERATION, mutation, db, now);
  const block = await mutate({ kind: 'create', draft });
  const wrong = await mutate({ kind: 'create', draft: { ...draft, association: { kind: 'habit', id: habit.id } } });
  const run = (await operate({ kind: 'start', id: routine.id, revision: routine.revision, nominalDate: habitDay,
    block: { id: block.id, revision: block.revision } })).run!;
  const timing = new TimerCoordinator().forWorkspace(INITIAL_GENERATION);
  const first = { kind: 'routine-step', runId: run.id, stepId: 'one' } as const;
  await assert.rejects(timing.startMeasured(first, null, false, habitNow, wrong), /unavailable/);
  const active = (await timing.startMeasured(first, null, false, habitNow, block)).activeTimer!;
  assert.equal(active.blockId, block.id);
  const moved = await mutate({ kind: 'schedule', id: block.id, revision: block.revision, startMinute: 730, endMinute: 790 }, habitNow + 1000);
  assert.equal((await readWorkspaceSnapshot(db)).activeTimer?.blockId, block.id);
  const done = (await step(run, 'complete', 'one', undefined, habitNow + 65_000)).run!;
  const second = { ...first, stepId: 'two' } as const;
  await assert.rejects(timing.startMeasured(second, null, false, habitNow + 70_000, block), /changed/);
  await timing.startMeasured(second, null, false, habitNow + 70_000, moved);
  const duplicate = await mutate({ kind: 'duplicate', id: block.id, revision: moved.revision, draft }, habitNow + 75_000);
  const deleted = await mutate({ kind: 'delete', id: block.id, revision: moved.revision }, habitNow + 80_000);
  assert.equal((await readWorkspaceSnapshot(db)).activeTimer, null);
  const restored = await mutate({ kind: 'undo', id: block.id, revision: deleted.revision }, habitNow + 81_000);
  await step(done, 'complete', 'two', undefined, habitNow + 82_000);
  const sessions = JSON.parse(await exportWorkspaceJSON(db)).measuredSessions;
  assert.deepEqual(sessions.map((item: { blockId: string }) => item.blockId), [block.id, block.id]);
  assert.equal(measuredBlockTime(restored, [...sessions, sessions[0]], null, habitNow).finalized, 75);
  assert.equal(measuredBlockTime(duplicate, sessions, null, habitNow).finalized, 0);
  assert.equal((await history(habit.id)).entries[0].value, 65);
  const relinked = await mutate({ kind: 'edit', id: block.id, revision: restored.revision,
    draft: { ...draft, association: { kind: 'habit', id: habit.id } } }, habitNow + 90_000);
  assert.equal(relinked.association?.kind, 'habit');
  const exact = await exportWorkspaceJSON(db);
  await replaceWorkspace({ kind: 'import', json: exact }, INITIAL_GENERATION, db);
  assert.deepEqual(JSON.parse(await exportWorkspaceJSON(db)).measuredSessions, sessions);
  await assert.rejects(mutate({ kind: 'delete', id: block.id, revision: relinked.revision }), /workspace changed/);
});

test('entity goal methods distinguish qualification, canonical time, weighted opportunities, and explicit run completion', async () => {
  const { db, write, create, start, step, operate, history } = routineHarness();
  setDefaultDbGetter(async () => db);
  const habit = (await write(durationHabit)).habit!;
  const flex = (await write({ ...durationHabit, metadata: { name: 'Weekly' }, configuration: {
    schedule: { kind: 'weekly', quota: 3 }, measurement: { kind: 'binary' },
  } })).habit!;
  const routine = await create();
  const links = { habitIds: [habit.id, flex.id], routineIds: [routine.id] };
  const add = async (record: Goal) => writeGoal(INITIAL_GENERATION, { kind: 'create', record }, db, habitNow);
  await add(linkedGoal('qualifies', 'habit-completions', links, 'days'));
  await add(linkedGoal('timed', 'habit-duration', links, 'minutes'));
  await add(linkedGoal('weekly', 'habit-consistency', links, '%'));
  await add(linkedGoal('runs', 'routine-completions', links, 'runs'));
  await add(linkedGoal('dated', 'habit-completions', links, 'days', { type: 'daily' }));
  await assert.rejects(add(linkedGoal('duplicates', 'habit-duration', { habitIds: [habit.id, habit.id] }, 'minutes')), /duplicate|association/i);
  const log = (value: number) => write({ kind: 'log', id: habit.id, date: habitDay, operationId: 'log-' + value, value }, habitNow + value * 1000);
  await log(30);
  assert.equal((await portableGoal(db, 'qualifies', habitNow + 31_000)).progress.value, 0);
  const empty = await portableGoal(db, 'weekly', habitNow + 31_000);
  assert.equal(empty.progress.unavailable, true);
  await log(60);
  const timer = new TimerCoordinator().forWorkspace(INITIAL_GENERATION);
  const started = (await timer.startMeasured({ kind: 'habit', habitId: habit.id }, null, false, habitNow + 70_000)).activeTimer!;
  await timer.stopTimer(habitNow + 100_000, started);
  assert.equal((await portableGoal(db, 'qualifies', habitNow + 101_000)).progress.value, 1);
  assert.equal((await portableGoal(db, 'timed', habitNow + 101_000)).progress.value, 0.5);
  const interrupted = await start(routine);
  await operate({ kind: 'end', id: interrupted.id, revision: interrupted.revision }, habitNow + 101_000);
  const second = await start(routine, habitDay, habitNow + 102_000);
  const complete = (await step(second, 'complete', 'one', undefined, habitNow + 103_000)).run!;
  assert.equal((await portableGoal(db, 'runs', habitNow + 103_000)).progress.value, 0);
  await operate({ kind: 'finish', id: complete.id, revision: complete.revision }, habitNow + 104_000);
  assert.equal((await portableGoal(db, 'runs', habitNow + 104_000)).progress.value, 1);
  const tomorrow = Date.parse('2024-02-29T12:00:00Z');
  await write({ kind: 'log', id: flex.id, date: '2024-02-29', operationId: 'weekly-check', value: 1 }, tomorrow);
  await write({ kind: 'skip', id: habit.id, date: '2024-03-01', skipped: true, revision: null }, Date.parse('2024-03-01T12:00:00Z'));
  const nextWeek = Date.parse('2024-03-04T12:00:00Z');
  const weekly = (await portableGoal(db, 'weekly', nextWeek)).progress;
  assert.deepEqual([weekly.completed, weekly.eligible, weekly.value], [2, 7, 2 / 7 * 100]);
  const entry = (await history(habit.id)).entries[0];
  await write({ kind: 'correct', id: habit.id, date: habitDay, operationId: 'remove', value: 0, revision: entry.revision }, nextWeek);
  const corrected = (await history(habit.id)).entries[0];
  await write({ kind: 'correct', id: habit.id, date: habitDay, operationId: 'restore-unknown', value: 70, revision: corrected.revision }, nextWeek);
  assert.equal((await history(habit.id)).entries[0].qualifiedAt, undefined);
  assert.equal((await portableGoal(db, 'qualifies', nextWeek)).progress.value, 2);
  const dated = (await portableGoal(db, 'dated', nextWeek)).goal;
  assert.deepEqual(dated.history?.map(({ value }) => value), [1, 1]);
});

test('overdue measured Focus, receipts and frozen goals commit or roll back together under competing closure', async () => {
  const { db, write, history, failNextWrite } = routineHarness();
  setDefaultDbGetter(async () => db);
  const habit = (await write({ ...durationHabit, configuration: { ...durationHabit.configuration, startDate: '2024-02-26' } })).habit!;
  const goal = linkedGoal('focus', 'habit-duration', { habitIds: [habit.id] }, 'minutes', { type: 'daily' });
  const qualifies = linkedGoal('focus-check', 'habit-completions', { habitIds: [habit.id] }, 'days', { type: 'daily' });
  const start = goalMidnight('2024-02-29', goalZone()) - 35 * 60_000;
  for (const record of [goal, qualifies]) await writeGoal(INITIAL_GENERATION, { kind: 'create', record }, db, start);
  const timer = new TimerCoordinator().forWorkspace(INITIAL_GENERATION);
  const owner = { kind: 'habit', habitId: habit.id } as const;
  await timer.runFocusAction({ type: 'select-measured', owner }, null, start);
  await timer.runFocusAction({ type: 'start', expectedTimer: null }, (await readWorkspaceSnapshot(db)).focus!.revision, start);
  const boundary = start + 35 * 60_000;
  failNextWrite('goals');
  await assert.rejects(reconcileGoals(INITIAL_GENERATION, boundary, db), /Injected/);
  assert.equal((await readWorkspaceSnapshot(db)).focus?.status, 'running');
  assert.equal((await history(habit.id)).entries.length, 0);
  await Promise.all([reconcileGoals(INITIAL_GENERATION, boundary, db), timer.reconcileFocusDeadline(boundary + 1000)]);
  const workspace = await readWorkspaceSnapshot(db);
  assert.equal(workspace.focus?.phase, 'break');
  assert.equal(workspace.activeTimer, null);
  assert.deepEqual(workspace.data.goals.map((record) => record.history?.map(({ value }) => value)), [[25], [1]]);
  assert.equal(JSON.parse(await exportWorkspaceJSON(db)).measuredSessions.length, 1);
});

test('a replayed habit receipt still invalidates other tabs when its transaction settles measured Focus and closes goals', async () => {
  const { db, write } = routineHarness();
  setDefaultDbGetter(async () => db);
  const habit = (await write({ ...durationHabit, configuration: { ...durationHabit.configuration, startDate: '2024-02-26' } })).habit!;
  const boundary = goalMidnight('2024-02-29', goalZone());
  const start = boundary - 35 * 60_000;
  const log = { kind: 'log', id: habit.id, date: new Date(start).toISOString().slice(0, 10),
    operationId: 'replayed-habit-receipt', value: 30 } as const;
  await write(log, start);
  const goal = linkedGoal('retry-focus', 'habit-duration', { habitIds: [habit.id] }, 'minutes', { type: 'daily' });
  await writeGoal(INITIAL_GENERATION, { kind: 'create', record: goal }, db, start);
  const timer = new TimerCoordinator().forWorkspace(INITIAL_GENERATION);
  const owner = { kind: 'habit', habitId: habit.id } as const;
  await timer.runFocusAction({ type: 'select-measured', owner }, null, start);
  await timer.runFocusAction({ type: 'start', expectedTimer: null }, (await readWorkspaceSnapshot(db)).focus!.revision, start);

  const previous = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  const notices: string[][] = [];
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: {
    setItem: (key: string, value: string) => { notices.push([key, value]); },
  } });
  try {
    await write(log, boundary);
    const settled = await readWorkspaceSnapshot(db);
    assert.equal(settled.activeTimer, null);
    assert.equal(settled.data.goals[0].history?.[0].value, 25);
    assert.equal(notices.length, 1);
    assert.equal(notices[0][0], 'daymark_active_task_timer');
    assert.ok(notices[0][1].startsWith('habits:'));
    await write(log, boundary + 1);
    assert.equal(notices.length, 1);
  } finally {
    if (previous) Object.defineProperty(globalThis, 'localStorage', previous);
    else Reflect.deleteProperty(globalThis, 'localStorage');
  }
});

test('habit and routine deletion detach plans and goals atomically, and undo preserves intervening planner edits', async () => {
  const { db, write, create, operate, failNextWrite } = routineHarness();
  setDefaultDbGetter(async () => db);
  const habit = (await write(durationHabit)).habit!;
  const routine = await create();
  const planner = (operation: Parameters<typeof writeTimeBlock>[1], now = habitNow) => writeTimeBlock(INITIAL_GENERATION, operation, db, now);
  const start = { localDate: habitDay, startMinute: 540, endMinute: 570, notes: 'Saved notes' };
  const habitDraft = { ...start, type: 'personal', association: { kind: 'habit', id: habit.id } } as const;
  const habitBlock = await planner({ kind: 'create', draft: habitDraft });
  const routineBlock = await planner({ kind: 'create', draft: { ...start, type: 'activity',
    startMinute: 570, endMinute: 600, association: { kind: 'routine', id: routine.id } } });
  const capacity = measureSchedule([habitBlock, routineBlock], [{ startMinute: 540, endMinute: 630 }]);
  assert.deepEqual([capacity.occupied, capacity.general, capacity.calendarReserved, capacity.free, capacity.overlapping], [60, 30, 30, 30, 0]);
  const links = { habitIds: [habit.id], routineIds: [routine.id] };
  const goal = linkedGoal('links', 'habit-duration', links, 'minutes');
  await writeGoal(INITIAL_GENERATION, { kind: 'create', record: goal }, db, habitNow);
  const coordinator = new TimerCoordinator().forWorkspace(INITIAL_GENERATION);
  const owner = { kind: 'habit', habitId: habit.id } as const;
  await coordinator.startMeasured(owner, null, false, habitNow, habitBlock);
  const removing = { kind: 'delete', confirmed: true, id: habit.id, revision: habit.revision } as const;
  failNextWrite('goals');
  await assert.rejects(write(removing, habitNow + 10_000), /Injected/);
  assert.equal((await readWorkspaceSnapshot(db)).activeTimer?.blockId, habitBlock.id);
  assert.equal((await db.getAll('measuredSessions')).length, 0);
  const { deletion } = await write(removing, habitNow + 20_000);
  const detached = (await db.getAll('timeBlocks')).find(({ id }) => id === habitBlock.id)!;
  assert.equal(detached.association, undefined);
  assert.equal(detached.title, 'Read');
  assert.equal(detached.notes, 'Saved notes');
  assert.equal((await db.getAll('measuredSessions'))[0].blockId, habitBlock.id);
  assert.equal((await readWorkspaceSnapshot(db)).activeTimer, null);
  assert.deepEqual((await db.getAll('goals'))[0].associations?.habitIds, []);
  await planner({ kind: 'schedule', id: habitBlock.id, revision: detached.revision, startMinute: 615, endMinute: 645 }, habitNow + 22_000);
  await write({ kind: 'undo-delete', deletion: deletion! }, habitNow + 23_000);
  assert.equal((await db.getAll('timeBlocks')).find(({ id }) => id === habitBlock.id)?.association, undefined);
  assert.deepEqual((await db.getAll('goals'))[0].associations?.habitIds, [habit.id]);
  const removal = await operate({ kind: 'delete', id: routine.id, revision: routine.revision, confirmed: true }, habitNow + 24_000);
  assert.equal((await db.getAll('timeBlocks')).find(({ id }) => id === routineBlock.id)?.association, undefined);
  assert.deepEqual((await db.getAll('goals'))[0].associations?.routineIds, []);
  await operate({ kind: 'undo-delete', deletion: removal.deletion! }, habitNow + 25_000);
  assert.deepEqual((await db.getAll('timeBlocks')).find(({ id }) => id === routineBlock.id)?.association, routineBlock.association);
  const backup = JSON.parse(await exportWorkspaceJSON(db));
  backup.timeBlocks.find(({ id }: { id: string }) => id === routineBlock.id).association.id = 'missing-live-routine';
  await assert.rejects(replaceWorkspace({ kind: 'import', json: JSON.stringify(backup) }, INITIAL_GENERATION, db), /routine|association/i);
  assert.equal((await readWorkspaceSnapshot(db)).generation, INITIAL_GENERATION);
});

test('measured goal time clips one canonical session across periods independently of the habit and planner dates', async () => {
  const { db, write } = routineHarness();
  setDefaultDbGetter(async () => db);
  const habit = (await write({ ...durationHabit, timezone: 'Pacific/Auckland' })).habit!;
  const boundary = goalMidnight('2024-03-01', goalZone());
  const record = linkedGoal('midnight', 'habit-duration', { habitIds: [habit.id] }, 'minutes', { type: 'daily' });
  await writeGoal(INITIAL_GENERATION, { kind: 'create', record }, db, boundary - 60_000);
  const block = await writeTimeBlock(INITIAL_GENERATION, { kind: 'create', draft: { type: 'activity', localDate: '2024-03-02',
    startMinute: 600, endMinute: 630, association: { kind: 'habit', id: habit.id } } }, db, boundary - 50_000);
  const timer = new TimerCoordinator().forWorkspace(INITIAL_GENERATION);
  const active = (await timer.startMeasured({ kind: 'habit', habitId: habit.id }, null, false, boundary - 30_000, block)).activeTimer!;
  await timer.stopTimer(boundary + 45_000, active);
  const current = await portableGoal(db, 'midnight', boundary + 46_000);
  assert.deepEqual(current.goal.history?.map(({ value }) => value), [0.5]);
  assert.equal(current.progress.value, 0.75);
  const sessions = await db.getAll('measuredSessions');
  assert.equal(measuredBlockTime(block, sessions, null, boundary).onDate, 0);
  assert.equal(measuredBlockTime(block, sessions, null, boundary).actual, 75);
});

test('goal associations combine project, direct and nominal series links, then apply exclusions', async () => {
  const { db } = database();
  setDefaultDbGetter(async () => db);
  const day = goalDay('2028-03-01');
  const completedAt = stamp(day + 60_000);
  const task = { ...custom, completed: true, completedAt, projectId: legacyProject.id };
  const recurrence = { frequency: 'daily', missed: 'keep' };
  await replaceWorkspace({ kind: 'import', json: JSON.stringify({
    projects: [legacyProject], tasks: [
      { ...task, id: 'both', archived: true }, { ...task, id: 'excluded' }, { ...task, id: 'legacy', completedAt: undefined },
      { ...task, id: 'skipped', recurrenceSkipped: true },
      { ...task, id: 'due-not-completion', dueDate: '2028-03-01', completedAt: stamp(day - 1000) },
      { ...task, id: 'old', projectId: undefined, recurrenceSeriesId: 'series', recurrence, dueDate: '2028-02-29' },
      { ...task, id: 'nominal', projectId: undefined, recurrenceSeriesId: 'series', recurrence, dueDate: '2028-03-01' },
    ],
  }) }, INITIAL_GENERATION, db);
  const { generation } = await readWorkspaceSnapshot(db);
  await writeGoal(generation, { kind: 'create', record: goalFixture({ associations: {
    taskIds: ['both'], projectIds: [legacyProject.id], series: [{ id: 'series', from: '2028-03-01' }], excludedTaskIds: ['excluded'],
  } }) }, db, day + 120_000);
  const c = new TimerCoordinator().forWorkspace(generation);
  assert.equal((await resolvedGoal(db)).progress.value, 2);
  await c.mutateTasks([{ id: 'nominal', patch: () => ({ dueDate: '2028-03-02' }) }], [], day + 125_000);
  assert.equal((await resolvedGoal(db)).progress.value, 2);
  await c.mutateTasks([{ id: 'nominal', patch: () => ({ completed: false, completedAt: undefined }) }], [], day + 126_000);
  assert.equal((await resolvedGoal(db)).progress.value, 1);
  const { goal } = await resolvedGoal(db);
  const percent = { ...goal, id: 'percent', type: 'long-term', unit: '%', targetCount: 100, tracking: { method: 'completion-percent' } } as const;
  await writeGoal(generation, { kind: 'create', record: { ...percent, period: undefined } }, db, day + 127_000);
  const ratio = (await resolvedGoal(db, 'percent')).progress;
  assert.equal(ratio.completed, 3, 'undated complete tasks remain eligible in an unbounded long-term goal');
  assert.equal(ratio.eligible, 4);
  assert.equal(ratio.value, 75);
  const empty = { ...percent, id: 'empty', period: undefined, associations: undefined };
  await writeGoal(generation, { kind: 'create', record: empty }, db, day + 128_000);
  assert.equal((await resolvedGoal(db, 'empty')).progress.value, 0);
});

test('task associations protect occurrences and task undo merges links without reverting unrelated goal edits', async () => {
  const { db } = database();
  setDefaultDbGetter(async () => db);
  const today = '2028-03-01';
  const now = goalDay(today) + 120_000;
  await replaceWorkspace({ kind: 'import', json: JSON.stringify({ tasks: [{ ...custom, dueDate: '2028-02-29',
    recurrenceSeriesId: 'series', recurrence: { frequency: 'daily', missed: 'skip' } }] }) }, INITIAL_GENERATION, db);
  const { generation } = await readWorkspaceSnapshot(db);
  await writeGoal(generation, { kind: 'create', record: goalFixture({ associations: {
    taskIds: ['custom'], projectIds: [], series: [{ id: 'series', from: '2028-02-29' }], excludedTaskIds: ['custom'],
  } }) }, db, now);
  const c = new TimerCoordinator().forWorkspace(generation);
  await c.mutateTasks((tasks, series, slots, focus, _active, protectedTasks) =>
    planSeries(tasks, series, slots, today, stamp(now), focus?.taskId, protectedTasks).plan, [], now);
  assert.equal((await readWorkspaceSnapshot(db)).data.tasks.find(({ id }) => id === 'custom')!.recurrenceSkipped, undefined);
  const detachment = { taskId: 'custom', token: 'undo-one' };
  const removed = await c.mutateTasks((_tasks, _series, slots) => ({
    changes: [{ id: 'custom', patch: () => null }], detachTimeBlocks: detachment,
    slots: slots.filter((slot) => slot.taskId === 'custom').map((slot) => ({ ...slot, taskId: undefined, deleted: detachment.token })),
  }), [], now + 1);
  const { goal } = await resolvedGoal(db);
  assert.deepEqual(goal.associations?.taskIds, []);
  assert.deepEqual(goal.associations?.excludedTaskIds, []);
  await writeGoal(generation, { kind: 'configure', record: { ...goal, title: 'Independent rename' } }, db, now + 2);
  await c.mutateTasks((_tasks, _series, slots) => ({
    changes: [], additions: removed.deletedTasks, restoreTimeBlocks: detachment,
    slots: slots.filter((slot) => slot.deleted === detachment.token).map((slot) => ({ ...slot, taskId: 'custom', deleted: undefined })),
  }), [], now + 3);
  const restored = (await resolvedGoal(db)).goal;
  assert.equal(restored.title, 'Independent rename');
  assert.deepEqual(restored.associations?.taskIds, ['custom']);
  assert.deepEqual(restored.associations?.excludedTaskIds, ['custom']);
  assert.deepEqual(restored.linkUndo, []);
});

test('project deletion and undo update goal references with the project cleanup transaction', async () => {
  const { db, failNextWrite } = database();
  const now = Date.now();
  await replaceWorkspace({ kind: 'import', json: JSON.stringify({ projects: [legacyProject], tasks: [
    { ...custom, projectId: legacyProject.id, completed: true, completedAt: stamp(now - 60_000) },
    { ...custom, id: 'only-project', projectId: legacyProject.id, completed: true, completedAt: stamp(now - 120_000) },
  ] }) }, INITIAL_GENERATION, db);
  const { generation } = await readWorkspaceSnapshot(db);
  await writeGoal(generation, { kind: 'create', record: goalFixture({ type: 'long-term', associations: {
    taskIds: ['custom'], projectIds: [legacyProject.id], series: [], excludedTaskIds: [],
  } }) }, db, now);
  const archived = (await writeProject(generation, { kind: 'archive', id: legacyProject.id }, db)).project!;
  assert.equal((await resolvedGoal(db)).progress.value, 2);
  failNextWrite('goals');
  const operation = { kind: 'delete', id: archived.id, expected: archived } as const;
  await assert.rejects(writeProject(generation, operation, db), /Injected/);
  assert.equal((await resolvedGoal(db)).progress.value, 2);
  const { deletion } = await writeProject(generation, operation, db);
  assert.equal((await resolvedGoal(db)).progress.value, 1);
  const detached = (await resolvedGoal(db)).goal;
  assert.deepEqual(detached.associations?.projectIds, []);
  await writeGoal(generation, { kind: 'configure', record: { ...detached, title: 'Separate edit' } }, db, now + 1000);
  await writeProject(generation, { kind: 'undo', deletion: deletion! }, db);
  const restored = await resolvedGoal(db);
  assert.equal(restored.goal.title, 'Separate edit');
  assert.equal(restored.progress.value, 2);
});

test('concurrent closure freezes task credit before reopening and rolls back with a failed reassignment', async () => {
  const { db, failNextWrite } = database();
  setDefaultDbGetter(async () => db);
  const start = goalDay('2028-03-01');
  const end = goalDay('2028-03-02');
  await replaceWorkspace({ kind: 'import', json: JSON.stringify({
    projects: [legacyProject], tasks: [{ ...custom, projectId: legacyProject.id, completed: true, completedAt: stamp(end - 1000) }],
  }) }, INITIAL_GENERATION, db);
  const { generation } = await readWorkspaceSnapshot(db);
  const goal = goalFixture({ associations: { taskIds: [], projectIds: [legacyProject.id], series: [], excludedTaskIds: [] } });
  await writeGoal(generation, { kind: 'create', record: goal }, db, start + 2000);
  const c = new TimerCoordinator().forWorkspace(generation);
  failNextWrite('tasks');
  await assert.rejects(c.mutateTasks([{ id: 'custom', patch: () => ({ projectId: undefined }) }], [], end + 1000), /Injected/);
  assert.equal((await resolvedGoal(db)).goal.history, undefined);
  await Promise.all([
    c.mutateTasks([{ id: 'custom', patch: () => ({ completed: false, completedAt: undefined, projectId: undefined }) }], [], end + 1000),
    reconcileGoals(generation, end + 1000, db),
  ]);
  const closed = (await resolvedGoal(db)).goal;
  assert.equal(closed.history?.length, 1);
  assert.equal(closed.history?.[0].value, 1);
  assert.equal((await resolvedGoal(db)).progress.value, 0);
  await assert.rejects(writeGoal(generation, { kind: 'configure', record: goal }, db, end + 1001), /changed/);
});

test('a running Focus segment closes a goal period exactly once and subsequent finalization and reset do not rewrite it', async () => {
  const { db } = database();
  setDefaultDbGetter(async () => db);
  const boundary = goalDay('2028-03-02');
  const start = boundary - 20 * 60_000;
  await replaceWorkspace({ kind: 'import', json: JSON.stringify({
    tasks: [{ ...custom, totalTrackedSeconds: 1200, timerSessions: [
      { id: 'attributed', blockId: 'old-block', startTime: stamp(start - 120_000), durationSeconds: 120 },
      { id: 'ordinary', startTime: stamp(start - 180_000), durationSeconds: 60 },
    ] }],
  }) }, INITIAL_GENERATION, db);
  const { generation } = await readWorkspaceSnapshot(db);
  const c = new TimerCoordinator().forWorkspace(generation);
  await writeGoal(generation, { kind: 'create', record: goalFixture({ unit: 'minutes', tracking: { method: 'tracked-time' },
    associations: { taskIds: ['custom'], projectIds: [], series: [], excludedTaskIds: [] },
  }) }, db, start);
  await c.runFocusAction({ type: 'select', taskId: 'custom' }, null, start);
  let focus = (await readWorkspaceSnapshot(db)).focus!;
  await c.runFocusAction({ type: 'start' }, focus.revision, start);
  await reconcileGoals(generation, boundary + 1000, db);
  const frozen = (await resolvedGoal(db)).goal.history!;
  assert.equal(frozen[0].value, 23, 'twenty running minutes plus three recorded minutes; no undated aggregate');
  assert.equal((await resolvedGoal(db)).progress.value, 0);
  focus = (await readWorkspaceSnapshot(db)).focus!;
  await c.reconcileFocusDeadline(focus.deadline! + 60_000);
  assert.equal((await resolvedGoal(db)).progress.value, 5);
  focus = (await readWorkspaceSnapshot(db)).focus!;
  await c.runFocusAction({ type: 'start' }, focus.revision, boundary + 6 * 60_000);
  assert.equal((await readWorkspaceSnapshot(db)).activeTimer, null);
  const reset = await c.resetTimer('custom', boundary + 7 * 60_000);
  assert.equal((await resolvedGoal(db)).progress.value, 0);
  await c.undoReset(reset.history!);
  assert.equal((await resolvedGoal(db)).progress.value, 5);
  assert.deepEqual((await resolvedGoal(db)).goal.history, frozen);
});

test('legacy manual history is retained, pending method and cadence changes apply once, and recovery preserves frozen results', async () => {
  const { db } = database();
  const firstDay = goalDay('2028-02-29');
  const boundary = goalDay('2028-03-01');
  await replaceWorkspace({ kind: 'import', json: JSON.stringify({ tasks: [custom], goals: [legacyGoal] }) }, INITIAL_GENERATION, db);
  const { generation } = await readWorkspaceSnapshot(db);
  await reconcileGoals(generation, firstDay + 1000, db);
  const old = (await resolvedGoal(db, legacyGoal.id)).goal;
  const proposed = { ...old, type: 'weekly', unit: 'minutes', tracking: { method: 'tracked-time' }, targetCount: 45, weekStart: 1,
    associations: { taskIds: ['custom'], projectIds: [], series: [], excludedTaskIds: [] },
  } as const;
  const staged = (await writeGoal(generation, { kind: 'configure', record: { ...proposed, associations: {
    taskIds: ['custom'], projectIds: [], series: [], excludedTaskIds: [],
  } } }, db, firstDay + 2000))!;
  assert.equal(staged.currentCount, legacyGoal.currentCount);
  assert.equal(staged.targetCount, legacyGoal.targetCount);
  assert.equal(staged.pending?.effectiveAt, boundary);
  const cancelled = (await writeGoal(generation, { kind: 'configure', record: staged, cancelPending: true }, db, firstDay + 3000))!;
  assert.equal(cancelled.pending, undefined);
  await writeGoal(generation, { kind: 'configure', record: { ...cancelled, type: 'weekly', tracking: { method: 'tracked-time' },
    unit: 'minutes', targetCount: 45, weekStart: 1 } }, db, firstDay + 4000);
  await Promise.all([reconcileGoals(generation, boundary + 1000, db), reconcileGoals(generation, boundary + 1000, db)]);
  const active = (await resolvedGoal(db, legacyGoal.id)).goal;
  assert.equal(active.type, 'weekly');
  assert.equal(active.period?.start, boundary, 'configuration cannot retroactively pick up work from the prior period');
  assert.equal(active.pending, undefined);
  assert.deepEqual(active.history?.map(({ value, achieved, configuration }) => [value, achieved, configuration.tracking?.method]), [[4, true, 'manual']]);
  const exact = await exportWorkspaceJSON(db);
  const snapshot = await createSafetySnapshot('manual', db);
  await replaceWorkspace({ kind: 'reset' }, generation, db);
  const reset = await readWorkspaceSnapshot(db);
  await assert.rejects(writeGoal(generation, { kind: 'configure', record: active }, db, boundary + 2000), /workspace changed/);
  await replaceWorkspace({ kind: 'restore', id: snapshot.id }, reset.generation, db);
  const restored = await readWorkspaceSnapshot(db);
  assert.deepEqual(restored.data.goals[0].history, active.history);
  await replaceWorkspace({ kind: 'import', json: exact }, restored.generation, db);
  const imported = await readWorkspaceSnapshot(db);
  const malformed = JSON.parse(exact);
  malformed.goals[0].history.push(malformed.goals[0].history[0]);
  await assert.rejects(replaceWorkspace({ kind: 'import', json: JSON.stringify(malformed) }, imported.generation, db), /duplicate goal summary/);
  malformed.goals[0].history.pop();
  malformed.goals[0].associations.taskIds.push('missing');
  await assert.rejects(replaceWorkspace({ kind: 'import', json: JSON.stringify(malformed) }, imported.generation, db), /missing task/);
  assert.equal((await readWorkspaceSnapshot(db)).generation, imported.generation);
});

test('zone-pinned windows span local DST, skip empty years and preserve long-term method-switch summaries', async () => {
  const zone = 'America/New_York';
  const spring = makeGoalPeriod(goalFixture(), Date.parse('2028-03-12T12:00:00Z'), zone, 1);
  const autumn = makeGoalPeriod(goalFixture(), Date.parse('2028-11-05T12:00:00Z'), zone, 1);
  assert.equal(spring.end! - spring.start!, 23 * 3600_000);
  assert.equal(autumn.end! - autumn.start!, 25 * 3600_000);
  const weekly = goalFixture({ type: 'weekly', weekStart: 0 });
  assert.equal(makeGoalPeriod(weekly, Date.parse('2028-03-13T12:00:00Z'), zone, 1).localStart, '2028-03-12');
  const { db } = database();
  await replaceWorkspace({ kind: 'import', json: JSON.stringify({ tasks: [{ ...custom, completed: true }] }) }, INITIAL_GENERATION, db);
  const { generation } = await readWorkspaceSnapshot(db);
  const now = goalDay('2028-03-01') + 120_000;
  await writeGoal(generation, { kind: 'create', record: goalFixture({ type: 'daily', startDate: '2028-04-01',
    tracking: { method: 'manual' } }) }, db, now);
  const future = (await resolvedGoal(db)).goal;
  assert.equal(future.period?.localStart, '2028-04-01');
  await assert.rejects(writeGoal(generation, { kind: 'increment', id: future.id, periodStart: future.periodStart, delta: 1 }, db, now), /no longer/);
  await reconcileGoals(generation, goalDay('2035-01-01'), db);
  const caught = (await resolvedGoal(db)).goal;
  assert.equal(caught.period?.localStart, '2035-01-01');
  assert.equal(caught.history, undefined);
  const long = (await writeGoal(generation, { kind: 'create', record: goalFixture({
    id: 'long', type: 'long-term', targetCount: 100, unit: '%', tracking: { method: 'completion-percent' },
    associations: { taskIds: ['custom'], projectIds: [], series: [], excludedTaskIds: [] },
  }) }, db, now))!;
  const switched = (await writeGoal(generation, { kind: 'configure', record: {
    ...long, tracking: { method: 'manual' }, unit: 'items', targetCount: 4,
  } }, db, now + 1000))!;
  assert.equal(switched.currentCount, 0);
  assert.equal(switched.history?.[0].value, 100);
  assert.equal(switched.history?.[0].reason, 'configuration-change');
  assert.equal(switched.history?.[0].eligible, 1);
});

test('bounded catch-up retains every meaningful day of a long recorded interval', async () => {
  const { db } = database();
  const start = goalDay('2028-01-01');
  const end = goalDay('2028-06-01');
  const seconds = (end - start) / 1000;
  await replaceWorkspace({ kind: 'import', json: JSON.stringify({ tasks: [{ ...custom, timerSessions: [
    { id: 'long-session', startTime: stamp(start), endTime: stamp(end), durationSeconds: seconds },
  ] }] }) }, INITIAL_GENERATION, db);
  const { generation } = await readWorkspaceSnapshot(db);
  await writeGoal(generation, { kind: 'create', record: goalFixture({ periodStart: '2028-01-01',
    unit: 'hours', tracking: { method: 'tracked-time' },
    associations: { taskIds: ['custom'], projectIds: [], series: [], excludedTaskIds: [] },
  }) }, db, start);
  await reconcileGoals(generation, end, db);
  assert.equal((await resolvedGoal(db)).goal.history?.length, 128);
  await reconcileGoals(generation, end, db);
  const { goal, progress } = await resolvedGoal(db);
  assert.equal(goal.history?.length, 152);
  assert.equal(new Set(goal.history?.map(({ period }) => period.id)).size, 152);
  assert.equal(goal.history?.reduce((sum, row) => sum + row.value * 3600, 0), seconds);
  assert.equal(progress.value, 0);
});

test('an expired goal cannot reopen the same closed period, and extending its deadline keeps the earlier result', async () => {
  const { db } = database();
  const start = goalDay('2028-03-01');
  const end = goalDay('2028-03-02');
  await replaceWorkspace({ kind: 'import', json: backup() }, INITIAL_GENERATION, db);
  const { generation } = await readWorkspaceSnapshot(db);
  await writeGoal(generation, { kind: 'create', record: goalFixture({
    type: 'long-term', deadline: '2028-03-01', tracking: { method: 'manual' }, currentCount: 3,
  }) }, db, start);
  await reconcileGoals(generation, end + 1000, db);
  const closed = (await resolvedGoal(db)).goal;
  assert.ok(closed.period?.closed);
  assert.equal(closed.history?.[0].value, 3);
  await assert.rejects(writeGoal(generation, { kind: 'configure', record: { ...closed, targetCount: 8 } }, db, end + 2000), /future deadline/);
  const newPeriod = (await writeGoal(generation, { kind: 'configure', record: {
    ...closed, deadline: undefined, targetCount: 8,
  } }, db, end + 2000))!;
  assert.equal(newPeriod.period?.start, end + 2000);
  assert.equal(newPeriod.currentCount, 0);
  assert.deepEqual(newPeriod.history, closed.history);
});

test('a queued task completion uses the same transaction clock as period closure', async (t) => {
  const { db } = database();
  setDefaultDbGetter(async () => db);
  const boundary = goalDay('2028-03-02');
  let clock = boundary - 2000;
  t.mock.method(Date, 'now', () => clock);
  await replaceWorkspace({ kind: 'import', json: backup() }, INITIAL_GENERATION, db);
  const { generation } = await readWorkspaceSnapshot(db);
  await writeGoal(generation, { kind: 'create', record: goalFixture({
    associations: { taskIds: ['custom'], projectIds: [], series: [], excludedTaskIds: [] },
  }) }, db);
  const release = Promise.withResolvers<void>();
  const c = new TimerCoordinator({ async request(_key, action) { await release.promise; return action(); } }).forWorkspace(generation);
  const pending = c.mutateTasks((_tasks, _series, _slots, _focus, _active, _protected, at) => ({
    changes: [{ id: 'custom', patch: () => ({ completed: true, completedAt: stamp(at) }) }],
  }));
  clock = boundary + 2000;
  release.resolve();
  await pending;
  const { goal, progress } = await resolvedGoal(db);
  assert.equal(goal.history, undefined);
  assert.equal(goal.period?.start, boundary);
  assert.equal(progress.value, 1);
});

test('project milestones edit, reorder, complete, reopen and undo without touching tasks or project status', async () => {
  const { db } = database();
  const now = goalDay('2028-03-01');
  await replaceWorkspace({ kind: 'import', json: JSON.stringify({ projects: [legacyProject],
    tasks: [{ ...custom, projectId: legacyProject.id }],
  }) }, INITIAL_GENERATION, db);
  const original = await readWorkspaceSnapshot(db);
  const { generation } = original;
  const project = async () => (await readWorkspaceSnapshot(db)).data.projects[0];
  await writeMilestones(generation, 'project', await project(), { kind: 'create', fields: { title: 'Plan', deadline: '2028-03-15' } }, db, now);
  await writeMilestones(generation, 'project', await project(), { kind: 'create', fields: { title: 'Deliver' } }, db, now + 1000);
  const [plan, delivery] = (await project()).milestones!;
  await writeMilestones(generation, 'project', await project(), {
    kind: 'edit', id: plan.id, fields: { title: 'Draft plan', description: 'Updated', deadline: undefined },
  }, db, now + 2000);
  await writeMilestones(generation, 'project', await project(), { kind: 'move', id: delivery.id, direction: -1 }, db, now + 3000);
  assert.deepEqual((await project()).milestones!.map(({ title, order }) => [title, order]), [['Deliver', 0], ['Draft plan', 1]]);
  assert.equal((await project()).milestones![1].deadline, undefined);
  for (const id of [plan.id, delivery.id]) {
    await writeMilestones(generation, 'project', await project(), { kind: 'complete', id, completed: true }, db, now + 4000);
  }
  assert.equal((await project()).status, undefined);
  assert.equal((await project()).milestones![0].completedAt, stamp(now + 4000));
  const { deleted } = await writeMilestones(generation, 'project', await project(), { kind: 'delete', id: delivery.id }, db, now + 5000);
  assert.equal((await project()).milestones?.length, 1);
  await writeMilestones(generation, 'project', await project(), { kind: 'undo', deleted: deleted! }, db, now + 6000);
  assert.equal((await project()).milestones![0].id, delivery.id);
  assert.equal((await project()).milestones![0].completedAt, stamp(now + 4000));
  await writeMilestones(generation, 'project', await project(), { kind: 'complete', id: delivery.id, completed: false }, db, now + 7000);
  assert.equal((await project()).milestones![0].completedAt, undefined);
  const current = await project();
  const completed = (await writeProject(generation, { kind: 'edit', record: { ...current, status: 'completed', milestones: [] } }, db)).project!;
  assert.equal(completed.milestones!.length, 2);
  assert.equal(completed.milestones![0].completed, false);
  const archived = (await writeProject(generation, { kind: 'archive', id: completed.id, revision: completed.revision }, db)).project!;
  await assert.rejects(writeMilestones(generation, 'project', archived, { kind: 'create', fields: { title: 'Blocked' } }, db), /Restore/);
  const restored = (await writeProject(generation, { kind: 'restore', id: archived.id, revision: archived.revision }, db)).project!;
  assert.deepEqual(restored.milestones, completed.milestones);
  assert.deepEqual((await readWorkspaceSnapshot(db)).data.tasks, original.data.tasks);
});

test('competing milestone edits and stale undo preserve the current owner and reject replaced workspaces', async () => {
  const { db } = database();
  const at = goalDay('2028-03-01');
  await replaceWorkspace({ kind: 'import', json: backup() }, INITIAL_GENERATION, db);
  const { generation } = await readWorkspaceSnapshot(db);
  const goal = (await writeGoal(generation, { kind: 'create', record: goalFixture({ type: 'long-term', tracking: { method: 'milestone-count' }, unit: 'milestones' }) }, db, at))!;
  await writeMilestones(generation, 'goal', goal, { kind: 'create', fields: { title: 'Initial' } }, db, at);
  const first = (await resolvedGoal(db)).goal;
  const id = first.milestones![0].id;
  const edited = await Promise.allSettled(['One', 'Two'].map((title) =>
    writeMilestones(generation, 'goal', first, { kind: 'edit', id, fields: { title, deadline: '2028-03-04' } }, db, at + 1000)));
  assert.equal(edited.filter(({ status }) => status === 'fulfilled').length, 1);
  const rejected = edited.find((row) => row.status === 'rejected');
  assert.match(rejected?.reason.message, /changed in another tab/);
  const updated = (await resolvedGoal(db)).goal;
  const deletion = await writeMilestones(generation, 'goal', updated, { kind: 'delete', id }, db, at + 2000);
  const after = (await resolvedGoal(db)).goal;
  await writeGoal(generation, { kind: 'configure', record: { ...after, title: 'Independent edit' } }, db, at + 3000);
  await assert.rejects(writeMilestones(generation, 'goal', { id: goal.id, revision: deletion.revision },
    { kind: 'undo', deleted: deletion.deleted! }, db, at + 4000), /changed in another tab/);
  assert.equal((await resolvedGoal(db)).goal.title, 'Independent edit');
  const latest = (await resolvedGoal(db)).goal;
  await replaceWorkspace({ kind: 'reset' }, generation, db);
  await assert.rejects(writeMilestones(generation, 'goal', latest, { kind: 'create', fields: { title: 'stale' } }, db), /workspace changed/);
});

test('milestone progress freezes before a boundary-crossing reopen and shares pending configuration semantics', async () => {
  const { db, failNextWrite } = database();
  const start = goalDay('2028-03-01');
  const boundary = goalDay('2028-03-02');
  await replaceWorkspace({ kind: 'import', json: backup() }, INITIAL_GENERATION, db);
  const { generation } = await readWorkspaceSnapshot(db);
  const original = (await writeGoal(generation, { kind: 'create', record: goalFixture({ tracking: { method: 'milestone-count' },
    unit: 'milestones', targetCount: 1,
  }) }, db, start))!;
  await writeMilestones(generation, 'goal', original, { kind: 'create', fields: { title: 'Milestone' } }, db, start + 1000);
  const seeded = (await resolvedGoal(db)).goal;
  const milestone = seeded.milestones![0].id;
  await writeMilestones(generation, 'goal', seeded, { kind: 'complete', id: milestone, completed: true }, db, boundary - 1000);
  const beforeBoundary = await resolvedGoal(db);
  assert.equal(beforeBoundary.progress.value, 1);
  assert.equal(beforeBoundary.goal.status, undefined);
  failNextWrite('goals');
  await assert.rejects(writeMilestones(generation, 'goal', beforeBoundary.goal, {
    kind: 'complete', id: milestone, completed: false,
  }, db, boundary), /Injected/);
  assert.deepEqual((await resolvedGoal(db)).goal, beforeBoundary.goal);
  await writeMilestones(generation, 'goal', beforeBoundary.goal, { kind: 'complete', id: milestone, completed: false }, db, boundary);
  let current = await resolvedGoal(db);
  assert.equal(current.progress.value, 0);
  assert.deepEqual(current.goal.history?.map((row) => [row.value, row.achieved, row.configuration.tracking?.method]),
    [[1, true, 'milestone-count']]);
  await writeMilestones(generation, 'goal', current.goal, { kind: 'complete', id: milestone, completed: true }, db, boundary + 5000);
  current = await resolvedGoal(db);
  assert.equal(current.progress.value, 1);
  const staged = await writeGoal(generation, { kind: 'configure', record: {
    ...current.goal, type: 'weekly', tracking: { method: 'manual' }, unit: 'items', targetCount: 10,
  } }, db, boundary + 6000);
  assert.equal(staged?.pending?.configuration.tracking?.method, 'manual');
  await reconcileGoals(generation, goalDay('2028-03-03'), db);
  const next = await resolvedGoal(db);
  assert.equal(next.goal.tracking?.method, 'manual');
  assert.equal(next.goal.milestones?.length, 1);
  assert.ok(next.goal.milestones?.[0].completed);
  assert.deepEqual(next.goal.history?.map(({ value }) => value), [1, 1]);
  assert.equal(next.progress.value, 0);
});

test('long-term milestone goals checkpoint prior progress and archive without changing underlying tasks', async () => {
  const { db } = database();
  const time = goalDay('2028-03-01');
  await replaceWorkspace({ kind: 'import', json: backup() }, INITIAL_GENERATION, db);
  const original = await readWorkspaceSnapshot(db);
  const { generation } = original;
  const goal = (await writeGoal(generation, { kind: 'create', record: goalFixture({ type: 'long-term', tracking: { method: 'milestone-count' },
    unit: 'milestones', targetCount: 1,
  }) }, db, time))!;
  await writeMilestones(generation, 'goal', goal, { kind: 'create', fields: { title: 'First milestone' } }, db, time);
  const first = (await resolvedGoal(db)).goal;
  await writeMilestones(generation, 'goal', first, { kind: 'complete', id: first.milestones![0].id, completed: true }, db, time + 1000);
  const ready = await resolvedGoal(db);
  const edited = (await writeGoal(generation, { kind: 'configure', record: {
    ...ready.goal, status: 'completed', tracking: { method: 'manual' }, targetCount: 5, unit: 'items',
  } }, db, time + 2000))!;
  assert.equal(edited.history?.[0].value, 1);
  assert.equal(edited.history?.[0].reason, 'configuration-change');
  assert.ok(edited.milestones?.[0].completed);
  const archived = (await writeGoal(generation, { kind: 'archive', id: edited.id, revision: edited.revision }, db, time + 3000))!;
  const restored = (await writeGoal(generation, { kind: 'restore', id: archived.id, revision: archived.revision }, db, time + 4000))!;
  assert.deepEqual(restored.history, edited.history);
  assert.deepEqual(restored.milestones, edited.milestones);
  await writeGoal(generation, { kind: 'delete', id: restored.id, expected: restored }, db, time + 5000);
  assert.deepEqual((await readWorkspaceSnapshot(db)).data.tasks, original.data.tasks);
});

test('project progress separates eligible tasks, known estimates, plans, recorded sessions and undated aggregates', async () => {
  const { db } = database();
  const time = goalDay('2028-03-01');
  await replaceWorkspace({ kind: 'import', json: JSON.stringify({ projects: [legacyProject], tasks: [
    { ...custom, duration: 30, projectId: legacyProject.id, totalTrackedSeconds: 900, timerSessions: [
      { id: 'regular', startTime: stamp(time), durationSeconds: 60 }, { id: 'attributed', blockId: 'old', startTime: stamp(time + 60_000), durationSeconds: 540 },
    ] },
    { id: 'archived', title: 'Archived', completed: true, archived: true, duration: 40, projectId: legacyProject.id,
      timerSessions: [{ id: 'regular', startTime: stamp(time), durationSeconds: 180 }] },
    { id: 'unknown', title: 'Unknown', projectId: legacyProject.id },
    { id: 'skip', title: 'Skipped', completed: true, recurrenceSkipped: true, duration: 70, projectId: legacyProject.id,
      timerSessions: [{ id: 'old-work', startTime: stamp(time), durationSeconds: 30 }] },
    { id: 'unlinked', title: 'Unlinked', duration: 80 },
  ] }) }, INITIAL_GENERATION, db);
  const { generation } = await readWorkspaceSnapshot(db);
  const block = await writeTimeBlock(generation, { kind: 'create', draft: { ...workBlock, startMinute: 480, endMinute: 540 } }, db);
  const { data } = await readWorkspaceSnapshot(db);
  const first = data.tasks.find(({ id }) => id === custom.id)!;
  const duplicate = { ...first, timerSessions: [...first.timerSessions!, first.timerSessions![0]] };
  const metrics = projectProgress(data.projects[0], [duplicate, ...data.tasks], [block, block]);
  assert.equal(metrics.total, 3);
  assert.equal(metrics.completed, 1);
  assert.equal(metrics.remaining, 2);
  assert.equal(metrics.percent, 33);
  assert.equal(metrics.estimatedSeconds, 4200);
  assert.equal(metrics.unknownEstimates, 1);
  assert.equal(metrics.remainingEstimatedSeconds, 900);
  assert.equal(metrics.unknownRemainingEstimates, 1);
  assert.equal(metrics.plannedSeconds, 3600);
  assert.equal(metrics.actualSeconds, 810);
  assert.equal(metrics.undatedSeconds, 300);
});

test('milestone metadata and layout preferences round-trip and invalid milestone backups preserve the current workspace', async () => {
  const { db } = database();
  const time = Date.now();
  const layout = [{ id: 'active-projects', visible: true, order: 2, colSpan: 6 },
    { id: 'personal-goals', visible: false, order: 1, colSpan: 3 }, { id: 'goal-progress-widget', visible: true, order: 0, colSpan: 9 }];
  await replaceWorkspace({ kind: 'import', json: JSON.stringify({
    projects: [legacyProject], tasks: [custom], settings: { overviewLayout: layout },
  }) }, INITIAL_GENERATION, db);
  const { generation } = await readWorkspaceSnapshot(db);
  await writeMilestones(generation, 'project', legacyProject, { kind: 'create', fields: {
    title: 'Milestone', deadline: '2028-03-01',
  } }, db, time);
  const goal = (await writeGoal(generation, { kind: 'create', record: goalFixture({
    type: 'long-term', tracking: { method: 'milestone-count' }, unit: 'milestones',
  }) }, db, time))!;
  await writeMilestones(generation, 'goal', goal, { kind: 'create', fields: { title: 'Trackable' } }, db, time);
  const original = await readWorkspaceSnapshot(db);
  const snapshot = await createSafetySnapshot('manual', db);
  const exact = await exportWorkspaceJSON(db);
  const raw = JSON.parse(exact);
  for (const alter of [
    (data: typeof raw) => data.projects[0].milestones.push(data.projects[0].milestones[0]),
    (data: typeof raw) => { data.goals[0].milestones[0].order = 9; },
    (data: typeof raw) => { data.goals[0].milestones[0].deadline = '2028-02-30'; },
    (data: typeof raw) => { data.goals[0].milestones[0].completed = true; },
    (data: typeof raw) => { data.goals[0].milestones[0].updatedAt = '2026-01-01'; },
    (data: typeof raw) => { data.goals[0].targetCount = 1.3; },
  ]) {
    const invalid = structuredClone(raw);
    alter(invalid);
    await assert.rejects(replaceWorkspace({ kind: 'import', json: JSON.stringify(invalid) }, generation, db), /milestone/i);
    assert.deepEqual((await readWorkspaceSnapshot(db)).data, original.data);
  }
  await replaceWorkspace({ kind: 'reset' }, generation, db);
  const reset = await readWorkspaceSnapshot(db);
  await replaceWorkspace({ kind: 'restore', id: snapshot.id }, reset.generation, db);
  const restored = await readWorkspaceSnapshot(db);
  assert.deepEqual(restored.data.projects[0].milestones, raw.projects[0].milestones);
  assert.deepEqual(restored.data.goals[0].milestones, raw.goals[0].milestones);
  assert.deepEqual(restored.data.settings.overviewLayout, layout);
  await replaceWorkspace({ kind: 'import', json: exact }, restored.generation, db);
  assert.deepEqual(JSON.parse(await exportWorkspaceJSON(db)).goals, raw.goals);
});

test('daily, weekly and monthly goals allocate one attributed session across their shared boundary', async () => {
  const { db } = database();
  setDefaultDbGetter(async () => db);
  const boundary = goalDay('2028-05-01'); // Monday and the first day of the month.
  const started = boundary - 61_250;
  const paused = boundary + 120_875;
  await replaceWorkspace({ kind: 'import', json: backup() }, INITIAL_GENERATION, db);
  const { generation } = await readWorkspaceSnapshot(db);
  const c = new TimerCoordinator().forWorkspace(generation);
  const block = await writeTimeBlock(generation, { kind: 'create', draft: { ...workBlock, localDate: '2028-04-30' } }, db);
  for (const type of ['daily', 'weekly', 'monthly'] as const) {
    await writeGoal(generation, { kind: 'create', record: goalFixture({ id: type, type, weekStart: 1, unit: 'minutes',
      tracking: { method: 'tracked-time' }, associations: { taskIds: ['custom'], projectIds: [], series: [], excludedTaskIds: [] },
    }) }, db, started);
  }
  const timer = (await c.startBlockTimer('custom', block.id, block.revision, null, false, started)).activeTimer!;
  await Promise.all([reconcileGoals(generation, boundary, db), c.pauseTimer(paused, timer)]);
  // 182 complete seconds in the original session. Its first 61 were earned before midnight.
  for (const type of ['daily', 'weekly', 'monthly'] as const) {
    const { goal, progress } = await resolvedGoal(db, type);
    assert.equal(goal.history?.length, 1);
    assert.equal(goal.history?.[0].period.end, boundary);
    assert.equal(goal.history?.[0].value, 61 / 60);
    assert.equal(progress.value, 121 / 60);
  }
  const pending = (await readWorkspaceSnapshot(db)).activeTimer;
  assert.equal(pending?.isRunning, false);
  assert.equal(pending?.blockId, block.id);
  assert.equal((await readWorkspaceSnapshot(db)).data.tasks[0].timerSessions![0].durationSeconds, 182);
  await c.resumeTimer(boundary + 200_000, pending!);
  await c.stopTimer(boundary + 260_000);
  const reset = await c.resetTimer('custom', boundary + 261_000);
  await c.startTimer('custom', boundary + 270_000);
  await c.stopTimer(boundary + 280_000);
  await c.undoReset(reset.history!);
  for (const type of ['daily', 'weekly', 'monthly'] as const) {
    const { goal, progress } = await resolvedGoal(db, type);
    assert.equal(goal.history?.[0].value, 61 / 60);
    assert.equal(progress.value, 191 / 60);
  }
  assert.deepEqual((await readWorkspaceSnapshot(db)).data.tasks[0].timerSessions?.map(({ blockId }) => blockId),
    [block.id, block.id, undefined]);
});

test('deleting and restoring a project during block Focus preserves the live segment and independent goal links', async () => {
  const { db } = database();
  setDefaultDbGetter(async () => db);
  const time = Date.now();
  await replaceWorkspace({ kind: 'import', json: JSON.stringify({ projects: [legacyProject], tasks: [{ ...custom, projectId: legacyProject.id }] }) }, INITIAL_GENERATION, db);
  const { generation } = await readWorkspaceSnapshot(db);
  const c = new TimerCoordinator().forWorkspace(generation);
  const block = await writeTimeBlock(generation, { kind: 'create', draft: workBlock }, db);
  const goal = (await writeGoal(generation, { kind: 'create', record: goalFixture({ type: 'long-term', unit: 'minutes',
    tracking: { method: 'tracked-time' }, associations: { taskIds: [custom.id], projectIds: [legacyProject.id], series: [], excludedTaskIds: [] },
  }) }, db, time))!;
  await c.runFocusAction({ type: 'select', taskId: custom.id, blockId: block.id, blockRevision: block.revision }, null, time);
  const focus = (await readWorkspaceSnapshot(db)).focus!;
  await c.runFocusAction({ type: 'start' }, focus.revision, time);
  const before = await readWorkspaceSnapshot(db);
  const { deletion } = await writeProject(generation, { kind: 'delete', id: legacyProject.id, expected: legacyProject }, db);
  const detached = await readWorkspaceSnapshot(db);
  assert.deepEqual(detached.activeTimer, before.activeTimer);
  assert.deepEqual(detached.focus, before.focus);
  assert.deepEqual(detached.data.timeBlocks, [block]);
  assert.equal(detached.data.tasks[0].id, custom.id);
  assert.deepEqual(detached.data.goals[0].associations?.taskIds, [custom.id]);
  assert.deepEqual(detached.data.goals[0].associations?.projectIds, []);
  await writeProject(generation, { kind: 'undo', deletion: deletion! }, db);
  await c.reconcileFocusDeadline(time + 26 * 60_000);
  const after = await readWorkspaceSnapshot(db);
  assert.equal(after.activeTimer, null);
  assert.equal(after.focus?.phase, 'break');
  assert.equal(after.data.tasks[0].timerSessions?.[0].blockId, block.id);
  assert.deepEqual(after.data.goals[0].associations, goal.associations);
  assert.equal((await resolvedGoal(db)).progress.value, 25);
});

test('month and year boundaries keep their pinned calendar after the device changes timezones', () => {
  const zone = 'America/New_York';
  const elsewhere = 'Asia/Tokyo';
  const before = Date.parse('2027-12-31T23:59:59Z');
  const boundary = Date.parse('2028-01-01T05:00:00Z');
  const goal = goalFixture({ type: 'monthly', unit: 'units', currentCount: 4, tracking: { method: 'manual' } });
  const december = makeGoalPeriod(goal, before, zone, 1);
  const record = { ...goal, period: december, periodStart: december.localStart! };
  assert.equal(december.end, boundary);
  assert.equal(advanceGoal(record, { tasks: [], slots: [] }, boundary - 1, 0, elsewhere), record);
  const january = advanceGoal(record, { tasks: [], slots: [] }, boundary, 0, elsewhere);
  assert.equal(january.period?.zone, zone);
  assert.equal(january.period?.start, boundary);
  assert.equal(january.period?.localEnd, '2028-02-01');
  assert.deepEqual(january.history?.map(({ period, value }) => [period.zone, period.weekStart, value]), [[zone, 1, 4]]);
  const february = advanceGoal(january, { tasks: [], slots: [] }, Date.parse('2028-02-29T22:00:00Z'), 0, elsewhere);
  assert.equal(february.period?.localStart, '2028-02-01');
  assert.equal(february.period?.localEnd, '2028-03-01');
  assert.equal(february.history?.length, 1);
});

test('goal closure caps an unsettled Focus segment when its deadline was before midnight', async () => {
  const { db } = database();
  setDefaultDbGetter(async () => db);
  const boundary = goalDay('2028-03-02');
  const start = boundary - 30 * 60_000;
  await replaceWorkspace({ kind: 'import', json: backup() }, INITIAL_GENERATION, db);
  const { generation } = await readWorkspaceSnapshot(db);
  const c = new TimerCoordinator().forWorkspace(generation);
  await writeGoal(generation, { kind: 'create', record: goalFixture({ unit: 'minutes', tracking: { method: 'tracked-time' },
    associations: { taskIds: ['custom'], projectIds: [], series: [], excludedTaskIds: [] },
  }) }, db, start);
  await c.runFocusAction({ type: 'select', taskId: 'custom' }, null, start);
  const ready = (await readWorkspaceSnapshot(db)).focus!;
  await c.runFocusAction({ type: 'start' }, ready.revision, start);
  await reconcileGoals(generation, boundary + 1000, db);
  const frozen = (await resolvedGoal(db)).goal.history!;
  assert.equal(frozen[0].value, 25);
  assert.equal((await readWorkspaceSnapshot(db)).data.tasks[0].timerSessions?.length, 0);
  await c.reconcileFocusDeadline(boundary + 2000);
  const recorded = await readWorkspaceSnapshot(db);
  assert.equal(recorded.data.tasks[0].timerSessions?.[0].durationSeconds, 1500);
  assert.equal(recorded.focus?.phase, 'break');
  assert.deepEqual((await resolvedGoal(db)).goal.history, frozen);
  assert.equal((await resolvedGoal(db)).progress.value, 0);
});

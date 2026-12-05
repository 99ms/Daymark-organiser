import { projectProgress } from './projectProgress.ts';
import { advanceGoal, goalMidnight, goalProgress, goalZone, makeGoalPeriod } from './goalTracking.ts';
import type { Goal } from '../types/index.ts';
import { createSeries, planSeries } from './recurringSeries.ts';
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  INITIAL_GENERATION, createSafetySnapshot, exportWorkspaceJSON, getSafetySnapshots,
  initializeDatabaseWithSeedData, readWorkspaceSnapshot, replaceWorkspace, writeWorkspaceRecord, writeCategory, patchWorkspaceSettings, writeTimeBlock, writeProject, writeGoal, writeMilestones, rolloverManualGoals, reconcileGoals, patchNoteText,
} from '../services/db.ts';
import { TimerCoordinator, setDefaultDbGetter } from './timerCoordinator.ts';

type Database = NonNullable<Parameters<typeof readWorkspaceSnapshot>[0]>;

/** Transaction harness with isolated staging and a queue shared by simulated connections. */
function database() {
  type Row = { id: string };
  const stores = new Map<string, Map<string, Row>>();
  let queue = Promise.resolve();
  let failedStore: string | undefined;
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
          return {
            get: (id: string) => access((data) => structuredClone(data.get(id))),
            getAll: () => access((data) => structuredClone([...data.values()])),
                count: () => access((data) => data.size),
            clear: () => access((data) => data.clear()),
            delete: (id: string) => access((data) => data.delete(id)),
            put: (entry: Row) => access((data) => {
              if (failedStore === name) {
                failedStore = undefined;
                throw new Error('Injected write failure');
              }
              data.set(entry.id, structuredClone(entry));
            }),
          };
        },
      };
    },
    async getAll(name: string) {
      await queue;
      return structuredClone([...(stores.get(name)?.values() ?? [])]);
    },
  };
  return { db: db as unknown as Database, failNextWrite: (name: string) => { failedStore = name; } };
}

const custom = { id: 'custom', title: 'My task', duration: 42 };
const backup = (task = custom) => JSON.stringify({ tasks: [task] });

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

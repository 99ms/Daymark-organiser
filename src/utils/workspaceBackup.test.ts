import { createSeries, planSeries } from './recurringSeries.ts';
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  INITIAL_GENERATION, createSafetySnapshot, exportWorkspaceJSON, getSafetySnapshots,
  initializeDatabaseWithSeedData, readWorkspaceSnapshot, replaceWorkspace, writeWorkspaceRecord, writeCategory, patchWorkspaceSettings,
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

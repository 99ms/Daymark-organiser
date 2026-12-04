import { planTaskCompletion, planOnboardingCleanup, planRecurringOccurrences, orderPriorities, filterOverviewPriorities, taskScheduleFields } from './taskUtils.ts';
import test, { describe } from 'node:test';
import assert from 'node:assert/strict';
import {
  TimerCoordinator,
  type StorageNotificationAdapter,
  type TransactionalTimerDB,
  type LockAdapter,
} from './timerCoordinator.ts';
import { FOCUS_DURATION, remainingFocusMs } from './focusWorkflow.ts';
import type { FocusCommand } from './focusWorkflow.ts';
import type { Task, ActiveTimerState } from '../types/index.ts';

// In-memory test environment simulating transactional IndexedDB + localStorage notifications
function createMockTransactionalEnvironment(
  initialTasks: Task[] = [],
  initialTimer: ActiveTimerState | null = null,
  options: {
    simulateTxCrash?: boolean;
    failFocusWrite?: boolean;
    simulateStorageCrash?: boolean;
  } = {}
) {
  const notificationStore = new Map<string, string>();
  if (initialTimer !== null) {
    notificationStore.set('daymark_active_task_timer', JSON.stringify(initialTimer));
  }

  const notifications: StorageNotificationAdapter = {
    getItem: (key) => notificationStore.get(key) ?? null,
    setItem: (key, val) => {
      if (options.simulateStorageCrash) {
        throw new Error('localStorage write quota exceeded / storage disabled');
      }
      notificationStore.set(key, val);
    },
    removeItem: (key) => {
      if (options.simulateStorageCrash) {
        throw new Error('localStorage write quota exceeded / storage disabled');
      }
      notificationStore.delete(key);
    },
  };

  const tasksMap = new Map<string, Task>();
  for (const t of initialTasks) {
    tasksMap.set(t.id, JSON.parse(JSON.stringify(t)));
  }

  let dbFocus: import('./focusWorkflow.ts').FocusWorkflow | null = null;
  let dbActiveTimer: ActiveTimerState | null = initialTimer
    ? JSON.parse(JSON.stringify(initialTimer))
    : null;

  const db: TransactionalTimerDB = {
    async runTransaction(operation) {
      if (options.simulateTxCrash) {
        throw new Error('IndexedDB Transaction Aborted: disk I/O failure');
      }

      // Snapshot maps to support complete rollback if callback throws
      const tasksSnapshot = new Map<string, Task>();
      for (const [k, v] of tasksMap.entries()) {
        tasksSnapshot.set(k, JSON.parse(JSON.stringify(v)));
      }
      const timerSnapshot = dbActiveTimer ? JSON.parse(JSON.stringify(dbActiveTimer)) : null;

      const stagedTasks = new Map<string, Task>(tasksSnapshot);
      let stagedTimer = timerSnapshot ? JSON.parse(JSON.stringify(timerSnapshot)) : null;

      let stagedFocus = structuredClone(dbFocus);
      const result = await operation({
        getFocus: async () => stagedFocus,
        saveFocus: async (focus) => {
          if (options.failFocusWrite) throw new Error('Injected focus write failure');
          stagedFocus = structuredClone(focus);
        },
        getTask: async (id) => stagedTasks.get(id),
        getTasks: async () => [...stagedTasks.values()],
        deleteTask: async (id) => { stagedTasks.delete(id); },
        saveTask: async (task) => {
          stagedTasks.set(task.id, JSON.parse(JSON.stringify(task)));
        },
        getActiveTimer: async () => stagedTimer,
        saveActiveTimer: async (state) => {
          stagedTimer = state ? JSON.parse(JSON.stringify(state)) : null;
        },
      });

      // Commit phase
      tasksMap.clear();
      for (const [k, v] of stagedTasks.entries()) {
        tasksMap.set(k, v);
      }
      dbActiveTimer = stagedTimer;
      dbFocus = stagedFocus;

      return result;
    },

    async getActiveTimer() {
      return dbActiveTimer ? JSON.parse(JSON.stringify(dbActiveTimer)) : null;
    },

    async getTask(id) {
      return tasksMap.get(id);
    },
  };

  let queue: Promise<void> = Promise.resolve();
  const lock: LockAdapter = {
    request: async (_name, cb) => {
      let release = () => {};
      const p = new Promise<void>((res) => {
        release = res;
      });
      const prev = queue;
      queue = prev.then(() => p);
      await prev;
      try {
        return await cb();
      } finally {
        release();
      }
    },
  };

  return { notifications, db, lock, tasksMap, getFocus: () => dbFocus, getDbActiveTimer: () => dbActiveTimer };
}

const sampleTask1: Task = {
  id: 't-1',
  title: 'Task 1',
  priorityId: 'p-1',
  categoryId: 'c-1',
  tags: [],
  completed: false,
  subtasks: [],
  createdAt: '2026-10-28T10:00:00Z',
  updatedAt: '2026-10-28T10:00:00Z',
  duration: 30,
  totalTrackedSeconds: 0,
  actualTime: 0,
  timerSessions: [],
};

const sampleTask2: Task = {
  id: 't-2',
  title: 'Task 2',
  priorityId: 'p-1',
  categoryId: 'c-1',
  tags: [],
  completed: false,
  subtasks: [],
  createdAt: '2026-10-28T10:00:00Z',
  updatedAt: '2026-10-28T10:00:00Z',
  duration: 45,
  totalTrackedSeconds: 0,
  actualTime: 0,
  timerSessions: [],
};

describe('TimerCoordinator: Transactional Persistence & Crash Consistency', () => {
  test('Simultaneous timer starts serialize cleanly and commit transactionally', async () => {
    const env = createMockTransactionalEnvironment([sampleTask1, sampleTask2]);
    const coordinator1 = new TimerCoordinator(env.lock, env.db, env.notifications);
    const coordinator2 = new TimerCoordinator(env.lock, env.db, env.notifications);

    const now1 = Date.parse('2026-10-28T10:00:00Z');
    const now2 = now1 + 20000; // 20s later

    // Fire both simultaneously from two tabs
    const [, res2] = await Promise.all([
      coordinator1.startTimer('t-1', now1),
      coordinator2.startTimer('t-2', now2),
    ]);

    // Final authoritative timer in DB must be t-2
    const authoritative = await env.db.getActiveTimer();
    assert.equal(authoritative?.taskId, 't-2');
    assert.equal(authoritative?.isRunning, true);
    assert.equal(res2.activeTimer?.taskId, 't-2');

    // Task 1 should have had its elapsed 20s segment committed into DB
    const task1 = await env.db.getTask('t-1');
    assert.equal(task1?.timerSessions?.length, 1);
    assert.equal(task1?.timerSessions?.[0].durationSeconds, 20);
    assert.equal(task1?.totalTrackedSeconds, 20);

    // Notification cache is synced
    assert.ok(env.notifications.getItem('daymark_active_task_timer'));
  });

  test('Interrupted transaction rollback: no partial state or orphan sessions', async () => {
    const t0 = Date.parse('2026-10-28T11:00:00Z');
    const initialTimer: ActiveTimerState = {
      taskId: 't-1',
      startTime: new Date(t0).toISOString(),
      isRunning: true,
    };

    const env = createMockTransactionalEnvironment([sampleTask1], initialTimer, {
      simulateTxCrash: true,
    });
    const coordinator = new TimerCoordinator(env.lock, env.db, env.notifications);

    // Attempting to stop or pause when the DB transaction fails
    await assert.rejects(async () => {
      await coordinator.stopTimer(t0 + 15000);
    }, /IndexedDB Transaction Aborted/);

    // Verify complete rollback: task was not partially mutated, active timer not wiped
    const task = await env.db.getTask('t-1');
    assert.equal(task?.timerSessions?.length, 0);
    assert.equal(task?.totalTrackedSeconds, 0);

    const authoritative = await env.db.getActiveTimer();
    assert.equal(authoritative?.taskId, 't-1');
    assert.equal(authoritative?.isRunning, true);
  });

  test('Storage notification crash is non-fatal: DB transaction remains authoritative', async () => {
    const env = createMockTransactionalEnvironment([sampleTask1], null, {
      simulateStorageCrash: true,
    });
    const coordinator = new TimerCoordinator(env.lock, env.db, env.notifications);
    const t0 = Date.parse('2026-10-28T12:00:00Z');

    // Start timer with failing localStorage
    const res = await coordinator.startTimer('t-1', t0);
    assert.equal(res.activeTimer?.taskId, 't-1');

    // Authoritative state in IndexedDB is properly committed
    const authoritative = await env.db.getActiveTimer();
    assert.equal(authoritative?.taskId, 't-1');
    assert.equal(authoritative?.isRunning, true);
  });

  test('Idempotency & duplicate session prevention across retried flushes', async () => {
    const t0 = Date.parse('2026-10-28T13:00:00Z');
    const existingSession = {
      id: 'ts-existing',
      startTime: new Date(t0).toISOString(),
      endTime: new Date(t0 + 30000).toISOString(),
      durationSeconds: 30,
    };

    const taskWithSession: Task = {
      ...sampleTask1,
      timerSessions: [existingSession],
      totalTrackedSeconds: 30,
    };

    const env = createMockTransactionalEnvironment([taskWithSession]);
    const coordinator = new TimerCoordinator(env.lock, env.db, env.notifications);

    // Simulate retrying the flush with identical sessionId
    const duplicateRunningState: ActiveTimerState = {
      taskId: 't-1',
      startTime: existingSession.startTime,
      isRunning: true,
      sessionId: existingSession.id,
    };

    // Save duplicate running state directly in DB
    await env.db.runTransaction(async (stores) => {
      await stores.saveActiveTimer(duplicateRunningState);
    });

    // Pause timer (triggers flush attempt)
    await coordinator.pauseTimer(t0 + 40000);

    const task = await env.db.getTask('t-1');
    // Must remain 1 session (idempotent rejection of duplicate sessionId)
    assert.equal(task?.timerSessions?.length, 1);
    assert.equal(task?.totalTrackedSeconds, 30);
  });

  test('Legitimate distinct sessions with identical start timestamps are preserved', async () => {
    const t0 = Date.parse('2026-10-28T13:30:00Z');
    const existingSession = {
      id: 'session-id-1',
      startTime: new Date(t0).toISOString(),
      endTime: new Date(t0 + 10000).toISOString(),
      durationSeconds: 10,
    };

    const taskWithSession: Task = {
      ...sampleTask1,
      timerSessions: [existingSession],
      totalTrackedSeconds: 10,
    };

    const env = createMockTransactionalEnvironment([taskWithSession]);
    const coordinator = new TimerCoordinator(env.lock, env.db, env.notifications);

    // Another distinct session that happened to start at the exact same second, but with unique sessionId
    const distinctSessionState: ActiveTimerState = {
      taskId: 't-1',
      startTime: existingSession.startTime,
      isRunning: true,
      sessionId: 'session-id-2',
    };

    await env.db.runTransaction(async (stores) => {
      await stores.saveActiveTimer(distinctSessionState);
    });

    await coordinator.pauseTimer(t0 + 25000);

    const task = await env.db.getTask('t-1');
    // Both distinct sessions must exist because session.id is unique
    assert.equal(task?.timerSessions?.length, 2);
    assert.equal(task?.timerSessions?.[0].id, 'session-id-1');
    assert.equal(task?.timerSessions?.[1].id, 'session-id-2');
    assert.equal(task?.totalTrackedSeconds, 35); // 10 + 25 = 35s
  });

  test('Task lifecycle termination: completion commits session and clears active timer', async () => {
    const t0 = Date.parse('2026-10-28T14:00:00Z');
    const initialTimer: ActiveTimerState = {
      taskId: 't-1',
      startTime: new Date(t0).toISOString(),
      isRunning: true,
    };

    const env = createMockTransactionalEnvironment([sampleTask1], initialTimer);
    const coordinator = new TimerCoordinator(env.lock, env.db, env.notifications);

    const { activeTimer, flushedTask } = await coordinator.handleTaskLifecycleTermination(
      't-1',
      t0 + 45000
    );

    assert.equal(activeTimer, null);
    assert.equal(flushedTask?.timerSessions?.length, 1);
    assert.equal(flushedTask?.timerSessions?.[0].durationSeconds, 45);

    const dbTimer = await env.db.getActiveTimer();
    assert.equal(dbTimer, null);
    assert.ok(env.notifications.getItem('daymark_active_task_timer'));
  });

  test('reconcileOnStartup cleans up orphaned active timer if task deleted/completed', async () => {
    const initialTimer: ActiveTimerState = {
      taskId: 't-deleted',
      startTime: new Date().toISOString(),
      isRunning: true,
    };

    const env = createMockTransactionalEnvironment([sampleTask1], initialTimer);
    const coordinator = new TimerCoordinator(env.lock, env.db, env.notifications);

    // On startup, task 't-deleted' is missing from loaded tasks
    const reconciled = await coordinator.reconcileOnStartup();
    assert.equal(reconciled, null);

    // Orphaned DB record and storage notification are cleared
    assert.equal(await env.db.getActiveTimer(), null);
    assert.ok(env.notifications.getItem('daymark_active_task_timer'));
  });

  test('Reset and undo timer state reconciliation when another task starts', async () => {
    const t0 = Date.parse('2026-10-28T15:00:00Z');
    const existingSession = {
      id: 'session-t1',
      startTime: new Date(t0).toISOString(),
      endTime: new Date(t0 + 60000).toISOString(),
      durationSeconds: 60,
    };
    const task1WithHistory: Task = {
      ...sampleTask1,
      timerSessions: [existingSession],
      totalTrackedSeconds: 60,
      actualTime: 1,
    };

    const env = createMockTransactionalEnvironment([task1WithHistory, sampleTask2]);
    const coordinator = new TimerCoordinator(env.lock, env.db, env.notifications);

    // 1. Task 1 has active timer
    await coordinator.startTimer('t-1', t0);
    assert.equal((await env.db.getActiveTimer())?.taskId, 't-1');

    // 2. User resets Task 1
    const resetResult = await coordinator.resetTimer('t-1', t0);
    assert.equal(resetResult.activeTimer, null);
    assert.equal(await env.db.getActiveTimer(), null);

    // 3. User starts Task 2 before clicking undo on Task 1
    await coordinator.startTimer('t-2', t0 + 10000);
    assert.equal((await env.db.getActiveTimer())?.taskId, 't-2');

    assert.ok(resetResult.history);
    await coordinator.undoReset(resetResult.history);

    const finalT1 = await env.db.getTask('t-1');
    assert.equal(finalT1?.totalTrackedSeconds, 60);
    assert.equal(finalT1?.timerSessions?.length, 1);

    const finalActive = await env.db.getActiveTimer();
    assert.equal(finalActive?.taskId, 't-2'); // Remains Task 2
  });
});

describe('Task timer persistence regressions', () => {
  const t0 = Date.parse('2026-10-28T15:00:00Z');
  const setup = () => {
    const env = createMockTransactionalEnvironment([sampleTask1, sampleTask2]);
    return { ...env, coordinator: new TimerCoordinator(env.lock, env.db, env.notifications) };
  };

  test('undo merges pre-reset time with new sessions and edits exactly once', async () => {
    const { coordinator, db } = setup();
    await coordinator.startTimer('t-1', t0);
    const { history } = await coordinator.resetTimer('t-1', t0 + 5000);
    assert.ok(history);
    await coordinator.mutateTasks([{ id: 't-1', patch: () => ({ title: 'Edited' }) }]);
    await coordinator.startTimer('t-1', t0 + 20000);
    await coordinator.stopTimer(t0 + 23000);
    await coordinator.undoReset(history);
    await coordinator.undoReset(history);
    const task = await db.getTask('t-1');
    assert.equal(task?.title, 'Edited');
    assert.equal(task?.totalTrackedSeconds, 8);
    assert.equal(task?.timerSessions?.length, 2);
    assert.equal(await db.getActiveTimer(), null);
  });

  test('new reset supersedes old undo, and deleted tasks stay deleted', async () => {
    const { coordinator, db } = setup();
    await coordinator.startTimer('t-1', t0);
    const old = await coordinator.resetTimer('t-1', t0 + 5000);
    const latest = await coordinator.resetTimer('t-1', t0 + 6000);
    assert.ok(old.history && latest.history);
    assert.deepEqual((await coordinator.undoReset(old.history)).updatedTasks, []);
    await coordinator.mutateTasks([{ id: 't-1', patch: () => null }]);
    assert.deepEqual((await coordinator.undoReset(latest.history)).updatedTasks, []);
    assert.equal(await db.getTask('t-1'), undefined);
  });

  test('a concurrent restart and undo preserve the new segment', async () => {
    const { coordinator, db } = setup();
    await coordinator.startTimer('t-1', t0);
    const { history } = await coordinator.resetTimer('t-1', t0 + 5000);
    assert.ok(history);
    const [start, undo] = await Promise.all([
      coordinator.startTimer('t-1', t0 + 6000),
      coordinator.undoReset(history),
    ]);
    assert.deepEqual(undo.activeTimer, start.activeTimer);
    assert.equal((await db.getTask('t-1'))?.totalTrackedSeconds, 5);
  });

  test('task patches from a stale caller preserve finalized history', async () => {
    const { coordinator, db } = setup();
    await coordinator.startTimer('t-1', t0);
    await coordinator.stopTimer(t0 + 9000);
    await coordinator.mutateTasks([{ id: 't-1', patch: () => ({
      title: 'Stale editor title', timerSessions: [], actualTime: 0, totalTrackedSeconds: 0,
    }) }]);
    assert.equal((await db.getTask('t-1'))?.title, 'Stale editor title');
    assert.equal((await db.getTask('t-1'))?.totalTrackedSeconds, 9);
  });

  test('stale controls cannot affect a different task or a newer segment', async () => {
    const { coordinator } = setup();
    const first = (await coordinator.startTimer('t-1', t0)).activeTimer;
    assert.ok(first);
    const other = (await coordinator.startTimer('t-2', t0 + 2000)).activeTimer;
    assert.deepEqual((await coordinator.pauseTimer(t0 + 3000, first)).activeTimer, other);
    const restarted = (await coordinator.startTimer('t-1', t0 + 4000)).activeTimer;
    assert.deepEqual((await coordinator.stopTimer(t0 + 5000, first)).activeTimer, restarted);
    assert.ok(restarted);
    const paused = (await coordinator.pauseTimer(t0 + 6000, restarted)).activeTimer;
    assert.ok(paused);
    await coordinator.resumeTimer(t0 + 7000, paused);
    const next = (await coordinator.pauseTimer(t0 + 8000)).activeTimer;
    assert.deepEqual((await coordinator.resumeTimer(t0 + 9000, paused)).activeTimer, next);
  });

  test('completing and deleting another task preserve the active timer', async () => {
    const { coordinator, db } = setup();
    const { activeTimer } = await coordinator.startTimer('t-1', t0);
    assert.deepEqual((await coordinator.mutateTasks([{ id: 't-2', patch: () => ({ completed: true }) }])).activeTimer, activeTimer);
    assert.deepEqual((await coordinator.mutateTasks([{ id: 't-2', patch: () => null }])).activeTimer, activeTimer);
    assert.deepEqual(await db.getActiveTimer(), activeTimer);
    assert.equal(await db.getTask('t-2'), undefined);
  });

  test('start racing with completion or deletion cannot leave an orphan', async () => {
    const { coordinator, db } = setup();
    const [started, completed] = await Promise.all([
      coordinator.startTimer('t-1', t0),
      coordinator.mutateTasks([{ id: 't-1', patch: () => ({ completed: true }) }], [], t0 + 5000),
    ]);
    assert.ok(started.activeTimer);
    assert.equal(completed.activeTimer, null);
    assert.equal((await db.getTask('t-1'))?.totalTrackedSeconds, 5);
    const [deleted, rejected] = await Promise.allSettled([
      coordinator.mutateTasks([{ id: 't-2', patch: () => null }]),
      coordinator.startTimer('t-2', t0),
    ]);
    assert.equal(deleted.status, 'fulfilled');
    assert.equal(rejected.status, 'rejected');
    assert.equal(await db.getActiveTimer(), null);
  });

  test('startup queued behind a new start preserves the newer timer', async () => {
    const env = createMockTransactionalEnvironment([sampleTask1], {
      taskId: 'missing', isRunning: true, startTime: new Date(t0).toISOString(),
    });
    const coordinator = new TimerCoordinator(env.lock, env.db, env.notifications);
    const [started, reconciled] = await Promise.all([
      coordinator.startTimer('t-1', t0),
      coordinator.reconcileOnStartup(),
    ]);
    assert.deepEqual(reconciled, started.activeTimer);
  });

  test('history-only writes and a transition to null generate distinct notifications', async () => {
    const { coordinator, notifications } = setup();
    const key = 'daymark_active_task_timer';
    await coordinator.startTimer('t-1', t0);
    const running = notifications.getItem(key);
    await coordinator.stopTimer(t0 + 3000);
    const stopped = notifications.getItem(key);
    await coordinator.resetTimer('t-1');
    const reset = notifications.getItem(key);
    assert.ok(running && stopped && reset);
    assert.equal(new Set([running, stopped, reset]).size, 3);
  });

  test('failure after a staged lifecycle change rolls back both stores', async () => {
    const { coordinator, db } = setup();
    const { activeTimer } = await coordinator.startTimer('t-1', t0);
    await assert.rejects(coordinator.mutateTasks([
      { id: 't-1', patch: () => null },
      { id: 't-2', patch: () => { throw new Error('abort batch'); } },
    ], [], t0 + 5000), /abort batch/);
    assert.deepEqual(await db.getActiveTimer(), activeTimer);
    assert.ok(await db.getTask('t-1'));
  });
});

test('reopening a recurring task preserves its actively tracked successor', async () => {
  const now = Date.parse('2026-10-28T15:00:00Z');
  const task: Task = { ...sampleTask1, dueDate: '2026-10-28', recurrence: { frequency: 'daily' } };
  const env = createMockTransactionalEnvironment([task]);
  const coordinator = new TimerCoordinator(env.lock, env.db, env.notifications);
  await coordinator.startTimer(task.id, now);
  const completed = await coordinator.mutateTasks(
    (records) => planTaskCompletion(records, task.id, true, new Date(now + 5000).toISOString()),
    [], now + 5000,
  );
  const successor = completed.updatedTasks.find((entry) => entry.id !== task.id);
  assert.ok(successor);
  assert.equal((await env.db.getTask(task.id))?.totalTrackedSeconds, 5);
  assert.deepEqual(successor.timerSessions, []);
  await coordinator.startTimer(successor.id, now + 6000);
  const reopened = await coordinator.mutateTasks(
    (records) => planTaskCompletion(records, task.id, false, new Date(now + 9000).toISOString()),
    [], now + 9000,
  );
  assert.equal(reopened.activeTimer?.taskId, successor.id);
  assert.deepEqual(reopened.deletedTasks, []);
  assert.ok(await env.db.getTask(successor.id));
  await coordinator.stopTimer(now + 9000);
  assert.equal((await env.db.getTask(successor.id))?.totalTrackedSeconds, 3);
});

test('onboarding cleanup uses persisted tasks and clears their active timer', async () => {
  const now = Date.parse('2026-10-28T15:00:00Z');
  const task = { ...sampleTask1, isOnboarding: true };
  const env = createMockTransactionalEnvironment([task, sampleTask2]);
  const coordinator = new TimerCoordinator(env.lock, env.db, env.notifications);
  await coordinator.startTimer(task.id, now);
  const cleaned = await coordinator.mutateTasks(planOnboardingCleanup, [], now + 5000);
  assert.equal(cleaned.activeTimer, null);
  assert.equal(cleaned.deletedTasks[0].totalTrackedSeconds, 5);
  assert.ok(await env.db.getTask(sampleTask2.id));
});

describe('Persisted Pomodoro workflow', () => {
  const t0 = Date.parse('2026-10-28T15:00:00Z');
  function setup(options = { failFocusWrite: false }) {
    const env = createMockTransactionalEnvironment([sampleTask1, sampleTask2], null, options);
    const coordinator = new TimerCoordinator(env.lock, env.db, env.notifications);
    const act = (command: FocusCommand, now = t0) =>
      coordinator.runFocusAction(command, env.getFocus()?.revision ?? null, now);
    return { ...env, coordinator, act };
  }

  test('standalone work and break never interrupt an unrelated timer', async () => {
    const { act, coordinator, db, getFocus } = setup();
    const { activeTimer } = await coordinator.startTimer('t-2', t0);
    await act({ type: 'start' });
    assert.equal(getFocus()?.taskId, null);
    await coordinator.reconcileFocusDeadline(t0 + FOCUS_DURATION.work + 5000);
    assert.equal(getFocus()?.phase, 'break');
    assert.equal(getFocus()?.status, 'ready');
    const breakStart = t0 + FOCUS_DURATION.work + 6000;
    await act({ type: 'start' }, breakStart);
    await coordinator.reconcileFocusDeadline(breakStart + FOCUS_DURATION.break);
    assert.equal(getFocus()?.phase, 'work');
    assert.equal(getFocus()?.status, 'ready');
    assert.deepEqual(await db.getActiveTimer(), activeTimer);
  });

  test('work adopts a running timer and finalizes once at its deadline after throttling', async () => {
    const { act, coordinator, db, getFocus } = setup();
    const started = await coordinator.startTimer('t-1', t0 - 10000);
    await act({ type: 'select', taskId: 't-1' });
    await act({ type: 'start' });
    assert.deepEqual(getFocus()?.timer, started.activeTimer);
    const deadline = t0 + FOCUS_DURATION.work;
    assert.equal(getFocus()?.deadline, deadline);
    await Promise.all([
      coordinator.reconcileFocusDeadline(deadline + 120000),
      coordinator.reconcileFocusDeadline(deadline + 180000),
    ]);
    const task = await db.getTask('t-1');
    assert.equal(task?.timerSessions?.length, 1);
    assert.equal(task?.timerSessions?.[0].endTime, new Date(deadline).toISOString());
    assert.equal(task?.totalTrackedSeconds, 1510);
    assert.equal(task?.completed, false);
    assert.equal(await db.getActiveTimer(), null);
    assert.equal(getFocus()?.notice, 'work-complete');
  });

  test('global pause and resume preserve the countdown across coordinator instances', async () => {
    const { act, coordinator, lock, db, notifications, getFocus } = setup();
    await act({ type: 'select', taskId: 't-1' });
    await act({ type: 'start' });
    const reloaded = new TimerCoordinator(lock, db, notifications);
    await reloaded.reconcileFocusDeadline(t0 + 1000);
    const running = await db.getActiveTimer();
    assert.ok(running);
    await reloaded.pauseTimer(t0 + 5000, running);
    const paused = await db.getActiveTimer();
    assert.ok(paused);
    assert.equal(getFocus()?.status, 'paused');
    await reloaded.reconcileFocusDeadline(t0 + FOCUS_DURATION.work + 10000);
    assert.equal(getFocus()?.status, 'paused');
    assert.equal(remainingFocusMs(getFocus()!, t0 + 900000), FOCUS_DURATION.work - 5000);
    await reloaded.resumeTimer(t0 + 1800000, paused);
    assert.equal(getFocus()?.status, 'running');
    assert.equal(getFocus()?.deadline, t0 + 1800000 + FOCUS_DURATION.work - 5000);
    await coordinator.stopTimer(t0 + 1802000);
    assert.equal(getFocus()?.notice, 'interrupted');
    assert.equal((await db.getTask('t-1'))?.totalTrackedSeconds, 7);
  });

  test('Focus pause, resume, stop and preset reset preserve recorded history', async () => {
    const { act, db, getFocus } = setup();
    await act({ type: 'select', taskId: 't-1' });
    await act({ type: 'start' });
    await act({ type: 'pause' }, t0 + 3000);
    assert.equal((await db.getActiveTimer())?.isRunning, false);
    await act({ type: 'start' }, t0 + 8000);
    await act({ type: 'stop' }, t0 + 10000);
    assert.equal(getFocus()?.status, 'ready');
    assert.equal((await db.getTask('t-1'))?.totalTrackedSeconds, 5);
    await act({ type: 'start' }, t0 + 12000);
    await act({ type: 'reset' }, t0 + 15000);
    assert.equal((await db.getTask('t-1'))?.totalTrackedSeconds, 8);
    await act({ type: 'preset', phase: 'break' }, t0 + 16000);
    assert.equal(getFocus()?.phase, 'break');
    assert.equal(getFocus()?.remainingMs, FOCUS_DURATION.break);
    await act({ type: 'start' }, t0 + 17000);
    assert.equal(await db.getActiveTimer(), null);
    assert.equal((await db.getTask('t-1'))?.totalTrackedSeconds, 8);
  });

  test('competing actions, including a stale action for the same task, cannot take over', async () => {
    const { act, db, getFocus, coordinator, lock, notifications } = setup();
    const otherTab = new TimerCoordinator(lock, db, notifications);
    await act({ type: 'select', taskId: 't-1' });
    const ready = getFocus()!.revision;
    await Promise.all([
      coordinator.runFocusAction({ type: 'start' }, ready, t0),
      otherTab.runFocusAction({ type: 'start' }, ready, t0 + 1000),
    ]);
    assert.equal(getFocus()?.deadline, t0 + FOCUS_DURATION.work);
    const stale = getFocus()!.revision;
    const { activeTimer } = await otherTab.startTimer('t-2', t0 + 10000);
    assert.equal(getFocus()?.notice, 'interrupted');
    await coordinator.runFocusAction({ type: 'stop' }, stale, t0 + 12000);
    assert.deepEqual(await db.getActiveTimer(), activeTimer);
    const replacement = await otherTab.startTimer('t-1', t0 + 15000);
    await coordinator.runFocusAction({ type: 'pause' }, stale, t0 + 16000);
    await coordinator.reconcileFocusDeadline(t0 + FOCUS_DURATION.work + 10000);
    assert.deepEqual(await db.getActiveTimer(), replacement.activeTimer);
    assert.equal((await db.getTask('t-1'))?.totalTrackedSeconds, 10);
  });

  for (const [name, patch] of [
    ['completion', () => ({ completed: true })],
    ['archival', () => ({ archived: true })],
    ['deletion', () => null],
  ] as const) {
    test(`${name} clears the selection without switching tasks`, async () => {
      const { act, coordinator, db, getFocus } = setup();
      await act({ type: 'select', taskId: 't-1' });
      await act({ type: 'start' });
      await coordinator.mutateTasks([{ id: 't-1', patch }], [], t0 + 10000);
      assert.equal(getFocus()?.taskId, null);
      assert.equal(getFocus()?.status, 'ready');
      assert.equal(getFocus()?.notice, 'task-unavailable');
      assert.equal(await db.getActiveTimer(), null);
    });
  }

  test('a focus write failure rolls back timer start and preserves the prior revision', async () => {
    const faults = { failFocusWrite: false };
    const { act, db, getFocus } = setup(faults);
    await act({ type: 'select', taskId: 't-1' });
    const ready = getFocus();
    faults.failFocusWrite = true;
    await assert.rejects(act({ type: 'start' }), /Injected focus write failure/);
    assert.deepEqual(getFocus(), ready);
    assert.equal(await db.getActiveTimer(), null);
    faults.failFocusWrite = false;
    await act({ type: 'start' });
    assert.equal((await db.getActiveTimer())?.taskId, 't-1');
  });
});

test('reopening removes only untouched successors with explicit lineage', async () => {
  const now = Date.parse('2026-11-01T12:00:00Z');
  const parent: Task = { ...sampleTask1, dueDate: '2026-11-01', recurrence: { frequency: 'daily' } };
  const unrelated: Task = { ...sampleTask2, title: parent.title, dueDate: '2026-11-02', projectId: parent.projectId };
  const env = createMockTransactionalEnvironment([parent, unrelated]);
  const coordinator = new TimerCoordinator(env.lock, env.db, env.notifications);
  const reopen = (records: Task[]) => planTaskCompletion(records, parent.id, false, new Date(now).toISOString());
  await coordinator.mutateTasks([{ id: parent.id, patch: () => ({ completed: true }) }], [{
    ...parent, id: 'linked', recurrenceSourceId: parent.id, dueDate: '2026-11-02',
    createdAt: new Date(now).toISOString(), updatedAt: new Date(now).toISOString(),
  }], now);
  const result = await coordinator.mutateTasks(reopen, [], now + 5000);
  assert.deepEqual(result.deletedTasks.map(({ id }) => id), ['linked']);
  assert.ok(await env.db.getTask(unrelated.id));
});

test('all late timer mutations respect an unreconciled Focus deadline', async (suite) => {
  const now = Date.parse('2026-11-01T12:00:00Z');
  const operations = [
    ['pause', (coordinator: TimerCoordinator, at: number) => coordinator.pauseTimer(at)],
    ['stop', (coordinator: TimerCoordinator, at: number) => coordinator.stopTimer(at)],
    ['switch', (coordinator: TimerCoordinator, at: number) => coordinator.startTimer('t-2', at)],
    ['complete', (coordinator: TimerCoordinator, at: number) =>
      coordinator.mutateTasks([{ id: 't-1', patch: () => ({ completed: true }) }], [], at)],
    ['archive', (coordinator: TimerCoordinator, at: number) =>
      coordinator.mutateTasks([{ id: 't-1', patch: () => ({ archived: true }) }], [], at)],
    ['delete', (coordinator: TimerCoordinator, at: number) =>
      coordinator.mutateTasks([{ id: 't-1', patch: () => null }], [], at)],
    ['reset', (coordinator: TimerCoordinator, at: number) => coordinator.resetTimer('t-1', at)],
  ] as const;
  for (const [name, operation] of operations) {
    await suite.test(name, async () => {
      const env = createMockTransactionalEnvironment([sampleTask1, sampleTask2]);
      const coordinator = new TimerCoordinator(env.lock, env.db, env.notifications);
      await coordinator.runFocusAction({ type: 'select', taskId: 't-1' }, null, now);
      await coordinator.runFocusAction({ type: 'start' }, env.getFocus()!.revision, now);
      const deadline = now + FOCUS_DURATION.work;
      const result = await operation(coordinator, deadline + 60000);
      const sessions = 'deletedTasks' in result && result.deletedTasks.length
        ? result.deletedTasks[0].timerSessions
        : name === 'reset' && 'history' in result ? result.history?.sessions
          : (await env.db.getTask('t-1'))?.timerSessions;
      assert.equal(sessions?.length, 1);
      assert.equal(sessions[0].durationSeconds, 1500);
      assert.equal(sessions[0].endTime, new Date(deadline).toISOString());
    });
  }
});

test('concurrent daily reconciliation keeps independent missed and current occurrences through the end date', async () => {
  const now = '2026-11-03T12:00:00Z';
  const rule = { frequency: 'daily', missed: 'keep', endDate: '2026-11-02' } as const;
  const seed = { ...sampleTask1, dueDate: '2026-10-31', categoryId: '', recurrenceSeriesId: 'series',
    recurrence: rule, totalTrackedSeconds: 15, actualTime: 0.25 };
  const env = createMockTransactionalEnvironment([seed]);
  await Promise.all([1, 2].map(() => new TimerCoordinator(env.lock, env.db, env.notifications)
    .mutateTasks((records) => planRecurringOccurrences(records, '2026-11-03', now))));
  const tasks = [...env.tasksMap.values()].sort((a, b) => a.dueDate.localeCompare(b.dueDate));
  assert.deepEqual(tasks.map(({ dueDate }) => dueDate), ['2026-10-31', '2026-11-01', '2026-11-02']);
  assert.equal(tasks[0].totalTrackedSeconds, 15);
  assert.ok(tasks.slice(1).every((task) => !task.completed && !task.archived && task.totalTrackedSeconds === 0 && task.categoryId === ''));
  assert.deepEqual(planRecurringOccurrences(tasks, '2026-11-03', now).additions, []);
});

test('skip archives only untouched missed occurrences and retains edited and tracked history', async () => {
  const now = '2026-11-05T12:00:00Z';
  const rule = { frequency: 'daily', missed: 'skip' } as const;
  const seed = { ...sampleTask1, dueDate: '2026-11-01', recurrenceSeriesId: 'series', recurrence: rule };
  const edited = { ...seed, id: 'edited', dueDate: '2026-11-02', updatedAt: '2026-11-02T09:00:00Z' };
  const tracked = { ...seed, id: 'tracked', dueDate: '2026-11-03', totalTrackedSeconds: 10 };
  const env = createMockTransactionalEnvironment([seed, edited, tracked]);
  await new TimerCoordinator(env.lock, env.db, env.notifications)
    .mutateTasks((records) => planRecurringOccurrences(records, '2026-11-05', now));
  const tasks = [...env.tasksMap.values()];
  assert.deepEqual(tasks.map((task) => [task.dueDate, Boolean(task.recurrenceSkipped), task.completed]),
    [['2026-11-01', true, false], ['2026-11-02', false, false], ['2026-11-03', false, false], ['2026-11-05', false, false]]);
  assert.equal(env.tasksMap.get('tracked')?.totalTrackedSeconds, 10);
});

test('priority selectors sort by level and Overview applies independent defaults and empty overrides', () => {
  const priorities = ['Critical', 'Low', 'High', 'Medium'].map((name) =>
    ({ id: name, name, color: 'red', level: ['Low', 'Medium', 'High', 'Critical'].indexOf(name) + 1 }));
  const low = { ...sampleTask1, priorityId: 'Low' };
  const high = { ...sampleTask2, priorityId: 'High' };
  assert.deepEqual(orderPriorities(priorities).map(({ name }) => name), ['Low', 'Medium', 'High', 'Critical']);
  assert.deepEqual(filterOverviewPriorities([low, high], 'upcoming-schedule', priorities), [high]);
  assert.deepEqual(filterOverviewPriorities([low, high], 'overdue-tasks', priorities), [low, high]);
  assert.deepEqual(filterOverviewPriorities([low, high], 'upcoming-schedule', priorities, { 'upcoming-schedule': [] }), []);
});

test('opting into missed occurrence handling respects existing legacy successor dates', () => {
  const rule = { frequency: 'daily' } as const;
  const selected = { ...sampleTask1, dueDate: '2026-12-03', recurrenceSeriesId: 'series',
    recurrence: { ...rule, missed: 'keep' as const } };
  const successor = { ...sampleTask2, dueDate: '2026-12-04', recurrenceSourceId: selected.id, recurrence: rule };
  const plan = planRecurringOccurrences([selected, successor], '2026-12-05', '2026-12-05T10:00:00Z');
  assert.deepEqual(plan.additions?.map(({ dueDate }) => dueDate), ['2026-12-05']);
  assert.equal(plan.additions?.[0].recurrenceSeriesId, 'series');
  assert.equal(plan.changes.length, 0);
});

test('optional schedule fields do not manufacture dates, times, or estimates', () => {
  assert.deepEqual(taskScheduleFields(false, '2026-12-04', '09:45', ''), {
    dueDate: '', dueTime: undefined, duration: undefined,
  });
  assert.deepEqual(taskScheduleFields(false, '', '', 4), { dueDate: '', dueTime: undefined, duration: 4 });
  assert.deepEqual(taskScheduleFields(true, '2026-12-04', '', ''), {
    dueDate: '2026-12-04', dueTime: undefined, duration: undefined,
  });
});

test('large missed-date gaps remain bounded for both policies', () => {
  for (const missed of ['keep', 'skip'] as const) {
    const task = { ...sampleTask1, dueDate: '2026-01-01', recurrenceSeriesId: 'series',
      recurrence: { frequency: 'daily', missed } as const };
    const batch = planRecurringOccurrences([task], '2026-12-31', '2026-12-31T12:00:00Z');
    assert.equal(batch.more, true);
    assert.equal(batch.additions?.length, missed === 'keep' ? 128 : 0);
    if (missed === 'skip') assert.equal(batch.changes[0].patch(task, null)?.recurrenceCursor, '2026-05-09');
  }
});

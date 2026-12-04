import type { OccurrenceSlot, RecurringSeries } from '../types/index.ts';
import { getDB } from '../services/db.ts';
import type { ActiveTimerState, Task, TimerSession } from '../types';
import {
  ACTIVE_TIMER_STORAGE_KEY,
  parseActiveTimerState,
  createFinalizedSession,
  applySessionToTask,
  timerSegmentId,
} from './timerUtils.ts';

import type { FocusCommand, FocusWorkflow } from './focusWorkflow.ts';
import { focusTimerEnd, matchesFocusTimer, readyFocus, remainingFocusMs } from './focusWorkflow.ts';

export const TIMER_COORDINATION_LOCK = 'daymark_timer_coordinator_lock';

/**
 * Storage adapter interface for secondary cross-tab notification cache (localStorage).
 */
export interface StorageNotificationAdapter {
  getItem: (key: string) => string | null;
  setItem: (key: string, value: string) => void;
  removeItem: (key: string) => void;
}

interface TimerStores {
  getSeries?: () => Promise<RecurringSeries[]>;
  getSlots?: () => Promise<OccurrenceSlot[]>;
  putSeries?: (entry: RecurringSeries) => Promise<unknown>;
  putSlot?: (slot: OccurrenceSlot) => Promise<unknown>;
  getFocus: () => Promise<FocusWorkflow | null>;
  saveFocus: (state: FocusWorkflow) => Promise<void>;
  getTasks: () => Promise<Task[]>;
  projectExists?: (id: string) => Promise<boolean>;
  categoryExists?: (id: string) => Promise<boolean>;
  getTask: (id: string) => Promise<Task | undefined>;
  saveTask: (task: Task) => Promise<void>;
  deleteTask: (id: string) => Promise<void>;
  getActiveTimer: () => Promise<ActiveTimerState | null>;
  saveActiveTimer: (state: ActiveTimerState | null) => Promise<void>;
}

export interface TransactionalTimerDB {
  runTransaction<T>(operation: (stores: TimerStores) => Promise<T>, generation?: string): Promise<T>;

  /**
   * Fast non-transactional read for initial bootstrap or query.
   */
  getActiveTimer(): Promise<ActiveTimerState | null>;
  getTask(id: string): Promise<Task | undefined>;
}

/**
 * Lock adapter interface to support Web Locks API with fallback.
 */
export interface LockAdapter {
  request: <T>(name: string, callback: () => Promise<T>) => Promise<T>;
}

// In-memory fallback mutex for environments without Web Locks (e.g. Node or unsupported browsers)
class InProcessMutex implements LockAdapter {
  private queue: Promise<void> = Promise.resolve();

  async request<T>(_name: string, callback: () => Promise<T>): Promise<T> {
    let release: () => void = () => {};
    const lockPromise = new Promise<void>((resolve) => {
      release = resolve;
    });

    const previousQueue = this.queue;
    this.queue = previousQueue.then(() => lockPromise);

    await previousQueue;
    try {
      return await callback();
    } finally {
      release();
    }
  }
}

export const inProcessMutex = new InProcessMutex();

/**
 * Default browser lock adapter utilizing navigator.locks when available.
 * If Web Locks is not available, falls back to the in-process mutex.
 */
export const defaultLockAdapter: LockAdapter = {
  request: async <T>(name: string, callback: () => Promise<T>): Promise<T> => {
    if (typeof navigator !== 'undefined' && 'locks' in navigator && navigator.locks?.request) {
      return await navigator.locks.request(name, async () => {
        return await callback();
      });
    }
    return await inProcessMutex.request(name, callback);
  },
};

/**
 * Default localStorage adapter used purely as an auxiliary notification channel for StorageEvents.
 */
export const defaultNotificationAdapter: StorageNotificationAdapter = {
  getItem: (key: string) => {
    try {
      return typeof localStorage !== 'undefined' ? localStorage.getItem(key) : null;
    } catch {
      return null;
    }
  },
  setItem: (key: string, value: string) => {
    try {
      if (typeof localStorage !== 'undefined') {
        localStorage.setItem(key, value);
      }
    } catch (e) {
      console.warn('Failed to set localStorage notification key:', key, e);
    }
  },
  removeItem: (key: string) => {
    try {
      if (typeof localStorage !== 'undefined') {
        localStorage.removeItem(key);
      }
    } catch (e) {
      console.warn('Failed to remove localStorage notification key:', key, e);
    }
  },
};

let defaultDbGetter = getDB;

export function setDefaultDbGetter(getter: typeof getDB) {
  defaultDbGetter = getter;
}

/**
 * Default TransactionalTimerDB implementation using IndexedDB 'tasks' and 'settings' stores.
 */
export const defaultTransactionalTimerDB: TransactionalTimerDB = {
  async runTransaction<T>(operation: (stores: TimerStores) => Promise<T>, generation?: string): Promise<T> {
    const db = await defaultDbGetter();
    const tx = db.transaction(['tasks', 'settings', 'categories', 'series', 'slots', 'projects'], 'readwrite');
    const tasksStore = tx.objectStore('tasks');
    const settingsStore = tx.objectStore('settings');

    const stores = {
      getFocus: async (): Promise<FocusWorkflow | null> => {
        const record = await settingsStore.get('focus_workflow');
        return record?.id === 'focus_workflow' ? record.state : null;
      },
      saveFocus: async (state: FocusWorkflow) => { await settingsStore.put({ id: 'focus_workflow', state }); },
      getTasks: () => tasksStore.getAll(),
      getSeries: () => tx.objectStore('series').getAll(),
      getSlots: () => tx.objectStore('slots').getAll(),
      putSeries: (entry: RecurringSeries) => tx.objectStore('series').put(entry),
      putSlot: (slot: OccurrenceSlot) => tx.objectStore('slots').put(slot),
      projectExists: async (id: string) => !!await tx.objectStore('projects').get(id),
      categoryExists: async (id: string) => !!await tx.objectStore('categories').get(id),
      deleteTask: async (id: string) => { await tasksStore.delete(id); },
      getTask: async (id: string): Promise<Task | undefined> => {
        return await tasksStore.get(id);
      },
      saveTask: async (task: Task): Promise<void> => {
        await tasksStore.put(task);
      },
      getActiveTimer: async (): Promise<ActiveTimerState | null> => {
        const record = await settingsStore.get('active_task_timer');
        if (record?.id === 'active_task_timer') {
          return parseActiveTimerState(JSON.stringify(record.state));
        }
        return null;
      },
      saveActiveTimer: async (state: ActiveTimerState | null): Promise<void> => {
        if (state) {
          await settingsStore.put({ id: 'active_task_timer', state });
        } else {
          await settingsStore.delete('active_task_timer');
        }
      },
    };

    try {
      if (generation !== undefined) {
        const revision = await settingsStore.get('workspace_generation');
        if ((revision?.id === 'workspace_generation' ? revision.generation : 'legacy') !== generation) {
          throw new Error('The workspace changed in another tab. Retry from the current workspace.');
        }
      }
      const result = await operation(stores);
      await tx.done;
      return result;
    } catch (error) {
      try { tx.abort(); } catch { /* Transaction already ended. */ }
      await tx.done.catch(() => undefined);
      throw error;
    }
  },

  async getActiveTimer(): Promise<ActiveTimerState | null> {
    try {
      const db = await defaultDbGetter();
      const record = await db.get('settings', 'active_task_timer');
      if (record?.id === 'active_task_timer') {
        return parseActiveTimerState(JSON.stringify(record.state));
      }
    } catch (e) {
      console.warn('Failed to read active timer from DB settings store:', e);
    }
    return null;
  },

  async getTask(id: string): Promise<Task | undefined> {
    const db = await defaultDbGetter();
    return await db.get('tasks', id);
  },
};

export type TaskChange = { id: string; patch: (task: Task, activeTimer: ActiveTimerState | null) => Partial<Task> | null | undefined };
export type TaskMutationPlan = { changes: TaskChange[]; additions?: Task[]; series?: RecurringSeries[]; slots?: OccurrenceSlot[] };

export const timerFields = (task: Task) => ({
  timerSessions: task.timerSessions,
  actualTime: task.actualTime,
  totalTrackedSeconds: task.totalTrackedSeconds,
  timerResetId: task.timerResetId,
});

export interface MutationResult {
  activeTimer: ActiveTimerState | null;
  updatedTasks: Task[];
}

interface ResetHistory {
  taskId: string;
  resetId: string;
  sessions: TimerSession[];
  extraSeconds: number;
}

export class TimerCoordinator {
  private lock: LockAdapter;
  private db: TransactionalTimerDB;
  private notifications: StorageNotificationAdapter;
  private generation?: string;

  constructor(
    lock: LockAdapter = defaultLockAdapter,
    db: TransactionalTimerDB = defaultTransactionalTimerDB,
    notifications: StorageNotificationAdapter = defaultNotificationAdapter,
  ) {
    this.lock = lock;
    this.db = db;
    this.notifications = notifications;
  }

  forWorkspace(generation: string): TimerCoordinator {
    const scoped = new TimerCoordinator(this.lock, this.db, this.notifications);
    scoped.generation = generation;
    return scoped;
  }

  private async commit<T>(operation: (stores: TimerStores) => Promise<T>, now = Date.now()): Promise<T> {
    return this.lock.request(TIMER_COORDINATION_LOCK, async () => {
      const result = await this.db.runTransaction(async (stores) => {
        await this.reconcileFocus(stores, now);
        const value = await operation(stores);
        await this.reconcileFocus(stores, now);
        return value;
      }, this.generation);
      this.notify();
      return result;
    });
  }

  private notify() {
    try {
      this.notifications.setItem(ACTIVE_TIMER_STORAGE_KEY, crypto.randomUUID());
    } catch { /* IndexedDB has already committed. */ }
  }

  async reconcileFocusDeadline(now = Date.now()): Promise<void> {
    await this.lock.request(TIMER_COORDINATION_LOCK, async () => {
      const changed = await this.db.runTransaction((stores) => this.reconcileFocus(stores, now), this.generation);
      if (changed) this.notify();
    });
  }

  private async reconcileFocus(stores: TimerStores, now: number): Promise<boolean> {
    const focus = await stores.getFocus();
    if (!focus) return false;
    const task = focus.taskId ? await stores.getTask(focus.taskId) : null;
    const expired = Number.isFinite(now) && focus.status === 'running' && focus.deadline !== null && now >= focus.deadline;
    const active = await stores.getActiveTimer();
    let next: FocusWorkflow;
    if (focus.taskId && (!task || task.completed || task.archived)) {
      next = readyFocus(null, focus.phase, 'task-unavailable');
    } else if ((focus.timer && !matchesFocusTimer(active, focus.timer)) ||
      (focus.phase === 'break' && focus.status !== 'ready' && focus.taskId &&
        active?.taskId === focus.taskId && active.isRunning)) {
      next = readyFocus(focus.taskId, 'work', 'interrupted');
    } else if (expired) {
      if (active && matchesFocusTimer(active, focus.timer)) {
        await this.transitionTimer(stores, 'stop', focusTimerEnd(focus, active, now), active);
      }
      next = focus.phase === 'work' ? readyFocus(focus.taskId, 'break', 'work-complete')
        : readyFocus(focus.taskId, 'work', 'break-complete');
    } else {
      return false;
    }
    await stores.saveFocus(next);
    return true;
  }

  runFocusAction(command: FocusCommand, revision: string | null, now = Date.now()): Promise<void> {
    return this.commit(async (stores) => {
      const current = await stores.getFocus();
      if ((current?.revision ?? null) !== revision) return;
      const focus = current ?? readyFocus();
      let next: FocusWorkflow;
      if (command.type === 'select') {
        if (focus.status !== 'ready') return;
        const task = command.taskId ? await stores.getTask(command.taskId) : null;
        if (command.taskId && (!task || task.completed || task.archived)) return;
        next = readyFocus(command.taskId, focus.phase);
      } else if (command.type === 'start') {
        if (focus.status === 'running') return;
        let timer = null;
        if (focus.phase === 'work' && focus.taskId) {
          timer = focus.timer
            ? (await this.transitionTimer(stores, 'resume', now, focus.timer)).activeTimer
            : (await this.startTaskTimer(stores, focus.taskId, now)).activeTimer;
        } else if (focus.phase === 'break' && focus.taskId) {
          const active = await stores.getActiveTimer();
          // A standalone timer for the selected task belongs to its own workflow.
          if (active?.isRunning && active.taskId === focus.taskId) {
            throw new Error('Pause or stop the selected task timer before starting a break.');
          }
        }
        next = { ...focus, status: 'running', deadline: now + focus.remainingMs, timer, notice: undefined };
      } else if (command.type === 'pause') {
        if (focus.status !== 'running') return;
        const timer = focus.timer
          ? (await this.transitionTimer(stores, 'pause', now, focus.timer)).activeTimer : null;
        next = { ...focus, status: 'paused', deadline: null, remainingMs: remainingFocusMs(focus, now), timer };
      } else {
        if (focus.timer) await this.transitionTimer(stores, 'stop', now, focus.timer);
        next = readyFocus(focus.taskId, command.type === 'preset' ? command.phase : focus.phase);
      }
      await stores.saveFocus({ ...next, revision: crypto.randomUUID() });
    }, now);
  }

  getAuthoritativeTimer() {
    return this.db.getActiveTimer();
  }

  private finalize(task: Task, active: ActiveTimerState, now: number): Task {
    const session = createFinalizedSession(active, now);
    if (!session || task.timerSessions?.some((entry) => entry.id === session.id)) return task;
    return applySessionToTask(task, session);
  }

  startTimer(taskId: string, now = Date.now()): Promise<MutationResult> {
    return this.commit((stores) => this.startTaskTimer(stores, taskId, now), now);
  }

  private async startTaskTimer(stores: TimerStores, taskId: string, now: number): Promise<MutationResult> {
    const task = await stores.getTask(taskId);
    if (!task || task.completed || task.archived) throw new Error('Task is unavailable for tracking');
    const current = await stores.getActiveTimer();
    const updatedTasks: Task[] = [];
    if (current?.taskId === taskId && current.isRunning) return { activeTimer: current, updatedTasks };
    if (current?.isRunning) {
      const previous = await stores.getTask(current.taskId);
      if (previous) {
        const updated = this.finalize(previous, current, now);
        await stores.saveTask(updated);
        updatedTasks.push(updated);
      }
    }
    const activeTimer = { taskId, startTime: new Date(now).toISOString(), isRunning: true, sessionId: crypto.randomUUID() };
    await stores.saveActiveTimer(activeTimer);
    return { activeTimer, updatedTasks };
  }

  pauseTimer(now = Date.now(), expected?: ActiveTimerState) {
    return this.transition('pause', now, expected);
  }

  resumeTimer(now = Date.now(), expected?: ActiveTimerState) {
    return this.transition('resume', now, expected);
  }

  stopTimer(now = Date.now(), expected?: ActiveTimerState) {
    return this.transition('stop', now, expected);
  }

  private transition(action: 'pause' | 'resume' | 'stop', now: number, expected?: ActiveTimerState): Promise<MutationResult> {
    return this.commit(async (stores) => {
      const focus = await stores.getFocus();
      const previous = await stores.getActiveTimer();
      const result = await this.transitionTimer(stores, action, now, expected);
      if (focus && action !== 'stop' && result.activeTimer && matchesFocusTimer(previous, focus.timer)
        && (!expected || matchesFocusTimer(previous, expected))
        && previous?.isRunning !== result.activeTimer.isRunning) {
        const running = result.activeTimer.isRunning;
        await stores.saveFocus({ ...focus, revision: crypto.randomUUID(), timer: result.activeTimer,
          status: running ? 'running' : 'paused',
          remainingMs: remainingFocusMs(focus, now), deadline: running ? now + focus.remainingMs : null });
      }
      return result;
    }, now);
  }

  private async transitionTimer(
    stores: TimerStores, action: 'pause' | 'resume' | 'stop', now: number, expected?: ActiveTimerState,
  ): Promise<MutationResult> {
    const current = await stores.getActiveTimer();
    const updatedTasks: Task[] = [];
    if (!current || (expected && (current.taskId !== expected.taskId ||
      current.isRunning !== expected.isRunning || timerSegmentId(current) !== timerSegmentId(expected)))) {
      return { activeTimer: current, updatedTasks };
    }
    const task = await stores.getTask(current.taskId);
    if (!task || task.completed || task.archived) {
      await stores.saveActiveTimer(null);
      return { activeTimer: null, updatedTasks };
    }
    if ((action === 'pause' && !current.isRunning) || (action === 'resume' && current.isRunning)) {
      return { activeTimer: current, updatedTasks };
    }
    const updated = this.finalize(task, current, now);
    if (updated !== task) {
      await stores.saveTask(updated);
      updatedTasks.push(updated);
    }
    const activeTimer = action === 'stop' ? null : {
      taskId: current.taskId, startTime: new Date(now).toISOString(),
      isRunning: action === 'resume', sessionId: crypto.randomUUID(),
    };
    await stores.saveActiveTimer(activeTimer);
    return { activeTimer, updatedTasks };
  }


  resetTimer(taskId: string, now = Date.now()): Promise<MutationResult & { history?: ResetHistory }> {
    return this.commit(async (stores) => {
      const current = await stores.getActiveTimer();
      const task = await stores.getTask(taskId);
      if (!task || task.completed || task.archived) return { activeTimer: current, updatedTasks: [] };
      const saved = current?.taskId === taskId ? this.finalize(task, current, now) : task;
      const sessions = saved.timerSessions ?? [];
      const represented = sessions.reduce((n, session) => n + session.durationSeconds, 0);
      const resetId = crypto.randomUUID();
      const updated = { ...task, timerResetId: resetId, timerSessions: [], totalTrackedSeconds: 0, actualTime: 0 };
      await stores.saveTask(updated);
      const activeTimer = current?.taskId === taskId ? null : current;
      if (current !== activeTimer) await stores.saveActiveTimer(activeTimer);
      return { activeTimer, updatedTasks: [updated], history: {
        taskId, resetId, sessions,
        extraSeconds: Math.max(0, (saved.totalTrackedSeconds ?? (saved.actualTime ?? 0) * 60) - represented),
      } };
    }, now);
  }

  undoReset(history: ResetHistory): Promise<MutationResult> {
    return this.commit(async (stores) => {
      const activeTimer = await stores.getActiveTimer();
      const task = await stores.getTask(history.taskId);
      if (!task || task.timerResetId !== history.resetId) return { activeTimer, updatedTasks: [] };
      const current = task.timerSessions ?? [];
      const ids = new Set(current.map((session) => session.id));
      const restored = history.sessions.filter((session) => {
        if (ids.has(session.id)) return false;
        ids.add(session.id);
        return true;
      });
      const totalTrackedSeconds = (task.totalTrackedSeconds ?? current.reduce((n, session) => n + session.durationSeconds, 0))
        + history.extraSeconds + restored.reduce((n, session) => n + session.durationSeconds, 0);
      const updated = { ...task, timerResetId: undefined, timerSessions: [...restored, ...current],
        totalTrackedSeconds, actualTime: Math.round(totalTrackedSeconds / 60) };
      await stores.saveTask(updated);
      return { activeTimer, updatedTasks: [updated] };
    });
  }

  mutateTasks(
    changesOrPlan: TaskChange[] | ((tasks: Task[], series: RecurringSeries[], slots: OccurrenceSlot[], focus: FocusWorkflow | null, active: ActiveTimerState | null) => TaskMutationPlan),
    additions: Task[] = [],
    now = Date.now(),
  ): Promise<MutationResult & { deletedTasks: Task[] }> {
    return this.commit(async (stores) => {
      let activeTimer = await stores.getActiveTimer();
      const updatedTasks: Task[] = [];
      const deletedTasks: Task[] = [];
      const plan = typeof changesOrPlan === 'function'
        ? changesOrPlan(await stores.getTasks(), await stores.getSeries?.() ?? [], await stores.getSlots?.() ?? [], await stores.getFocus(), activeTimer) : { changes: changesOrPlan, additions };
      for (const entry of plan.series ?? []) {
        const revisions = [];
        for (const revision of entry.revisions) {
          const defaults = { ...revision.defaults };
          if (defaults.categoryId && stores.categoryExists && !await stores.categoryExists(defaults.categoryId)) defaults.categoryId = '';
          if (defaults.projectId && stores.projectExists && !await stores.projectExists(defaults.projectId)) defaults.projectId = undefined;
          revisions.push({ ...revision, defaults });
        }
        await stores.putSeries?.({ ...entry, revisions });
      }
      for (const slot of plan.slots ?? []) await stores.putSlot?.(slot);
      for (const { id, patch } of plan.changes) {
        const task = await stores.getTask(id);
        if (!task) continue;
        const fields = patch(task, activeTimer);
        if (fields === undefined) continue;
        let latest = task;
        if (activeTimer?.taskId === id && (!fields || fields.completed || fields.archived)) {
          latest = this.finalize(task, activeTimer, now);
          await stores.saveActiveTimer(null);
          activeTimer = null;
        }
        if (fields) {
          const updated = { ...latest, ...fields, ...timerFields(latest), id };
          if (fields.categoryId && stores.categoryExists && !await stores.categoryExists(fields.categoryId)) updated.categoryId = '';
          if (fields.projectId && stores.projectExists && !await stores.projectExists(fields.projectId)) updated.projectId = undefined;
          await stores.saveTask(updated);
          updatedTasks.push(updated);
        } else {
          await stores.deleteTask(id);
          deletedTasks.push({ ...latest, timerResetId: undefined });
        }
      }
      for (const task of plan.additions ?? []) {
        if (await stores.getTask(task.id)) continue;
        const added = task.categoryId && stores.categoryExists && !await stores.categoryExists(task.categoryId)
          ? { ...task, categoryId: '' } : task;
        if (added.projectId && stores.projectExists && !await stores.projectExists(added.projectId)) {
          await stores.saveTask({ ...added, projectId: undefined });
        } else await stores.saveTask(added);
        updatedTasks.push(added);
      }
      return { activeTimer, updatedTasks, deletedTasks };
    }, now);
  }

  handleTaskLifecycleTermination(taskId: string, now = Date.now()) {
    return this.commit(async (stores) => {
      const activeTimer = await stores.getActiveTimer();
      if (activeTimer?.taskId !== taskId) return { activeTimer, flushedTask: null };
      const task = await stores.getTask(taskId);
      const flushedTask = task ? this.finalize(task, activeTimer, now) : null;
      if (flushedTask) await stores.saveTask(flushedTask);
      await stores.saveActiveTimer(null);
      return { activeTimer: null, flushedTask };
    }, now);
  }

  reconcileOnStartup(): Promise<ActiveTimerState | null> {
    return this.commit(async (stores) => {
      const activeTimer = await stores.getActiveTimer();
      if (!activeTimer) return null;
      const task = await stores.getTask(activeTimer.taskId);
      if (task && !task.completed && !task.archived) return activeTimer;
      await stores.saveActiveTimer(null);
      return null;
    });
  }
}

export const defaultTimerCoordinator = new TimerCoordinator();

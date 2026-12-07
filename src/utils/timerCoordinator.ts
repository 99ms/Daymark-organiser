import { detachGoalLink, protectedGoalTasks, restoreGoalLink } from './goalTracking.ts';
import type { TimeBlock } from '../types/index.ts';
import { timeBlockTitle } from './timeBlocks.ts';
import type { OccurrenceSlot, RecurringSeries } from '../types/index.ts';
import { getDB, goalStores, notifyWorkspaceChange, reconcileGoalRecords } from '../services/db.ts';
import type { ActiveTimerState, Goal, Task, TimerSession } from '../types';
import type { MeasuredTimer } from '../types/index.ts';
import type { MeasuredOwner, MeasuredTarget } from '../types/measuredTime.ts';
import { canRunMeasured, measuredTimerStores, resolveMeasuredTarget, settleMeasuredTimer, validateMeasuredBlock } from '../services/measuredTimers.ts';
import {
  ACTIVE_TIMER_STORAGE_KEY,
  parseActiveTimerState,
  settleTaskSegment,
  timerOwner,
  sameTimerOwner,
  createFinalizedSession,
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
  now?: number;
  measuredChanged?: boolean;
  getGoals?: () => Promise<Goal[]>;
  saveGoal?: (goal: Goal) => Promise<unknown>;
  getTimeBlock?: (id: string) => Promise<TimeBlock | undefined>;
  getTimeBlocks?: () => Promise<TimeBlock[]>;
  putTimeBlock?: (block: TimeBlock) => Promise<unknown>;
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
  resolveMeasured?: (owner: MeasuredOwner, now: number) => Promise<MeasuredTarget | undefined>;
  canRunMeasured?: (owner: MeasuredOwner, now: number) => Promise<boolean>;
  settleMeasured?: (timer: MeasuredTimer, now: number) => Promise<void>;
  validateMeasuredBlock?: (owner: MeasuredOwner, id: string, revision?: string) => Promise<void>;
}

export interface TransactionalTimerDB {
  runTransaction<T>(operation: (stores: TimerStores) => Promise<T>, generation?: string, now?: number): Promise<T>;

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
  async runTransaction<T>(operation: (stores: TimerStores) => Promise<T>, generation?: string, requestedTime?: number): Promise<T> {
    const db = await defaultDbGetter();
    const tx = db.transaction([...new Set([...goalStores, 'categories', 'series', 'projects', 'timeBlocks', ...measuredTimerStores] as const)], 'readwrite');
    const tasksStore = tx.objectStore('tasks');
    const settingsStore = tx.objectStore('settings');

    const stores: TimerStores = {
      resolveMeasured: (owner, now) => resolveMeasuredTarget(tx, owner, now),
      validateMeasuredBlock: (owner, id, revision) => validateMeasuredBlock(tx, owner, id, revision),
      canRunMeasured: (owner, now) => canRunMeasured(tx, owner, now),
      settleMeasured: async (active, now) => {
        await settleMeasuredTimer(tx, active, now);
        stores.measuredChanged = true;
      },
      getFocus: async (): Promise<FocusWorkflow | null> => {
        const record = await settingsStore.get('focus_workflow');
        return record?.id === 'focus_workflow' ? record.state : null;
      },
      saveFocus: async (state: FocusWorkflow) => { await settingsStore.put({ id: 'focus_workflow', state }); },
      getTasks: () => tasksStore.getAll(),
      getGoals: () => tx.objectStore('goals').getAll(),
      saveGoal: (goal: Goal) => tx.objectStore('goals').put(goal),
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
      getTimeBlock: (id: string) => tx.objectStore('timeBlocks').get(id),
      getTimeBlocks: () => tx.objectStore('timeBlocks').getAll(),
      putTimeBlock: (block: TimeBlock) => tx.objectStore('timeBlocks').put(block),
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
      stores.now = requestedTime ?? Date.now();
      await reconcileGoalRecords(tx, stores.now, Infinity, () => { stores.measuredChanged = true; });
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
export type TaskMutationPlan = { changes: TaskChange[]; additions?: Task[]; series?: RecurringSeries[]; slots?: OccurrenceSlot[]; detachTimeBlocks?: { taskId: string; token: string }; restoreTimeBlocks?: { taskId: string; token: string } };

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

  private async commit<T>(operation: (stores: TimerStores, now: number) => Promise<T>, requestedTime?: number): Promise<T> {
    return this.lock.request(TIMER_COORDINATION_LOCK, async () => {
      const { result, measured } = await this.db.runTransaction(async (stores) => {
        const now = stores.now ?? requestedTime ?? Date.now();
        await this.reconcileFocus(stores, now);
        const value = await operation(stores, now);
        await this.reconcileFocus(stores, now);
        return { result: value, measured: stores.measuredChanged };
      }, this.generation, requestedTime);
      this.notify(measured);
      return result;
    });
  }

  private notify(measured?: boolean) {
    if (measured && this.notifications === defaultNotificationAdapter) {
      notifyWorkspaceChange('habits');
      return;
    }
    try {
      this.notifications.setItem(ACTIVE_TIMER_STORAGE_KEY, crypto.randomUUID());
    } catch { /* IndexedDB has already committed. */ }
  }

  private async finishSegment(stores: TimerStores, active: ActiveTimerState, now: number, updatedTasks: Task[]) {
    if (!active.isRunning) return;
    if (active.owner) {
      if (!stores.settleMeasured) throw new Error('Measured timer storage is unavailable.');
      await stores.settleMeasured(active, now);
      return;
    }
    const task = await stores.getTask(active.taskId);
    if (!task) return;
    const updated = this.finalize(task, active, now);
    if (updated !== task) {
      await stores.saveTask(updated);
      updatedTasks.push(updated);
    }
  }

  async reconcileFocusDeadline(requestedTime?: number): Promise<void> {
    await this.lock.request(TIMER_COORDINATION_LOCK, async () => {
      const { changed, measured } = await this.db.runTransaction(async (stores) => ({
        changed: await this.reconcileFocus(stores, stores.now ?? requestedTime ?? Date.now()), measured: stores.measuredChanged,
      }), this.generation, requestedTime);
      if (changed || measured) this.notify(measured);
    });
  }

  private async reconcileFocus(stores: TimerStores, now: number): Promise<boolean> {
    const focus = await stores.getFocus();
    if (!focus) return false;
    const task = focus.taskId ? await stores.getTask(focus.taskId) : null;
    const expired = Number.isFinite(now) && focus.status === 'running' && focus.deadline !== null && now >= focus.deadline;
    const active = await stores.getActiveTimer();
    const selectedRunning = active?.isRunning && (focus.measured ?
      sameTimerOwner(timerOwner(active), focus.measured.owner) : focus.taskId && active.taskId === focus.taskId);
    let next: FocusWorkflow;
    if (focus.taskId && (!task || task.completed || task.archived || task.recurrenceSkipped)) {
      next = readyFocus(null, focus.phase, 'task-unavailable');
    } else if (focus.measured && !matchesFocusTimer(active, focus.timer) &&
      !await stores.resolveMeasured?.(focus.measured.owner, now)) {
      next = readyFocus(null, focus.phase, 'owner-unavailable');
    } else if ((focus.timer && !matchesFocusTimer(active, focus.timer)) ||
      (focus.phase === 'break' && focus.status !== 'ready' && selectedRunning)) {
      next = { ...readyFocus(focus.taskId, 'work', 'interrupted'), measured: focus.measured };
    } else if (expired) {
      if (active && matchesFocusTimer(active, focus.timer)) {
        await this.transitionTimer(stores, 'stop', focusTimerEnd(focus, active, now), active);
      }
      next = { ...(focus.phase === 'work' ? readyFocus(focus.taskId, 'break', 'work-complete')
        : readyFocus(focus.taskId, 'work', 'break-complete')), blockId: focus.blockId, blockRevision: focus.blockRevision, measured: focus.measured };
    } else {
      return false;
    }
    await stores.saveFocus(next);
    return true;
  }

  runFocusAction(command: FocusCommand, revision: string | null, requestedTime?: number): Promise<void> {
    return this.commit(async (stores, now) => {
      const current = await stores.getFocus();
      if ((current?.revision ?? null) !== revision) {
        if ((command.type === 'select' || command.type === 'select-measured') && command.blockId) {
          throw new Error('Focus changed in another tab. Reopen the block and try again.');
        }
        return;
      }
      const focus = current ?? readyFocus();
      let next: FocusWorkflow;
      if (command.type === 'select-measured') {
        if (focus.status !== 'ready') throw new Error('Stop the current Focus phase before selecting a different owner.');
        const measured = await stores.resolveMeasured?.(command.owner, now);
        if (!measured) throw new Error('This owner is unavailable for Focus.');
        if (command.blockId) await stores.validateMeasuredBlock?.(command.owner, command.blockId, command.blockRevision);
        next = { ...readyFocus(), measured: { ...measured, blockId: command.blockId },
          blockId: command.blockId, blockRevision: command.blockRevision };
      } else if (command.type === 'select') {
        if (focus.status !== 'ready') {
          if (command.blockId && focus.taskId === command.taskId &&
            (focus.blockId ?? focus.timer?.blockId) === command.blockId) return;
          if (command.blockId) throw new Error('Stop the current Focus session before selecting a different block.');
          return;
        }
        const task = command.taskId ? await stores.getTask(command.taskId) : null;
        if (command.taskId && (!task || task.completed || task.archived || task.recurrenceSkipped)) return;
        if (command.blockId && task) await this.validateBlock(stores, task.id, command.blockId, command.blockRevision);
        next = { ...readyFocus(command.taskId, command.blockId ? 'work' : focus.phase), blockId: command.blockId };
      } else if (command.type === 'start') {
        if (focus.status === 'running') return;
        let timer = null;
        if (focus.phase === 'work' && focus.measured) {
          const running = await stores.getActiveTimer();
          const adoptedBlock = running?.owner && sameTimerOwner(running.owner, focus.measured.owner) ? running.blockId : undefined;
          const blockId = focus.blockId ?? adoptedBlock;
          timer = focus.timer
            ? (await this.transitionTimer(stores, 'resume', now, focus.timer)).activeTimer
            : (await this.startMeasuredTimer(stores, focus.measured.owner, now, command.expectedTimer, command.confirmAttribution,
                blockId ? { id: blockId, revision: focus.blockRevision } : undefined)).activeTimer;
        } else if (focus.phase === 'work' && focus.taskId) {
          timer = focus.timer
            ? (await this.transitionTimer(stores, 'resume', now, focus.timer)).activeTimer
            : (await this.startTaskTimer(stores, focus.taskId, now, focus.blockId,
                command.expectedTimer, command.confirmAttribution)).activeTimer;
        } else if (focus.phase === 'break' && (focus.taskId || focus.measured)) {
          const active = await stores.getActiveTimer();
          // A standalone timer for the selected task belongs to its own workflow.
          if (active?.isRunning && (focus.measured ? sameTimerOwner(timerOwner(active), focus.measured.owner) : active.taskId === focus.taskId)) {
            throw new Error('Pause or stop the selected timer before starting a break.');
          }
        }
        next = { ...focus, blockId: focus.blockId ?? timer?.blockId, status: 'running', deadline: now + focus.remainingMs, timer, notice: undefined };
      } else if (command.type === 'pause') {
        if (focus.status !== 'running') return;
        const timer = focus.timer
          ? (await this.transitionTimer(stores, 'pause', now, focus.timer)).activeTimer : null;
        next = { ...focus, status: 'paused', deadline: null, remainingMs: remainingFocusMs(focus, now), timer };
      } else {
        if (focus.timer) await this.transitionTimer(stores, 'stop', now, focus.timer);
        next = { ...readyFocus(focus.taskId, command.type === 'preset' ? command.phase : focus.phase),
          blockId: focus.blockId, blockRevision: focus.blockRevision, measured: focus.measured };
      }
      await stores.saveFocus({ ...next, revision: crypto.randomUUID() });
    }, requestedTime);
  }

  getAuthoritativeTimer() {
    return this.db.getActiveTimer();
  }

  private finalize(task: Task, active: ActiveTimerState, now: number): Task {
    return settleTaskSegment(task, active, now);
  }

  startTimer(taskId: string, requestedTime?: number, expected?: ActiveTimerState | null, confirmed = false): Promise<MutationResult> {
    return this.commit((stores, now) => this.startTaskTimer(stores, taskId, now, undefined, expected, confirmed), requestedTime);
  }

  startMeasured(owner: MeasuredOwner, expected: ActiveTimerState | null, confirmed: boolean, requestedTime?: number,
    block?: { id: string; revision: string }) {
    return this.commit((stores, now) => this.startMeasuredTimer(stores, owner, now, expected, confirmed, block), requestedTime);
  }

  private async startMeasuredTimer(stores: TimerStores, owner: MeasuredOwner, now: number,
    expected?: ActiveTimerState | null, confirmed = false, block?: { id: string; revision?: string }): Promise<MutationResult> {
    const target = await stores.resolveMeasured?.(owner, now);
    if (!target || !await stores.canRunMeasured?.(owner, now)) throw new Error('This owner is unavailable for timing.');
    if (block) await stores.validateMeasuredBlock?.(owner, block.id, block.revision);
    const current = await stores.getActiveTimer();
    const same = current && sameTimerOwner(timerOwner(current), owner) && current.blockId === block?.id;
    this.checkSwitch(current, expected, confirmed, Boolean(current && !same), 'This timer');
    if (same && current.isRunning) return { activeTimer: current, updatedTasks: [] };
    if (same) return this.transitionTimer(stores, 'resume', now, current);
    const updatedTasks: Task[] = [];
    if (current) await this.finishSegment(stores, current, now, updatedTasks);
    const activeTimer = { ...target, ...(block ? { blockId: block.id } : {}),
      startTime: new Date(now).toISOString(), isRunning: true, sessionId: crypto.randomUUID() };
    await stores.saveActiveTimer(activeTimer);
    return { activeTimer, updatedTasks };
  }

  private checkSwitch(current: ActiveTimerState | null, expected: ActiveTimerState | null | undefined,
    confirmed: boolean, switching: boolean, label: string) {
    if (expected !== undefined && (expected ? !matchesFocusTimer(current, expected) : current !== null)) {
      throw new Error('The active timer changed. Check it before starting again.');
    }
    if (switching && (!confirmed || !expected)) throw new Error('Confirm the change from the current owner. ' + label + ' will start after confirmation.');
  }

  startBlockTimer(taskId: string, blockId: string, blockRevision: string,
    expected: ActiveTimerState | null, confirmed: boolean, requestedTime?: number): Promise<MutationResult> {
    return this.commit(async (stores, now) => {
      await this.validateBlock(stores, taskId, blockId, blockRevision);
      return this.startTaskTimer(stores, taskId, now, blockId, expected, confirmed);
    }, requestedTime);
  }

  private async validateBlock(stores: TimerStores, taskId: string, blockId: string, revision?: string) {
    const block = await stores.getTimeBlock?.(blockId);
    if (!block || block.deleted || block.type !== 'task' || block.taskId !== taskId ||
      (revision !== undefined && revision !== block.revision)) throw new Error('This block changed or is unavailable for tracking.');
  }

  private async startTaskTimer(stores: TimerStores, taskId: string, now: number, blockId?: string, expected?: ActiveTimerState | null, confirmed = false): Promise<MutationResult> {
    const task = await stores.getTask(taskId);
    if (!task || task.completed || task.archived || task.recurrenceSkipped) throw new Error('Task is unavailable for tracking');
    const current = await stores.getActiveTimer();
    const updatedTasks: Task[] = [];
    this.checkSwitch(current, expected, confirmed, Boolean(current && current.taskId !== taskId &&
      (current.owner || (!blockId && expected !== undefined))), 'The task timer');
    if (blockId) {
      await this.validateBlock(stores, taskId, blockId);
      // An expired matched Focus segment may already have settled in the preflight.
      if (expected !== undefined && (expected ? !matchesFocusTimer(current, expected) : current !== null)) {
        throw new Error('The active timer changed. Check it before starting this block.');
      }
      if (current?.taskId === taskId && current.isRunning && current.blockId !== blockId && !confirmed) {
        throw new Error('Confirm the change from the running timer before starting this block.');
      }
    }
    if (current?.taskId === taskId && current.isRunning && (!blockId || current.blockId === blockId)) {
      return { activeTimer: current, updatedTasks };
    }
    if (current?.isRunning) await this.finishSegment(stores, current, now, updatedTasks);
    const activeTimer = { taskId, startTime: new Date(now).toISOString(), isRunning: true, sessionId: crypto.randomUUID(), ...(blockId ? { blockId } : {}) };
    await stores.saveActiveTimer(activeTimer);
    return { activeTimer, updatedTasks };
  }

  pauseTimer(requestedTime?: number, expected?: ActiveTimerState) {
    return this.transition('pause', requestedTime, expected);
  }

  resumeTimer(requestedTime?: number, expected?: ActiveTimerState) {
    return this.transition('resume', requestedTime, expected);
  }

  stopTimer(requestedTime?: number, expected?: ActiveTimerState) {
    return this.transition('stop', requestedTime, expected);
  }

  private transition(action: 'pause' | 'resume' | 'stop', requestedTime: number | undefined, expected?: ActiveTimerState): Promise<MutationResult> {
    return this.commit(async (stores, now) => {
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
    }, requestedTime);
  }

  private async transitionTimer(
    stores: TimerStores, action: 'pause' | 'resume' | 'stop', now: number, expected?: ActiveTimerState,
  ): Promise<MutationResult> {
    const current = await stores.getActiveTimer();
    const updatedTasks: Task[] = [];
    if (!current || (expected && !matchesFocusTimer(current, expected))) {
      return { activeTimer: current, updatedTasks };
    }
    if (current.owner) {
      if ((action === 'pause' && !current.isRunning) || (action === 'resume' && current.isRunning)) {
        return { activeTimer: current, updatedTasks };
      }
      if (action === 'resume' && !await stores.canRunMeasured?.(current.owner, now)) {
        throw new Error('This owner is unavailable for timing. You can stop the paused timer.');
      }
      if (action === 'resume' && current.blockId) await stores.validateMeasuredBlock?.(current.owner, current.blockId);
      await this.finishSegment(stores, current, now, updatedTasks);
      const activeTimer = action === 'stop' ? null : { ...current, pausedByRoutine: undefined,
        trackedSeconds: (current.trackedSeconds ?? 0) + (createFinalizedSession(current, now)?.durationSeconds ?? 0),
        startTime: new Date(now).toISOString(), isRunning: action === 'resume', sessionId: crypto.randomUUID() };
      await stores.saveActiveTimer(activeTimer);
      return { activeTimer, updatedTasks };
    }
    const task = await stores.getTask(current.taskId);
    if (!task || task.completed || task.archived || task.recurrenceSkipped) {
      await stores.saveActiveTimer(null);
      return { activeTimer: null, updatedTasks };
    }
    if ((action === 'pause' && !current.isRunning) || (action === 'resume' && current.isRunning)) {
      return { activeTimer: current, updatedTasks };
    }
    if (action === 'resume' && current.blockId) await this.validateBlock(stores, task.id, current.blockId);
    const updated = this.finalize(task, current, now);
    if (updated !== task) {
      await stores.saveTask(updated);
      updatedTasks.push(updated);
    }
    const activeTimer = action === 'stop' ? null : {
      taskId: current.taskId, startTime: new Date(now).toISOString(),
      isRunning: action === 'resume', sessionId: crypto.randomUUID(),
      ...(current.blockId ? { blockId: current.blockId } : {}),
    };
    await stores.saveActiveTimer(activeTimer);
    return { activeTimer, updatedTasks };
  }


  resetTimer(taskId: string, requestedTime?: number): Promise<MutationResult & { history?: ResetHistory }> {
    return this.commit(async (stores, now) => {
      const current = await stores.getActiveTimer();
      const task = await stores.getTask(taskId);
      if (!task || task.completed || task.archived || task.recurrenceSkipped) return { activeTimer: current, updatedTasks: [] };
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
    }, requestedTime);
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
    changesOrPlan: TaskChange[] | ((tasks: Task[], series: RecurringSeries[], slots: OccurrenceSlot[], focus: FocusWorkflow | null, active: ActiveTimerState | null, scheduled: ReadonlySet<string>, now: number) => TaskMutationPlan),
    additions: Task[] = [],
    requestedTime?: number,
  ): Promise<MutationResult & { deletedTasks: Task[] }> {
    return this.commit(async (stores, now) => {
      let activeTimer = await stores.getActiveTimer();
      const updatedTasks: Task[] = [];
      const deletedTasks: Task[] = [];
      const blocks = await stores.getTimeBlocks?.() ?? [];
      const goals = await stores.getGoals?.() ?? [];
      const scheduled = new Set([
        ...blocks.flatMap((block) => !block.deleted && block.taskId ? [block.taskId] : []), ...protectedGoalTasks(goals),
      ]);
      const plan: TaskMutationPlan = typeof changesOrPlan === 'function'
        ? changesOrPlan(await stores.getTasks(), await stores.getSeries?.() ?? [], await stores.getSlots?.() ?? [], await stores.getFocus(), activeTimer, scheduled, now) : { changes: changesOrPlan, additions };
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
        if (fields === undefined || (scheduled.has(id) &&
          (fields?.recurrenceSkipped || (fields === null && plan.detachTimeBlocks?.taskId !== id)))) continue;
        let latest = task;
        if (activeTimer?.taskId === id && (!fields || fields.completed || fields.archived)) {
          latest = this.finalize(task, activeTimer, now);
          await stores.saveActiveTimer(null);
          activeTimer = null;
        }
        if (fields) {
          const updated = { ...latest, ...fields, ...timerFields(latest), id };
          if (fields.categoryId && stores.categoryExists && !await stores.categoryExists(fields.categoryId)) updated.categoryId = '';
          if ('projectId' in fields) updated.projectDetachToken = undefined;
          if (fields.projectId && stores.projectExists && !await stores.projectExists(fields.projectId)) updated.projectId = undefined;
          await stores.saveTask(updated);
          updatedTasks.push(updated);
        } else {
          for (const block of blocks.filter((entry) => entry.taskId === id)) {
            await stores.putTimeBlock?.({ ...block, type: 'activity', taskId: undefined, title: timeBlockTitle(block, latest),
              detachedFrom: id, detachment: block.deleted ? undefined : plan.detachTimeBlocks?.token,
              detachedTitleOverride: block.deleted ? undefined : block.title,
              revision: crypto.randomUUID(), updatedAt: new Date(now).toISOString() });
          }
          const token = plan.detachTimeBlocks?.taskId === id ? plan.detachTimeBlocks.token : undefined;
          for (let index = 0; index < goals.length; index++) {
            const next = detachGoalLink(goals[index], id, token);
            if (next !== goals[index]) await stores.saveGoal?.(next);
            goals[index] = next;
          }
          await stores.deleteTask(id);
          deletedTasks.push({ ...latest, timerResetId: undefined });
        }
      }
      const inserted = new Set<string>();
      for (const task of plan.additions ?? []) {
        if (await stores.getTask(task.id)) continue;
        const added = task.categoryId && stores.categoryExists && !await stores.categoryExists(task.categoryId)
          ? { ...task, categoryId: '' } : task;
        if (added.projectId && stores.projectExists && !await stores.projectExists(added.projectId)) {
          await stores.saveTask({ ...added, projectId: undefined });
        } else await stores.saveTask(added);
        inserted.add(task.id);
        updatedTasks.push(added);
      }
      if (plan.restoreTimeBlocks && await stores.getTask(plan.restoreTimeBlocks.taskId)) {
        const { taskId, token } = plan.restoreTimeBlocks;
        if (inserted.has(taskId)) {
          for (const goal of goals) {
            const next = restoreGoalLink(goal, taskId, token);
            if (next !== goal) await stores.saveGoal?.(next);
          }
        }
        for (const block of blocks.filter((entry) => !entry.deleted && entry.detachment === token && entry.detachedFrom === taskId)) {
          await stores.putTimeBlock?.({ ...block, taskId, type: 'task',
            title: block.detachedTitleOverride, detachedTitleOverride: undefined,
            detachedFrom: undefined, detachment: undefined, revision: crypto.randomUUID(), updatedAt: new Date(now).toISOString() });
        }
      }
      return { activeTimer, updatedTasks, deletedTasks };
    }, requestedTime);
  }

  handleTaskLifecycleTermination(taskId: string, requestedTime?: number) {
    return this.commit(async (stores, now) => {
      const activeTimer = await stores.getActiveTimer();
      if (activeTimer?.taskId !== taskId) return { activeTimer, flushedTask: null };
      const task = await stores.getTask(taskId);
      const flushedTask = task ? this.finalize(task, activeTimer, now) : null;
      if (flushedTask) await stores.saveTask(flushedTask);
      await stores.saveActiveTimer(null);
      return { activeTimer: null, flushedTask };
    }, requestedTime);
  }

  reconcileOnStartup(): Promise<ActiveTimerState | null> {
    return this.commit(async (stores) => {
      const activeTimer = await stores.getActiveTimer();
      if (!activeTimer) return null;
      if (activeTimer.owner) return activeTimer;
      const task = await stores.getTask(activeTimer.taskId);
      if (task && !task.completed && !task.archived && !task.recurrenceSkipped) {
        if (!activeTimer.blockId) return activeTimer;
        const block = await stores.getTimeBlock?.(activeTimer.blockId);
        if (block && !block.deleted && block.type === 'task' && block.taskId === task.id) return activeTimer;
        const now = Date.now();
        await stores.saveTask(this.finalize(task, activeTimer, focusTimerEnd(await stores.getFocus(), activeTimer, now)));
      }
      await stores.saveActiveTimer(null);
      return null;
    });
  }
}

export const defaultTimerCoordinator = new TimerCoordinator();

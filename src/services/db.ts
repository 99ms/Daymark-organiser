import { changeMilestones, type MilestoneChange } from '../utils/milestones.ts';
import type { Milestone } from '../types/index.ts';
import { advanceGoal, goalConfiguration, goalDate, goalMidnight, goalNeedsReconcile, goalPeriodId, goalZone, makeGoalPeriod, summarizeGoal, type GoalSources } from '../utils/goalTracking.ts';
import { validateGoal, validateProject } from '../utils/projectGoals.ts';
import { validateAvailability, validateInterval } from '../utils/plannerSchedule.ts';
import type { TimeBlock, TimeBlockDraft } from '../types/index.ts';
import { validateTimeBlock } from '../utils/timeBlocks.ts';
import type { FocusWorkflow } from '../utils/focusWorkflow';
import { focusTimerEnd, matchesFocusTimer, readyFocus } from '../utils/focusWorkflow.ts';
import type { DBSchema, IDBPDatabase, IDBPTransaction } from 'idb';
import { openDB } from 'idb';
import type { ActiveTimerState, Task, Priority, Category, Project, Goal, Note, TaskTemplate, UserSettings } from '../types';
import {
  DEFAULT_PRIORITIES,
  DEFAULT_CATEGORIES,
  DEFAULT_SETTINGS,
  DEFAULT_PROJECTS,
  DEFAULT_GOALS,
  DEFAULT_TEMPLATES,
  DEFAULT_NOTES,
  SAMPLE_TASKS,
} from './sampleData.ts';
import type { OccurrenceSlot, RecurringSeries } from '../types/index.ts';
import { migrateSeries, slotId } from '../utils/recurringSeries.ts';
import { normalizeWorkspace } from './workspaceBackup.ts';
import { ACTIVE_TIMER_STORAGE_KEY, applySessionToTask, createFinalizedSession, parseActiveTimerState, settleTaskSegment } from '../utils/timerUtils.ts';

export interface WorkspaceData {
  tasks: Task[];
  timeBlocks?: TimeBlock[];
  series?: RecurringSeries[];
  slots?: OccurrenceSlot[];
  priorities: Priority[];
  categories: Category[];
  projects: Project[];
  goals: Goal[];
  notes: Note[];
  templates: TaskTemplate[];
  settings: UserSettings;
}

export interface SafetySnapshot {
  id: string;
  timestamp: string;
  trigger: 'manual' | 'before_import' | 'before_reset' | 'before_restore' | 'migration';
  version: number;
  data: WorkspaceData;
}

type SettingRecord = (UserSettings & { id: 'user_settings' })
  | { id: 'focus_workflow'; state: FocusWorkflow }
  | { id: 'active_task_timer'; state: ActiveTimerState }
  | { id: 'workspace_generation'; generation: string }
  | { id: 'project_delete_undo'; token: string };

interface OrganiserDB extends DBSchema {
  tasks: {
    key: string;
    value: Task;
    indexes: { 'by-dueDate': string; 'by-category': string; 'by-priority': string };
  };
  timeBlocks: { key: string; value: TimeBlock; indexes: { 'by-date': string; 'by-task': string } };
  series: { key: string; value: RecurringSeries };
  slots: { key: string; value: OccurrenceSlot };
  priorities: { key: string; value: Priority };
  categories: { key: string; value: Category };
  projects: { key: string; value: Project };
  goals: { key: string; value: Goal };
  notes: { key: string; value: Note };
  templates: { key: string; value: TaskTemplate };
  settings: { key: string; value: SettingRecord };
  safety_snapshots: { key: string; value: SafetySnapshot };
}

const DB_NAME = 'DailyOrganiserDB';
const DB_VERSION = 4;
export const DATABASE_UPGRADE_BLOCKED = 'daymark-database-upgrade-blocked';

let dbPromise: Promise<IDBPDatabase<OrganiserDB>> | null = null;

export function getDB() {
  if (!dbPromise) {
    dbPromise = openDB<OrganiserDB>(DB_NAME, DB_VERSION, {
      upgrade(db, oldVersion, _newVersion, tx) {
        const blocks = db.createObjectStore('timeBlocks', { keyPath: 'id' });
        blocks.createIndex('by-date', 'localDate');
        blocks.createIndex('by-task', 'taskId');
        if (oldVersion === 3) {
          // An existing empty workspace must remain empty after adding the planner store.
          const settings = tx.objectStore('settings');
          void settings.get('user_settings').then((current) => current ? undefined : settings.put({ ...DEFAULT_SETTINGS, id: 'user_settings' }))
            .catch(() => { try { tx.abort(); } catch { /* Already aborted. */ } });
          return;
        }
        const series = db.createObjectStore('series', { keyPath: 'id' });
        const slots = db.createObjectStore('slots', { keyPath: 'id' });
        if (oldVersion > 0) void tx.objectStore('tasks').getAll().then((tasks) => {
          const migrated = migrateSeries(tasks);
          const settings = tx.objectStore('settings');
          const preferences = settings.get('user_settings').then((existing) =>
            existing ? undefined : settings.put({ ...DEFAULT_SETTINGS, id: 'user_settings' }));
          return Promise.all([preferences, ...migrated.series.map((entry) => series.add(entry)), ...migrated.slots.map((slot) => slots.add(slot)),
            ...migrated.links.map((task) => tx.objectStore('tasks').put(task))]);
        }).catch(() => { try { tx.abort(); } catch { /* Already aborted. */ } });
        if (!db.objectStoreNames.contains('tasks')) {
          const taskStore = db.createObjectStore('tasks', { keyPath: 'id' });
          taskStore.createIndex('by-dueDate', 'dueDate');
          taskStore.createIndex('by-category', 'categoryId');
          taskStore.createIndex('by-priority', 'priorityId');
        }

        if (!db.objectStoreNames.contains('priorities')) db.createObjectStore('priorities', { keyPath: 'id' });
        if (!db.objectStoreNames.contains('categories')) db.createObjectStore('categories', { keyPath: 'id' });
        if (!db.objectStoreNames.contains('projects')) db.createObjectStore('projects', { keyPath: 'id' });
        if (!db.objectStoreNames.contains('goals')) db.createObjectStore('goals', { keyPath: 'id' });
        if (!db.objectStoreNames.contains('notes')) db.createObjectStore('notes', { keyPath: 'id' });
        if (!db.objectStoreNames.contains('templates')) db.createObjectStore('templates', { keyPath: 'id' });
        if (!db.objectStoreNames.contains('settings')) db.createObjectStore('settings', { keyPath: 'id' });
        if (!db.objectStoreNames.contains('safety_snapshots')) db.createObjectStore('safety_snapshots', { keyPath: 'id' });
      },
      blocked(currentVersion, blockedVersion) {
        console.warn(`Database upgrade from v${currentVersion} to v${blockedVersion} blocked.`);
        if (typeof window !== 'undefined') window.dispatchEvent(new Event(DATABASE_UPGRADE_BLOCKED));
      },
      blocking(currentVersion, blockedVersion, event) {
        console.warn(`Database connection (v${currentVersion}) blocking v${blockedVersion} upgrade. Closing connection.`);
        // Close database connection so the upgrade request can proceed without hanging
        const db = event.target as IDBDatabase | null;
        if (db && typeof db.close === 'function') {
          db.close();
        }
        dbPromise = null;
      },
      terminated() {
        console.error('Database connection unexpectedly terminated.');
        dbPromise = null;
      },
    }).catch((err) => {
      console.error('Failed to open IndexedDB:', err);
      dbPromise = null;
      throw err;
    });
  }
  return dbPromise;
}

const collections = ['tasks', 'priorities', 'categories', 'projects', 'goals', 'notes', 'templates'] as const;
const goalStores = ['goals', 'tasks', 'slots', 'settings'] as const;
const workspaceStores = [...collections, 'series', 'slots', 'timeBlocks', 'settings'] as const;
const recoveryStores = [...workspaceStores, 'safety_snapshots'] as const;

type WorkspaceTransaction<Mode extends 'readonly' | 'readwrite' = 'readonly' | 'readwrite'> =
  IDBPTransaction<OrganiserDB, typeof workspaceStores | typeof recoveryStores, Mode>;
type RecoveryTransaction = IDBPTransaction<OrganiserDB, typeof recoveryStores, 'readwrite'>;

export const INITIAL_GENERATION = 'legacy';

export function assertWorkspaceGeneration(actual: string, expected: string) {
  if (actual !== expected) throw new Error('The workspace changed in another tab. Retry from the current workspace.');
}

type GoalTransaction = Pick<IDBPTransaction<OrganiserDB, typeof goalStores, 'readwrite'>, 'objectStore'>;

async function readGoalSources(tx: GoalTransaction): Promise<GoalSources & { first: UserSettings['startOfWeek'] }> {
  const settings = tx.objectStore('settings');
  const [tasks, slots, preferences, timer, focus] = await Promise.all([
    tx.objectStore('tasks').getAll(), tx.objectStore('slots').getAll(), settings.get('user_settings'),
    settings.get('active_task_timer'), settings.get('focus_workflow'),
  ]);
  return { tasks, slots, first: preferences?.id === 'user_settings' ? preferences.startOfWeek : DEFAULT_SETTINGS.startOfWeek,
    active: timer?.id === 'active_task_timer' ? timer.state : null,
    focus: focus?.id === 'focus_workflow' ? focus.state : null,
  };
}

export async function reconcileGoalRecords(tx: GoalTransaction, now: number, limit = Infinity) {
  const store = tx.objectStore('goals');
  const overdue = (await store.getAll()).filter((goal) => goalNeedsReconcile(goal, now));
  if (!overdue.length) return false;
  const sources = await readGoalSources(tx);
  for (const goal of overdue) await store.put(advanceGoal(goal, sources, now, sources.first, undefined, limit));
  return true;
}

async function readWorkspace(tx: WorkspaceTransaction) {
  const [tasks, priorities, categories, projects, goals, notes, templates, preferences, timer, revision, focus] = await Promise.all([
    tx.objectStore('tasks').getAll(), tx.objectStore('priorities').getAll(), tx.objectStore('categories').getAll(),
    tx.objectStore('projects').getAll(), tx.objectStore('goals').getAll(), tx.objectStore('notes').getAll(),
    tx.objectStore('templates').getAll(), tx.objectStore('settings').get('user_settings'),
    tx.objectStore('settings').get('active_task_timer'), tx.objectStore('settings').get('workspace_generation'), tx.objectStore('settings').get('focus_workflow'),
  ]);
  return {
    data: {
      timeBlocks: (await tx.objectStore('timeBlocks').getAll()).filter((block) => !block.deleted),
      series: await tx.objectStore('series').getAll(), slots: await tx.objectStore('slots').getAll(),
      tasks, priorities, categories, projects, goals, notes, templates,
      settings: preferences?.id === 'user_settings' ? preferences : DEFAULT_SETTINGS,
    },
    activeTimer: timer?.id === 'active_task_timer' ? parseActiveTimerState(JSON.stringify(timer.state)) : null,
    focus: focus?.id === 'focus_workflow' ? focus.state : null,
    capturedAt: Date.now(),
    generation: revision?.id === 'workspace_generation' ? revision.generation : INITIAL_GENERATION,
  };
}

export async function readWorkspaceSnapshot(database?: IDBPDatabase<OrganiserDB>) {
  const db = database ?? await getDB();
  const tx = db.transaction(workspaceStores);
  const snapshot = await readWorkspace(tx);
  await tx.done;
  return snapshot;
}

function seedData(): WorkspaceData {
  return {
    tasks: SAMPLE_TASKS, priorities: DEFAULT_PRIORITIES, categories: DEFAULT_CATEGORIES,
    projects: DEFAULT_PROJECTS, goals: DEFAULT_GOALS, notes: DEFAULT_NOTES,
    templates: DEFAULT_TEMPLATES, settings: DEFAULT_SETTINGS,
  };
}

async function writeWorkspace(tx: WorkspaceTransaction<'readwrite'>, data: WorkspaceData) {
  for (const name of collections) {
    const store = tx.objectStore(name);
    for (const item of data[name]) await store.put(item);
  }
  for (const block of data.timeBlocks ?? []) await tx.objectStore('timeBlocks').put(block);
  for (const entry of data.series ?? []) await tx.objectStore('series').put(entry);
  for (const slot of data.slots ?? []) await tx.objectStore('slots').put(slot);
  await tx.objectStore('settings').put({ ...data.settings, id: 'user_settings' });
}

async function finishTransaction<T>(tx: { done: Promise<void>; abort(): void }, operation: () => Promise<T>) {
  try {
    const result = await operation();
    await tx.done;
    return result;
  } catch (error) {
    try { tx.abort(); } catch { /* Already aborted. */ }
    await tx.done.catch(() => undefined);
    throw error;
  }
}

export async function initializeDatabaseWithSeedData(database?: IDBPDatabase<OrganiserDB>) {
  const db = database ?? await getDB();
  const tx = db.transaction(workspaceStores, 'readwrite');
  await finishTransaction(tx, async () => {
    const store = tx.objectStore('settings');
    if (await store.get('user_settings')) return;
    const counts = await Promise.all(collections.map((name) => tx.objectStore(name).count()));
    if (counts.some((count) => count > 0)) {
      await store.put({ ...DEFAULT_SETTINGS, id: 'user_settings' });
    } else {
      await writeWorkspace(tx, seedData());
    }
  });
  return readWorkspaceSnapshot(db);
}

type EditableStore = Exclude<(typeof workspaceStores)[number], 'tasks'>;

/** Rejects queued writes captured by an older workspace, including settings and undo-related writes. */
export async function writeWorkspaceRecord<S extends EditableStore>(
  name: S, generation: string, operation: { put: OrganiserDB[S]['value'] } | { delete: string },
  database?: IDBPDatabase<OrganiserDB>,
) {
  const db = database ?? await getDB();
  if (name === 'projects' && 'delete' in operation) {
    await writeProject(generation, { kind: 'delete', id: operation.delete }, db);
    return;
  }
  const checksProject = name === 'notes' || name === 'templates';
  const stores = checksProject ? [name, 'settings', 'projects'] as const : [name, 'settings'] as const;
  const tx = db.transaction(stores, 'readwrite');
  return finishTransaction(tx, async () => {
    const revision = await tx.objectStore('settings').get('workspace_generation');
    assertWorkspaceGeneration(revision?.id === 'workspace_generation' ? revision.generation : INITIAL_GENERATION, generation);
    const store = tx.objectStore(name);
    if ('put' in operation) {
      const linked = name === 'notes' ? [operation.put as Note]
        : name === 'templates' ? (operation.put as TaskTemplate).tasks : [];
      for (const { projectId } of linked) {
        if (projectId && !await tx.objectStore('projects').get(projectId)) {
          throw new Error('The selected project was deleted. Reopen this record and try again.');
        }
      }
      await store.put(operation.put);
    } else await store.delete(operation.delete);
  });
}

export async function patchNoteText(
  generation: string, id: string, patch: Partial<Pick<Note, 'title' | 'content'>>, updatedAt: string,
  database?: IDBPDatabase<OrganiserDB>,
) {
  const db = database ?? await getDB();
  const tx = db.transaction(['notes', 'settings'], 'readwrite');
  const updated = await finishTransaction(tx, async () => {
    const revision = await tx.objectStore('settings').get('workspace_generation');
    assertWorkspaceGeneration(revision?.id === 'workspace_generation' ? revision.generation : INITIAL_GENERATION, generation);
    const notes = tx.objectStore('notes');
    const current = await notes.get(id);
    if (!current) throw new Error('This note was deleted. Open a different note.');
    const next = { ...current, ...patch, updatedAt };
    await notes.put(next);
    return next;
  });
  notifyWorkspaceChange();
  return updated;
}

export async function patchWorkspaceSettings(
  generation: string, patch: Partial<UserSettings>, database?: IDBPDatabase<OrganiserDB>,
) {
  const db = database ?? await getDB();
  const tx = db.transaction(goalStores, 'readwrite');
  const merged = await finishTransaction(tx, async () => {
    const store = tx.objectStore('settings');
    const revision = await store.get('workspace_generation');
    assertWorkspaceGeneration(revision?.id === 'workspace_generation' ? revision.generation : INITIAL_GENERATION, generation);
    if (patch.startOfWeek !== undefined) await reconcileGoalRecords(tx, Date.now());
    const record = await store.get('user_settings');
    const previous = record?.id === 'user_settings' ? record : DEFAULT_SETTINGS;
    const next = { ...previous, ...patch, id: 'user_settings' as const };
    if (patch.weeklyAvailability !== undefined) {
      validateAvailability(patch.weeklyAvailability);
      next.weeklyAvailability = { ...previous.weeklyAvailability, ...patch.weeklyAvailability };
    }
    if (patch.timelineHours !== undefined) validateInterval(patch.timelineHours);
    if (patch.overviewPriorities) next.overviewPriorities = { ...previous.overviewPriorities, ...patch.overviewPriorities };
    await store.put(next);
    return next;
  });
  try { localStorage.setItem(ACTIVE_TIMER_STORAGE_KEY, crypto.randomUUID()); } catch { /* Recover on foreground. */ }
  return merged;
}

/** Category changes and affected task links commit together. */
export async function writeCategory(
  generation: string, operation: { put: Category } | { delete: string },
  database?: IDBPDatabase<OrganiserDB>,
) {
  const db = database ?? await getDB();
  const tx = db.transaction(['categories', 'tasks', 'notes', 'templates', 'settings', 'series'], 'readwrite');
  await finishTransaction(tx, async () => {
    const revision = await tx.objectStore('settings').get('workspace_generation');
    assertWorkspaceGeneration(revision?.id === 'workspace_generation' ? revision.generation : INITIAL_GENERATION, generation);
    const categories = tx.objectStore('categories');
    if ('put' in operation) {
      const category = { ...operation.put, name: operation.put.name.trim() };
      if (!category.name) throw new Error('Enter a category name.');
      if ((await categories.getAll()).some((entry) => entry.id !== category.id &&
          entry.name.trim().toLowerCase() === category.name.toLowerCase())) {
        throw new Error('A category with that name already exists.');
      }
      await categories.put(category);
      return;
    }
    const id = operation.delete;
    const tasks = tx.objectStore('tasks');
    for (const task of await tasks.getAll()) {
      if (task.categoryId === id) await tasks.put({ ...task, categoryId: '' });
    }
    const notes = tx.objectStore('notes');
    for (const note of await notes.getAll()) {
      if (note.categoryId === id) await notes.put({ ...note, categoryId: undefined });
    }
    const templates = tx.objectStore('templates');
    for (const template of await templates.getAll()) {
      if (template.tasks.some((task) => task.categoryId === id)) {
        await templates.put({ ...template, tasks: template.tasks.map((task) => task.categoryId === id
          ? { ...task, categoryId: '' } : task) });
      }
    }
    const series = tx.objectStore('series');
    for (const entry of await series.getAll()) {
      if (entry.revisions.some(({ defaults }) => defaults.categoryId === id)) {
        await series.put({ ...entry, version: crypto.randomUUID(), revisions: entry.revisions.map((revision) =>
          revision.defaults.categoryId === id ? { ...revision, defaults: { ...revision.defaults, categoryId: '' } } : revision) });
      }
    }
    await categories.delete(id);
  });
  try { localStorage.setItem(ACTIVE_TIMER_STORAGE_KEY, crypto.randomUUID()); } catch { /* Recover on foreground. */ }
}

/** Return a portable copy. Live work becomes a finished segment in the copy only. */
function backupData(snapshot: Awaited<ReturnType<typeof readWorkspace>>, now: number): WorkspaceData {
  const { activeTimer, data } = snapshot;
  const session = activeTimer ? createFinalizedSession(activeTimer, focusTimerEnd(snapshot.focus, activeTimer, now)) : null;
  return {
    ...data,
    goals: data.goals.map(({ linkUndo: _undo, ...goal }) => advancePortableGoal(goal, {
      tasks: data.tasks, slots: data.slots ?? [], active: activeTimer, focus: snapshot.focus,
    }, now, data.settings.startOfWeek)),
    notes: data.notes.map(({ projectDetachToken: _projectUndo, ...note }) => note),
    timeBlocks: data.timeBlocks?.map(({ detachment: _undo, detachedTitleOverride: _override, ...block }) => block),
    tasks: data.tasks.map(({ timerResetId: _reset, projectDetachToken: _projectUndo, ...task }) =>
      session && task.id === activeTimer?.taskId && !task.timerSessions?.some(({ id }) => id === session.id)
        ? applySessionToTask(task, session) : task),
  };
}

export async function exportWorkspaceJSON(database?: IDBPDatabase<OrganiserDB>) {
  const snapshot = await readWorkspaceSnapshot(database);
  const now = snapshot.capturedAt;
  return JSON.stringify({ ...backupData(snapshot, now), exportedAt: new Date(now).toISOString() }, null, 2);
}

async function storeSnapshot(
  tx: RecoveryTransaction, data: WorkspaceData, trigger: SafetySnapshot['trigger'], now: number, preserveId?: string,
) {
  const store = tx.objectStore('safety_snapshots');
  const snapshot: SafetySnapshot = {
    id: crypto.randomUUID(), timestamp: new Date(now).toISOString(), trigger, version: DB_VERSION, data,
  };
  const existing = (await store.getAll()).sort((a, b) => b.timestamp.localeCompare(a.timestamp));
  const keep = new Set(existing.slice(0, 4).map(({ id }) => id));
  if (preserveId && !keep.has(preserveId)) {
    const oldestKept = existing[3];
    if (oldestKept) keep.delete(oldestKept.id);
    keep.add(preserveId);
  }
  await store.put(snapshot);
  for (const entry of existing) {
    if (!keep.has(entry.id)) await store.delete(entry.id);
  }
  return snapshot;
}

export async function createSafetySnapshot(trigger: SafetySnapshot['trigger'], database?: IDBPDatabase<OrganiserDB>) {
  const db = database ?? await getDB();
  const tx = db.transaction(recoveryStores, 'readwrite');
  return finishTransaction(tx, async () => {
    const snapshot = await readWorkspace(tx);
    const now = snapshot.capturedAt;
    return storeSnapshot(tx, backupData(snapshot, now), trigger, now);
  });
}

export async function getSafetySnapshots(database?: IDBPDatabase<OrganiserDB>) {
  const db = database ?? await getDB();
  return (await db.getAll('safety_snapshots')).sort((a, b) => b.timestamp.localeCompare(a.timestamp));
}

type Replacement = { kind: 'import'; json: string } | { kind: 'reset' } | { kind: 'restore'; id: string };

export async function replaceWorkspace(request: Replacement, expectedGeneration: string, database?: IDBPDatabase<OrganiserDB>) {
  const incoming = request.kind === 'import' ? normalizeWorkspace(JSON.parse(request.json))
    : request.kind === 'reset' ? seedData() : undefined;
  const db = database ?? await getDB();
  const tx = db.transaction(recoveryStores, 'readwrite');
  await finishTransaction(tx, async () => {
    const outgoing = await readWorkspace(tx);
    assertWorkspaceGeneration(outgoing.generation, expectedGeneration);
    let data = incoming;
    if (request.kind === 'restore') {
      const snapshot = await tx.objectStore('safety_snapshots').get(request.id);
      if (!snapshot) throw new Error('The selected snapshot is no longer available.');
      data = normalizeWorkspace(snapshot.data);
    }
    if (!data) throw new Error('Workspace data is unavailable.');
    const now = Date.now();
    const trigger = request.kind === 'import' ? 'before_import' : request.kind === 'reset' ? 'before_reset' : 'before_restore';
    await storeSnapshot(tx, backupData(outgoing, now), trigger, now, request.kind === 'restore' ? request.id : undefined);
    for (const name of collections) await tx.objectStore(name).clear();
    await tx.objectStore('series').clear();
    await tx.objectStore('slots').clear();
    await tx.objectStore('timeBlocks').clear();
    const sources = { tasks: data.tasks, slots: data.slots ?? [] };
    await writeWorkspace(tx, { ...data, goals: data.goals.map((goal) =>
      advancePortableGoal(goal, sources, now, data.settings.startOfWeek)) });
    const settings = tx.objectStore('settings');
    await settings.delete('active_task_timer');
    await settings.delete('focus_workflow');
    await settings.delete('project_delete_undo');
    await settings.put({ id: 'workspace_generation', generation: crypto.randomUUID() });
  });
  try {
    localStorage.setItem(ACTIVE_TIMER_STORAGE_KEY, crypto.randomUUID());
  } catch { /* Other tabs can recover the committed workspace on focus. */ }
}

type BlockMutation =
  | { kind: 'create'; draft: TimeBlockDraft }
  | { kind: 'edit' | 'duplicate'; id: string; revision: string; draft: TimeBlockDraft }
  | { kind: 'schedule'; id: string; revision: string; startMinute: number; endMinute: number }
  | { kind: 'delete' | 'undo'; id: string; revision: string };

export async function writeTimeBlock(generation: string, mutation: BlockMutation, database?: IDBPDatabase<OrganiserDB>) {
  const db = database ?? await getDB();
  const tx = db.transaction([...goalStores, 'timeBlocks'], 'readwrite');
  const result = await finishTransaction(tx, async () => {
    const settings = await tx.objectStore('settings').get('workspace_generation');
    assertWorkspaceGeneration(settings?.id === 'workspace_generation' ? settings.generation : INITIAL_GENERATION, generation);
    await reconcileGoalRecords(tx, Date.now());
    const store = tx.objectStore('timeBlocks');
    const current = mutation.kind === 'create' ? undefined : await store.get(mutation.id);
    if (mutation.kind !== 'create' && (!current || current.revision !== mutation.revision ||
      Boolean(current.deleted) !== (mutation.kind === 'undo'))) {
      throw new Error('This block changed in another tab. Reopen it and try again.');
    }
    const updatedAt = new Date().toISOString();
    const revision = crypto.randomUUID();
    let next: TimeBlock;
    if (mutation.kind === 'schedule') {
      const block = current!;
      next = { ...block, startMinute: mutation.startMinute, endMinute: mutation.endMinute, revision, updatedAt,
        detachment: undefined, detachedTitleOverride: undefined };
      validateTimeBlock(next, (id) => id === block.taskId);
    } else if (mutation.kind === 'create' || mutation.kind === 'edit' || mutation.kind === 'duplicate') {
      const { localDate, startMinute, endMinute } = mutation.draft;
      const { type, taskId, title, notes } = mutation.kind === 'duplicate' ? current! : mutation.draft;
      const linked = taskId ? await tx.objectStore('tasks').get(taskId) : undefined;
      const draft = { type, taskId, localDate, startMinute, endMinute, title: title?.trim() || undefined, notes: notes?.trim() || undefined };
      validateTimeBlock(draft, (id) => linked?.id === id &&
        ((!linked.completed && !linked.archived) || current?.taskId === id));
      const original = mutation.kind === 'edit' ? current : undefined;
      next = { ...draft, id: original?.id ?? crypto.randomUUID(), createdAt: original?.createdAt ?? updatedAt, updatedAt, revision,
        detachedFrom: !taskId ? original?.detachedFrom : undefined };
    } else {
      const linked = current!.taskId ? await tx.objectStore('tasks').get(current!.taskId) : undefined;
      if (mutation.kind === 'undo' && current!.taskId && !linked) {
        throw new Error('The linked task was deleted. This block can no longer be restored.');
      }
      next = { ...current!, revision, updatedAt, deleted: mutation.kind === 'delete' ? revision : undefined,
        detachment: undefined, detachedTitleOverride: undefined };
    }
    if (current?.taskId && (mutation.kind === 'delete' || (mutation.kind === 'edit' && current.taskId !== next.taskId))) {
      const preferences = tx.objectStore('settings');
      const timerRecord = await preferences.get('active_task_timer');
      const focusRecord = await preferences.get('focus_workflow');
      const timer = timerRecord?.id === 'active_task_timer' ? timerRecord.state : null;
      const focus = focusRecord?.id === 'focus_workflow' ? focusRecord.state : null;
      const affectsTimer = timer?.blockId === current.id;
      const now = Date.parse(updatedAt);
      if (affectsTimer) {
        const tasks = tx.objectStore('tasks');
        const task = await tasks.get(timer.taskId);
        if (task) await tasks.put(settleTaskSegment(task, timer, focusTimerEnd(focus, timer, now)));
        await preferences.delete('active_task_timer');
      }
      if (focus && (focus.blockId === current.id || (affectsTimer && matchesFocusTimer(timer, focus.timer)))) {
        const bound = affectsTimer && matchesFocusTimer(timer, focus.timer);
        const expired = bound && focus.status === 'running' && focus.deadline !== null && focus.deadline <= now;
        const state = bound ? readyFocus(focus.taskId, expired ? 'break' : 'work', expired ? 'work-complete' : 'interrupted')
          : { ...focus, blockId: undefined, revision: crypto.randomUUID() };
        await preferences.put({ id: 'focus_workflow', state });
      }
    }
    await store.put(next);
    return next;
  });
  try { localStorage.setItem(ACTIVE_TIMER_STORAGE_KEY, crypto.randomUUID()); } catch { /* Refresh on foreground. */ }
  return result;
}

type RecordChange<T> =
  | { kind: 'create'; record: T }
  | { kind: 'edit'; record: T }
  | { kind: 'archive'; id: string; revision?: string }
  | { kind: 'restore'; id: string; revision?: string }
  | { kind: 'delete'; id: string; expected?: { revision?: string } };

interface ProjectDeletion {
  project: Project;
  token: string;
  notes: string[];
  goals: { id: string; detachedAssociations: Goal['associations'] }[];
  series: { original: RecurringSeries; detachedVersion: string }[];
  templates: { original: TaskTemplate; detached: TaskTemplate }[];
}

function requireRevision<T extends { revision?: string }>(current: T | undefined, expected: string | undefined): T {
  if (!current || current.revision !== expected) throw new Error('This record changed in another tab. Reopen it and try again.');
  return current;
}

function notifyWorkspaceChange() {
  try { localStorage.setItem(ACTIVE_TIMER_STORAGE_KEY, crypto.randomUUID()); } catch { /* Refresh on foreground. */ }
}

export async function writeProject(
  generation: string,
  operation: RecordChange<Project> | { kind: 'undo'; deletion: ProjectDeletion },
  database?: IDBPDatabase<OrganiserDB>,
) {
  const db = database ?? await getDB();
  const tx = db.transaction([...goalStores, 'projects', 'notes', 'series', 'templates'], 'readwrite');
  const result = await finishTransaction(tx, async (): Promise<{ project?: Project; deletion?: ProjectDeletion }> => {
    const settings = tx.objectStore('settings');
    const revision = await settings.get('workspace_generation');
    assertWorkspaceGeneration(revision?.id === 'workspace_generation' ? revision.generation : INITIAL_GENERATION, generation);
    const projects = tx.objectStore('projects');
    const tasks = tx.objectStore('tasks');
    const notes = tx.objectStore('notes');
    const series = tx.objectStore('series');
    const templates = tx.objectStore('templates');
    const goals = tx.objectStore('goals');
    const now = new Date().toISOString();
    if (operation.kind === 'delete' || operation.kind === 'undo') await reconcileGoalRecords(tx, Date.parse(now));
    if (operation.kind === 'create' || operation.kind === 'edit') {
      const draft = operation.record;
      const existing = await projects.get(draft.id);
      if (operation.kind === 'edit') requireRevision(existing, draft.revision);
      else if (existing) throw new Error('A project already has that ID.');
      const { milestones: proposedMilestones, ...fields } = draft;
      const milestones = existing ? existing.milestones : proposedMilestones;
      const project = { ...fields, ...(milestones === undefined ? {} : { milestones }),
        name: draft.name.trim(), archivedAt: existing?.archivedAt, revision: crypto.randomUUID() };
      validateProject(project);
      await projects.put(project);
      return { project };
    }
    if (operation.kind === 'undo') {
      const deletion = operation.deletion;
      const marker = await settings.get('project_delete_undo');
      if (marker?.id !== 'project_delete_undo' || marker.token !== deletion.token || await projects.get(deletion.project.id)) {
        throw new Error('This project deletion can no longer be undone.');
      }
      const project = { ...deletion.project, revision: crypto.randomUUID() };
      await projects.put(project);
      for (const task of await tasks.getAll()) {
        if (task.projectDetachToken === deletion.token && !task.projectId) {
          await tasks.put({ ...task, projectId: project.id, projectDetachToken: undefined });
        }
      }
      for (const id of deletion.notes) {
        const note = await notes.get(id);
        if (note && !note.projectId && note.projectDetachToken === deletion.token) {
          await notes.put({ ...note, projectId: project.id, projectDetachToken: undefined });
        }
      }
      for (const { original, detachedVersion } of deletion.series) {
        const entry = await series.get(original.id);
        if (entry?.version === detachedVersion) await series.put({ ...entry, version: crypto.randomUUID(), revisions: original.revisions });
      }
      for (const { original, detached } of deletion.templates) {
        if (JSON.stringify(await templates.get(original.id)) === JSON.stringify(detached)) await templates.put(original);
      }
      for (const link of deletion.goals) {
        const goal = await goals.get(link.id);
        if (goal?.associations && JSON.stringify(goal.associations) === JSON.stringify(link.detachedAssociations)) {
          await goals.put({ ...goal, revision: crypto.randomUUID(),
            associations: { ...goal.associations, projectIds: [...goal.associations.projectIds, project.id] } });
        }
      }
      await settings.delete('project_delete_undo');
      return { project };
    }
    const current = await projects.get(operation.id);
    if (operation.kind !== 'delete') {
      const project = { ...requireRevision(current, operation.revision),
        archivedAt: operation.kind === 'archive' ? now : undefined, revision: crypto.randomUUID() };
      await projects.put(project);
      return { project };
    }
    if (operation.expected) requireRevision(current, operation.expected.revision);
    if (!current) return {};
    const deletion: ProjectDeletion = { project: current, token: crypto.randomUUID(), notes: [], goals: [], series: [], templates: [] };
    for (const task of await tasks.getAll()) {
      if (task.projectId === current.id) await tasks.put({ ...task, projectId: undefined, projectDetachToken: deletion.token });
    }
    for (const note of await notes.getAll()) {
      if (note.projectId !== current.id) continue;
      await notes.put({ ...note, projectId: undefined, projectDetachToken: deletion.token });
      deletion.notes.push(note.id);
    }
    for (const entry of await series.getAll()) {
      if (!entry.revisions.some(({ defaults }) => defaults.projectId === current.id)) continue;
      const detachedVersion = crypto.randomUUID();
      await series.put({ ...entry, version: detachedVersion, revisions: entry.revisions.map((item) =>
        item.defaults.projectId === current.id ? { ...item, defaults: { ...item.defaults, projectId: undefined } } : item) });
      deletion.series.push({ original: entry, detachedVersion });
    }
    for (const template of await templates.getAll()) {
      if (!template.tasks.some(({ projectId }) => projectId === current.id)) continue;
      const detached = { ...template, tasks: template.tasks.map((task) =>
        task.projectId === current.id ? { ...task, projectId: undefined } : task) };
      await templates.put(detached);
      deletion.templates.push({ original: template, detached });
    }
    for (const goal of await goals.getAll()) {
      if (!goal.associations?.projectIds.includes(current.id)) continue;
      const detachedAssociations = { ...goal.associations, projectIds: goal.associations.projectIds.filter((id) => id !== current.id) };
      await goals.put({ ...goal, revision: crypto.randomUUID(), associations: detachedAssociations });
      deletion.goals.push({ id: goal.id, detachedAssociations });
    }
    await projects.delete(current.id);
    await settings.put({ id: 'project_delete_undo', token: deletion.token });
    return { deletion };
  });
  notifyWorkspaceChange();
  return result;
}

export async function writeMilestones(
  generation: string, ownerKind: 'project' | 'goal', owner: Pick<Project | Goal, 'id' | 'revision'>, change: MilestoneChange,
  database?: IDBPDatabase<OrganiserDB>, requestedTime?: number,
) {
  const db = database ?? await getDB();
  const tx = db.transaction([...goalStores, 'projects'], 'readwrite');
  const result = await finishTransaction(tx, async (): Promise<{ revision?: string; deleted?: Milestone; changed: boolean; reconciled?: boolean }> => {
    const settings = await tx.objectStore('settings').get('workspace_generation');
    assertWorkspaceGeneration(settings?.id === 'workspace_generation' ? settings.generation : INITIAL_GENERATION, generation);
    const store = ownerKind === 'project' ? tx.objectStore('projects') : tx.objectStore('goals');
    let current = requireRevision(await store.get(owner.id), owner.revision);
    if (current.archivedAt) throw new Error('Restore this record before changing its milestones.');
    const now = requestedTime ?? Date.now();
    const affectsProgress = change.kind === 'complete' || change.kind === 'delete' || change.kind === 'undo';
    const reconciled = ownerKind === 'goal' && affectsProgress && await reconcileGoalRecords(tx, now);
    if (reconciled) current = (await store.get(owner.id))!;
    const changeResult = changeMilestones(current.milestones, change, now);
    if (!changeResult.changed) return { changed: false, reconciled };
    const revision = crypto.randomUUID();
    const updated = { ...current, milestones: changeResult.milestones, revision };
    if (ownerKind === 'project') await tx.objectStore('projects').put(updated as Project);
    else await tx.objectStore('goals').put(updated as Goal);
    return { changed: true, revision, deleted: changeResult.deleted };
  });
  if (result.changed || result.reconciled) notifyWorkspaceChange();
  return result;
}

function advancePortableGoal(goal: Goal, sources: GoalSources, now: number, first: UserSettings['startOfWeek']) {
  const advanced = advanceGoal(goal, sources, now, first, undefined, 128);
  return !goal.period && !advanced.history?.length ? goal : advanced;
}

type GoalMutation = RecordChange<Goal>
  | { kind: 'configure'; record: Goal; cancelPending?: boolean }
  | { kind: 'increment'; id: string; periodStart: string; periodId?: string; delta: number };

export async function writeGoal(generation: string, operation: GoalMutation, database?: IDBPDatabase<OrganiserDB>, requestedTime?: number) {
  const db = database ?? await getDB();
  const tx = db.transaction([...goalStores, 'projects', 'series'], 'readwrite');
  const result = await finishTransaction(tx, async () => {
    const settings = tx.objectStore('settings');
    const revision = await settings.get('workspace_generation');
    assertWorkspaceGeneration(revision?.id === 'workspace_generation' ? revision.generation : INITIAL_GENERATION, generation);
    const goals = tx.objectStore('goals');
    const now = requestedTime ?? Date.now();
    // Preserve the previous revision for a legacy record's first, non-closing period initialization.
    await reconcileGoalRecords(tx, now);
    let goal: Goal;
    if (operation.kind === 'create' || operation.kind === 'edit' || operation.kind === 'configure') {
      const draft = operation.record;
      const current = await goals.get(draft.id);
      if (operation.kind === 'create') {
        if (current) throw new Error('A goal already has that ID.');
        const { period: _period, pending: _pending, history: _history, linkUndo: _undo, ...fields } = draft;
        goal = { ...fields, completed: draft.currentCount >= draft.targetCount };
        validateGoal(goal);
        if (goal.associations || (goal.tracking?.method && goal.tracking.method !== 'manual')) {
          const { first } = await readGoalSources(tx);
          const period = makeGoalPeriod(goal, now, goalZone(), first);
          goal = { ...goal, period, periodStart: period.localStart ?? '' };
        }
      } else {
        const previous = requireRevision(current, draft.revision);
        if (operation.kind === 'edit' && draft.type !== previous.type) throw new Error('Changing the period requires scheduling a configuration change.');
        goal = { ...previous, title: draft.title, description: draft.description, status: draft.status,
          currentCount: previous.tracking?.method && previous.tracking.method !== 'manual' ? previous.currentCount : draft.currentCount,
        };
        if (operation.kind === 'edit') {
          goal = { ...goal, targetCount: draft.targetCount, unit: draft.unit, startDate: draft.startDate, deadline: draft.deadline };
        } else {
          validateGoal(draft, false);
          const previousConfig = goalConfiguration(previous);
          const nextConfig = goalConfiguration(draft);
          const associationsChanged = JSON.stringify(draft.associations) !== JSON.stringify(previous.associations);
          goal = { ...goal, associations: draft.associations, linkUndo: associationsChanged ? undefined : previous.linkUndo };
          const prevPeriod = previous.period;
          const configChanged = JSON.stringify(nextConfig) !== JSON.stringify(previousConfig);
          if (operation.cancelPending) goal.pending = undefined;
          else if (configChanged && previous.type !== 'long-term' && prevPeriod?.end != null && !prevPeriod.closed &&
            (prevPeriod.start === null || prevPeriod.start <= now)) {
            if (nextConfig.deadline && makeGoalPeriod(nextConfig, prevPeriod.end, prevPeriod.zone, prevPeriod.weekStart).end! <= prevPeriod.end) {
              throw new Error('The new deadline must reach the next period.');
            }
            goal.pending = { effectiveAt: prevPeriod.end, configuration: nextConfig };
          } else if (configChanged) {
            const sources = await readGoalSources(tx);
            const newMeasurement = nextConfig.tracking?.method !== previousConfig.tracking?.method || nextConfig.type !== previous.type;
            if (prevPeriod && !prevPeriod.closed && newMeasurement && (prevPeriod.start === null || prevPeriod.start < now)) {
              const checkpoint = { ...prevPeriod, id: goalPeriodId(prevPeriod.zone, prevPeriod.start, now) + '/configuration-change',
                end: now, localEnd: goalDate(now, prevPeriod.zone) };
              const summary = summarizeGoal(previous, checkpoint, sources, now, 'configuration-change', undefined, prevPeriod);
              goal.history = [...(previous.history ?? []), summary];
            }
            const startsAgain = newMeasurement || prevPeriod?.closed;
            const period = makeGoalPeriod(nextConfig, now, prevPeriod?.zone ?? goalZone(), sources.first,
              startsAgain ? now : prevPeriod?.floor);
            if (startsAgain && period.end !== null && period.end <= now) {
              throw new Error('Choose a future deadline to open a new period.');
            }
            goal = { ...goal, ...nextConfig, period, periodStart: period.localStart ?? '',
              pending: undefined, currentCount: startsAgain ? 0 : goal.currentCount };
          }
        }
        if (goal.currentCount !== previous.currentCount || goal.targetCount !== previous.targetCount) {
          goal.completed = goal.currentCount >= goal.targetCount;
        }
      }
    } else {
      const current = await goals.get(operation.id);
      if (operation.kind === 'delete') {
        requireRevision(current, operation.expected?.revision);
        await goals.delete(operation.id);
        return null;
      }
      if (operation.kind === 'increment') {
        if (!current || current.periodStart !== operation.periodStart || current.archivedAt || current.status === 'completed' ||
          current.period?.closed || (operation.periodId && current.period?.id !== operation.periodId) ||
          (current.startDate && current.period?.start != null && current.period.start > now) ||
          (current.tracking?.method && current.tracking.method !== 'manual')) {
          throw new Error('This goal is no longer available for progress in this period.');
        }
        if (!Number.isFinite(operation.delta)) throw new Error('Invalid progress adjustment.');
        const currentCount = Math.max(0, current.currentCount + operation.delta);
        goal = { ...current, currentCount, completed: currentCount >= current.targetCount };
      } else {
        goal = { ...requireRevision(current, operation.revision),
          archivedAt: operation.kind === 'archive' ? new Date(now).toISOString() : undefined };
      }
    }
    const next: Goal = { ...goal, title: goal.title.trim(), unit: goal.unit.trim(),
      revision: crypto.randomUUID(), tracking: { method: goal.tracking?.method ?? 'manual' } };
    validateGoal(next, false);
    if ((next.tracking?.method ?? 'manual') === 'manual' && (operation.kind === 'create' || operation.kind === 'configure')) {
      const previous = await goals.get(next.id);
      const unavailable = next.archivedAt || next.period?.closed || (next.startDate && next.period?.start != null && next.period.start > now);
      if (unavailable && next.currentCount !== (previous?.currentCount ?? 0)) {
        throw new Error('Manual progress can only change during an open goal period.');
      }
    }
    if (next.associations) {
      const links = next.associations;
      for (const id of new Set([...links.taskIds, ...links.excludedTaskIds])) {
        if (!await tx.objectStore('tasks').get(id)) throw new Error('A selected task no longer exists.');
      }
      for (const id of links.projectIds) if (!await tx.objectStore('projects').get(id)) throw new Error('A selected project no longer exists.');
      for (const link of links.series) {
        const definition = await tx.objectStore('series').get(link.id);
        if (!definition || link.from < definition.revisions[0].from ||
          !await tx.objectStore('slots').get(slotId(link.id, link.from))) throw new Error('Invalid series or nominal start date.');
      }
    }
    await goals.put(next);
    return next;
  });
  notifyWorkspaceChange();
  return result;
}

export async function reconcileGoals(generation: string, now = Date.now(), database?: IDBPDatabase<OrganiserDB>) {
  const db = database ?? await getDB();
  const tx = db.transaction(goalStores, 'readwrite');
  const changed = await finishTransaction(tx, async () => {
    const revision = await tx.objectStore('settings').get('workspace_generation');
    assertWorkspaceGeneration(revision?.id === 'workspace_generation' ? revision.generation : INITIAL_GENERATION, generation);
    return reconcileGoalRecords(tx, now, 128);
  });
  if (changed) notifyWorkspaceChange();
}

export function rolloverManualGoals(generation: string, today: string, database?: IDBPDatabase<OrganiserDB>) {
  return reconcileGoals(generation, goalMidnight(today, goalZone()), database);
}

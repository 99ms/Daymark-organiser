import type { FocusWorkflow } from '../utils/focusWorkflow';
import { focusTimerEnd } from '../utils/focusWorkflow.ts';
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
import { migrateSeries } from '../utils/recurringSeries.ts';
import { normalizeWorkspace } from './workspaceBackup.ts';
import { ACTIVE_TIMER_STORAGE_KEY, applySessionToTask, createFinalizedSession, parseActiveTimerState } from '../utils/timerUtils.ts';

export interface WorkspaceData {
  tasks: Task[];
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
  | { id: 'workspace_generation'; generation: string };

interface OrganiserDB extends DBSchema {
  tasks: {
    key: string;
    value: Task;
    indexes: { 'by-dueDate': string; 'by-category': string; 'by-priority': string };
  };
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
const DB_VERSION = 3;
export const DATABASE_UPGRADE_BLOCKED = 'daymark-database-upgrade-blocked';

let dbPromise: Promise<IDBPDatabase<OrganiserDB>> | null = null;

export function getDB() {
  if (!dbPromise) {
    dbPromise = openDB<OrganiserDB>(DB_NAME, DB_VERSION, {
      upgrade(db, oldVersion, _newVersion, tx) {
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
const workspaceStores = [...collections, 'series', 'slots', 'settings'] as const;
const recoveryStores = [...workspaceStores, 'safety_snapshots'] as const;

type WorkspaceTransaction<Mode extends 'readonly' | 'readwrite' = 'readonly' | 'readwrite'> =
  IDBPTransaction<OrganiserDB, typeof workspaceStores | typeof recoveryStores, Mode>;
type RecoveryTransaction = IDBPTransaction<OrganiserDB, typeof recoveryStores, 'readwrite'>;

export const INITIAL_GENERATION = 'legacy';

export function assertWorkspaceGeneration(actual: string, expected: string) {
  if (actual !== expected) throw new Error('The workspace changed in another tab. Retry from the current workspace.');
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
  const tx = db.transaction([name, 'settings', 'series'], 'readwrite');
  return finishTransaction(tx, async () => {
    const revision = await tx.objectStore('settings').get('workspace_generation');
    assertWorkspaceGeneration(revision?.id === 'workspace_generation' ? revision.generation : INITIAL_GENERATION, generation);
    const store = tx.objectStore(name);
    if ('put' in operation) await store.put(operation.put);
    else {
      if (name === 'projects') {
        const series = tx.objectStore('series');
        for (const entry of await series.getAll()) {
          if (entry.revisions.some(({ defaults }) => defaults.projectId === operation.delete)) {
            await series.put({ ...entry, version: crypto.randomUUID(), revisions: entry.revisions.map((revision) =>
              revision.defaults.projectId === operation.delete
                ? { ...revision, defaults: { ...revision.defaults, projectId: undefined } } : revision) });
          }
        }
      }
      await store.delete(operation.delete);
    }
  });
}

export async function patchWorkspaceSettings(
  generation: string, patch: Partial<UserSettings>, database?: IDBPDatabase<OrganiserDB>,
) {
  const db = database ?? await getDB();
  const tx = db.transaction(['settings'], 'readwrite');
  const merged = await finishTransaction(tx, async () => {
    const store = tx.objectStore('settings');
    const revision = await store.get('workspace_generation');
    assertWorkspaceGeneration(revision?.id === 'workspace_generation' ? revision.generation : INITIAL_GENERATION, generation);
    const record = await store.get('user_settings');
    const previous = record?.id === 'user_settings' ? record : DEFAULT_SETTINGS;
    const next = { ...previous, ...patch, id: 'user_settings' as const };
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
    tasks: data.tasks.map(({ timerResetId: _reset, ...task }) =>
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
    await writeWorkspace(tx, data);
    const settings = tx.objectStore('settings');
    await settings.delete('active_task_timer');
    await settings.delete('focus_workflow');
    await settings.put({ id: 'workspace_generation', generation: crypto.randomUUID() });
  });
  try {
    localStorage.setItem(ACTIVE_TIMER_STORAGE_KEY, crypto.randomUUID());
  } catch { /* Other tabs can recover the committed workspace on focus. */ }
}

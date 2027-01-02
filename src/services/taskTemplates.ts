import type { IDBPDatabase } from 'idb';
import type { Task, TaskTemplate } from '../types/index.ts';
import { isCalendarDate } from '../utils/taskUtils.ts';
import { templateTasks } from '../utils/taskTemplates.ts';
import { assertWorkspaceGeneration, finishTransaction, getDB, goalStores, INITIAL_GENERATION, notifyWorkspaceChange,
  reconcileGoalRecords, type OrganiserDB } from './db.ts';

type TemplateFields = Pick<TaskTemplate, 'name' | 'description' | 'tasks'>;
export type TemplateChange = { kind: 'create'; fields: TemplateFields } |
  { kind: 'edit'; previous: TaskTemplate; fields: TemplateFields } | { kind: 'delete'; previous: TaskTemplate };

function checkGeneration(record: OrganiserDB['settings']['value'] | undefined, generation: string) {
  assertWorkspaceGeneration(record?.id === 'workspace_generation' ? record.generation : INITIAL_GENERATION, generation);
}

function currentTemplate(current: TaskTemplate | undefined, previous: TaskTemplate) {
  if (!current || JSON.stringify(current) !== JSON.stringify(previous)) {
    throw new Error('This template changed or was deleted. Open the latest version to continue.');
  }
  return current;
}

export async function writeTaskTemplate(generation: string, change: TemplateChange, database?: IDBPDatabase<OrganiserDB>) {
  const db = database ?? await getDB();
  const tx = db.transaction(['templates', 'settings', 'categories', 'projects'], 'readwrite');
  const result = await finishTransaction(tx, async () => {
    checkGeneration(await tx.objectStore('settings').get('workspace_generation'), generation);
    const store = tx.objectStore('templates');
    const existing = change.kind === 'create' ? undefined : currentTemplate(await store.get(change.previous.id), change.previous);
    if (change.kind === 'delete') {
      await store.delete(change.previous.id);
      return;
    }
    const name = change.fields.name.trim();
    if (!name) throw new Error('Enter a template name.');
    const tasks = templateTasks(change.fields.tasks);
    for (const task of tasks) {
      if (task.categoryId && !await tx.objectStore('categories').get(task.categoryId)) task.categoryId = '';
      if (task.projectId && !await tx.objectStore('projects').get(task.projectId)) task.projectId = undefined;
    }
    const template = { id: existing?.id ?? crypto.randomUUID(), name, description: change.fields.description?.trim(), tasks };
    if (existing) await store.put(template);
    else await store.add(template);
    return template;
  });
  notifyWorkspaceChange();
  return result;
}

export async function applyTaskTemplate(generation: string, previous: TaskTemplate, dueDate: string,
  database?: IDBPDatabase<OrganiserDB>, clock: () => number = Date.now) {
  if (dueDate && !isCalendarDate(dueDate)) throw new Error('Choose a valid target date or leave it blank.');
  const db = database ?? await getDB();
  const tx = db.transaction([...goalStores, 'templates', 'categories', 'projects', 'priorities'], 'readwrite');
  let measuredChanged = false;
  const result = await finishTransaction(tx, async () => {
    const settings = tx.objectStore('settings');
    checkGeneration(await settings.get('workspace_generation'), generation);
    const template = currentTemplate(await tx.objectStore('templates').get(previous.id), previous);
    const tasks = templateTasks(template.tasks, true);
    const now = clock();
    await reconcileGoalRecords(tx, now, Infinity, () => { measuredChanged = true; });
    const timestamp = new Date(now).toISOString();
    const preferences = await settings.get('user_settings');
    const priorities = new Set((await tx.objectStore('priorities').getAll()).map(({ id }) => id));
    const defaultPriority = preferences?.id === 'user_settings' && priorities.has(preferences.defaultPriorityId)
      ? preferences.defaultPriorityId : priorities.values().next().value ?? 'p-med';
    const created: Task[] = [];
    for (const draft of tasks) {
      const task: Task = {
        ...draft, id: crypto.randomUUID(), dueDate, dueTime: dueDate ? draft.dueTime : undefined,
        reminder: dueDate ? draft.reminder : 'none', completed: false,
        categoryId: draft.categoryId && await tx.objectStore('categories').get(draft.categoryId) ? draft.categoryId : '',
        projectId: draft.projectId && await tx.objectStore('projects').get(draft.projectId) ? draft.projectId : undefined,
        priorityId: draft.priorityId && priorities.has(draft.priorityId) ? draft.priorityId : defaultPriority,
        tags: draft.tags ?? [], subtasks: draft.subtasks ?? [], createdAt: timestamp, updatedAt: timestamp,
      };
      await tx.objectStore('tasks').add(task);
      created.push(task);
    }
    return created;
  });
  notifyWorkspaceChange(measuredChanged ? 'habits' : undefined);
  return result;
}

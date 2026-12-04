import { createSeries, revisionForEdit, linkedSuccessors, nextSeriesDate, planSeries, planSeriesCompletion, slotId } from '../utils/recurringSeries';
import { OrganiserContext } from './useOrganiser';
import React, { useState, useEffect, useRef, useCallback } from 'react';
import type { FocusCommand, FocusWorkflow } from '../utils/focusWorkflow';
import type { ReactNode } from 'react';
import type {
  Task,
  Priority,
  Category,
  Project,
  Goal,
  Note,
  TaskTemplate,
  UserSettings,
  ViewMode,
  ToastMessage,
  ActiveTimerState,
} from '../types';
import {
  ACTIVE_TIMER_STORAGE_KEY,
  applyLatestSnapshot,
} from '../utils/timerUtils';
import type { TaskChange } from '../utils/timerCoordinator';
import { defaultTimerCoordinator } from '../utils/timerCoordinator';
import {
  getDB,
  initializeDatabaseWithSeedData,
  createSafetySnapshot,
  getSafetySnapshots,
  INITIAL_GENERATION,
  readWorkspaceSnapshot,
  replaceWorkspace,
  exportWorkspaceJSON,
  writeWorkspaceRecord,
  writeCategory,
  DATABASE_UPGRADE_BLOCKED,
  patchWorkspaceSettings,
} from '../services/db';
import type { SafetySnapshot } from '../services/db';
import { hasConflictingTaskEdit, planTaskCompletion, planOnboardingCleanup, orderPriorities, removeUntouchedOccurrence, parseNaturalLanguageTask, parseLocalDate } from '../utils/taskUtils';
import { applyThemeTokens, clearCustomThemeTokens } from '../utils/themeUtils';
import { DEFAULT_CATEGORIES, DEFAULT_PROJECTS, SAMPLE_TASKS } from '../services/sampleData';
import { format, startOfWeek, startOfMonth } from 'date-fns';

export const OrganiserProvider: React.FC<{ children: ReactNode }> = ({ children }) => {
  const [currentView, setCurrentView] = useState<ViewMode>('overview');
  const [selectedDate, setSelectedDate] = useState<string>(format(new Date(), 'yyyy-MM-dd'));
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [selectedCategoryId, setSelectedCategoryId] = useState<string | null>(null);
  const [selectedProjectId, setSelectedProjectId] = useState<string | null>(null);
  const [selectedTag, setSelectedTag] = useState<string | null>(null);
  const [focusWorkflow, setFocusWorkflow] = useState<FocusWorkflow | null>(null);

  const [tasks, setTasks] = useState<Task[]>([]);
  const [activeTimer, setActiveTimer] = useState<ActiveTimerState | null>(null);
  const [workspaceGeneration, setWorkspaceGeneration] = useState(INITIAL_GENERATION);
  const displayedGeneration = useRef<string | null>(null);
  const replacing = useRef(false);
  const [replacingWorkspace, setReplacingWorkspace] = useState(false);
  const timerCoordinator = defaultTimerCoordinator.forWorkspace(workspaceGeneration);
  const [priorities, setPriorities] = useState<Priority[]>([]);
  const [categories, setCategories] = useState<Category[]>([]);
  const [projects, setProjects] = useState<Project[]>([]);
  const [goals, setGoals] = useState<Goal[]>([]);
  const [notes, setNotes] = useState<Note[]>([]);
  const [templates, setTemplates] = useState<TaskTemplate[]>([]);
  const [settings, setSettings] = useState<UserSettings>({
    theme: 'dark',
    accentColor: '#6366f1',
    startOfWeek: 1,
    dateFormat: 'MMM d, yyyy',
    timeFormat: '12h',
    defaultDuration: 30,
    defaultPriorityId: 'p-med',
    notificationsEnabled: false,
  });

  const [seriesVersions, setSeriesVersions] = useState<Record<string, string>>({});
  const [databaseNotice, setDatabaseNotice] = useState('');
  const [loading, setLoading] = useState<boolean>(true);
  const [toasts, setToasts] = useState<ToastMessage[]>([]);

  useEffect(() => {
    const root = document.documentElement;
    root.classList.remove('light', 'dark', 'amoled');

    // Check if custom theme is selected or active
    const customThemes = settings.customThemes || [];
    const activeCustomTheme = customThemes.find(
      (ct) => ct.id === settings.theme || ct.id === settings.activeCustomThemeId
    );

    if (activeCustomTheme) {
      root.classList.add('dark'); // base class
      applyThemeTokens(activeCustomTheme.tokens);
    } else {
      clearCustomThemeTokens();
      if (settings.theme === 'amoled') {
        root.classList.add('amoled');
      } else if (settings.theme === 'dark') {
        root.classList.add('dark');
      } else if (settings.theme === 'light') {
        root.classList.add('light');
      } else {
        const prefersDark = window.matchMedia('(prefers-color-scheme: dark)').matches;
        root.classList.add(prefersDark ? 'dark' : 'light');
      }
    }
  }, [settings.theme, settings.customThemes, settings.activeCustomThemeId]);

  const snapshotRequest = useRef({ version: 0 });

  const refreshTimerSnapshot = useCallback(async function refresh(reconcileSchedule = false) {
    try {
      await applyLatestSnapshot(snapshotRequest.current, async () => {
        let snapshot = await readWorkspaceSnapshot();
        if (reconcileSchedule) {
          const now = new Date();
          const today = format(now, 'yyyy-MM-dd');
          const scoped = defaultTimerCoordinator.forWorkspace(snapshot.generation);
          const preview = planSeries(snapshot.data.tasks, snapshot.data.series ?? [], snapshot.data.slots ?? [], today, now.toISOString(), snapshot.focus?.taskId);
          if (preview.plan.changes.length || preview.plan.additions?.length || preview.plan.series?.length) {
            let more = false;
            await scoped.mutateTasks((tasks, series, slots, focus) => {
              const batch = planSeries(tasks, series, slots, today, now.toISOString(), focus?.taskId);
              more = batch.more;
              return batch.plan;
            });
            snapshot = await readWorkspaceSnapshot();
            if (more) window.setTimeout(() => void refresh(true), 16);
          }
        }
        if (snapshot.focus?.deadline != null && snapshot.focus.deadline <= Date.now()) {
          await defaultTimerCoordinator.forWorkspace(snapshot.generation).reconcileFocusDeadline();
          return readWorkspaceSnapshot();
        }
        return snapshot;
      }, ({ data, activeTimer: current, generation, focus }) => {
        setSeriesVersions(Object.fromEntries((data.series ?? []).map(({ id, version }) => [id, version])));
        setActiveTimer(current);
        setFocusWorkflow(focus);
        if (displayedGeneration.current !== generation) {
          const previousGeneration = displayedGeneration.current;
          displayedGeneration.current = generation;
          setWorkspaceGeneration(generation);
          setTasks(data.tasks);
          setPriorities(orderPriorities(data.priorities));
          setCategories(data.categories);
          setProjects(data.projects);
          setGoals(data.goals);
          setNotes(data.notes);
          setTemplates(data.templates);
          setSettings(data.settings);
          if (previousGeneration !== null) {
            setToasts([]);
            setSelectedCategoryId(null);
            setSelectedProjectId(null);
            setSelectedTag(null);
            setSearchQuery('');
          }
          return;
        }
        setCategories(data.categories);
        setSelectedCategoryId((current) => current && !data.categories.some(({ id }) => id === current) ? null : current);
        setPriorities(orderPriorities(data.priorities));
        setTasks(data.tasks);
        setSettings(data.settings);
      });
    } catch (error) {
      console.warn('Could not refresh task timer snapshot:', error);
    }
  }, []);

  useEffect(() => {
    const blocked = () => setDatabaseNotice('Close other Daymark tabs to finish upgrading this workspace.');
    window.addEventListener(DATABASE_UPGRADE_BLOCKED, blocked);
    async function init() {
      try {
        const { data, generation } = await initializeDatabaseWithSeedData();
        setDatabaseNotice('');
        // Phase 9.2: Goal Rollover Engine
        const todayStr = format(new Date(), 'yyyy-MM-dd');
        const todayDate = parseLocalDate(todayStr);
        let goalsChanged = false;

        const rolledOverGoals = data.goals.map((g) => {
          if (!g.periodStart) return g;
          let rolledOver = false;
          let newPeriodStart = todayStr;
          const periodStartDate = parseLocalDate(g.periodStart);

          if (g.type === 'daily') {
            if (g.periodStart < todayStr) rolledOver = true;
          } else if (g.type === 'weekly') {
            const gWeekStart = startOfWeek(periodStartDate, { weekStartsOn: data.settings.startOfWeek });
            const currentWeekStart = startOfWeek(todayDate, { weekStartsOn: data.settings.startOfWeek });
            if (gWeekStart < currentWeekStart) {
              rolledOver = true;
              newPeriodStart = format(currentWeekStart, 'yyyy-MM-dd');
            }
          } else if (g.type === 'monthly') {
            const gMonthStart = startOfMonth(periodStartDate);
            const currentMonthStart = startOfMonth(todayDate);
            if (gMonthStart < currentMonthStart) {
              rolledOver = true;
              newPeriodStart = format(currentMonthStart, 'yyyy-MM-dd');
            }
          }

          if (rolledOver) {
            goalsChanged = true;
            return {
              ...g,
              currentCount: 0,
              completed: false,
              periodStart: newPeriodStart
            };
          }
          return g;
        });

        if (goalsChanged) {
          for (const goal of rolledOverGoals) {
            if (data.goals.find((original) => goal.id === original.id) !== goal) {
              await writeWorkspaceRecord('goals', generation, { put: goal });
            }
          }
        }

        // Reconcile activeTimer with loaded tasks using coordinator authoritative state
        try {
          await defaultTimerCoordinator.reconcileOnStartup();
        } catch (e) {
          console.warn('Failed to reconcile active timer on startup:', e);
        }
      } catch (err) {
        console.error('Failed to initialize IndexedDB:', err);
        setDatabaseNotice('Daymark could not open this workspace. Reload to try again.');
      } finally {
        await refreshTimerSnapshot(true);
        setLoading(false);
      }
    }
    init();

    const handleStorageChange = (event: StorageEvent) => {
      if (event.key === ACTIVE_TIMER_STORAGE_KEY) void refreshTimerSnapshot();
    };
    const handleFocus = () => { void refreshTimerSnapshot(true); };
    const requests = snapshotRequest.current;
    window.addEventListener('storage', handleStorageChange);
    window.addEventListener('focus', handleFocus);
    document.addEventListener('visibilitychange', handleFocus);
    let day = format(new Date(), 'yyyy-MM-dd');
    const calendarCheck = window.setInterval(() => {
      const current = format(new Date(), 'yyyy-MM-dd');
      if (day !== current) {
        day = current;
        handleFocus();
      }
    }, 60_000);
    return () => {
      ++requests.version;
      window.removeEventListener(DATABASE_UPGRADE_BLOCKED, blocked);
      window.removeEventListener('storage', handleStorageChange);
      window.removeEventListener('focus', handleFocus);
      document.removeEventListener('visibilitychange', handleFocus);
      window.clearInterval(calendarCheck);
    };
  }, [refreshTimerSnapshot]);

  const mutateTasks = async (changes: Parameters<typeof timerCoordinator.mutateTasks>[0], additions: Task[] = []) => {
    const result = await timerCoordinator.mutateTasks(changes, additions);
    await refreshTimerSnapshot();
    return result;
  };

  const patchTask = (id: string, patch: TaskChange['patch']) => mutateTasks([{
    id, patch: (current, activeTimer) => ({ ...patch(current, activeTimer), updatedAt: new Date().toISOString() }),
  }]);

  const addToast = (message: string, type: ToastMessage['type'] = 'info', undoAction?: () => void) => {
    const id = Date.now().toString() + Math.random().toString(36).substring(2, 5);
    const newToast: ToastMessage = { id, message, type, undoAction };
    setToasts((prev) => [...prev.slice(-4), newToast]);

    setTimeout(() => {
      removeToast(id);
    }, 5000);
  };

  const removeToast = (id: string) => {
    setToasts((prev) => prev.filter((t) => t.id !== id));
  };

  const addTask = async (taskData: Partial<Task>): Promise<Task> => {
    const nowIso = new Date().toISOString();
    const newTask: Task = {
      id: 'task-' + Date.now() + '-' + Math.random().toString(36).substring(2, 6),
      title: taskData.title || 'Untitled Task',
      description: taskData.description || '',
      dueDate: taskData.dueDate ?? '',
      dueTime: taskData.dueTime || undefined,
      duration: taskData.duration,
      priorityId: taskData.priorityId || settings.defaultPriorityId || priorities[0]?.id || 'p-med',
      categoryId: taskData.categoryId ?? '',
      tags: taskData.tags || [],
      completed: taskData.completed || false,
      completedAt: taskData.completed ? (taskData.completedAt || nowIso) : undefined,
      recurrence: taskData.recurrence,
      reminder: taskData.reminder || 'none',
      subtasks: taskData.subtasks || [],
      notes: taskData.notes || '',
      projectId: taskData.projectId,
      isTopPriority: taskData.isTopPriority || false,
      archived: false,
      createdAt: nowIso,
      updatedAt: nowIso,
    };

    if (newTask.recurrence?.missed) {
      const { series, slot } = createSeries(newTask);
      newTask.recurrenceSeriesId = series.id;
      newTask.occurrenceSlotId = slot.id;
      await mutateTasks(() => ({ changes: [], additions: [newTask], series: [series], slots: [slot] }));
    } else await mutateTasks([], [newTask]);
    if (newTask.recurrence?.missed) await refreshTimerSnapshot(true);
    addToast('Task created', 'success');
    return newTask;
  };

  const quickAddTask = async (input: string, defaultDueDate?: string): Promise<Task> => {
    const parsed = parseNaturalLanguageTask(input, priorities, settings.defaultPriorityId, defaultDueDate);
    return await addTask({
      title: parsed.title,
      dueDate: parsed.dueDate,
      dueTime: parsed.dueTime,
      priorityId: parsed.priorityId,
      tags: parsed.tags,
    });
  };

  const updateTask = async (task: Task, original: Task, scope: 'one' | 'future' | 'end' = 'one', expectedVersion?: string) => {
    const fields: Partial<Task> = {};
    for (const key of Object.keys(task) as (keyof Task)[]) {
      if (JSON.stringify(task[key]) !== JSON.stringify(original[key])) Object.assign(fields, { [key]: task[key] });
    }
    const now = new Date().toISOString();
    await mutateTasks((records, definitions, slots, focus, active) => {
      const current = records.find(({ id }) => id === task.id);
      if (!current) throw new Error('This occurrence no longer exists.');
      if (hasConflictingTaskEdit(original, current, fields)) {
        throw new Error('This task changed in another tab. Reopen it before saving.');
      }
      const entry = definitions.find(({ id }) => id === current.recurrenceSeriesId);
      const slot = slots.find(({ taskId }) => taskId === current.id);
      if (entry && fields.dueDate && records.some((other) =>
        other.id !== task.id && other.recurrenceSeriesId === entry.id && other.dueDate === fields.dueDate)) {
        throw new Error('This series already has an occurrence on that date.');
      }
      if (entry && scope === 'one') {
        delete fields.recurrence;
        return { changes: [{ id: task.id, patch: () => ({ ...fields, updatedAt: now,
          occurrenceOverrides: [...new Set([...(current.occurrenceOverrides ?? []), ...Object.keys(fields) as (keyof Task)[]])] }) }] };
      }
      if (entry && !slot) throw new Error('Edit the original scheduled occurrence to change this series.');
      if (entry && slot) {
        if (entry.version !== expectedVersion || current.updatedAt !== original.updatedAt) throw new Error('This occurrence changed. Reopen it before editing the series.');
        const prior = entry.revisions.findLast(({ from }) => from <= slot.date);
        if (!prior) throw new Error('This occurrence has no applicable series rule.');
        const next = { ...entry, version: crypto.randomUUID() };
        const changes: TaskChange[] = [{ id: task.id, patch: () => ({ ...fields, updatedAt: now }) }];
        if (scope === 'end' || !task.recurrence) {
          next.endsAfter = slot.date;
          changes[0].patch = () => ({ updatedAt: now });
        } else {
          const template = { ...current, ...prior.defaults, ...fields, recurrence: fields.recurrence ?? prior.rule };
          next.revisions = [...entry.revisions.filter(({ from }) => from < slot.date), revisionForEdit(template, slot.date, prior, fields.dueDate)];
          next.cursor = slot.date;
          next.endsAfter = undefined;
        }
        const revisedSlots = [];
        for (const later of slots) {
          if (later.seriesId !== entry.id || later.date <= slot.date || later.date < format(new Date(), 'yyyy-MM-dd') || !later.taskId || later.taskId === focus?.taskId) continue;
          const row = records.find(({ id }) => id === later.taskId);
          if (!row || row.occurrenceOverrides?.length || removeUntouchedOccurrence(row, active) !== null) continue;
          const revision = next.revisions.at(-1)!;
          let candidate: string | null = revision.anchor && revision.anchor > revision.from ? revision.anchor : revision.from;
          let steps = 0;
          while (candidate && candidate < later.date && steps < 128) {
            candidate = nextSeriesDate(candidate, revision);
            steps++;
          }
          if (!next.endsAfter && candidate === later.date) {
            const { subtasks: _subtasks, ...defaults } = revision.defaults;
            changes.push({ id: row.id, patch: () => ({ ...defaults, recurrence: revision.rule }) });
          } else if (next.endsAfter || !candidate || candidate > later.date) {
            changes.push({ id: row.id, patch: (latest, active) => removeUntouchedOccurrence(latest, active) });
            revisedSlots.push({ ...later, taskId: undefined });
          }
        }
        return { changes, series: [next], slots: revisedSlots };
      }
      if ((task.recurrence?.missed || current.recurrence) && (current.dueDate || task.dueDate)) {
        const firstTask = current.recurrence && scope !== 'future' ? current : { ...current, ...fields };
        const { series, slot: first } = createSeries(firstTask);
        if (scope === 'one' && current.recurrence) delete fields.recurrence;
        if (scope === 'end') series.endsAfter = first.date;
        Object.assign(fields, { recurrenceSeriesId: series.id, occurrenceSlotId: first.id,
          occurrenceOverrides: scope === 'one' && current.recurrence ? Object.keys(fields) : undefined });
        const changes: TaskChange[] = [{ id: task.id, patch: () => ({ ...fields, updatedAt: now }) }];
        const adopted = [first];
        for (const child of linkedSuccessors(current, records)) {
          const id = slotId(series.id, child.dueDate);
          changes.push({ id: child.id, patch: () => ({ recurrenceSeriesId: series.id, occurrenceSlotId: id }) });
          adopted.push({ id, seriesId: series.id, date: child.dueDate, taskId: child.id, missed: child.recurrence?.missed });
        }
        series.cursor = adopted.at(-1)?.date;
        return { changes, series: [series], slots: adopted };
      }
      return { changes: [{ id: task.id, patch: () => ({ ...fields, updatedAt: now }) }] };
    });
    await refreshTimerSnapshot(true);
  };

  const deleteTask = async (id: string) => {
    const token = crypto.randomUUID();
    let successorId: string | undefined;
    const { deletedTasks: [deleted] } = await mutateTasks((records, definitions, slots, focus, active) => {
      const task = records.find((row) => row.id === id);
      const entry = definitions.find((series) => series.id === task?.recurrenceSeriesId);
      const occupied = slots.find(({ taskId }) => taskId === id);
      const replacement = task && entry
        ? planSeriesCompletion(task, true, new Date().toISOString(), entry, slots, records, active?.taskId, focus?.taskId) : undefined;
      successorId = replacement?.additions?.[0]?.id;
      return {
        changes: [{ id, patch: () => null }],
        additions: replacement?.additions,
        slots: [...(occupied ? [{ ...occupied, taskId: undefined, deleted: token }] : []), ...(replacement?.slots ?? [])],
      };
    });
    if (deleted) addToast(`Deleted "${deleted.title}"`, 'info', async () => {
      await mutateTasks((records, _series, slots, focus, active) => {
        const slot = slots.find(({ deleted }) => deleted === token);
        if ((deleted.recurrenceSeriesId && !slot) || records.some((task) => task.id === deleted.id)) return { changes: [] };
        const successor = records.find((task) => task.id === successorId);
        const canRemove = successor && successor.id !== focus?.taskId && !successor.occurrenceOverrides?.length &&
          removeUntouchedOccurrence(successor, active) === null;
        const successorSlot = canRemove ? slots.find(({ taskId }) => taskId === successorId) : undefined;
        return {
          changes: canRemove ? [{ id: successor.id, patch: removeUntouchedOccurrence }] : [],
          additions: [deleted],
          slots: [...(slot ? [{ ...slot, deleted: undefined, taskId: deleted.id }] : []),
            ...(successorSlot ? [{ ...successorSlot, taskId: undefined }] : [])],
        };
      });
    });
  };

  const toggleCompleteTask = async (id: string) => {
    const visible = tasks.find((task) => task.id === id);
    if (!visible) return;
    const completed = !visible.completed;
    const now = new Date().toISOString();
    let generatedId: string | undefined;
    const { updatedTasks, deletedTasks } = await mutateTasks((records, definitions, slots, focus, active) => {
      const current = records.find((task) => task.id === id);
      const series = definitions.find(({ id }) => id === current?.recurrenceSeriesId);
      if (!current || current.recurrenceSkipped || current.completed === completed) return { changes: [] };
      const plan = series ? planSeriesCompletion(current, completed, now, series, slots, records, active?.taskId, focus?.taskId)
        : planTaskCompletion(records, id, completed, now);
      generatedId = plan.additions?.[0]?.id;
      return plan;
    });
    if (!updatedTasks.length) return;
    addToast(completed ? 'Task marked complete' : 'Task uncompleted', 'success', async () => {
      const undo: TaskChange[] = [{ id, patch: () => ({ completed: visible.completed, completedAt: visible.completedAt }) }];
      if (generatedId) undo.push({ id: generatedId, patch: removeUntouchedOccurrence });
      await mutateTasks((records, definitions, slots, focus, active) => {
        const current = records.find((task) => task.id === id);
        if (!current || current.completed !== completed || current.updatedAt !== now) return { changes: [] };
        const series = definitions.find(({ id }) => id === current.recurrenceSeriesId);
        if (series) {
          const plan = planSeriesCompletion(current, visible.completed, new Date().toISOString(), series, slots, records, active?.taskId, focus?.taskId);
          if (!completed && deletedTasks.length) {
            plan.additions = deletedTasks.filter((task) => slots.some((slot) => slot.id === task.occurrenceSlotId && !slot.deleted && !slot.taskId));
            plan.slots = (plan.additions ?? []).flatMap((task) => slots.filter((slot) => slot.id === task.occurrenceSlotId).map((slot) => ({ ...slot, taskId: task.id })));
          }
          return plan;
        }
        return { changes: undo, additions: deletedTasks };
      });
    });
  };

  const rescheduleTask = async (id: string, dueDate: string) => {
    const now = new Date().toISOString();
    let oldDate: string | undefined;
    const { updatedTasks } = await mutateTasks([{ id, patch: (task) => {
      if (task.recurrenceSeriesId || task.dueDate === dueDate) return undefined;
      oldDate = task.dueDate;
      return { dueDate, updatedAt: now };
    } }]);
    if (!updatedTasks.length) return;
    addToast(`Rescheduled to ${dueDate}`, 'info', async () => {
      if (oldDate !== undefined) await mutateTasks([{ id, patch: (task) =>
        task.updatedAt === now && task.dueDate === dueDate ? { dueDate: oldDate, updatedAt: new Date().toISOString() } : undefined }]);
    });
  };

  const toggleTopPriority = async (id: string) => {
    await patchTask(id, (task) => ({ isTopPriority: !task.isTopPriority }));
  };

  const addSubtask = async (id: string, title: string) => {
    await patchTask(id, (task) => ({
      subtasks: [...(task.subtasks || []), { id: crypto.randomUUID(), title: title.trim(), completed: false }],
    }));
  };

  const toggleSubtask = async (id: string, subtaskId: string) => {
    await patchTask(id, (task) => ({
      subtasks: (task.subtasks || []).map((item) => item.id === subtaskId ? { ...item, completed: !item.completed } : item),
    }));
  };

  const deleteSubtask = async (id: string, subtaskId: string) => {
    await patchTask(id, (task) => ({ subtasks: (task.subtasks || []).filter((item) => item.id !== subtaskId) }));
  };

  const applyTemplate = async (templateId: string, targetDate?: string) => {
    const tpl = templates.find((t) => t.id === templateId);
    if (!tpl) return;

    const dateToUse = targetDate || selectedDate;
    for (const item of tpl.tasks) {
      await addTask({
        ...item,
        dueDate: dateToUse,
      });
    }
    addToast(`Applied template "${tpl.name}"`, 'success');
  };

  const setTaskArchived = async (id: string, archived: boolean) => {
    await patchTask(id, () => ({ archived }));
    addToast(archived ? 'Task moved to archive' : 'Task restored from archive', archived ? 'info' : 'success', async () => {
      await patchTask(id, () => ({ archived: !archived }));
    });
  };

  const archiveTask = (id: string) => setTaskArchived(id, true);
  const unarchiveTask = (id: string) => setTaskArchived(id, false);

  const runTimerAction = async (operation: () => Promise<unknown>) => {
    try {
      await operation();
      await refreshTimerSnapshot();
    } catch (error) {
      await refreshTimerSnapshot();
      addToast(error instanceof Error ? error.message : 'Timer update failed', 'error');
    }
  };

  const focusDeadline = focusWorkflow?.deadline ?? null;
  useEffect(() => {
    if (focusDeadline === null) return;
    let alarm: number;
    const check = () => {
      const remaining = focusDeadline - Date.now();
      if (remaining > 0) alarm = window.setTimeout(check, remaining);
      else void refreshTimerSnapshot();
    };
    check();
    return () => window.clearTimeout(alarm);
  }, [focusDeadline, workspaceGeneration, refreshTimerSnapshot]);

  const updateFocus = (command: FocusCommand) =>
    runTimerAction(() => timerCoordinator.runFocusAction(command, focusWorkflow?.revision ?? null));

  const startTimer = (id: string) => runTimerAction(() => timerCoordinator.startTimer(id));
  const pauseTimer = (expected: ActiveTimerState) => runTimerAction(() => timerCoordinator.pauseTimer(undefined, expected));
  const resumeTimer = (expected: ActiveTimerState) => runTimerAction(() => timerCoordinator.resumeTimer(undefined, expected));
  const stopTimer = (expected: ActiveTimerState) => runTimerAction(() => timerCoordinator.stopTimer(undefined, expected));

  const resetTimer = (id: string) => runTimerAction(async () => {
    const { history } = await timerCoordinator.resetTimer(id);
    if (history) addToast('Timer reset', 'info', () => runTimerAction(() => timerCoordinator.undoReset(history)));
  });

  const updatePriority = async (priority: Priority) => {
    await writeWorkspaceRecord('priorities', workspaceGeneration, { put: priority });
    setPriorities((prev) => prev.map((p) => (p.id === priority.id ? priority : p)));
  };

  const addPriority = async (priority: Priority) => {
    await writeWorkspaceRecord('priorities', workspaceGeneration, { put: priority });
    setPriorities((prev) => orderPriorities([...prev, priority]));
  };

  const deletePriority = async (id: string) => {
    if (priorities.length <= 1) {
      addToast('Cannot delete the only priority level', 'error');
      return;
    }
    const remaining = priorities.filter((p) => p.id !== id);
    const fallbackPriority = remaining[0];
    await writeWorkspaceRecord('priorities', workspaceGeneration, { delete: id });
    setPriorities(remaining);

    // Safe fallback for tasks referencing deleted priority
    await mutateTasks((records) => ({
      changes: records.filter((task) => task.priorityId === id)
        .map((task) => ({ id: task.id, patch: () => ({ priorityId: fallbackPriority.id, updatedAt: new Date().toISOString() }) })),
    }));
  };

  const saveCategory = async (category: Category): Promise<boolean> => {
    try {
      await writeCategory(workspaceGeneration, { put: category });
      await refreshTimerSnapshot();
      return true;
    } catch (error) {
      addToast(error instanceof Error ? error.message : 'Could not save category', 'error');
      return false;
    }
  };

  const deleteCategory = async (id: string) => {
    await writeCategory(workspaceGeneration, { delete: id });
    setSelectedCategoryId((current) => current === id ? null : current);
    await refreshTimerSnapshot();
  };

  const addProject = async (project: Partial<Project>): Promise<Project> => {
    const newProject: Project = {
      id: 'proj-' + Date.now(),
      name: project.name || 'New Project',
      description: project.description || '',
      color: project.color || '#6366f1',
      deadline: project.deadline,
      notes: project.notes || '',
      createdAt: format(new Date(), 'yyyy-MM-dd'),
    };
    await writeWorkspaceRecord('projects', workspaceGeneration, { put: newProject });
    setProjects((prev) => [...prev, newProject]);
    addToast('Project created', 'success');
    return newProject;
  };

  const updateProject = async (project: Project) => {
    await writeWorkspaceRecord('projects', workspaceGeneration, { put: project });
    setProjects((prev) => prev.map((p) => (p.id === project.id ? project : p)));
  };

  const deleteProject = async (id: string) => {
    await writeWorkspaceRecord('projects', workspaceGeneration, { delete: id });
    setProjects((prev) => prev.filter((p) => p.id !== id));

    // Unlink tasks
    await mutateTasks((records) => ({
      changes: records.filter((task) => task.projectId === id)
        .map((task) => ({ id: task.id, patch: () => ({ projectId: undefined, updatedAt: new Date().toISOString() }) })),
    }));

    // Unlink notes
    const affectedNotes = notes.filter((n) => n.projectId === id);
    for (const n of affectedNotes) {
      const updated = { ...n, projectId: undefined, updatedAt: format(new Date(), 'yyyy-MM-dd') };
      await writeWorkspaceRecord('notes', workspaceGeneration, { put: updated });
      setNotes((prev) => prev.map((item) => (item.id === n.id ? updated : item)));
    }
  };

  const addGoal = async (goal: Partial<Goal>): Promise<Goal> => {
    const newGoal: Goal = {
      id: 'goal-' + Date.now(),
      title: goal.title || 'New Goal',
      type: goal.type || 'weekly',
      targetCount: goal.targetCount || 1,
      currentCount: goal.currentCount || 0,
      unit: goal.unit || 'tasks',
      periodStart: format(new Date(), 'yyyy-MM-dd'),
      completed: false,
    };
    await writeWorkspaceRecord('goals', workspaceGeneration, { put: newGoal });
    setGoals((prev) => [...prev, newGoal]);
    addToast('Goal added', 'success');
    return newGoal;
  };

  const updateGoal = async (goal: Goal) => {
    await writeWorkspaceRecord('goals', workspaceGeneration, { put: goal });
    setGoals((prev) => prev.map((g) => (g.id === goal.id ? goal : g)));
  };

  const deleteGoal = async (id: string) => {
    await writeWorkspaceRecord('goals', workspaceGeneration, { delete: id });
    setGoals((prev) => prev.filter((g) => g.id !== id));
  };

  const addNote = async (note: Partial<Note>): Promise<Note> => {
    const nowStr = format(new Date(), 'yyyy-MM-dd');
    const newNote: Note = {
      id: 'note-' + Date.now(),
      title: note.title || 'Untitled Note',
      content: note.content || '',
      categoryId: note.categoryId,
      projectId: note.projectId,
      taskId: note.taskId,
      createdAt: nowStr,
      updatedAt: nowStr,
    };
    await writeWorkspaceRecord('notes', workspaceGeneration, { put: newNote });
    setNotes((prev) => [newNote, ...prev]);
    addToast('Note created', 'success');
    return newNote;
  };

  const updateNote = async (note: Note) => {
    const updated = { ...note, updatedAt: format(new Date(), 'yyyy-MM-dd') };
    await writeWorkspaceRecord('notes', workspaceGeneration, { put: updated });
    setNotes((prev) => prev.map((n) => (n.id === note.id ? updated : n)));
  };

  const deleteNote = async (id: string) => {
    await writeWorkspaceRecord('notes', workspaceGeneration, { delete: id });
    setNotes((prev) => prev.filter((n) => n.id !== id));
  };

  const addTemplate = async (template: TaskTemplate) => {
    await writeWorkspaceRecord('templates', workspaceGeneration, { put: template });
    setTemplates((prev) => [...prev, template]);
    addToast('Template saved', 'success');
  };

  const updateSettings = async (newSettings: Partial<UserSettings>) => {
    await patchWorkspaceSettings(workspaceGeneration, newSettings);
    await refreshTimerSnapshot();
    addToast('Settings saved', 'success');
  };

  const exportDataJSON = exportWorkspaceJSON;

  const createSnapshot = async (trigger: SafetySnapshot['trigger'] = 'manual'): Promise<SafetySnapshot | null> => {
    try {
      const snapshot = await createSafetySnapshot(trigger);
      addToast('Safety snapshot created', 'success');
      return snapshot;
    } catch (error) {
      console.error('Failed to create safety snapshot:', error);
      addToast('Failed to create safety snapshot', 'error');
      return null;
    }
  };

  const fetchSnapshots = useCallback(async (): Promise<SafetySnapshot[]> => {
    try {
      return await getSafetySnapshots();
    } catch (error) {
      console.error('Failed to fetch safety snapshots:', error);
      return [];
    }
  }, []);

  const replace = async (request: Parameters<typeof replaceWorkspace>[0], success: string) => {
    if (replacing.current) return false;
    replacing.current = true;
    setReplacingWorkspace(true);
    try {
      await replaceWorkspace(request, workspaceGeneration);
      await refreshTimerSnapshot(true);
      addToast(success, 'success');
      return true;
    } catch (error) {
      await refreshTimerSnapshot();
      addToast(error instanceof SyntaxError ? 'Backup is not valid JSON.'
        : error instanceof Error ? error.message : 'Workspace replacement failed.', 'error');
      return false;
    } finally {
      replacing.current = false;
      setReplacingWorkspace(false);
    }
  };

  const importDataJSON = (json: string) => replace({ kind: 'import', json }, 'Backup imported. Previous workspace saved in Safety Snapshots.');
  const restoreSnapshot = (id: string) => replace({ kind: 'restore', id }, 'Snapshot restored. Previous workspace saved in Safety Snapshots.');
  const resetAllData = async () => {
    await replace({ kind: 'reset' }, 'Workspace reset. Previous workspace saved in Safety Snapshots.');
  };

  const dismissOnboarding = async () => {
    // 1. Delete onboarding tasks
    await mutateTasks(planOnboardingCleanup);

    // 2. Delete onboarding project
    if (projects.some((p) => p.id === 'proj-onboarding')) {
      await writeWorkspaceRecord('projects', workspaceGeneration, { delete: 'proj-onboarding' });
      setProjects((prev) => prev.filter((p) => p.id !== 'proj-onboarding'));
    }

    // 3. Delete onboarding goal
    if (goals.some((g) => g.id === 'g-onboarding')) {
      await writeWorkspaceRecord('goals', workspaceGeneration, { delete: 'g-onboarding' });
      setGoals((prev) => prev.filter((g) => g.id !== 'g-onboarding'));
    }

    // 4. Delete onboarding category if unused by non-onboarding tasks
    const db = await getDB();
    const remainingTasksUsingCat = await db.getAllFromIndex('tasks', 'by-category', 'c-onboarding');
    if (remainingTasksUsingCat.length === 0) {
      await writeWorkspaceRecord('categories', workspaceGeneration, { delete: 'c-onboarding' });
      setCategories((prev) => prev.filter((c) => c.id !== 'c-onboarding'));
    }

    // 5. Delete onboarding note
    if (notes.some((n) => n.id === 'n-onboarding')) {
      await writeWorkspaceRecord('notes', workspaceGeneration, { delete: 'n-onboarding' });
      setNotes((prev) => prev.filter((n) => n.id !== 'n-onboarding'));
    }

    addToast('Getting Started tasks cleared. Enjoy Daymark!', 'success');
  };

  const resetOnboarding = async () => {
    // Save onboarding category if missing
    if (!categories.some((c) => c.id === 'c-onboarding')) {
      const cat = DEFAULT_CATEGORIES.find((c) => c.id === 'c-onboarding') || DEFAULT_CATEGORIES[0];
      await writeWorkspaceRecord('categories', workspaceGeneration, { put: cat });
      setCategories((prev) => [...prev, cat]);
    }
    // Save onboarding project if missing
    if (!projects.some((p) => p.id === 'proj-onboarding')) {
      for (const p of DEFAULT_PROJECTS) {
        await writeWorkspaceRecord('projects', workspaceGeneration, { put: p });
        setProjects((prev) => [...prev, p]);
      }
    }
    // Save onboarding tasks if missing
    const existingIds = new Set(tasks.map((t) => t.id));
    const newSampleTasks = SAMPLE_TASKS.filter((t) => !existingIds.has(t.id));
    await mutateTasks([], newSampleTasks);
    addToast('Getting Started tutorial tasks restored!', 'success');
  };

  return (
    <OrganiserContext.Provider
      value={{
        currentView,
        setCurrentView,
        selectedDate,
        setSelectedDate,
        searchQuery,
        setSearchQuery,
        selectedCategoryId,
        setSelectedCategoryId,
        selectedProjectId,
        setSelectedProjectId,
        selectedTag,
        setSelectedTag,
        focusWorkflow,
        updateFocus,
        tasks,
        priorities,
        categories,
        projects,
        goals,
        notes,
        templates,
        settings,
        loading,
        databaseNotice,
        toasts,
        addTask,
        quickAddTask,
        updateTask,
        seriesVersions,
        deleteTask,
        toggleCompleteTask,
        rescheduleTask,
        toggleTopPriority,
        addSubtask,
        toggleSubtask,
        deleteSubtask,
        applyTemplate,
        archiveTask,
        unarchiveTask,
        activeTimer,
        startTimer,
        pauseTimer,
        resumeTimer,
        stopTimer,
        resetTimer,
        updatePriority,
        addPriority,
        deletePriority,
        updateCategory: saveCategory,
        addCategory: saveCategory,
        deleteCategory,
        addProject,
        updateProject,
        deleteProject,
        addGoal,
        updateGoal,
        deleteGoal,
        addNote,
        updateNote,
        deleteNote,
        addTemplate,
        updateSettings,
        addToast,
        removeToast,
        exportDataJSON,
        replacingWorkspace,
        importDataJSON,
        resetAllData,
        dismissOnboarding,
        resetOnboarding,
        createSnapshot,
        fetchSnapshots,
        restoreSnapshot,
      }}
    >
      <React.Fragment key={workspaceGeneration}>{children}</React.Fragment>
    </OrganiserContext.Provider>
  );
};

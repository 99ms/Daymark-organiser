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
import type { TaskChange, TaskMutationPlan } from '../utils/timerCoordinator';
import { defaultTimerCoordinator, timerFields } from '../utils/timerCoordinator';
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
} from '../services/db';
import type { SafetySnapshot } from '../services/db';
import { planTaskCompletion, planOnboardingCleanup, removeUntouchedOccurrence, parseNaturalLanguageTask, parseLocalDate } from '../utils/taskUtils';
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

  const [loading, setLoading] = useState<boolean>(true);
  const [toasts, setToasts] = useState<ToastMessage[]>([]);

  useEffect(() => {
    async function init() {
      try {
        const { data, generation } = await initializeDatabaseWithSeedData();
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
      } finally {
        await refreshTimerSnapshot();
        setLoading(false);
      }
    }
    init();

    const handleStorageChange = (event: StorageEvent) => {
      if (event.key === ACTIVE_TIMER_STORAGE_KEY) void refreshTimerSnapshot();
    };
    const handleFocus = () => { void refreshTimerSnapshot(); };
    const requests = snapshotRequest.current;
    window.addEventListener('storage', handleStorageChange);
    window.addEventListener('focus', handleFocus);
    document.addEventListener('visibilitychange', handleFocus);
    return () => {
      ++requests.version;
      window.removeEventListener('storage', handleStorageChange);
      window.removeEventListener('focus', handleFocus);
      document.removeEventListener('visibilitychange', handleFocus);
    };
  }, []);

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

  const refreshTimerSnapshot = async () => {
    try {
      await applyLatestSnapshot(snapshotRequest.current, async () => {
        const snapshot = await readWorkspaceSnapshot();
        if (snapshot.focus?.deadline != null && snapshot.focus.deadline <= Date.now()) {
          await defaultTimerCoordinator.forWorkspace(snapshot.generation).reconcileFocusDeadline();
          return readWorkspaceSnapshot();
        }
        return snapshot;
      }, ({ data, activeTimer: current, generation, focus }) => {
        setActiveTimer(current);
        setFocusWorkflow(focus);
        if (displayedGeneration.current !== generation) {
          const previousGeneration = displayedGeneration.current;
          displayedGeneration.current = generation;
          setWorkspaceGeneration(generation);
          setTasks(data.tasks);
          setPriorities(data.priorities);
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
        setTasks((previous) => {
          const records = data.tasks;
          const remaining = new Map(records.map((record) => [record.id, record]));
          const surviving = previous.flatMap((task) => {
            const record = remaining.get(task.id);
            if (!record) return [];
            remaining.delete(task.id);
            return [{ ...task, ...timerFields(record), completed: record.completed,
              completedAt: record.completedAt, archived: record.archived }];
          });
          return [...surviving, ...remaining.values()];
        });
      });
    } catch (error) {
      console.warn('Could not refresh task timer snapshot:', error);
    }
  };

  const mutateTasks = async (changes: TaskChange[] | ((records: Task[]) => TaskMutationPlan), additions: Task[] = []) => {
    const applied = new Map<string, Partial<Task>>();
    const trackChanges = (entries: TaskChange[]) => entries.map(({ id, patch }) => ({
      id, patch: (task: Task, activeTimer: ActiveTimerState | null) => {
        const fields = patch(task, activeTimer);
        if (fields) applied.set(id, fields);
        return fields;
      },
    }));
    const result = await timerCoordinator.mutateTasks(typeof changes === 'function'
      ? (records) => {
        const plan = changes(records);
        return { ...plan, changes: trackChanges(plan.changes) };
      }
      : trackChanges(changes), additions);
    setTasks((previous) => previous.map((task) => ({ ...task, ...applied.get(task.id) })));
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
      dueDate: taskData.dueDate !== undefined ? taskData.dueDate : format(new Date(), 'yyyy-MM-dd'),
      dueTime: taskData.dueTime || undefined,
      duration: taskData.duration ?? settings.defaultDuration,
      priorityId: taskData.priorityId || settings.defaultPriorityId || priorities[0]?.id || 'p-med',
      categoryId: taskData.categoryId || categories[0]?.id || 'c-work',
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

    await mutateTasks([], [newTask]);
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

  const updateTask = async (task: Task, original: Task) => {
    const fields: Partial<Task> = {};
    for (const key of Object.keys(task) as (keyof Task)[]) {
      if (JSON.stringify(task[key]) !== JSON.stringify(original[key])) Object.assign(fields, { [key]: task[key] });
    }
    await patchTask(task.id, () => fields);
  };

  const deleteTask = async (id: string) => {
    const { deletedTasks: [deleted] } = await mutateTasks([{ id, patch: () => null }]);
    if (deleted) addToast(`Deleted "${deleted.title.substring(0, 20)}..."`, 'info', async () => {
      await mutateTasks([], [deleted]);
    });
  };

  const toggleCompleteTask = async (id: string) => {
    const visible = tasks.find((task) => task.id === id);
    if (!visible) return;
    const completed = !visible.completed;
    const now = new Date().toISOString();
    let generatedId: string | undefined;
    const { updatedTasks, deletedTasks } = await mutateTasks((records) => {
      const plan = planTaskCompletion(records, id, completed, now);
      generatedId = plan.additions?.[0]?.id;
      return plan;
    });
    if (!updatedTasks.length) return;
    addToast(completed ? 'Task marked complete' : 'Task uncompleted', 'success', async () => {
      const undo: TaskChange[] = [{ id, patch: () => ({ completed: visible.completed, completedAt: visible.completedAt }) }];
      if (generatedId) undo.push({ id: generatedId, patch: removeUntouchedOccurrence });
      await mutateTasks(undo, deletedTasks);
    });
  };

  const rescheduleTask = async (id: string, dueDate: string) => {
    let oldDate: string | undefined;
    await patchTask(id, (task) => {
      oldDate = task.dueDate;
      return { dueDate };
    });
    addToast(`Rescheduled to ${dueDate}`, 'info', async () => {
      if (oldDate !== undefined) await patchTask(id, () => ({ dueDate: oldDate }));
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
  }, [focusDeadline, workspaceGeneration]);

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
    setPriorities((prev) => [...prev, priority]);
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

  const updateCategory = async (category: Category) => {
    await writeWorkspaceRecord('categories', workspaceGeneration, { put: category });
    setCategories((prev) => prev.map((c) => (c.id === category.id ? category : c)));
  };

  const addCategory = async (category: Category) => {
    await writeWorkspaceRecord('categories', workspaceGeneration, { put: category });
    setCategories((prev) => [...prev, category]);
  };

  const deleteCategory = async (id: string) => {
    const remaining = categories.filter((c) => c.id !== id);
    const fallbackCategory = remaining[0] || { id: 'c-general', name: 'General', color: '#64748b' };
    await writeWorkspaceRecord('categories', workspaceGeneration, { delete: id });
    setCategories(remaining);

    // Safe fallback for tasks referencing deleted category
    await mutateTasks((records) => ({
      changes: records.filter((task) => task.categoryId === id)
        .map((task) => ({ id: task.id, patch: () => ({ categoryId: fallbackCategory.id, updatedAt: new Date().toISOString() }) })),
    }));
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
    const merged = { ...settings, ...newSettings };
    await writeWorkspaceRecord('settings', workspaceGeneration, { put: { ...merged, id: 'user_settings' } });
    setSettings(merged);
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
      await refreshTimerSnapshot();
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
        toasts,
        addTask,
        quickAddTask,
        updateTask,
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
        updateCategory,
        addCategory,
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

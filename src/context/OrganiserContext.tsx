import type { MilestoneChange } from '../utils/milestones';
import { goalNeedsReconcile, goalProgressMap, protectedGoalTasks } from '../utils/goalTracking';
import type { OccurrenceSlot, RecurringSeries } from '../types';
import type { EntityDestination, MinuteInterval, TimeBlock, TimeBlockDraft } from '../types/index.ts';
import { mergeOverviewLayout, type OverviewLayoutChange } from '../utils/overviewWidgets';
import { isEntityGoal, type EntityGoalData } from '../utils/entityGoals';
import { habitDate, habitDayBounds } from '../utils/habitSchedule';
import { createSeries, revisionForEdit, linkedSuccessors, nextSeriesDate, planSeries, planSeriesCompletion, slotId } from '../utils/recurringSeries';
import { OrganiserContext } from './useOrganiser';
import React, { useState, useEffect, useRef, useCallback, useMemo } from 'react';
import type { FocusCommand, FocusWorkflow } from '../utils/focusWorkflow';
import type { ReactNode } from 'react';
import type { MeasuredOwner, TimerOwner } from '../types/measuredTime';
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
  sameTimerOwner,
  timerOwner,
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
  HABIT_WORKSPACE_CHANGED,
  HABIT_INVALIDATION_PREFIX,
  readEntityGoalData,
  writeTimeBlock,
  patchWorkspaceSettings,
  writeProject,
  writeMilestones,
  writeGoal,
  reconcileGoals,
  patchNoteText,
} from '../services/db';
import type { SafetySnapshot } from '../services/db';
import { hasConflictingTaskEdit, planTaskCompletion, planOnboardingCleanup, orderPriorities, removeUntouchedOccurrence, parseNaturalLanguageTask } from '../utils/taskUtils';
import { applyThemeTokens, clearCustomThemeTokens } from '../utils/themeUtils';
import { DEFAULT_CATEGORIES, DEFAULT_PROJECTS, SAMPLE_TASKS } from '../services/sampleData';
import { format } from 'date-fns';

export const OrganiserProvider: React.FC<{ children: ReactNode }> = ({ children }) => {
  const [currentView, setCurrentView] = useState<ViewMode>('overview');
  const [timeBlocks, setTimeBlocks] = useState<TimeBlock[]>([]);
  const [selectedDate, setSelectedDate] = useState<string>(format(new Date(), 'yyyy-MM-dd'));
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [selectedCategoryId, setSelectedCategoryId] = useState<string | null>(null);
  const [selectedProjectId, setSelectedProjectId] = useState<string | null>(null);
  const [selectedTag, setSelectedTag] = useState<string | null>(null);
  const [focusWorkflow, setFocusWorkflow] = useState<FocusWorkflow | null>(null);

  const [tasks, setTasks] = useState<Task[]>([]);
  const [activeTimer, setActiveTimer] = useState<ActiveTimerState | null>(null);
  const [measuredDestination, setMeasuredDestination] = useState<{ owner: MeasuredOwner } | null>(null);
  const [plannerDestination, setPlannerDestination] = useState<EntityDestination | null>(null);
  const clearPlannerDestination = useCallback(() => setPlannerDestination(null), []);
  const clearMeasuredDestination = useCallback(() => setMeasuredDestination(null), []);
  const [workspaceGeneration, setWorkspaceGeneration] = useState(INITIAL_GENERATION);
  const displayedGeneration = useRef<string | null>(null);
  const replacing = useRef(false);
  const [replacingWorkspace, setReplacingWorkspace] = useState(false);
  const timerCoordinator = defaultTimerCoordinator.forWorkspace(workspaceGeneration);
  const [priorities, setPriorities] = useState<Priority[]>([]);
  const [categories, setCategories] = useState<Category[]>([]);
  const [projects, setProjects] = useState<Project[]>([]);
  const [goals, setGoals] = useState<Goal[]>([]);
  const [recurringSeries, setRecurringSeries] = useState<RecurringSeries[]>([]);
  const [occurrenceSlots, setOccurrenceSlots] = useState<OccurrenceSlot[]>([]);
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
  const overviewGoalVisible = useMemo(() => mergeOverviewLayout(settings.overviewLayout)
    .some(({ id, visible }) => visible && (id === 'personal-goals' || id === 'goal-progress-widget')), [settings.overviewLayout]);
  const showsGoalProgress = currentView === 'goals' || (currentView === 'overview' && overviewGoalVisible);
  const entityGoalKey = JSON.stringify(goals.filter((goal) => isEntityGoal(goal.tracking?.method)).map(({ id, tracking, associations }) =>
    [id, tracking?.method, associations?.habitIds, associations?.routineIds]));
  const currentGoals = useRef(goals);
  currentGoals.current = goals;
  const [goalData, setGoalData] = useState<{ key: string; generation: string; sources: EntityGoalData }>();
  const entityGoalData = goalData?.key === entityGoalKey && goalData.generation === workspaceGeneration ? goalData.sources : undefined;
  useEffect(() => {
    if (!showsGoalProgress || entityGoalKey === '[]') return;
    let version = 0;
    const refresh = () => {
      const request = ++version;
      void readEntityGoalData(workspaceGeneration, currentGoals.current).then((sources) => {
        if (request === version) setGoalData({ key: entityGoalKey, generation: workspaceGeneration, sources });
      }, () => { if (request === version) setGoalData(undefined); });
    };
    const storage = (event: StorageEvent) => {
      if (event.key === ACTIVE_TIMER_STORAGE_KEY && event.newValue?.startsWith(HABIT_INVALIDATION_PREFIX)) refresh();
    };
    refresh();
    window.addEventListener(HABIT_WORKSPACE_CHANGED, refresh);
    window.addEventListener('storage', storage);
    window.addEventListener('focus', refresh);
    return () => {
      version++;
      window.removeEventListener(HABIT_WORKSPACE_CHANGED, refresh);
      window.removeEventListener('storage', storage);
      window.removeEventListener('focus', refresh);
    };
  }, [showsGoalProgress, entityGoalKey, workspaceGeneration]);
  const goalProgressById = useMemo(() => showsGoalProgress
    ? goalProgressMap(goals, { tasks, slots: occurrenceSlots, ...entityGoalData }) : new Map(),
  [goals, tasks, occurrenceSlots, showsGoalProgress, entityGoalData]);
  const [notes, setNotes] = useState<Note[]>([]);
  const [templates, setTemplates] = useState<TaskTemplate[]>([]);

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
          if (snapshot.data.goals.some((goal) => goalNeedsReconcile(goal, now.getTime()))) {
            await reconcileGoals(snapshot.generation, now.getTime());
            snapshot = await readWorkspaceSnapshot();
            if (snapshot.data.goals.some((goal) => goalNeedsReconcile(goal, now.getTime()))) {
              window.setTimeout(() => void refresh(true), 16);
            }
          }
          const scoped = defaultTimerCoordinator.forWorkspace(snapshot.generation);
          const preview = planSeries(snapshot.data.tasks, snapshot.data.series ?? [], snapshot.data.slots ?? [], today, now.toISOString(), snapshot.focus?.taskId, new Set([...(snapshot.data.timeBlocks?.flatMap((block) => block.taskId ? [block.taskId] : []) ?? []), ...protectedGoalTasks(snapshot.data.goals)]));
          if (preview.plan.changes.length || preview.plan.additions?.length || preview.plan.series?.length) {
            let more = false;
            await scoped.mutateTasks((tasks, series, slots, focus, _active, scheduled) => {
              const batch = planSeries(tasks, series, slots, today, now.toISOString(), focus?.taskId, scheduled);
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
        setTimeBlocks(data.timeBlocks ?? []);
        setRecurringSeries(data.series ?? []);
        setOccurrenceSlots(data.slots ?? []);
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
        setProjects(data.projects);
        setGoals(data.goals);
        setNotes(data.notes);
        setTemplates(data.templates);
        setSelectedProjectId((current) => current && !data.projects.some(({ id }) => id === current) ? null : current);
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
        const { generation } = await initializeDatabaseWithSeedData();
        setDatabaseNotice('');
        await reconcileGoals(generation);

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
    const handleHabitChange = () => { void refreshTimerSnapshot(); };
    const requests = snapshotRequest.current;
    window.addEventListener('storage', handleStorageChange);
    window.addEventListener('focus', handleFocus);
    window.addEventListener(HABIT_WORKSPACE_CHANGED, handleHabitChange);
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
      window.removeEventListener(HABIT_WORKSPACE_CHANGED, handleHabitChange);
      document.removeEventListener('visibilitychange', handleFocus);
      window.clearInterval(calendarCheck);
    };
  }, [refreshTimerSnapshot]);

  const nextGoalBoundary = useMemo(() => {
    const now = Date.now();
    const consistencyLinks = new Set(goals.filter((goal) => goal.tracking?.method === 'habit-consistency' && !goal.period?.closed)
      .flatMap((goal) => goal.associations?.habitIds ?? []));
    const zones = new Set(entityGoalData?.habits?.filter(({ id }) => consistencyLinks.has(id)).map(({ timezone }) => timezone));
    let boundary = Infinity;
    for (const zone of zones) boundary = Math.min(boundary, habitDayBounds(habitDate(now, zone), zone)[1]);
    for (const goal of goals) {
      if (!goal.period || goal.period.closed) continue;
      const { start, end } = goal.period;
      boundary = Math.min(boundary, end ?? Infinity, start !== null && start > now ? start : Infinity);
    }
    return boundary;
  }, [entityGoalData, goals]);
  useEffect(() => {
    if (!Number.isFinite(nextGoalBoundary)) return;
    let timeout: number;
    const schedule = () => {
      const remaining = nextGoalBoundary - Date.now();
      if (remaining <= 0) void refreshTimerSnapshot(true);
      else timeout = window.setTimeout(schedule, Math.min(remaining, 2_147_000_000));
    };
    timeout = window.setTimeout(schedule, 0);
    return () => window.clearTimeout(timeout);
  }, [nextGoalBoundary, refreshTimerSnapshot]);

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
    await mutateTasks((records, definitions, slots, focus, active, scheduled) => {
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
          if (!row || scheduled.has(row.id) || row.occurrenceOverrides?.length || removeUntouchedOccurrence(row, active) !== null) continue;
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

  const saveTimeBlock = async (draft: TimeBlockDraft, existing?: TimeBlock, duplicate = false) => {
    await writeTimeBlock(workspaceGeneration, existing
      ? { kind: duplicate ? 'duplicate' : 'edit', id: existing.id, revision: existing.revision, draft }
      : { kind: 'create', draft });
    await refreshTimerSnapshot();
  };

  const scheduleTimeBlock = async (block: TimeBlock, proposal: MinuteInterval) => {
    const updated = await writeTimeBlock(workspaceGeneration, { kind: 'schedule', id: block.id, revision: block.revision, ...proposal });
    await refreshTimerSnapshot();
    addToast('Time block rescheduled', 'info', async () => {
      try {
        await writeTimeBlock(workspaceGeneration, { kind: 'schedule', id: block.id, revision: updated.revision,
          startMinute: block.startMinute, endMinute: block.endMinute });
        await refreshTimerSnapshot();
      } catch (error) {
        addToast(error instanceof Error ? error.message : 'Could not undo the schedule change.', 'error');
      }
    });
  };

  const deleteTimeBlock = async (block: TimeBlock) => {
    const deleted = await writeTimeBlock(workspaceGeneration, { kind: 'delete', id: block.id, revision: block.revision });
    await refreshTimerSnapshot();
    addToast('Time block deleted', 'info', async () => {
      try {
        await writeTimeBlock(workspaceGeneration, { kind: 'undo', id: block.id, revision: deleted.revision });
        await refreshTimerSnapshot();
      } catch (error) {
        addToast(error instanceof Error ? error.message : 'Could not restore the block.', 'error');
      }
    });
  };

  const deleteTask = async (id: string) => {
    const token = crypto.randomUUID();
    let successorId: string | undefined;
    const { deletedTasks: [deleted] } = await mutateTasks((records, definitions, slots, focus, active, scheduled) => {
      const task = records.find((row) => row.id === id);
      const entry = definitions.find((series) => series.id === task?.recurrenceSeriesId);
      const occupied = slots.find(({ taskId }) => taskId === id);
      const replacement = task && entry
        ? planSeriesCompletion(task, true, new Date().toISOString(), entry, slots, records, active?.taskId, focus?.taskId, scheduled) : undefined;
      successorId = replacement?.additions?.[0]?.id;
      return {
        changes: [{ id, patch: () => null }],
        detachTimeBlocks: { taskId: id, token },
        additions: replacement?.additions,
        slots: [...(occupied ? [{ ...occupied, taskId: undefined, deleted: token }] : []), ...(replacement?.slots ?? [])],
      };
    });
    if (deleted) addToast(`Deleted "${deleted.title}"`, 'info', async () => {
      await mutateTasks((records, _series, slots, focus, active, scheduled) => {
        const slot = slots.find(({ deleted }) => deleted === token);
        if ((deleted.recurrenceSeriesId && !slot) || records.some((task) => task.id === deleted.id)) return { changes: [] };
        const successor = records.find((task) => task.id === successorId);
        const canRemove = successor && !scheduled.has(successor.id) && successor.id !== focus?.taskId && !successor.occurrenceOverrides?.length &&
          removeUntouchedOccurrence(successor, active) === null;
        const successorSlot = canRemove ? slots.find(({ taskId }) => taskId === successorId) : undefined;
        return {
          changes: canRemove ? [{ id: successor.id, patch: removeUntouchedOccurrence }] : [],
          additions: [deleted],
          restoreTimeBlocks: { taskId: id, token },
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
    let completionVersion: string | undefined;
    let previousCompletionAt: string | undefined;
    let generatedId: string | undefined;
    const { updatedTasks, deletedTasks } = await mutateTasks((records, definitions, slots, focus, active, scheduled, transactionTime) => {
      const current = records.find((task) => task.id === id);
      const series = definitions.find(({ id }) => id === current?.recurrenceSeriesId);
      if (!current || current.recurrenceSkipped || current.completed === completed) return { changes: [] };
      const now = new Date(transactionTime).toISOString();
      completionVersion = now;
      previousCompletionAt = current.completedAt;
      const plan = series ? planSeriesCompletion(current, completed, now, series, slots, records, active?.taskId, focus?.taskId, scheduled)
        : planTaskCompletion(records, id, completed, now);
      generatedId = plan.additions?.[0]?.id;
      return plan;
    });
    if (!updatedTasks.length) return;
    addToast(completed ? 'Task marked complete' : 'Task uncompleted', 'success', async () => {
      const undo: TaskChange[] = [{ id, patch: () => ({ completed: visible.completed, completedAt: previousCompletionAt }) }];
      if (generatedId) undo.push({ id: generatedId, patch: removeUntouchedOccurrence });
      await mutateTasks((records, definitions, slots, focus, active, scheduled, transactionTime) => {
        const current = records.find((task) => task.id === id);
        if (!current || current.completed !== completed || current.updatedAt !== completionVersion) return { changes: [] };
        const series = definitions.find(({ id }) => id === current.recurrenceSeriesId);
        if (series) {
          const plan = planSeriesCompletion(current, visible.completed, new Date(transactionTime).toISOString(), series, slots, records, active?.taskId, focus?.taskId, scheduled);
          const completionPatch = plan.changes.find((change) => change.id === id);
          if (completionPatch && visible.completed) {
            const patch = completionPatch.patch;
            completionPatch.patch = (task, timer) => ({ ...patch(task, timer), completedAt: previousCompletionAt });
          }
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

  const applyTemplate = async (template: TaskTemplate, dueDate: string) => {
    const { applyTaskTemplate } = await import('../services/taskTemplates');
    const created = await applyTaskTemplate(workspaceGeneration, template, dueDate);
    await refreshTimerSnapshot();
    addToast(created.length === 1 ? 'Task created from template' : `${created.length} tasks created from template`, 'success');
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

  const confirmTimerSwitch = (owner: TimerOwner, blockId?: string) => {
    const changing = activeTimer && (!sameTimerOwner(timerOwner(activeTimer), owner) ||
      ((owner.kind !== 'task' || (blockId && activeTimer.isRunning)) && activeTimer.blockId !== blockId));
    return !changing || window.confirm('Save any elapsed time from the current timer and switch to this timer?');
  };

  const updateFocus = (command: FocusCommand) => {
    const owner = focusWorkflow?.measured?.owner ?? (focusWorkflow?.taskId ?
      { kind: 'task' as const, taskId: focusWorkflow.taskId } : undefined);
    const blockId = focusWorkflow?.blockId ?? (owner && activeTimer?.owner &&
      sameTimerOwner(activeTimer.owner, owner) ? activeTimer.blockId : undefined);
    if (command.type === 'start' && focusWorkflow?.phase === 'work' && focusWorkflow.status === 'ready' &&
      owner) {
      if (!confirmTimerSwitch(owner, blockId)) return Promise.resolve();
      command = { ...command, expectedTimer: activeTimer, confirmAttribution: true };
    }
    return runTimerAction(() => timerCoordinator.runFocusAction(command, focusWorkflow?.revision ?? null));
  };

  const startBlockTimer = async (block: TimeBlock) => {
    if (!block.taskId || !confirmTimerSwitch({ kind: 'task', taskId: block.taskId }, block.id)) return;
    const taskId = block.taskId;
    await runTimerAction(() => timerCoordinator.startBlockTimer(taskId, block.id, block.revision, activeTimer, true));
  };

  const openBlockFocus = async (block: TimeBlock) => {
    if (!block.taskId) return;
    await runTimerAction(async () => {
      await timerCoordinator.runFocusAction({ type: 'select', taskId: block.taskId!, blockId: block.id,
        blockRevision: block.revision }, focusWorkflow?.revision ?? null);
      setCurrentView('focus');
    });
  };

  const startTimer = (id: string) => confirmTimerSwitch({ kind: 'task', taskId: id })
    ? runTimerAction(() => timerCoordinator.startTimer(id, undefined, activeTimer, true)) : Promise.resolve();
  const startMeasuredTimer = (owner: MeasuredOwner, block?: TimeBlock) => confirmTimerSwitch(owner, block?.id)
    ? runTimerAction(() => timerCoordinator.startMeasured(owner, activeTimer, true, undefined, block)) : Promise.resolve();
  const openMeasuredFocus = (owner: MeasuredOwner, block?: TimeBlock) => runTimerAction(async () => {
    await timerCoordinator.runFocusAction({ type: 'select-measured', owner, blockId: block?.id,
      blockRevision: block?.revision }, focusWorkflow?.revision ?? null);
    setCurrentView('focus');
  });
  const openPlannerEntity = (link: EntityDestination) => {
    setPlannerDestination(link);
    setCurrentView('habits');
  };
  const navigateMeasured = (owner: MeasuredOwner) => {
    setMeasuredDestination({ owner });
    setCurrentView('habits');
  };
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

  const addProject = async (record: Partial<Project>) => {
    const { project } = await writeProject(workspaceGeneration, { kind: 'create', record: {
      name: '', color: '#6366f1', ...record, id: crypto.randomUUID(), createdAt: new Date().toISOString(),
    } });
    await refreshTimerSnapshot();
    return project!;
  };

  const updateProject = async (record: Project) => {
    await writeProject(workspaceGeneration, { kind: 'edit', record });
    await refreshTimerSnapshot();
  };

  const archiveProject = async (project: Project, archived: boolean) => {
    await writeProject(workspaceGeneration, { kind: archived ? 'archive' : 'restore', id: project.id, revision: project.revision });
    await refreshTimerSnapshot();
  };

  const deleteProject = async (project: Project) => {
    const { deletion } = await writeProject(workspaceGeneration, { kind: 'delete', id: project.id, expected: project });
    await refreshTimerSnapshot();
    if (deletion) addToast(`Deleted "${project.name}"`, 'info', async () => {
      try {
        await writeProject(workspaceGeneration, { kind: 'undo', deletion });
        await refreshTimerSnapshot();
      } catch (error) {
        addToast(error instanceof Error ? error.message : 'Could not restore project.', 'error');
      }
    });
  };

  const changeOwnerMilestone = async (kind: 'project' | 'goal', owner: Project | Goal, change: MilestoneChange) => {
    try {
      const result = await writeMilestones(workspaceGeneration, kind, owner, change);
      await refreshTimerSnapshot();
      if (result.deleted && result.revision) {
        const deleted = result.deleted;
        const expected = { id: owner.id, revision: result.revision };
        addToast(`Deleted milestone "${deleted.title}"`, 'info', async () => {
          try {
            await writeMilestones(workspaceGeneration, kind, expected, { kind: 'undo', deleted });
            await refreshTimerSnapshot();
          } catch (failure) {
            await refreshTimerSnapshot();
            addToast(failure instanceof Error ? failure.message : 'Could not undo milestone deletion.', 'error');
          }
        });
      }
    } catch (failure) {
      await refreshTimerSnapshot();
      throw failure;
    }
  };

  const addGoal = async (record: Partial<Goal>) => {
    const goal = await writeGoal(workspaceGeneration, { kind: 'create', record: {
      title: '', targetCount: 1, currentCount: 0, unit: 'tasks', type: 'weekly', ...record,
      id: crypto.randomUUID(), periodStart: format(new Date(), 'yyyy-MM-dd'),
    } });
    await refreshTimerSnapshot();
    return goal!;
  };

  const updateGoal = async (record: Goal, cancelPending = false) => {
    await writeGoal(workspaceGeneration, { kind: 'configure', record, cancelPending });
    await refreshTimerSnapshot();
  };

  const adjustGoal = async (goal: Goal, delta: number) => {
    await writeGoal(workspaceGeneration, { kind: 'increment', id: goal.id, periodStart: goal.periodStart, periodId: goal.period?.id, delta });
    await refreshTimerSnapshot();
  };

  const archiveGoal = async (goal: Goal, archived: boolean) => {
    await writeGoal(workspaceGeneration, { kind: archived ? 'archive' : 'restore', id: goal.id, revision: goal.revision });
    await refreshTimerSnapshot();
  };

  const deleteGoal = async (goal: Goal) => {
    await writeGoal(workspaceGeneration, { kind: 'delete', id: goal.id, expected: goal });
    await refreshTimerSnapshot();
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

  const updateNote = async (id: string, patch: Partial<Pick<Note, 'title' | 'content'>>) => {
    try {
      const updated = await patchNoteText(workspaceGeneration, id, patch, format(new Date(), 'yyyy-MM-dd'));
      setNotes((prev) => prev.map((note) => note.id === id ? updated : note));
    } catch (error) {
      await refreshTimerSnapshot();
      addToast(error instanceof Error ? error.message : 'Could not update the note.', 'error');
    }
  };

  const deleteNote = async (id: string) => {
    await writeWorkspaceRecord('notes', workspaceGeneration, { delete: id });
    setNotes((prev) => prev.filter((n) => n.id !== id));
  };

  const saveTemplate = async (change: import('../services/taskTemplates').TemplateChange) => {
    const { writeTaskTemplate } = await import('../services/taskTemplates');
    await writeTaskTemplate(workspaceGeneration, change);
    await refreshTimerSnapshot();
    addToast(change.kind === 'delete' ? 'Template deleted' : 'Template saved', 'success');
  };

  const updateSettings = async (newSettings: Partial<UserSettings>, layout?: OverviewLayoutChange) => {
    await patchWorkspaceSettings(workspaceGeneration, newSettings, undefined, layout);
    await refreshTimerSnapshot();
    addToast('Settings saved', 'success');
  };
  const changeOverviewLayout = (change: OverviewLayoutChange) => {
    void updateSettings({}, change).catch((error: unknown) => {
      addToast(error instanceof Error ? error.message : 'Could not save the Overview layout.', 'error');
    });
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
        timeBlocks,
        workspaceGeneration,
        saveTimeBlock,
        scheduleTimeBlock,
        deleteTimeBlock,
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
        recurringSeries,
        occurrenceSlots,
        goalProgressById,
        entityGoalData,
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
        measuredDestination,
        plannerDestination,
        openPlannerEntity,
        clearPlannerDestination,
        clearMeasuredDestination,
        navigateMeasured,
        startMeasuredTimer,
        openMeasuredFocus,
        startBlockTimer,
        openBlockFocus,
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
        archiveProject,
        deleteProject,
        changeOwnerMilestone,
        addGoal,
        updateGoal,
        adjustGoal,
        archiveGoal,
        deleteGoal,
        addNote,
        updateNote,
        deleteNote,
        saveTemplate,
        updateSettings,
        changeOverviewLayout,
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

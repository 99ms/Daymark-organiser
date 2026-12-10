import type { Goal, Task, TimeBlock } from '../types/index.ts';
import type { HabitCredit, HabitDefinition } from '../types/habits.ts';
import type { MeasuredSession, TimerOwner } from '../types/measuredTime.ts';
import type { RoutineDefinition, RoutineRun } from '../types/routines.ts';

export interface StatisticsFilterValues {
  category: string;
  project: string;
  priority: string;
  activity: 'all' | 'task' | 'habit' | 'routine';
  archived: boolean;
}

export function filterStatisticsTasks(tasks: readonly Task[], filters: StatisticsFilterValues) {
  return tasks.filter((task) => (filters.archived || !task.archived)
    && (!filters.category || task.categoryId === filters.category)
    && (!filters.project || task.projectId === filters.project)
    && (!filters.priority || task.priorityId === filters.priority)
    && (filters.activity === 'all' || filters.activity === 'task'));
}

type StatisticsFilterSources = {
  tasks: readonly Task[];
  habits: readonly HabitDefinition[];
  habitCredits: readonly HabitCredit[];
  routines: readonly RoutineDefinition[];
  routineRuns: readonly RoutineRun[];
  measuredSessions: readonly MeasuredSession[];
  timeBlocks: readonly TimeBlock[];
  goals: readonly Goal[];
};

export function scopeStatistics(sources: StatisticsFilterSources, filters: StatisticsFilterValues) {
  const tasks = filterStatisticsTasks(sources.tasks, filters);
  const taskIds = new Set(tasks.map(({ id }) => id));
  const habits = new Map(sources.habits.map((habit) => [habit.id, habit]));
  const routines = new Map(sources.routines.map((routine) => [routine.id, routine]));
  const runs = new Map(sources.routineRuns.map((run) => [run.id, run]));
  const habitMatches = (id: string) => (filters.activity === 'all' || filters.activity === 'habit')
    && (filters.archived || !habits.get(id)?.archivedAt)
    && (!filters.category || habits.get(id)?.categoryId === filters.category);
  const routineMatches = (id: string) => (filters.activity === 'all' || filters.activity === 'routine')
    && (filters.archived || !routines.get(id)?.archivedAt);
  const ownerMatches = (owner: TimerOwner) => owner.kind === 'task' ? taskIds.has(owner.taskId)
    : owner.kind === 'habit' ? habitMatches(owner.habitId) : routineMatches(runs.get(owner.runId)?.routineId ?? '');
  const timeBlocks = sources.timeBlocks.filter(({ taskId, association }) => {
    if (association?.kind === 'habit') return habitMatches(association.id);
    if (association?.kind === 'routine') return routineMatches(association.id);
    const linkedTask = association?.id ?? taskId;
    return linkedTask ? taskIds.has(linkedTask) : true;
  });
  return {
    tasks, timeBlocks, ownerMatches, habits: sources.habits.filter(({ id }) => habitMatches(id)),
    habitCredits: sources.habitCredits.filter(({ habitId }) => habitMatches(habitId)),
    measuredSessions: sources.measuredSessions.filter(({ owner }) => ownerMatches(owner)),
    routineRuns: sources.routineRuns.filter(({ routineId }) => routineMatches(routineId)),
    goals: sources.goals.filter(({ archivedAt }) => filters.archived || !archivedAt),
  };
}

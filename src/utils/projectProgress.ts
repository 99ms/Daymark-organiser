import type { Project, Task, TimeBlock } from '../types/index.ts';
import { distinctSessions } from './plannerTracking.ts';
import { getFinalizedTrackedSeconds } from './timerUtils.ts';
import { milestoneProgress } from './milestones.ts';

function taskCounts(tasks: readonly Task[]) {
  const completed = tasks.filter((task) => task.completed).length;
  return { total: tasks.length, completed, remaining: tasks.length - completed,
    percent: tasks.length ? Math.round(completed / tasks.length * 100) : 0 };
}

function members(tasks: readonly Task[], projectId: string) {
  const byId = new Map<string, Task>();
  for (const task of tasks) {
    if (task.projectId === projectId && !byId.has(task.id)) byId.set(task.id, task);
  }
  return byId;
}

export function projectTaskCounts(tasks: readonly Task[], projectId: string) {
  return taskCounts([...members(tasks, projectId).values()].filter((task) => !task.recurrenceSkipped));
}

export function projectProgress(project: Project, tasks: readonly Task[], blocks: readonly TimeBlock[]) {
  const associated = members(tasks, project.id);
  const eligible = [...associated.values()].filter((task) => !task.recurrenceSkipped);
  let estimatedSeconds = 0;
  let remainingEstimatedSeconds = 0;
  let unknownEstimates = 0;
  let unknownRemainingEstimates = 0;
  let actualSeconds = 0;
  let undatedSeconds = 0;
  for (const task of associated.values()) {
    const timerSessions = distinctSessions(task);
    const represented = timerSessions.reduce((sum, session) => sum + session.durationSeconds, 0);
    const tracked = getFinalizedTrackedSeconds({ ...task, timerSessions });
    actualSeconds += represented;
    undatedSeconds += tracked - represented;
    if (task.recurrenceSkipped) continue;
    if (task.duration === undefined || !Number.isFinite(task.duration) || task.duration < 0) {
      unknownEstimates++;
      if (!task.completed) unknownRemainingEstimates++;
    } else {
      const estimated = task.duration * 60;
      estimatedSeconds += estimated;
      if (!task.completed) remainingEstimatedSeconds += Math.max(0, estimated - tracked);
    }
  }
  const countedBlocks = new Set<string>();
  let plannedSeconds = 0;
  for (const block of blocks) {
    const task = block.taskId ? associated.get(block.taskId) : undefined;
    if (!task || task.recurrenceSkipped || block.deleted || block.type !== 'task' || countedBlocks.has(block.id)) continue;
    countedBlocks.add(block.id);
    plannedSeconds += (block.endMinute - block.startMinute) * 60;
  }
  return { ...taskCounts(eligible), tasks: [...associated.values()], estimatedSeconds, remainingEstimatedSeconds, unknownEstimates,
    unknownRemainingEstimates, plannedSeconds, actualSeconds, undatedSeconds, milestones: milestoneProgress(project.milestones) };
}

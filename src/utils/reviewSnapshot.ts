import type { Review, ReviewDetails, ReviewMetrics, ReviewPeriod, ReviewSnapshot } from '../types/reviews.ts';
import { calculateAnalytics, isRetainedCarryover, type AnalyticsSources } from './analytics.ts';
import { analyticsInstant } from './analyticsTime.ts';
import { goalProgress, type GoalSources } from './goalTracking.ts';
import { isHabitDate } from './habitSchedule.ts';
import { milestoneTime } from './milestones.ts';
import { estimationRows, estimationSummary, frozenGoalObservation } from './statisticsAnalytics.ts';

type Report = ReturnType<typeof calculateAnalytics>['current'];
type ReviewSources = AnalyticsSources & GoalSources;
const activityKinds = ['task', 'habit', 'routine-step'] as const;

export function buildReviewSnapshot(cadence: Review['cadence'], period: ReviewPeriod, capturedAt: number,
  sources: ReviewSources): ReviewSnapshot {
  const { current, previous, buckets, coverage } = calculateAnalytics(sources, {
    zone: period.zone, weekStart: period.weekStart, pinnedPeriod: period,
    selection: { kind: cadence, date: period.from }, interval: cadence === 'monthly' ? 'weekly' : 'daily', now: capturedAt,
  });
  function metrics(report: Report): ReviewMetrics {
    return {
      completedTasks: report.tasks.completed,
      carryoverTasks: sources.tasks.filter((task) => isRetainedCarryover(task, report.period.from)).length,
      plannedSeconds: report.plan.workSeconds, recordedSeconds: report.time.finalizedSeconds,
      habits: { completed: report.habits.completed, eligible: report.habits.eligible, consistency: report.habits.consistency },
      routines: report.routines, coverage,
    };
  }
  const within = (at: number) => at >= period.start && at < period.end && at <= capturedAt;
  const projectCounts = new Map<string, { completed: number; total: number; open: number }>();
  for (const task of sources.tasks) {
    if (!task.projectId || task.recurrenceSkipped) continue;
    const counts = projectCounts.get(task.projectId) ?? { completed: 0, total: 0, open: 0 };
    counts.total++;
    if (task.completed && within(analyticsInstant(task.completedAt))) counts.completed++;
    if (!task.completed) counts.open++;
    projectCounts.set(task.projectId, counts);
  }
  const projects = sources.projects.map((project) => ({
    name: project.name, seconds: current.time.byCurrentProject.get(project.id)?.finalizedSeconds ?? 0,
    completedTasks: projectCounts.get(project.id)?.completed ?? 0,
    taskTotal: projectCounts.get(project.id)?.total ?? 0, openTasks: projectCounts.get(project.id)?.open ?? 0,
    completedMilestones: (project.milestones ?? []).filter((milestone) => within(milestoneTime(milestone))).length,
    archived: !!project.archivedAt,
  })).filter((project) => project.seconds || project.completedTasks || project.completedMilestones || (!project.archived && project.openTasks))
    .map(({ archived: _archived, ...project }): ReviewDetails['projects'][number] => project);
  const knownProjects = new Set(sources.projects.map(({ id }) => id));
  const unassigned = [...current.time.byCurrentProject].reduce((sum, [id, time]) =>
    !id || !knownProjects.has(id) ? sum + time.finalizedSeconds : sum, 0);
  if (unassigned) projects.push({ name: 'No retained project', seconds: unassigned, completedTasks: 0, completedMilestones: 0,
    taskTotal: null, openTasks: null });

  const activityTotals = new Map<string, number>();
  for (const { owner, finalizedSeconds } of current.time.byOwner.values()) {
    activityTotals.set(owner.kind, (activityTotals.get(owner.kind) ?? 0) + finalizedSeconds);
  }
  const goals: ReviewDetails['goals'] = [];
  const goalsById = new Map(sources.goals.map((goal) => [goal.id, goal]));
  const frozenIds = new Set<string>();
  for (const { goalId, summary } of current.frozenGoalResults) {
    const goal = goalsById.get(goalId);
    if (!goal) continue;
    frozenIds.add(goalId);
    goals.push({ title: goal.title, value: frozenGoalObservation(summary).value, target: summary.configuration.targetCount,
      unit: summary.configuration.unit, completed: summary.completed ?? null, eligible: summary.eligible ?? null,
      window: goalWindow(summary.period), frozen: true });
  }
  for (const goal of sources.goals) {
    if (goal.archivedAt || frozenIds.has(goal.id) || goal.period?.closed ||
      (goal.period?.start != null && goal.period.start >= period.end) ||
      (goal.period?.end != null && goal.period.end <= period.start)) continue;
    const progress = goalProgress(goal, sources, capturedAt);
    goals.push({ title: goal.title, value: progress.unavailable ? null : progress.value, target: goal.targetCount, unit: goal.unit,
      completed: progress.completed ?? null, eligible: progress.eligible ?? null, window: goalWindow(goal.period), frozen: false });
  }
  const unfinished = sources.tasks.filter((task) => !task.completed && !task.archived && !task.recurrenceSkipped &&
    (task.isTopPriority || (isHabitDate(task.dueDate) && task.dueDate < period.until)))
    .sort((a, b) => Number(!!b.isTopPriority) - Number(!!a.isTopPriority) ||
      (a.dueDate || '9999').localeCompare(b.dueDate || '9999') || a.id.localeCompare(b.id));
  const estimates = estimationSummary(estimationRows(sources.tasks, period, capturedAt));

  return { version: 2, capturedAt, ...metrics(current), details: {
    previous: { from: previous.period.from, until: previous.period.until, metrics: metrics(previous) },
    workload: buckets.map((row) => ({ from: row.period.from, until: row.period.until, plannedSeconds: row.plan.workSeconds,
      recordedSeconds: row.time.finalizedSeconds, completedTasks: row.tasks.completed })),
    capacity: { occupiedSeconds: current.plan.occupiedSeconds, overlapSeconds: current.plan.overlappingSeconds,
      configuredDays: current.plan.knownAvailabilityDays, availableSeconds: current.plan.knownAvailabilitySeconds },
    scheduled: { total: current.tasks.scheduled, completed: current.tasks.scheduledCompletedByEnd,
      undated: current.tasks.scheduledCompletionsWithoutDate },
    estimates: { matched: estimates.count, estimatedSeconds: estimates.estimated, recordedSeconds: estimates.recorded,
      meanErrorSeconds: estimates.meanError, underestimated: estimates.under, overestimated: estimates.over },
    activities: activityKinds.map((kind) => ({ kind, seconds: activityTotals.get(kind) ?? 0 })),
    projects, goals, milestonesCompleted: current.milestonesCompleted, unfinishedCount: unfinished.length,
    unfinished: unfinished.slice(0, 20).map(({ title, dueDate, isTopPriority }) =>
      ({ title, dueDate: isHabitDate(dueDate) ? dueDate : null, topPriority: !!isTopPriority })),
  } };
}

function goalWindow(period?: { localStart: string | null; localEnd: string | null }) {
  if (!period?.localStart) return period?.localEnd ? `Until ${period.localEnd} (exclusive)` : 'Open-ended';
  return period.localEnd ? `${period.localStart} to ${period.localEnd} (exclusive)` : `From ${period.localStart}`;
}

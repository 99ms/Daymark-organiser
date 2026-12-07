import { useEffect, useMemo, useState } from 'react';
import { Plus } from 'lucide-react';
import { useOrganiser } from '../context/useOrganiser';
import type { Goal } from '../types';
import { MilestonePanel } from '../components/MilestonePanel';
import { GoalEditor } from '../components/ProjectGoalEditor';
import { GOAL_PERIODS } from '../utils/projectGoals';
import { GOAL_METHODS, goalDate, goalMembership, provisionalGoalTime } from '../utils/goalTracking';
import type { ActiveTimerState, GoalConfiguration, GoalSummary } from '../types';

import type { FocusWorkflow } from '../utils/focusWorkflow';
import { timerSegmentId } from '../utils/timerUtils';
import { isEntityGoal, isHabitGoal } from '../utils/entityGoals';

const number = new Intl.NumberFormat(undefined, { maximumFractionDigits: 3 });
const goalValue = (value: number, unit: string) => {
  if (unit === '%') return number.format(value) + '%';
  const label = value === 1 && (unit === 'tasks' || unit === 'milestones') ? unit.slice(0, -1) : unit;
  return [number.format(value), label].filter(Boolean).join(' ');
};

function configLabel(configuration: GoalConfiguration) {
  return [GOAL_METHODS[configuration.tracking?.method ?? 'manual'], GOAL_PERIODS[configuration.type],
    goalValue(configuration.targetCount, configuration.unit)].join(' · ');
}

const HISTORY_PAGE_SIZE = 20;

function GoalHistory({ history }: { history?: GoalSummary[] }) {
  const [page, setPage] = useState(0);
  const [expanded, setExpanded] = useState(false);
  const sorted = useMemo(() => expanded ? history?.slice().sort((a, b) => a.period.end! - b.period.end!) ?? [] : [], [expanded, history]);
  if (!history?.length) return null;
  const lastPage = Math.ceil(history.length / HISTORY_PAGE_SIZE) - 1;
  const currentPage = Math.min(page, lastPage);
  const end = history.length - currentPage * HISTORY_PAGE_SIZE;
  const start = Math.max(0, end - HISTORY_PAGE_SIZE);
  return <details className="goal-history" onToggle={(event) => setExpanded(event.currentTarget.open)}>
    <summary>Period history ({history.length})</summary>
    {expanded && <>
      <p className="management-meta">Frozen results, newest first</p>
      <ol className="goal-link-list" aria-label="Frozen goal results">
        {sorted.slice(start, end).reverse().map((entry) => {
          const { period, value, configuration, reason } = entry;
          return <li key={period.id}>
            <strong>{period.localStart ?? 'All earlier dates'} to {period.localEnd}
              {reason === 'configuration-change' ? ` at ${new Intl.DateTimeFormat(undefined, { timeZone: period.zone, timeStyle: 'short' }).format(period.end!)}` : ' (end exclusive)'}
            </strong>
            {reason === 'configuration-change' && <span> · Tracking configuration changed</span>}
            <div>{configLabel(configuration)} target · {entry.unavailable ? 'No eligible opportunities' : 'Achieved ' + goalValue(value, configuration.unit)}</div>
            <div>{entry.unavailable ? 'Unavailable' : entry.achieved ? 'Target reached' : 'Target outstanding'} · {period.zone}
              {entry.eligible !== undefined && ` · ${entry.completed} of ${entry.eligible} eligible ${configuration.tracking?.method === 'habit-consistency' ? 'opportunities' : 'tasks'}`}
            </div>
            {!!entry.sources?.length && <div>{entry.sources.map(({ label }) => label).join(', ')}</div>}
          </li>;
        })}
      </ol>
      {lastPage > 0 && <div className="management-actions">
        <button type="button" className="btn btn-secondary" disabled={currentPage === 0} onClick={() => setPage(currentPage - 1)}>Newer results</button>
        <button type="button" className="btn btn-secondary" disabled={currentPage === lastPage} onClick={() => setPage(currentPage + 1)}>Older results</button>
        <span role="status">Page {currentPage + 1} of {lastPage + 1}</span>
      </div>}
    </>}
  </details>;
}

function GoalLinks({ goal }: { goal: Goal }) {
  const { tasks, projects, recurringSeries, entityGoalData } = useOrganiser();
  const links = goal.associations;
  const method = goal.tracking?.method;
  if (isEntityGoal(method)) {
    const kind = isHabitGoal(method) ? 'habit' : 'routine';
    const ids = (kind === 'habit' ? links?.habitIds : links?.routineIds) ?? [];
    const records = kind === 'habit' ? entityGoalData?.habits : entityGoalData?.routines;
    return <details className="milestone-panel"><summary>Goal associations</summary>
      {ids.length ? <ul>{ids.map((id) => {
        const record = records?.find((item) => item.id === id);
        return <li key={id}>{record?.name ?? id}{record?.archivedAt ? ' (archived)' : ''}</li>;
      })}</ul> : <p>No {kind === 'habit' ? 'habits' : 'routines'} linked.</p>}
    </details>;
  }
  if (!links || !(links.taskIds.length + links.projectIds.length + links.series.length + links.excludedTaskIds.length)) return null;
  const groups = [
    { name: 'Direct tasks', items: links.taskIds.slice(0, 20).map((id) => tasks.find((task) => task.id === id)?.title ?? id), total: links.taskIds.length },
    { name: 'Projects', items: links.projectIds.slice(0, 20).map((id) => projects.find((project) => project.id === id)?.name ?? id), total: links.projectIds.length },
    { name: 'Recurring series', items: links.series.slice(0, 20).map(({ id, from }) =>
      `${recurringSeries.find((series) => series.id === id)?.revisions.at(-1)?.defaults.title ?? id} from ${from}`), total: links.series.length },
    { name: 'Excluded tasks', items: links.excludedTaskIds.slice(0, 20).map((id) => tasks.find((task) => task.id === id)?.title ?? id), total: links.excludedTaskIds.length },
  ];
  return <details className="milestone-panel">
    <summary>Goal associations</summary>
    <dl className="project-metrics">{groups.filter(({ total }) => total > 0).map(({ name, items, total }) => (
      <div key={name}><dt>{name} ({total})</dt><dd>{items.join(', ')}{total > items.length ? ` and ${total - items.length} more` : ''}</dd></div>
    ))}</dl>
  </details>;
}

function ProvisionalTime({ goal, timer, focus }: { goal: Goal; timer: ActiveTimerState; focus: FocusWorkflow | null }) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const tick = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(tick);
  }, []);
  const value = provisionalGoalTime(goal, timer, focus, now);
  return value > 0 ? <p className="management-meta">Running work (provisional) {goalValue(value, goal.unit)}</p> : null;
}

export function GoalsView() {
  const { goals, workspaceGeneration, addGoal, updateGoal, adjustGoal, archiveGoal, deleteGoal, goalProgressById, activeTimer, focusWorkflow, tasks, occurrenceSlots } = useOrganiser();
  const [showArchived, setShowArchived] = useState(false);
  const [editor, setEditor] = useState<{ generation: string; goal?: Goal }>();
  const [error, setError] = useState('');
  const visible = goals.filter((goal) => showArchived || !goal.archivedAt);

  async function run(operation: () => Promise<void>) {
    setError('');
    try { await operation(); }
    catch (failure) { setError(failure instanceof Error ? failure.message : 'Could not update the goal.'); }
  }

  return (
    <div className="management-stack">
      <section className="management-card">
        <div className="management-heading">
          <h2>Personal Productivity Goals</h2>
          <button className="btn btn-primary" onClick={() => setEditor({ generation: workspaceGeneration })}>
            <Plus size={16} /> Add goal
          </button>
        </div>
        <label className="management-check"><input type="checkbox" checked={showArchived} onChange={(event) => setShowArchived(event.target.checked)} /> Show archived goals</label>
      </section>
      {error && <p role="alert">{error}</p>}
      {visible.length === 0 && <p className="management-meta">No goals to display.</p>}
      <div className="management-grid">
        {visible.map((goal) => {
          const status = goal.status === 'completed' ? 'Completed' : goal.status === 'on-hold' ? 'On hold' : 'Active';
          const progress = goalProgressById.get(goal.id)!;
          const method = goal.tracking?.method ?? 'manual';
          const period = goal.period;
          const future = Boolean(goal.startDate && period?.start != null && period.start > Date.now());
          const ended = period?.closed;
          const timingTask = method === 'tracked-time' && !future && !ended && activeTimer?.isRunning
            ? tasks.find((task) => task.id === activeTimer.taskId) : undefined;
          const liveTask = activeTimer && timingTask && !timingTask.timerSessions?.some(({ id }) => id === timerSegmentId(activeTimer))
            ? goalMembership(goal, { tasks: [timingTask], slots: occurrenceSlots }).length > 0 : false;
          const live = liveTask || (method === 'habit-duration' && !future && !ended && activeTimer?.owner && activeTimer.isRunning &&
            !!activeTimer.habitId && !!goal.associations?.habitIds?.includes(activeTimer.habitId));
          return (
            <article className="management-card" key={goal.id}>
              <h3>{goal.title}</h3>
              <p className="management-meta">{GOAL_PERIODS[goal.type]} · {status}{goal.archivedAt ? ' · Archived' : ''}</p>
              {goal.description && <p>{goal.description}</p>}
              {goal.startDate && <p>Starts <time dateTime={goal.startDate}>{goal.startDate}</time></p>}
              {goal.deadline && <p>Due <time dateTime={goal.deadline}>{goal.deadline}</time></p>}
              <p className="management-meta">{GOAL_METHODS[method]}
                {future ? ' · Not started' : ended ? ' · Closed period' : ''}
                {period && (period.localStart || period.localEnd) &&
                  ` · ${period.localStart ?? 'All earlier dates'} to ${period.localEnd ? period.localEnd + ' (exclusive)' : 'no end'}`}
              </p>
              {progress.unavailable ? <p className="management-meta">No eligible closed opportunities in this period.</p> : <>
              <label className="management-progress">
                Progress {number.format(progress.value)} / {goalValue(goal.targetCount, goal.unit)} ({progress.percent}% of target)
                <progress max="100" value={Math.min(100, progress.percent)} />
              </label>
              <p className="management-meta">{goalValue(progress.remaining, goal.unit)} remaining</p>
              </>}
              {method === 'completion-percent' && <p>{progress.completed ?? 0} of {progress.eligible ?? 0} eligible tasks completed. Changes to the linked task set can change this result.</p>}
              {method === 'habit-consistency' && !progress.unavailable && <p>{progress.completed} of {progress.eligible} eligible opportunities completed.</p>}
              {live && activeTimer && <ProvisionalTime goal={goal} timer={activeTimer} focus={focusWorkflow} />}
              {method === 'tracked-time' && <p className="management-meta">Current progress includes saved sessions. An active work timer is counted when it stops or when a period closes. Undated time totals stay on the task.</p>}
              {method === 'task-count' && goal.type !== 'long-term' && <p className="management-meta">Dated periods count completions with a recorded completion time.</p>}
              {method === 'habit-completions' && <p className="management-meta">Each qualifying habit date counts once. Dates without a recorded completion time only count toward an undated goal.</p>}
              {method === 'habit-duration' && <p className="management-meta">Saved timer intervals count toward this goal. Manual duration and planned time stay separate.</p>}
              {goal.pending && period && <div className="goal-pending">
                <p>Pending from {goalDate(goal.pending.effectiveAt, period.zone)}</p>
                <p>{configLabel(goal.pending.configuration)}</p>
                {goal.pending.configuration.startDate && <p>Starts {goal.pending.configuration.startDate}</p>}
                {goal.pending.configuration.deadline && <p>Deadline {goal.pending.configuration.deadline}</p>}
                {goal.pending.configuration.type === 'weekly' && <p>Weeks start on {goal.pending.configuration.weekStart === undefined
                  ? 'the workspace preference' : goal.pending.configuration.weekStart === 0 ? 'Sunday' : 'Monday'}.</p>}
                <button className="btn btn-secondary" onClick={() => void run(() => updateGoal(goal, true))}>Cancel pending changes</button>
              </div>}
              {method === 'milestone-count' && goal.type !== 'long-term' &&
                <p className="management-meta">Only milestones completed in this period count. Earlier milestones stay completed.</p>}
              <GoalLinks goal={goal} />
              <GoalHistory history={goal.history} />
              <MilestonePanel key={workspaceGeneration + goal.id} kind="goal" owner={goal} />
              {!goal.archivedAt && !future && !ended && goal.status !== 'completed' && method === 'manual' && <div className="management-actions">
                <button className="btn btn-primary" aria-label={`Increase progress for ${goal.title}`} onClick={() => void run(() => adjustGoal(goal, 1))}>+1</button>
                <button className="btn btn-secondary" aria-label={`Decrease progress for ${goal.title}`} disabled={goal.currentCount === 0}
                  onClick={() => void run(() => adjustGoal(goal, -1))}>−1</button>
              </div>}
              <div className="management-actions">
                <button className="btn btn-secondary" onClick={() => setEditor({ generation: workspaceGeneration, goal })}>Edit goal</button>
                <button className="btn btn-secondary" onClick={() => {
                  if (goal.archivedAt || window.confirm(`Archive “${goal.title}”? Its progress will be kept.`)) {
                    void run(() => archiveGoal(goal, !goal.archivedAt));
                  }
                }}>{goal.archivedAt ? 'Restore goal' : 'Archive goal'}</button>
                <button className="btn btn-secondary" onClick={() => {
                  if (window.confirm(`Delete “${goal.title}” and its progress history and milestones?`)) void run(() => deleteGoal(goal));
                }}>Delete goal</button>
              </div>
            </article>
          );
        })}
      </div>
      {editor?.generation === workspaceGeneration && (
        <GoalEditor goal={editor.goal} onClose={() => setEditor(undefined)} onSave={async (fields) => {
          if (editor.goal) await updateGoal({ ...editor.goal, ...fields });
          else await addGoal(fields);
        }} />
      )}
    </div>
  );
}

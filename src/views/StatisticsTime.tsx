import { useEffect, useMemo, useState } from 'react';
import type { ReactNode } from 'react';
import { useOrganiser } from '../context/useOrganiser';
import { readStatisticsData } from '../services/statisticsData';
import { HABIT_WORKSPACE_CHANGED } from '../services/db';
import { calculateAnalytics } from '../utils/analytics';
import { analyticsCalendar } from '../utils/analyticsCalendar';
import type { AnalyticsInterval, AnalyticsPeriod } from '../utils/analyticsCalendar';
import { focusTimerEnd } from '../utils/focusWorkflow';
import { goalDate, goalProgressMap, goalZone } from '../utils/goalTracking';
import { sessionSecondsInDay } from '../utils/plannerTracking';
import { estimationRows, estimationSummary, frozenGoalObservation, trailingStatisticsRange } from '../utils/statisticsAnalytics';
import { shiftHabitDate } from '../utils/habitSchedule';
import { calculateActivityAnalytics } from '../utils/activityAnalytics';
import { downloadStatisticsCsv, statisticsCsv, type CsvValue } from '../utils/statisticsCsv';
import { scopeStatistics, type StatisticsFilterValues } from '../utils/statisticsFilters';
import { ACTIVE_TIMER_STORAGE_KEY, createFinalizedSession, formatDurationSeconds, timerOwner } from '../utils/timerUtils';
import { analyticsOwnerKey } from '../utils/analyticsTime';
import './statisticsTime.css';

const duration = formatDurationSeconds;
const signed = (seconds: number) => (seconds > 0 ? '+' : seconds < 0 ? '−' : '') + duration(Math.abs(seconds));
const percent = (value: number) => value.toFixed(1) + '%';
const points = (value: number | null) => value === null ? 'Unavailable comparison'
  : (value >= 0 ? '+' : '−') + (Math.abs(value) * 100).toFixed(1) + ' pp vs previous';
const shiftDate = (until: string) => shiftHabitDate(until, -1);
type StatisticsSection = 'summary' | 'time' | 'planning' | 'tasks' | 'habits' | 'projects';
const defaultFilters: StatisticsFilterValues = { category: '', project: '', priority: '', activity: 'all', archived: true };
const planStatus = { 'in-range': 'In range', 'outside-range': 'Outside range', missing: 'Unavailable' };

function estimateGroups(rows: ReturnType<typeof estimationRows>, key: 'categoryId' | 'projectId') {
  const groups = new Map<string, typeof rows>();
  for (const row of rows) {
    const id = row.task[key] || '';
    const group = groups.get(id);
    if (group) group.push(row);
    else groups.set(id, [row]);
  }
  return [...groups].map(([id, items]) => ({ id, totals: estimationSummary(items) }));
}

function Rows({ headers, rows }: { headers: string[]; rows: { key: string; cells: ReactNode[] }[] }) {
  const [limit, setLimit] = useState(20);
  if (!rows.length) return <p>No matching records.</p>;
  return <>
    <div className="statistics-table" tabIndex={0} role="region" aria-label={headers[0] + ' table'}>
      <table><thead><tr>{headers.map((title) => <th key={title} scope="col">{title}</th>)}</tr></thead>
        <tbody>{rows.slice(0, limit).map(({ key, cells }) => <tr key={key}>{cells.map((cell, i) =>
          i ? <td key={i}>{cell}</td> : <th scope="row" key={i}>{cell}</th>)}</tr>)}</tbody></table>
    </div>
    {limit < rows.length && <button className="btn btn-secondary" onClick={() => setLimit(limit + 20)}>Show more ({rows.length - limit} remaining)</button>}
  </>;
}

function provisionalTime(activeTimer: ReturnType<typeof useOrganiser>['activeTimer'],
  focusWorkflow: ReturnType<typeof useOrganiser>['focusWorkflow'], period: AnalyticsPeriod,
  finalized: ReadonlySet<string>, eligible: boolean, now: number) {
  if (!eligible || !activeTimer?.isRunning) return 0;
  const segment = createFinalizedSession(activeTimer, focusTimerEnd(focusWorkflow, activeTimer, now));
  const owner = timerOwner(activeTimer);
  const id = JSON.stringify([owner.kind === 'task' ? owner.taskId : null, segment?.id]);
  return segment && !finalized.has(id) ? sessionSecondsInDay(segment, period.start, period.end) : 0;
}

function LiveTime({ period, finalized, eligible }: { period: AnalyticsPeriod; finalized: ReadonlySet<string>; eligible: boolean }) {
  const { activeTimer, focusWorkflow } = useOrganiser();
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (!eligible || !activeTimer?.isRunning) return;
    const tick = () => setNow(Date.now());
    tick();
    const interval = window.setInterval(tick, 1000);
    return () => window.clearInterval(interval);
  }, [activeTimer, eligible]);
  const seconds = provisionalTime(activeTimer, focusWorkflow, period, finalized, eligible, now);
  return <p>Provisional running time <strong>{duration(seconds)}</strong>{seconds > 0 && activeTimer?.blockId ? ' · attributed to a planner block' : ''}</p>;
}

function Estimates({ rows, category, project, ongoing }: { rows: ReturnType<typeof estimationRows>;
  category: (id?: string | null) => string; project: (id?: string | null) => string; ongoing?: boolean }) {
  const totals = estimationSummary(rows);
  function groups(key: 'categoryId' | 'projectId', name: typeof category) {
    return estimateGroups(rows, key).map(({ id, totals: value }) => ({
      key: id, cells: [name(id), value.count, duration(value.estimated), duration(value.recorded),
        duration(value.absolute), value.weightedError === null ? 'Unavailable' : percent(value.weightedError)],
    }));
  }
  return <section>
    <h4>{ongoing ? 'Ongoing scheduled tasks' : 'Completed-task estimation accuracy'}</h4>
    <p>{totals.count} tasks included · current estimates {duration(totals.estimated)} · retained recorded time {duration(totals.recorded)}</p>
    {!ongoing && totals.count > 0 && <p>{totals.under} underestimated · {totals.over} overestimated · mean absolute error {duration(totals.meanError!)}
      {' · '}weighted absolute error {percent(totals.weightedError!)}</p>}
    <Rows headers={['Task', 'Current estimate', 'Recorded', 'Difference', 'Absolute difference', 'Difference %']}
      rows={rows.map(({ task, estimated, recorded, difference, percent: delta }) => ({
        key: task.id, cells: [task.title, duration(estimated), duration(recorded), signed(difference), duration(Math.abs(difference)), percent(delta)],
      }))} />
    {!ongoing && totals.count > 0 && <>
      <details><summary>Estimation error by category</summary><Rows headers={['Category', 'Tasks', 'Estimated', 'Recorded', 'Absolute error', 'Weighted error']} rows={groups('categoryId', category)} /></details>
      <details><summary>Estimation error by project</summary><Rows headers={['Project', 'Tasks', 'Estimated', 'Recorded', 'Absolute error', 'Weighted error']} rows={groups('projectId', project)} /></details>
    </>}
  </section>;
}

function SummaryReport({ result, activity, showPrevious }: { result: ReturnType<typeof calculateAnalytics>; activity: ReturnType<typeof calculateActivityAnalytics>; showPrevious: boolean }) {
  const comparison = result.comparison;
  const routineRate = activity.currentRoutineRate;
  return <section className="statistics-summary" aria-labelledby="statistics-summary-title">
    <h4 id="statistics-summary-title">Summary</h4>
    <div className="statistics-summary-grid">
      <div><span>Recorded time</span><strong>{duration(result.current.time.finalizedSeconds)}</strong>{showPrevious && <small>{signed(comparison.finalizedSeconds)} vs previous</small>}</div>
      <div><span>Completed tasks</span><strong>{activity.current.completed}</strong>{showPrevious && <small>{comparison.completedTasks >= 0 ? '+' : ''}{comparison.completedTasks} vs previous</small>}</div>
      <div><span>Habit consistency</span><strong>{activity.current.habit.consistency === null ? 'Unavailable' : percent(activity.current.habit.consistency * 100)}</strong>{showPrevious && <small>{points(activity.comparisons.habitConsistency)}</small>}</div>
      <div><span>Routine completion</span><strong>{routineRate === null ? 'Unavailable' : percent(routineRate * 100)}</strong>{showPrevious && <small>{points(activity.comparisons.routineCompletionRate)}</small>}</div>
    </div>
    <h4>Insights</h4>
    {activity.insights.map((insight) => <p key={insight.text}><strong>{insight.text}</strong> {insight.metric} · sample {insight.sampleSize || 'insufficient'} · {insight.period}</p>)}
    <p className="statistics-muted">Summary uses finalized data. Running time remains provisional and is shown in the Time report.</p>
  </section>;
}

type ReportForExport = { result: ReturnType<typeof calculateAnalytics>; activity: ReturnType<typeof calculateActivityAnalytics>; estimates: ReturnType<typeof estimationRows>; finalized: ReadonlySet<string> };
type GoalReport = { id: string; title: string; current: number | null; target: number; unit: string; archived: boolean; frozen: number }[];
type TimeLabels = ReturnType<typeof timeLabels>;
function timeLabels(tasks: ReturnType<typeof useOrganiser>['tasks'], blocks: ReturnType<typeof useOrganiser>['timeBlocks'],
  data: Awaited<ReturnType<typeof readStatisticsData>>) {
  const taskNames = new Map(tasks.map(({ id, title }) => [id, title]));
  const habits = new Map(data.habits.map(({ id, name }) => [id, name]));
  const runs = new Map(data.routineRuns.map((run) => [run.id, run]));
  const routines = new Map(data.routines.map(({ id, name }) => [id, name]));
  const blockNames = new Map(blocks.map((block) => [block.id, block.title
    || taskNames.get(block.taskId ?? '')
    || (block.association?.kind === 'habit' ? habits.get(block.association.id) : undefined)
    || (block.association?.kind === 'routine' ? routines.get(block.association.id) : undefined)
    || block.localDate + ' · ' + block.type]));
  return {
    block: (id: string) => blockNames.get(id) ?? 'Deleted or unavailable block',
    owner: (owner: ReturnType<typeof timerOwner>, saved = '') => {
      if (owner.kind === 'task') return { key: analyticsOwnerKey(owner), name: 'Task · ' + (taskNames.get(owner.taskId) ?? 'Unavailable task') };
      if (owner.kind === 'habit') return { key: analyticsOwnerKey(owner), name: 'Habit · ' + (habits.get(owner.habitId) ?? (saved || 'Unavailable habit')) };
      const run = runs.get(owner.runId);
      return { key: JSON.stringify(['routine', run?.routineId ?? owner.runId]), name: 'Routine · ' + (run?.template.name ?? (saved || 'Retained routine')) };
    },
  };
}

function ownerRows(time: ReportForExport['result']['current']['time'], labels: TimeLabels) {
  const groups = new Map<string, { key: string; name: string; seconds: number }>();
  for (const row of time.byOwner.values()) {
    const { key, name } = labels.owner(row.owner, [...row.recordedLabels].join(', '));
    groups.set(key, { key, name, seconds: (groups.get(key)?.seconds ?? 0) + row.finalizedSeconds });
  }
  return groups;
}

function ExportToolbar({ report, section, from, through, category, project, priorities, eligible, goalReport, showPrevious, labels }: { report: ReportForExport; section: StatisticsSection; from: string; through: string; eligible: boolean; goalReport: GoalReport; showPrevious: boolean; labels: TimeLabels;
  category: (id?: string | null) => string; project: (id?: string | null) => string; priorities: ReadonlyMap<string, string> }) {
  const { activeTimer, focusWorkflow } = useOrganiser();
  const limitation = 'Plans, estimates and classifications use retained current records. Earlier estimates, rescheduling events, removed records and finalized Focus provenance are unavailable. Missing values are blank.';
  const download = () => {
    const { result, activity, estimates } = report;
    let title: string = section;
    let rows: CsvValue[][] = [];
    const { plan, time, period } = result.current;
    const estimatesCsv = () => {
      for (const completed of [true, false]) {
        const cohort = estimates.filter(({ task }) => task.completed === completed);
        const totals = estimationSummary(cohort);
        rows.push([], [completed ? 'Completed-task estimation accuracy' : 'Ongoing scheduled tasks'], ['Matched tasks', totals.count]);
        rows.push(['Estimated seconds', totals.estimated], ['Recorded seconds', totals.recorded]);
        if (completed) rows.push(['Underestimated tasks', totals.under], ['Overestimated tasks', totals.over],
          ['Mean absolute error seconds', totals.meanError], ['Weighted absolute error percent', totals.weightedError]);
        rows.push(['Task', 'Estimated seconds', 'Recorded seconds', 'Difference seconds', 'Difference percent', 'Absolute difference seconds']);
        for (const row of cohort) rows.push([row.task.title, row.estimated, row.recorded, row.difference, row.percent, Math.abs(row.difference)]);
        if (completed && cohort.length) for (const [title, key, name] of [
          ['Category', 'categoryId', category], ['Project', 'projectId', project],
        ] as const) {
          rows.push([], [title, 'Matched tasks', 'Estimated seconds', 'Recorded seconds', 'Absolute error seconds', 'Weighted error percent']);
          for (const { id, totals: group } of estimateGroups(cohort, key)) {
            rows.push([name(id), group.count, group.estimated, group.recorded, group.absolute, group.weightedError]);
          }
        }
      }
    };
    const timeDetailsCsv = () => {
      rows.push([], ['Simultaneous recorded wall seconds', time.overlappingFinalizedWallSeconds],
        ['Undated recorded seconds', result.coverage.undatedTaskSeconds + result.coverage.undatedMeasuredSeconds],
        [], ['Period starting', 'Finalized seconds']);
      for (const bucket of result.buckets) rows.push([bucket.period.from, bucket.time.finalizedSeconds]);
      for (const [title, groups, name] of [
        ['Category', time.byCurrentCategory, category], ['Project', time.byCurrentProject, project],
      ] as const) {
        rows.push([], [title, 'Finalized seconds']);
        for (const [id, value] of groups) if (value.finalizedSeconds > 0) rows.push([name(id), value.finalizedSeconds]);
      }
      const { durationCredits } = result.current.habits;
      rows.push([], ['Manual duration additions (seconds)', durationCredits.manualAddedSeconds],
        ['Manual corrections (count)', durationCredits.manualCorrections], ['Routine duration additions (seconds)', durationCredits.routineAddedSeconds]);
    };
    const planCsv = () => {
      rows.push([], ['Planned work seconds', plan.workSeconds], ['Occupied seconds', plan.occupiedSeconds], ['Overlapping planned seconds', plan.overlappingSeconds],
        ['Attributed finalized seconds', time.attributed.finalizedSeconds], ['Unattributed finalized seconds', time.unattributed.finalizedSeconds],
        [], ['Block ID', 'Planned seconds', 'Attributed finalized seconds', 'Remaining seconds', 'Overtime seconds', 'Block', 'Plan status']);
      for (const row of plan.byBlock) rows.push([row.id, row.plannedSeconds, row.finalizedSeconds,
        row.finalizedDifferenceSeconds === null ? null : Math.max(0, -row.finalizedDifferenceSeconds),
        row.finalizedDifferenceSeconds === null ? null : Math.max(0, row.finalizedDifferenceSeconds), labels.block(row.id), planStatus[row.planStatus]]);
      estimatesCsv();
    };
    if (section === 'summary') {
      const { habit, routines } = activity.current;
      rows = [['Metric', 'Value'], ['Finalized seconds', time.finalizedSeconds], ['Completed tasks', activity.current.completed],
        ['Habit consistency', habit.consistency === null ? null : habit.consistency * 100],
        ['Completed habit opportunities', habit.completed], ['Eligible habit opportunities', habit.eligible],
        ['Routine completion rate', activity.currentRoutineRate === null ? null : activity.currentRoutineRate * 100],
        ['Complete routines', routines.complete], ['Terminal routines', routines.complete + routines.incomplete + routines.interrupted]];
    }
    else if (section === 'time' || section === 'planning') {
      title = section === 'time' ? 'time-allocation' : 'planned-vs-actual';
      const live = provisionalTime(activeTimer, focusWorkflow, period, report.finalized, eligible, Date.now());
      const liveOwner = live && activeTimer ? labels.owner(timerOwner(activeTimer), 'label' in activeTimer ? activeTimer.label : undefined) : undefined;
      const groups = ownerRows(result.current.time, labels);
      rows = [['Owner', 'Finalized seconds', 'Provisional seconds'], ['Total', result.current.time.finalizedSeconds, live]];
      for (const { key, name, seconds } of groups.values()) rows.push([name, seconds, key === liveOwner?.key ? live : 0]);
      if (liveOwner && !groups.has(liveOwner.key)) rows.push([liveOwner.name, 0, live]);
      timeDetailsCsv();
      planCsv();
    }
    else if (section === 'tasks') {
      title = 'task-completion-and-estimation';
      rows = [['Completed tasks', activity.current.completed], ['Overdue now', activity.current.overdue], ['Carryover', activity.current.carryover],
        [], ['Period', 'Completed', 'On time', 'Late', 'Overdue']];
      for (const row of activity.buckets) rows.push([row.period.from, row.completed, row.onTime, row.late, row.overdue]);
      for (const [title, groups, name] of [
        ['Priority', activity.current.byPriority, (id: string) => priorities.get(id) ?? 'Unavailable priority'],
        ['Category', activity.current.byCategory, category], ['Project', activity.current.byProject, project],
      ] as const) {
        rows.push([], [title, 'Completed']);
        for (const [id, count] of groups) rows.push([name(id ?? ''), count]);
      }
      estimatesCsv();
    }
    else if (section === 'habits') {
      title = 'habit-consistency-and-routines';
      const { habit, routines } = activity.current;
      rows = [['Eligible opportunities', habit.eligible], ['Completed opportunities', habit.completed], ['Partial opportunities', habit.partial],
        ['Consistency percent', habit.consistency === null ? null : habit.consistency * 100],
        ['Daily streak (days)', habit.dailyStreak], ['Flexible weekly streak (weeks)', habit.weeklyStreak],
        [], ['Period', 'Eligible opportunities', 'Completed opportunities', 'Partial', 'Consistency percent']];
      for (const row of activity.buckets) rows.push([row.period.from, row.habit.eligible, row.habit.completed, row.habit.partial, row.habit.consistency === null ? null : row.habit.consistency * 100]);
      rows.push([], ['Completion rate percent', activity.currentRoutineRate === null ? null : activity.currentRoutineRate * 100],
        ['Terminal runs', routines.complete + routines.incomplete + routines.interrupted], ['Required steps', routines.required],
        ['Completed required steps', routines.requiredCompleted], ['Saved step estimates seconds', routines.estimatedSeconds], ['Measured seconds', routines.measuredSeconds],
        [], ['Period', 'Complete routines', 'Incomplete routines', 'Interrupted routines']);
      for (const row of activity.buckets) rows.push([row.period.from, row.routines.complete, row.routines.incomplete, row.routines.interrupted]);
      if (routines.skippedSteps.size) {
        rows.push([], ['Step', 'Skipped']);
        for (const [id, count] of routines.skippedSteps) rows.push([routines.skippedStepNames.get(id) ?? 'Unavailable step', count]);
      }
    }
    else {
      title = 'projects-and-goals';
      rows = [['Project', 'Finalized seconds']];
      for (const [id, value] of result.current.time.byCurrentProject) if (value.finalizedSeconds > 0) rows.push([project(id), value.finalizedSeconds]);
      rows.push([], ['Goal', 'Current value', 'Target', 'Unit', 'State', 'Frozen result count']);
      for (const goal of goalReport) rows.push([goal.title, goal.current, goal.target, goal.unit, goal.archived ? 'Archived' : 'Current', goal.frozen]);
      rows.push([], ['Goal', 'Saved start', 'Saved end (exclusive)', 'Value', 'Target', 'Unit', 'Achieved']);
      for (const { goalId, summary } of result.current.frozenGoalResults) {
        const { value, achieved } = frozenGoalObservation(summary);
        rows.push([goalReport.find(({ id }) => id === goalId)?.title ?? '', summary.period.localStart, summary.period.localEnd,
          value, summary.configuration.targetCount, summary.configuration.unit, achieved === null ? null : achieved ? 'Yes' : 'No']);
      }
    }
    if (section !== 'time' && section !== 'planning') {
      rows.push([], ['Insight', 'Supporting metric', 'Sample size', 'Period']);
      for (const { text, metric, sampleSize, period } of activity.insights) rows.push([text, metric, sampleSize || null, period]);
    }
    if (showPrevious && section !== 'projects') {
      rows.push([], ['Previous period', result.previous.period.from, shiftDate(result.previous.period.until)]);
      if (section === 'summary' || section === 'time' || section === 'planning') rows.push(['Previous finalized seconds', result.previous.time.finalizedSeconds]);
      if (section === 'planning' || section === 'time') rows.push(['Previous planned work seconds', result.previous.plan.workSeconds]);
      if (section === 'summary' || section === 'tasks') rows.push(['Previous completed tasks', activity.previous.completed]);
      if (section === 'summary' || section === 'habits') rows.push(
        ['Previous habit consistency percent', activity.previous.habit.consistency === null ? null : activity.previous.habit.consistency * 100],
        ['Previous routine completion percent', activity.previousRoutineRate === null ? null : activity.previousRoutineRate * 100]);
    }
    downloadStatisticsCsv(title, from, through, statisticsCsv(title, from, through, rows, limitation));
  };
  return <div className="statistics-export"><span>Export current {section} report</span><button className="btn btn-secondary" onClick={download}>Download CSV</button></div>;
}

export function StatisticsTime() {
  const { workspaceGeneration, tasks, timeBlocks, projects, goals, occurrenceSlots, categories, priorities, settings, activeTimer } = useOrganiser();
  const [snapshot, setSnapshot] = useState<{ generation: string; data: Awaited<ReturnType<typeof readStatisticsData>> }>();
  const data = snapshot?.generation === workspaceGeneration ? snapshot.data : undefined;
  const [error, setError] = useState('');
  const [retry, setRetry] = useState(0);
  const zone = goalZone();
  const today = goalDate(Date.now(), zone);
  const [preset, setPreset] = useState('30');
  const [from, setFrom] = useState(() => trailingStatisticsRange(today, 30).from);
  const [through, setThrough] = useState(today);
  const [interval, setInterval] = useState<AnalyticsInterval>('daily');
  const [section, setSection] = useState<StatisticsSection>('summary');
  const [showPrevious, setShowPrevious] = useState(true);
  const [filters, setFilters] = useState(defaultFilters);
  const timerChanged = activeTimer?.sessionId ?? activeTimer?.startTime;
  const running = activeTimer?.isRunning;
  useEffect(() => {
    let request = 0;
    let pending: number | undefined;
    const refresh = () => {
      const version = ++request;
      window.clearTimeout(pending);
      pending = window.setTimeout(() => {
        void readStatisticsData(workspaceGeneration).then((value) => {
          if (request === version) { setSnapshot({ generation: workspaceGeneration, data: value }); setError(''); }
        }, () => {
          if (request === version) setError('Could not load recorded time.');
        });
      }, 40);
    };
    const storage = (event: StorageEvent) => { if (event.key === ACTIVE_TIMER_STORAGE_KEY) refresh(); };
    const visibility = () => { if (document.visibilityState === 'visible') refresh(); };
    window.addEventListener('storage', storage);
    window.addEventListener('focus', refresh);
    document.addEventListener('visibilitychange', visibility);
    window.addEventListener(HABIT_WORKSPACE_CHANGED, refresh);
    refresh();
    return () => {
      request++;
      window.clearTimeout(pending);
      window.removeEventListener('storage', storage);
      window.removeEventListener('focus', refresh);
      document.removeEventListener('visibilitychange', visibility);
      window.removeEventListener(HABIT_WORKSPACE_CHANGED, refresh);
    };
  }, [workspaceGeneration, timerChanged, running, retry]);

  const report = useMemo(() => {
    const selection = preset === 'custom' ? { kind: 'custom' as const, from, through }
      : trailingStatisticsRange(today, Number(preset) as 7 | 30 | 90);
    const calendar = { zone, weekStart: settings.startOfWeek };
    try { analyticsCalendar(selection, calendar, interval); } catch { return { invalid: true as const }; }
    if (!data) return undefined;
    const now = Date.now();
    const scopedData = scopeStatistics({ ...data, tasks, goals, timeBlocks }, filters);
    const sources = { ...data, ...scopedData, projects };
    const result = calculateAnalytics({ ...sources,
      weeklyAvailability: settings.weeklyAvailability }, { ...calendar, selection, interval, now, includeHabitConsistency: false });
    const activity = calculateActivityAnalytics(sources, { ...calendar, ...analyticsCalendar(selection, calendar, interval), now });
    return { result, activity, ownerMatches: scopedData.ownerMatches, estimates: estimationRows(scopedData.tasks, result.current.period, now), finalized: new Set([
      ...scopedData.measuredSessions.map(({ id }) => JSON.stringify([null, id])),
      ...scopedData.tasks.flatMap(({ id: taskId, timerSessions }) => timerSessions?.map(({ id }) => JSON.stringify([taskId, id])) ?? []),
    ]) };
  }, [data, tasks, timeBlocks, projects, goals, preset, from, through, today, zone, interval, settings.startOfWeek, settings.weeklyAvailability, filters]);
  const goalReport = useMemo<GoalReport>(() => {
    if (section !== 'projects' || !data) return [];
    const visible = goals.filter(({ archivedAt }) => filters.archived || !archivedAt);
    const progress = goalProgressMap(visible, { ...data, tasks, slots: occurrenceSlots });
    return visible.map(({ id, title, unit, targetCount, archivedAt, history }) => {
      const value = progress.get(id);
      return { id, title, unit, target: targetCount, archived: !!archivedAt,
        current: value?.unavailable ? null : value?.value ?? null, frozen: history?.length ?? 0 };
    });
  }, [section, data, goals, tasks, occurrenceSlots, filters.archived]);
  const labels = useMemo(() => data && timeLabels(tasks, timeBlocks, data), [tasks, timeBlocks, data]);
  const categoryNames = new Map(categories.map(({ id, name }) => [id, name]));
  const projectNames = new Map(projects.map(({ id, name }) => [id, name]));
  const priorityNames = new Map(priorities.map(({ id, name }) => [id, name]));
  const category = (id?: string | null) => id ? categoryNames.get(id) ?? 'Unavailable category' : 'No category';
  const project = (id?: string | null) => id ? projectNames.get(id) ?? 'Unavailable project' : 'No project';
  const filterActive = !!(filters.category || filters.project || filters.priority || filters.activity !== 'all' || !filters.archived);
  const updateFilter = <K extends keyof StatisticsFilterValues>(key: K, value: StatisticsFilterValues[K]) => setFilters((current) => ({ ...current, [key]: value }));
  const resetFilters = () => setFilters(defaultFilters);

  return <section className="statistics-time" aria-labelledby="statistics-time-title">
    <div className="statistics-heading"><div><h3 id="statistics-time-title">Productivity analytics</h3><p className="statistics-muted">Reports use retained workspace history and current classifications.</p></div>
      {filterActive && <span className="statistics-filter-indicator" role="status">Filters active</span>}</div>
    <nav className="statistics-tabs" aria-label="Statistics sections">
      {([['summary', 'Summary'], ['time', 'Time'], ['planning', 'Planning'], ['tasks', 'Tasks'], ['habits', 'Habits & Routines'], ['projects', 'Projects & Goals']] as const).map(([id, label]) =>
        <button key={id} className={section === id ? 'active' : ''} aria-current={section === id ? 'page' : undefined} onClick={() => setSection(id)}>{label}</button>)}
    </nav>
    <div className="statistics-filters">
      <label>Date range<select value={preset} onChange={(e) => setPreset(e.target.value)}>
        <option value="7">Last 7 days</option><option value="30">Last 30 days</option><option value="90">Last 90 days</option><option value="custom">Custom</option>
      </select></label>
      {preset === 'custom' && <>
        <label>From<input type="date" value={from} onChange={(e) => setFrom(e.target.value)} /></label>
        <label>Through<input type="date" value={through} onChange={(e) => setThrough(e.target.value)} /></label>
      </>}
      <label>Trend interval<select value={interval} onChange={(e) => setInterval(e.target.value as AnalyticsInterval)}>
        <option value="daily">Daily</option><option value="weekly">Weekly</option><option value="monthly">Monthly</option>
      </select></label>
      <label>Category<select value={filters.category} onChange={(e) => updateFilter('category', e.target.value)}><option value="">All categories</option>{categories.map(({ id, name }) => <option key={id} value={id}>{name}</option>)}</select></label>
      <label>Project<select value={filters.project} onChange={(e) => updateFilter('project', e.target.value)}><option value="">All projects</option>{projects.map(({ id, name }) => <option key={id} value={id}>{name}</option>)}</select></label>
      <label>Priority<select value={filters.priority} onChange={(e) => updateFilter('priority', e.target.value)}><option value="">All priorities</option>{priorities.map(({ id, name }) => <option key={id} value={id}>{name}</option>)}</select></label>
      <label>Activity<select value={filters.activity} onChange={(e) => updateFilter('activity', e.target.value as StatisticsFilterValues['activity'])}><option value="all">All activity</option><option value="task">Tasks</option><option value="habit">Habits</option><option value="routine">Routines</option></select></label>
      <label className="statistics-check"><input type="checkbox" checked={filters.archived} onChange={(e) => updateFilter('archived', e.target.checked)} /> Include archived</label>
      <label className="statistics-check"><input type="checkbox" checked={showPrevious} onChange={(e) => setShowPrevious(e.target.checked)} /> Compare previous period</label>
      {filterActive && <button className="btn btn-secondary" onClick={resetFilters}>Reset filters</button>}
    </div>
    {error ? <p role="alert">{error} <button className="btn btn-secondary" onClick={() => setRetry(retry + 1)}>Retry</button></p>
      : report?.invalid ? <p role="status">Enter a valid date range of up to 3,660 days.</p>
      : !report?.result || !labels ? <p role="status">Loading time analytics…</p>
      : <>
        {section === 'summary' && <SummaryReport result={report.result} activity={report.activity} showPrevious={showPrevious} />}
        {(section === 'time' || section === 'planning') && <TimeReport result={report.result} estimates={report.estimates} finalized={report.finalized}
          labels={labels} category={category} project={project} mode={section} showPrevious={showPrevious}
          eligible={!!activeTimer && report.ownerMatches(timerOwner(activeTimer))} />}
        {(section === 'tasks' || section === 'habits' || section === 'projects') && <ActivityReport activity={report.activity} priorities={priorityNames}
          projectEffort={report.result.current.time.byCurrentProject} frozenGoals={report.result.current.frozenGoalResults} goalReport={goalReport}
          category={category} project={project} mode={section} showPrevious={showPrevious} />}
        {section === 'tasks' && <>
          <Estimates rows={report.estimates.filter(({ task }) => task.completed)} category={category} project={project} />
          <Estimates rows={report.estimates.filter(({ task }) => !task.completed)} category={category} project={project} ongoing />
        </>}
        <ExportToolbar report={report} section={section} from={report.result.current.period.from} through={shiftDate(report.result.current.period.until)} category={category} project={project} priorities={priorityNames}
          eligible={!!activeTimer && report.ownerMatches(timerOwner(activeTimer))} goalReport={goalReport} showPrevious={showPrevious} labels={labels} />
      </>}
  </section>;
}

function ActivityReport({ activity, priorities, projectEffort, frozenGoals, goalReport, category, project, mode, showPrevious }: { activity: ReturnType<typeof calculateActivityAnalytics>; priorities: Map<string, string>;
  frozenGoals: ReturnType<typeof calculateAnalytics>['current']['frozenGoalResults']; goalReport: GoalReport;
  projectEffort: Map<string | null, { finalizedSeconds: number }>; category: (id?: string | null) => string; project: (id?: string | null) => string; mode: 'tasks' | 'habits' | 'projects'; showPrevious: boolean }) {
  const { current, previous, buckets, comparisons, insights, limitations } = activity;
  const rate = current.routines.complete + current.routines.incomplete + current.routines.interrupted;
  const taskRows = buckets.toReversed().map((row) => ({ key: row.period.from, cells: [row.period.from, row.completed, row.onTime, row.late, row.overdue] }));
  const priorityRows = [...current.byPriority].sort((a, b) => b[1] - a[1]).map(([id, count]) => ({ key: id, cells: [priorities.get(id) ?? 'Unavailable priority', count] }));
  const categoryRows = [...current.byCategory].sort((a, b) => b[1] - a[1]).map(([id, count]) => ({ key: id ?? '', cells: [category(id), count] }));
  const projectRows = [...current.byProject].sort((a, b) => b[1] - a[1]).map(([id, count]) => ({ key: id ?? '', cells: [project(id), count] }));
  const skippedRows = [...current.routines.skippedSteps].sort((a, b) => b[1] - a[1])
    .map(([id, count]) => ({ key: id, cells: [current.routines.skippedStepNames.get(id) ?? 'Unavailable step', count] }));
  const effortRows = [...projectEffort].filter(([, row]) => row.finalizedSeconds > 0).sort((a, b) => b[1].finalizedSeconds - a[1].finalizedSeconds)
    .map(([id, row]) => ({ key: id ?? '', cells: [project(id), duration(row.finalizedSeconds)] }));
  const goalRows = goalReport.map((goal) => ({ key: goal.id, cells: [goal.title, goal.current === null ? 'Unavailable' : `${goal.current}/${goal.target} ${goal.unit}`, goal.archived ? 'Archived' : 'Current', goal.frozen] }));
  return <section className="statistics-activity" aria-labelledby="statistics-activity-title">
    <h3 id="statistics-activity-title">{mode === 'tasks' ? 'Task activity' : mode === 'habits' ? 'Habits and routines' : 'Projects and goals'}</h3>
    {mode === 'tasks' && <><p>Completed tasks <strong>{current.completed}</strong>{showPrevious && <> · previous {previous.completed} ({comparisons.completedTasks >= 0 ? '+' : ''}{comparisons.completedTasks})</>} · overdue now <strong>{current.overdue}</strong> · carryover {current.carryover}</p>
    <h4>Completion trend</h4>
    <Rows headers={['Period starting', 'Completed', 'On time', 'Late', 'Overdue']} rows={taskRows} />
    <details><summary>Completion by priority</summary><Rows headers={['Priority', 'Completed']} rows={priorityRows} /></details>
    <details><summary>Completion by category</summary><Rows headers={['Category', 'Completed']} rows={categoryRows} /></details>
    <details><summary>Completion by project</summary><Rows headers={['Project', 'Completed']} rows={projectRows} /></details>
    <p>On-time and late counts use retained completion and due timestamps only. Rescheduling history is unavailable.</p></>}
    {mode === 'habits' && <><h4>Habit consistency</h4>
    <p>Current {current.habit.consistency === null ? 'Unavailable' : percent(current.habit.consistency * 100)}{showPrevious && <> · previous {previous.habit.consistency === null ? 'Unavailable' : percent(previous.habit.consistency * 100)}</>} · {current.habit.completed}/{current.habit.eligible} opportunities · {current.habit.partial} partial</p>
    <p>Longest daily streak {current.habit.dailyStreak} · longest flexible weekly streak {current.habit.weeklyStreak}</p>
    <Rows headers={['Period starting', 'Eligible', 'Completed', 'Partial', 'Consistency']} rows={buckets.toReversed().map((row) => ({ key: row.period.from,
      cells: [row.period.from, row.habit.eligible, row.habit.completed, row.habit.partial, row.habit.consistency === null ? 'Unavailable' : percent(row.habit.consistency * 100)] }))} />
    <h4>Routine execution</h4>
    <p>{current.routines.complete} complete · {current.routines.incomplete} incomplete · {current.routines.interrupted} interrupted · completion rate {rate ? percent(current.routines.complete / rate * 100) : 'Unavailable'}</p>
    <p>Required steps {current.routines.requiredCompleted}/{current.routines.required} · saved step estimates {current.routines.estimatedSeconds === null ? 'Unavailable' : duration(current.routines.estimatedSeconds)} · measured {duration(current.routines.measuredSeconds)}{showPrevious && <> · {points(comparisons.routineCompletionRate)}</>}</p>
    <Rows headers={['Period starting', 'Complete', 'Incomplete', 'Interrupted']} rows={buckets.toReversed().map((row) => ({ key: row.period.from,
      cells: [row.period.from, row.routines.complete, row.routines.incomplete, row.routines.interrupted] }))} />
    {skippedRows.length > 0 && <details><summary>Frequently skipped steps</summary><Rows headers={['Step', 'Skipped']} rows={skippedRows} /></details>}
    </>}
    {mode === 'projects' && <><h4>Projects and goals</h4>
    <Rows headers={['Project', 'Recorded effort']} rows={effortRows} />
    <Rows headers={['Goal', 'Current progress', 'State', 'Frozen results']} rows={goalRows} />
    <h4>Frozen results in this date range</h4>
    <Rows headers={['Goal', 'Saved start', 'Saved end (exclusive)', 'Result', 'Achieved']} rows={frozenGoals.map(({ goalId, summary }, index) => {
      const { value, achieved } = frozenGoalObservation(summary);
      return { key: goalId + '/' + index, cells: [goalReport.find(({ id }) => id === goalId)?.title ?? 'Unavailable goal',
        summary.period.localStart ?? '—', summary.period.localEnd ?? '—',
        value === null ? 'Unavailable' : `${value}/${summary.configuration.targetCount} ${summary.configuration.unit}`,
        achieved === null ? 'Unavailable' : achieved ? 'Yes' : 'No'] };
    })} />
    <p>Historical classifications are not immutable snapshots. Frozen goal results retain their saved period values.</p>
    </>}
    <h4>Evidence-based insights</h4>
    {insights.map((insight) => <p key={insight.text}><strong>{insight.text}</strong> {insight.metric} · sample {insight.sampleSize || 'insufficient'} · {insight.period}</p>)}
    <p className="statistics-muted">Focus: {limitations.focus} {limitations.historicalPlans}</p>
  </section>;
}

function TimeReport({ result, estimates, finalized, labels, category, project, mode, showPrevious, eligible }: {
  eligible: boolean;
  result: ReturnType<typeof calculateAnalytics>; estimates: ReturnType<typeof estimationRows>; finalized: ReadonlySet<string>;
  labels: TimeLabels; category: (id?: string | null) => string; project: (id?: string | null) => string; mode: 'time' | 'planning'; showPrevious: boolean;
}) {
  const { current, previous, comparison, buckets, coverage } = result;
  const { time, plan } = current;
  const overlap = time.overlappingFinalizedWallSeconds;
  const groups = ownerRows(time, labels);
  const maximum = buckets.reduce((max, bucket) => Math.max(max, bucket.time.finalizedSeconds), 1);
  const share = (seconds: number) => time.finalizedSeconds ? percent(seconds / time.finalizedSeconds * 100) : '—';
  function breakdown(items: { key: string; name: string; seconds: number }[]) {
    return items.filter(({ seconds }) => seconds > 0).sort((a, b) => b.seconds - a.seconds || a.name.localeCompare(b.name))
      .map(({ key, name, seconds }) => ({ key, cells: [name, duration(seconds), share(seconds)] }));
  }
  return <>
    <h3>{mode === 'time' ? 'Time allocation' : 'Planning and estimation'}</h3>
    <p>Finalized recorded time <strong>{duration(time.finalizedSeconds)}</strong>{showPrevious && <> · previous {duration(previous.time.finalizedSeconds)} ({signed(comparison.finalizedSeconds)})</>}</p>
    {showPrevious && <p>Previous period {previous.period.from} through the day before {previous.period.until}</p>}
    <LiveTime period={current.period} finalized={finalized} eligible={eligible} />
    {overlap > 0 && <p>Simultaneous recorded intervals overlap by {Number.isInteger(overlap) ? duration(overlap) : overlap + ' seconds'}. Recorded totals retain each distinct session.</p>}
    {coverage.undatedTaskSeconds + coverage.undatedMeasuredSeconds > 0 && <p>Workspace time without a usable date: {duration(coverage.undatedTaskSeconds + coverage.undatedMeasuredSeconds)}.</p>}
    <h4>Recorded time trend</h4>
    <Rows headers={['Period starting', 'Finalized time']} rows={buckets.toReversed().map((bucket) => ({
      key: bucket.period.from, cells: [bucket.period.from, <span key="bar" className="statistics-bar">
        <meter aria-hidden="true" value={bucket.time.finalizedSeconds} max={maximum} />{duration(bucket.time.finalizedSeconds)}</span>],
    }))} />
    <h4>Time allocation</h4>
    <Rows headers={['Owner', 'Recorded', 'Share']} rows={breakdown([...groups.values()])} />
    <details><summary>Current categories</summary><Rows headers={['Category', 'Recorded', 'Share']}
      rows={breakdown([...time.byCurrentCategory].map(([id, row]) => ({ key: id ?? '', name: category(id), seconds: row.finalizedSeconds })))} /></details>
    <details><summary>Current projects</summary><Rows headers={['Project', 'Recorded', 'Share']}
      rows={breakdown([...time.byCurrentProject].map(([id, row]) => ({ key: id ?? '', name: project(id), seconds: row.finalizedSeconds })))} /></details>
    <p>Manual duration additions {duration(current.habits.durationCredits.manualAddedSeconds)} · manual corrections {current.habits.durationCredits.manualCorrections} · routine duration additions {duration(current.habits.durationCredits.routineAddedSeconds)}. Duration logs are separate from timer totals.</p>
    <h4>Planned versus actual</h4>
    <p>Historical dates use currently retained plans and current category and project assignments.</p>
    <p>Planned work {duration(plan.workSeconds)}{showPrevious && <> · previous {duration(previous.plan.workSeconds)}</>} · unique occupancy {duration(plan.occupiedSeconds)} · overlapping plan {duration(plan.overlappingSeconds)}</p>
    <p>Attributed recorded work {duration(time.attributed.finalizedSeconds)} · unplanned or unattributed recorded work {duration(time.unattributed.finalizedSeconds)}</p>
    <Rows headers={['Block', 'Planned', 'Attributed', 'Remaining', 'Overtime']} rows={plan.byBlock.map((row) => ({
      key: row.id, cells: [labels.block(row.id),
        row.plannedSeconds === null ? planStatus[row.planStatus] : duration(row.plannedSeconds),
        duration(row.finalizedSeconds), row.finalizedDifferenceSeconds === null ? '—' : duration(Math.max(0, -row.finalizedDifferenceSeconds)),
        row.finalizedDifferenceSeconds === null ? '—' : duration(Math.max(0, row.finalizedDifferenceSeconds))],
    }))} />
    <p>Estimates are current values. Comparisons use retained lifetime timer totals for matched tasks. Weighted absolute error divides summed absolute error by summed estimates.</p>
    <Estimates rows={estimates.filter(({ task }) => task.completed)} category={category} project={project} />
    <Estimates rows={estimates.filter(({ task }) => !task.completed)} category={category} project={project} ongoing />
  </>;
}

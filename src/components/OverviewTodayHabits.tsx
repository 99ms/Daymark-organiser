import { useMemo, useState } from 'react';
import { useOrganiser } from '../context/useOrganiser';
import { writeHabit, type HabitOperation, type HabitDashboardRow } from '../services/habits';
import { formatHabitValue } from '../utils/habitConsistency';
import { habitTarget } from '../utils/habitSchedule';
import { overviewBinaryReceipt, overviewHabitsToday, readOverviewHabits } from '../utils/overviewHabitSummaries';
import type { HabitWidgetOptions } from '../types';
import { useWidgetSummary, useWidgetWrite } from '../utils/useOverviewWidget';
import { HabitProgressEditor } from './HabitForms';
import { MeasuredTimerControls } from './MeasuredTimerControls';
import type { OverviewHabitWidgetProps } from './HabitRoutineWidgets';

const read = (generation: string, now: number) => readOverviewHabits(generation, now, 'week');

type TodayHabit = ReturnType<typeof overviewHabitsToday>[number];

function TodayHabits({ rows, now, options, generation }: { rows: HabitDashboardRow[]; now: number; options: HabitWidgetOptions; generation: string }) {
  const { openPlannerEntity } = useOrganiser();
  const action = useWidgetWrite(generation, writeHabit);
  const [log, setLog] = useState<TodayHabit>();
  const eligible = useMemo(() => overviewHabitsToday(rows, now, options.categoryId), [rows, now, options.categoryId]);
  const completed = eligible.filter(({ complete }) => complete).length;
  const matching = eligible.filter(({ complete }) => options.completed || !complete);
  async function toggle(row: TodayHabit) {
    const { habit, date, version, entry, complete } = row;
    const revision = entry?.revision ?? null;
    const id = habit.id;
    const operationId = await overviewBinaryReceipt(id, date, revision);
    const common = { id, date, operationId, todayGuard: { version: version.revision, revision } };
    const operation: HabitOperation = complete ? { ...common, kind: 'correct', value: 0, revision } : { ...common, kind: 'log', value: 1 };
    await action.submit(operation, complete ? 'Habit reopened.' : 'Habit completed.');
  }
  return <>
    <p>{eligible.length ? <>{completed} of {eligible.length} eligible complete · {eligible.length - completed} remaining</> : 'No eligible habits today.'}</p>
    <div role="status">{action.feedback}</div>{action.error && <p role="alert">{action.error}</p>}
    {!!eligible.length && !matching.length && <p>All eligible habits are complete.</p>}
    <ul className="habit-widget-items">
      {matching.slice(0, options.limit).map((row) => {
        const { habit, version, entry, complete, quota } = row;
        const measurement = version.measurement;
        return <li key={habit.id}>
          <button type="button" className="habit-widget-link" onClick={() => openPlannerEntity({ kind: 'habit', id: habit.id })}>{habit.name}</button>
          <p>{measurement.kind === 'binary' ? complete ? 'Complete' : 'Not completed' :
            (measurement.kind === 'duration' ? 'Logged ' : '') + formatHabitValue(measurement, entry?.value ?? 0) + ' of ' +
            formatHabitValue(measurement, habitTarget(measurement))}</p>
          {quota && <p>Local weekly quota · {quota.qualifying} of {quota.quota} qualifying days</p>}
          {!options.compact && <p className="habit-widget-meta">{row.date} · {habit.timezone}</p>}
          <div className="habit-row">
            <button type="button" className="btn btn-secondary" disabled={action.busy}
              aria-label={(measurement.kind === 'binary' ? complete ? 'Reopen ' : 'Complete ' : 'Log progress for ') + habit.name}
              onClick={() => measurement.kind === 'binary' ? void toggle(row).catch(action.report) : setLog(row)}>
              {measurement.kind === 'binary' ? complete ? 'Reopen' : 'Complete' : 'Log progress'}
            </button>
          </div>
          {measurement.kind === 'duration' && <MeasuredTimerControls owner={{ kind: 'habit', habitId: habit.id }} label={habit.name} />}
        </li>;
      })}
    </ul>
    {matching.length > options.limit && <button type="button" className="btn btn-secondary"
      onClick={() => openPlannerEntity({ kind: 'habit', id: matching[options.limit].habit.id })}>See more habits</button>}
    {log && <HabitProgressEditor habit={log.habit} date={log.date} version={log.version} entry={log.entry}
      correction={false} todayOnly onClose={() => setLog(undefined)}
      submit={action.submit} />}
  </>;
}

export default function OverviewTodayHabits({ generation, options }: OverviewHabitWidgetProps) {
  const { summary, error } = useWidgetSummary(generation, read);
  if (error) return <p role="alert">{error}</p>;
  if (!summary) return <p role="status">Loading summary…</p>;
  return <TodayHabits rows={summary.data} now={summary.now} generation={generation} options={options} />;
}

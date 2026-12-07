import { useMemo, useState } from 'react';
import { useOrganiser } from '../context/useOrganiser';
import { readRoutineOverview, writeRoutine, type RoutineOperation } from '../services/routines';
import type { HabitWidgetOptions } from '../types';
import type { RoutineRun } from '../types/routines';
import { routineMeasuredSeconds, routineProgress } from '../utils/routineSchedule';
import { formatDurationSeconds } from '../utils/timerUtils';
import { useMeasuredSessions } from '../utils/useMeasuredSessions';
import { useWidgetSummary, useWidgetWrite } from '../utils/useOverviewWidget';
import { HabitDialog } from './HabitForms';
import type { OverviewHabitWidgetProps } from './HabitRoutineWidgets';

const read = async (generation: string, now: number) => {
  const data = await readRoutineOverview(generation, now);
  return { data, zones: data.zones };
};

const runStatus: Record<RoutineRun['status'], string> = {
  running: 'Running', paused: 'Paused', complete: 'Completed', incomplete: 'Ended incomplete', interrupted: 'Interrupted',
};
const identity = ({ id, revision }: { id: string; revision: string }) => ({ id, revision });

function RunSummary({ run, generation }: { run: RoutineRun; generation: string }) {
  const { sessions, error } = useMeasuredSessions('run', run.id, generation);
  const actual = useMemo(() => routineMeasuredSeconds(sessions ?? []), [sessions]);
  const steps = routineProgress(run);
  return <><p>{runStatus[run.status]} · {run.nominalDate} · {steps.completed} of {steps.required} required steps</p>
    {error ? <p role="status">Recorded time unavailable.</p> : !!sessions?.length && <p>{formatDurationSeconds(actual)} measured</p>}</>;
}

function Estimate({ steps }: { steps: RoutineRun['template']['steps'] }) {
  const known = steps.filter(({ estimatedSeconds }) => estimatedSeconds !== undefined);
  return <p>{known.length ? formatDurationSeconds(known.reduce((total, step) => total + (step.estimatedSeconds ?? 0), 0)) + ' estimated' :
    'No step estimates'}{known.length > 0 && known.length < steps.length ? ' · some steps unestimated' : ''}</p>;
}

function TodayRoutines({ data, options, generation }: { data: Awaited<ReturnType<typeof readRoutineOverview>>; options: HabitWidgetOptions; generation: string }) {
  const { openPlannerEntity } = useOrganiser();
  const action = useWidgetWrite(generation, writeRoutine);
  const [switching, setSwitching] = useState<{ change: RoutineOperation; name: string; previous: string }>();
  const { active } = data;
  const matching = data.rows.filter(({ run }) => active?.id !== run?.id || !run)
    .filter(({ run }) => options.completed || run?.status !== 'complete');
  const limit = options.limit - Number(Boolean(active));
  const runAction = (operation: RoutineOperation, message: string) =>
    void action.submit(operation, message).catch(action.report);
  return <>
    <div role="status">{action.feedback}</div>{action.error && <p role="alert">{action.error}</p>}
    {!data.rows.length && !active && <p>No routines scheduled today.</p>}
    {!!data.rows.length && !matching.length && !active && <p>Today’s scheduled routines are complete.</p>}
    <ul className="habit-widget-items">
      {active && <li>
        <button type="button" className="habit-widget-link" onClick={() => openPlannerEntity({ kind: 'routine', id: active.routineId, section: 'execution' })}>{active.template.name}</button>
        <RunSummary run={active} generation={generation} />
        {!options.compact && <Estimate steps={active.template.steps} />}
        <div className="habit-row">
          {active.status === 'paused' && <button type="button" className="btn btn-secondary" disabled={action.busy}
            onClick={() => runAction({ kind: 'resume', ...identity(active) }, 'Routine resumed.')}>Resume routine</button>}
          <button type="button" className="btn btn-secondary"
            onClick={() => openPlannerEntity({ kind: 'routine', id: active.routineId, section: 'execution' })}>Open execution</button>
        </div>
      </li>}
      {matching.slice(0, limit).map(({ routine, run, today }) => <li key={routine.id}>
        <button type="button" className="habit-widget-link" onClick={() => openPlannerEntity({ kind: 'routine', id: routine.id })}>{routine.name}</button>
        {run ? <RunSummary run={run} generation={generation} /> : <p>Scheduled · {today}{options.compact ? '' : ' · ' + routine.timezone}</p>}
        {(!options.compact || !run) && <Estimate steps={run?.template.steps ?? routine.steps} />}
        {!run && active?.routineId !== routine.id && <button type="button" className="btn btn-secondary" disabled={action.busy}
          aria-label={'Start ' + routine.name} onClick={() => {
            const change: RoutineOperation = { kind: 'start', ...identity(routine), nominalDate: today, replace: active && identity(active) };
            if (active) setSwitching({ change, name: routine.name, previous: active.template.name });
            else runAction(change, 'Routine started.');
          }}>Start routine</button>}
      </li>)}
    </ul>
    {matching.length > limit && <button type="button" className="btn btn-secondary"
      onClick={() => openPlannerEntity({ kind: 'routine', id: matching[limit].routine.id })}>See more routines</button>}
    <button type="button" className="btn btn-secondary"
      onClick={() => openPlannerEntity({ kind: 'routine', id: active?.routineId ?? data.rows[0]?.routine.id ?? '', section: 'history' })}>Open routine history</button>
    {switching && <HabitDialog title="Switch routines" submitLabel="End and switch" onClose={() => setSwitching(undefined)}
      onSubmit={async () => { await action.submit(switching.change, 'Routine switched.'); }}>
      <p>End {switching.previous} incomplete and start {switching.name}? Recorded steps and habit progress will be kept.</p>
    </HabitDialog>}
  </>;
}

export default function OverviewTodayRoutines({ generation, options }: OverviewHabitWidgetProps) {
  const { summary, error } = useWidgetSummary(generation, read);
  if (error) return <p role="alert">{error}</p>;
  if (!summary) return <p role="status">Loading summary…</p>;
  return <TodayRoutines data={summary.data} generation={generation} options={options} />;
}

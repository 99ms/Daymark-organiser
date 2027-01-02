import { useEffect, useMemo, useRef, useState } from 'react';
import { useOrganiser } from '../context/useOrganiser';
import { HABIT_INVALIDATION_PREFIX, HABIT_WORKSPACE_CHANGED } from '../services/db';
import { readRoutineDashboard, readRoutineHistory, writeRoutine, type RoutineDashboard, type RoutineOperation } from '../services/routines';
import type { RoutineDefinition, RoutineRun, RoutineStep, RoutineTemplate } from '../types/routines';
import { formatHabitValue, parseHabitAmount, parseHabitDuration } from '../utils/habitConsistency';
import { habitDate, shiftHabitDate } from '../utils/habitSchedule';
import { nextRoutineDate, routineProgress } from '../utils/routineSchedule';
import { ROUTINE_PRESETS, routineFromPreset } from '../utils/routinePresets';
import { ACTIVE_TIMER_STORAGE_KEY } from '../utils/timerUtils';
import { HabitDialog } from './HabitForms';
import { RoutineEditor } from './RoutineEditor';
import { MeasuredTimerControls } from './MeasuredTimerControls';
import { useMeasuredSessions } from '../utils/useMeasuredSessions';

type Row = RoutineDashboard['rows'][number];
type Offer = RoutineDashboard['offers'][string];
type Overlay =
  | { kind: 'edit'; routine?: RoutineDefinition; preset?: RoutineTemplate }
  | { kind: 'delete'; routine: RoutineDefinition }
  | { kind: 'switch'; row: Row; previous: RoutineRun }
  | { kind: 'credit'; run: RoutineRun; step: RoutineStep; offer: Exclude<Offer, { reason: string }> };

const labels: Record<RoutineRun['status'], string> = {
  running: 'Running', paused: 'Paused', complete: 'Completed', incomplete: 'Ended incomplete', interrupted: 'Interrupted',
};
const dateTime = (instant: string) => new Date(instant).toLocaleString();
const duration = (value: number) => formatHabitValue({ kind: 'duration', targetSeconds: 1 }, value);
const identity = ({ id, revision }: { id: string; revision: string }) => ({ id, revision });

export function RoutinePanel({ todayOnly, destination }: { todayOnly: boolean; destination?: 'history' | 'execution' }) {
  const { workspaceGeneration, addToast } = useOrganiser();
  const [dashboard, setDashboard] = useState<RoutineDashboard>();
  const [overlay, setOverlay] = useState<Overlay>();
  const [tab, setTab] = useState<'manage' | 'history'>(destination === 'history' ? 'history' : 'manage');
  const [archive, setArchive] = useState(false);
  const [revision, setRevision] = useState(0);
  const [now, setNow] = useState(Date.now);
  const [error, setError] = useState('');
  const [feedback, setFeedback] = useState('');
  const [busy, setBusy] = useState(false);
  const pending = useRef(false);
  const refresh = () => setRevision((value) => value + 1);
  useEffect(() => {
    if (destination) setTab(destination === 'history' ? 'history' : 'manage');
  }, [destination]);
  useEffect(() => {
    const update = () => { setNow(Date.now()); refresh(); };
    const visible = () => { if (!document.hidden) update(); };
    const storage = (event: StorageEvent) => {
      if (event.key === ACTIVE_TIMER_STORAGE_KEY && event.newValue?.startsWith(HABIT_INVALIDATION_PREFIX)) update();
    };
    window.addEventListener('storage', storage);
    window.addEventListener('focus', update);
    window.addEventListener(HABIT_WORKSPACE_CHANGED, update);
    document.addEventListener('visibilitychange', visible);
    const timer = window.setInterval(() => setNow(Date.now()), 60_000);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener('storage', storage);
      window.removeEventListener('focus', update);
      window.removeEventListener(HABIT_WORKSPACE_CHANGED, update);
      document.removeEventListener('visibilitychange', visible);
    };
  }, []);
  useEffect(() => {
    let current = true;
    void readRoutineDashboard(workspaceGeneration, now).then((data) => { if (current) setDashboard(data); },
      (failure: unknown) => { if (current) report(failure); });
    return () => { current = false; };
  }, [workspaceGeneration, now, revision]);

  function report(failure: unknown) {
    setError(failure instanceof Error ? failure.message : 'Could not update routines. Try again.');
  }
  async function submit(operation: RoutineOperation, message: string) {
    if (pending.current) throw new Error('A routine change is already saving.');
    pending.current = true;
    setBusy(true);
    setError('');
    setFeedback('');
    try {
      const result = await writeRoutine(workspaceGeneration, operation);
      setFeedback(message);
      return result;
    } catch (failure) {
      refresh();
      throw failure;
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }
  function act(operation: RoutineOperation, message: string) {
    void submit(operation, message).catch(report);
  }
  const active = dashboard?.active;
  function start(row: Row) {
    if (active) setOverlay({ kind: 'switch', row, previous: active });
    else act({ kind: 'start', ...identity(row.routine), nominalDate: row.today }, 'Routine started.');
  }
  async function stepAction(run: RoutineRun, step: RoutineStep, action: 'complete' | 'skip' | 'reopen',
    credit?: { localDate: string; version: string; value: number }) {
    const { run: updated } = await submit({ kind: 'step', ...identity(run), stepId: step.id, action, credit },
      action === 'complete' ? 'Step complete.' : action === 'skip' ? 'Step skipped.' : 'Step reopened.');
    if (action !== 'reopen' && updated) addToast(action === 'complete' ? 'Routine step complete.' : 'Routine step skipped.', 'info', () => {
      act({ kind: 'step', ...identity(updated), stepId: step.id, action: 'reopen' }, 'Step reopened.');
    });
  }
  const options = dashboard?.rows.filter((row) => todayOnly ? row.scheduled && !row.routine.archivedAt :
    Boolean(row.routine.archivedAt) === archive) ?? [];
  if (todayOnly && !active && !options.length && !error) return null;
  const close = () => setOverlay(undefined);

  return <section className="routine-section" aria-label={todayOnly ? 'Today’s routines' : 'Routines'}>
    <div className="habit-row habit-header">
      <h2>{todayOnly ? 'Today’s routines' : 'Routines'}</h2>
      {!todayOnly && <button className="btn btn-primary" disabled={busy} onClick={() => setOverlay({ kind: 'edit' })}>New routine</button>}
    </div>
    {!todayOnly && <nav className="habit-row" aria-label="Routine views">
      <button className="btn btn-secondary" aria-pressed={tab === 'manage'} onClick={() => setTab('manage')}>Manage routines</button>
      <button className="btn btn-secondary" aria-pressed={tab === 'history'} onClick={() => setTab('history')}>Execution history</button>
    </nav>}
    {!todayOnly && tab === 'manage' && !archive && <details className="habit-panel">
      <summary>Routine presets</summary>
      <ul className="habit-items">
        {ROUTINE_PRESETS.map((preset) => <li className="habit-item" key={preset.id}>
          <div>
            <strong>{preset.name}</strong>
            <p>{preset.description}</p>
          </div>
          <button type="button" className="btn btn-secondary" disabled={busy} aria-label={`Use preset: ${preset.name}`}
            onClick={() => setOverlay({ kind: 'edit', preset: routineFromPreset(preset, Intl.DateTimeFormat().resolvedOptions().timeZone) })}>
            Use preset
          </button>
        </li>)}
      </ul>
    </details>}
    <div className="habit-feedback" role="status" aria-live="polite">{feedback}</div>
    {error && <p role="alert">{error} <button className="btn btn-secondary" onClick={() => { setError(''); refresh(); }}>Refresh routines</button></p>}
    {!dashboard && !error && <p role="status">Loading routines…</p>}
    {active && (todayOnly || tab === 'manage') && <ActiveRun run={active} busy={busy} offers={dashboard!.offers}
      act={(kind) => act({ ...identity(active), kind }, kind === 'finish' ? 'Routine completed.' :
        kind === 'end' ? 'Routine ended incomplete.' : kind === 'pause' ? 'Routine paused.' : 'Routine resumed.')}
      onStep={(step, action) => void stepAction(active, step, action).catch(report)}
      onCredit={(step, offer) => setOverlay({ kind: 'credit', run: active, step, offer })} />}
    {(todayOnly || tab === 'manage') && <>
      {!todayOnly && <label className="habit-filter">Show <select value={archive ? 'archived' : 'active'}
        onChange={(e) => setArchive(e.target.value === 'archived')}>
        <option value="active">Available routines</option><option value="archived">Archived routines</option>
      </select></label>}
      {!todayOnly && dashboard && !options.length && <p>{archive ? 'No archived routines.' : 'No routines yet.'}</p>}
      <ul className="habit-items">
        {options.map((row) => {
          const { routine, run, scheduled } = row;
          const alreadyActive = active?.routineId === routine.id;
          const canStart = !routine.archivedAt && !alreadyActive && !run && (scheduled || routine.activation.kind === 'manual');
          const next = nextRoutineDate(routine, now, Boolean(run));
          const unknown = routine.steps.filter(({ estimatedSeconds }) => !estimatedSeconds).length;
          const estimate = routine.steps.reduce((seconds, step) => seconds + (step.estimatedSeconds ?? 0), 0);
          const color = /^#[0-9a-f]{6}$/i.test(routine.color ?? '') ? routine.color : undefined;
          return <li className="habit-panel" key={routine.id} id={'routine-definition-' + routine.id} tabIndex={-1}>
            <h3 className="habit-name"><span aria-hidden="true" style={{ borderColor: color }}>{routine.icon || '✓'}</span>{routine.name}</h3>
            {!todayOnly && routine.description && <p>{routine.description}</p>}
            <p className="habit-muted">{routine.steps.length} steps · {estimate ? 'Estimated ' + duration(estimate) : 'No duration estimates'}
              {unknown > 0 && estimate > 0 ? ' · ' + unknown + ' unestimated' : ''}</p>
            <p>{alreadyActive ? labels[active.status] : run ? labels[run.status] + ' today' :
              routine.archivedAt ? 'Archived' : routine.activation.kind === 'manual' ? 'Starts manually' :
                scheduled ? 'Available today' : 'Next available ' + next + ' · ' + routine.timezone}</p>
            {!todayOnly && run && next && <p className="habit-muted">Next scheduled date {next} · {routine.timezone}</p>}
            <div className="habit-row habit-actions">
              {canStart && <button className="btn btn-primary" disabled={busy} onClick={() => start(row)}>Start</button>}
              {!todayOnly && <>
                <button className="btn btn-secondary" disabled={busy} onClick={() => setOverlay({ kind: 'edit', routine })}>Edit</button>
                <button className="btn btn-secondary" disabled={busy}
                  onClick={() => act({ ...identity(routine), kind: 'duplicate' }, 'Routine duplicated with empty history.')}>Duplicate</button>
                <button className="btn btn-secondary" disabled={busy} onClick={() => act({
                  ...identity(routine), kind: routine.archivedAt ? 'restore' : 'archive',
                }, routine.archivedAt ? 'Routine restored.' : 'Routine archived.')}>{routine.archivedAt ? 'Restore' : 'Archive'}</button>
                <button className="btn btn-secondary" disabled={busy} onClick={() => setOverlay({ kind: 'delete', routine })}>Delete</button>
              </>}
            </div>
          </li>;
        })}
      </ul>
    </>}
    {!todayOnly && tab === 'history' && <RoutineHistory generation={workspaceGeneration} revision={revision} />}
    {overlay?.kind === 'edit' && <RoutineEditor routine={overlay.routine} preset={overlay.preset} habits={dashboard?.habits ?? []} onClose={close}
      save={async (template) => { await submit(overlay.routine ? { ...identity(overlay.routine), kind: 'edit', template } :
        { kind: 'create', template }, overlay.routine ? 'Routine updated.' : 'Routine created.'); }} />}
    {overlay?.kind === 'switch' && <HabitDialog title="Switch routines" submitLabel="End and switch" onClose={close} onSubmit={async () => {
      await submit({ kind: 'start', ...identity(overlay.row.routine), nominalDate: overlay.row.today,
        replace: identity(overlay.previous) }, 'Routine switched.');
    }}><p>End {overlay.previous.template.name} incomplete and start {overlay.row.routine.name}? Recorded steps and habit progress will be kept.</p></HabitDialog>}
    {overlay?.kind === 'delete' && <HabitDialog title="Delete routine" submitLabel="Delete routine" onClose={close} onSubmit={async () => {
      const { deletion } = await submit({ kind: 'delete', ...identity(overlay.routine), confirmed: true }, 'Routine deleted.');
      if (deletion) addToast('Routine deleted.', 'info', () => act({ kind: 'undo-delete', deletion }, 'Routine restored.'));
    }}><p>Delete {overlay.routine.name}? Execution history and habit contributions will be kept. An active run will end incomplete.</p>
      <p>Archive the routine to keep its template with the history.</p></HabitDialog>}
    {overlay?.kind === 'credit' && <HabitDialog title="Record linked habit progress" submitLabel="Complete and record" onClose={close}
      onSubmit={async (fields) => {
        const definition = overlay.offer.definition;
        const measurement = definition.measurement;
        const field = (name: string) => String(fields.get(name) ?? '');
        const value = measurement.kind === 'binary' ? 1 : measurement.kind === 'amount' ?
          parseHabitAmount(field('amount'), measurement.precision) : parseHabitDuration(field('minutes'), field('hours'));
        await stepAction(overlay.run, overlay.step, 'complete', { localDate: overlay.offer.date, version: definition.revision, value });
      }}>
      <p>{overlay.offer.habit.name} · {overlay.offer.date} ({overlay.offer.habit.timezone})</p>
      {overlay.offer.definition.measurement.kind === 'amount' && <label>Amount ({overlay.offer.definition.measurement.unit})
        <input name="amount" inputMode="decimal" required /></label>}
      {overlay.offer.definition.measurement.kind === 'duration' && <div className="management-fields">
        <label>Hours<input name="hours" type="number" min="0" step="1" /></label>
        <label>Minutes<input name="minutes" type="number" min="0" step="1" /></label>
      </div>}
    </HabitDialog>}
  </section>;
}

function ActiveRun({ run, busy, offers, act, onStep, onCredit }: {
  run: RoutineRun; busy: boolean; offers: RoutineDashboard['offers'];
  act: (kind: 'pause' | 'resume' | 'finish' | 'end') => void;
  onStep: (step: RoutineStep, action: 'complete' | 'skip' | 'reopen') => void;
  onCredit: (step: RoutineStep, offer: Exclude<Offer, { reason: string }>) => void;
}) {
  const { workspaceGeneration } = useOrganiser();
  const { sessions, error } = useMeasuredSessions('run', run.id, workspaceGeneration);
  const measuredByStep = useMemo(() => {
    const totals = new Map<string, number>();
    for (const session of sessions ?? []) if (session.owner.kind === 'routine-step') {
      totals.set(session.owner.stepId, (totals.get(session.owner.stepId) ?? 0) + session.durationSeconds);
    }
    return totals;
  }, [sessions]);
  const progress = routineProgress(run);
  const paused = run.status === 'paused';
  return <section className="habit-panel routine-active" id={'routine-active-' + run.routineId} tabIndex={-1} aria-label="Active routine">
    <h3>{run.template.name}</h3>
    <p>{labels[run.status]} · {run.nominalDate} · {progress.completed} of {progress.required} required steps complete</p>
    {error && <p role="alert">{error}</p>}
    <ol className="routine-execution">
      {run.template.steps.map((step) => {
        const result = run.outcomes.find(({ stepId }) => stepId === step.id);
        const offer = step.habitId ? offers[step.habitId] : undefined;
        return <li key={step.id} id={'routine-timer-' + run.id + '-' + step.id} tabIndex={-1}>
          <strong>{step.name}</strong>
          <span className="habit-muted">{' · '}{step.required ? 'Required' : 'Optional'} · {result?.status === 'complete' ? 'Complete' :
            result?.status === 'skipped' ? 'Skipped' : 'Open'}{step.estimatedSeconds ? ' · Estimated ' + duration(step.estimatedSeconds) : ''}</span>
          {result?.contribution && <p className="habit-muted">{result.contribution.habitName} · {formatHabitValue(
            result.contribution.measurement, result.contribution.value)} · {result.contribution.localDate}</p>}
          {offer && 'reason' in offer && !result && <p className="habit-muted">{offer.reason}</p>}
          <MeasuredTimerControls owner={{ kind: 'routine-step', runId: run.id, stepId: step.id }} label={step.name}
            available={!paused && !result && !busy} recorded={measuredByStep.get(step.id) ?? 0} target={step.estimatedSeconds} />
          {!paused && <div className="habit-row habit-actions">
            {result ? <button className="btn btn-secondary" disabled={busy} onClick={() => onStep(step, 'reopen')}>Reopen step</button> : <>
              {offer && !('reason' in offer) && <button className="btn btn-primary" disabled={busy}
                onClick={() => onCredit(step, offer)}>Complete and log habit</button>}
              <button className="btn btn-secondary" disabled={busy} onClick={() => onStep(step, 'complete')}>
                {step.habitId ? 'Complete without habit credit' : 'Complete step'}</button>
              <button className="btn btn-secondary" disabled={busy} onClick={() => onStep(step, 'skip')}>Skip step</button>
            </>}
          </div>}
        </li>;
      })}
    </ol>
    <div className="habit-row habit-actions">
      <button className="btn btn-secondary" disabled={busy} onClick={() => act(paused ? 'resume' : 'pause')}>{paused ? 'Resume' : 'Pause'}</button>
      <button className="btn btn-primary" disabled={busy || progress.completed !== progress.required} onClick={() => act('finish')}>Finish</button>
      <button className="btn btn-secondary" disabled={busy} onClick={() => act('end')}>End incomplete</button>
    </div>
  </section>;
}

function RoutineHistory({ generation, revision }: { generation: string; revision: number }) {
  const today = habitDate(Date.now(), Intl.DateTimeFormat().resolvedOptions().timeZone);
  const [month, setMonth] = useState(today.slice(0, 7) + '-01');
  const [page, setPage] = useState(0);
  const [data, setData] = useState<{ month: string; page: number } & Awaited<ReturnType<typeof readRoutineHistory>>>();
  const [error, setError] = useState('');
  const [expanded, setExpanded] = useState<string | undefined>();
  const next = shiftHabitDate(month, 32).slice(0, 7) + '-01';
  useEffect(() => {
    let current = true;
    void readRoutineHistory(generation, month, shiftHabitDate(next, -1), page).then(
      (result) => { if (current) { setData({ ...result, month, page }); setError(''); } },
      (failure: unknown) => { if (current) setError(failure instanceof Error ? failure.message : 'Could not load routine history.'); });
    return () => { current = false; };
  }, [generation, month, next, page, revision]);
  const visible = data?.month === month && data.page === page ? data : undefined;
  return <section className="routine-history" id="routine-execution-history" tabIndex={-1} aria-label="Execution history">
    <div className="habit-row">
      <button className="btn btn-secondary" onClick={() => { setPage(0); setMonth(shiftHabitDate(month, -1).slice(0, 7) + '-01'); }}>Previous month</button>
      <label>Month <input type="month" value={month.slice(0, 7)} max={today.slice(0, 7)}
        onChange={(e) => { if (e.target.value) { setPage(0); setMonth(e.target.value + '-01'); } }} /></label>
      <button className="btn btn-secondary" disabled={next > today} onClick={() => { setPage(0); setMonth(next); }}>Next month</button>
    </div>
    {error && <p role="alert">{error}</p>}
    {!visible && !error && <p role="status">Loading executions…</p>}
    {visible && !visible.history.length && <p>No executions this month.</p>}
    <ul className="habit-items">
      {visible?.history.map((run) => {
        const progress = routineProgress(run);
        return <li className="habit-panel" key={run.id}>
          <details onToggle={(event) => {
            const open = event.currentTarget.open;
            setExpanded((current) => open ? run.id : current === run.id ? undefined : current);
          }}>
            <summary>{run.template.name} · {run.nominalDate} · {labels[run.status]} · {progress.completed} of {progress.required} required</summary>
            <p>Started {dateTime(run.startedAt)}{run.endedAt ? ' · Ended ' + dateTime(run.endedAt) : ''}</p>
            <ol className="routine-execution">
              {run.template.steps.map((step) => {
                const outcome = run.outcomes.find(({ stepId }) => stepId === step.id);
                const contribution = outcome?.contribution;
                return <li key={step.id}>{step.name} · {step.required ? 'Required' : 'Optional'} · {outcome?.status === 'complete' ? 'Complete' :
                  outcome?.status === 'skipped' ? 'Skipped' : 'Incomplete'} · {step.estimatedSeconds ? 'Estimated ' + duration(step.estimatedSeconds) : 'No estimate'}
                  {contribution && <p className="habit-muted">{contribution.habitName} · {formatHabitValue(contribution.measurement, contribution.value)} · {contribution.localDate}</p>}</li>;
              })}
            </ol>
            {expanded === run.id && <RoutineMeasuredHistory run={run} generation={generation} />}
          </details>
        </li>;
      })}
    </ul>
    {(page > 0 || visible?.more) && <div className="habit-row">
      <button className="btn btn-secondary" disabled={!page} onClick={() => setPage(page - 1)}>Newer runs</button>
      <button className="btn btn-secondary" disabled={!visible?.more} onClick={() => setPage(page + 1)}>Older runs</button>
    </div>}
  </section>;
}

function RoutineMeasuredHistory({ run, generation }: { run: RoutineRun; generation: string }) {
  const { sessions, error } = useMeasuredSessions('run', run.id, generation);
  if (error) return <p role="alert">{error}</p>;
  if (!sessions) return <p role="status">Loading measured sessions…</p>;
  if (!sessions.length) return <p className="habit-muted">No measured sessions.</p>;
  return <section aria-label="Measured routine history"><h4>Measured sessions</h4><ul>
    {sessions.map((session) => <li key={session.id}>{session.label} · {duration(session.durationSeconds)} actual · {dateTime(session.startTime)}
      {session.targetSeconds !== undefined && ' · Step estimate ' + duration(session.targetSeconds)}
      {session.credits.length > 0 && ' · ' + duration(session.credits.reduce((sum, credit) => sum + credit.seconds, 0)) + ' credited to the linked habit'}</li>)}
  </ul></section>;
}

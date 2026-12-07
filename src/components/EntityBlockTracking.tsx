import { useEffect, useId, useMemo, useState } from 'react';
import { useOrganiser } from '../context/useOrganiser';
import { writeRoutine } from '../services/routines';
import type { PlanningEntities } from '../services/planningEntities';
import type { TimeBlock } from '../types/index.ts';
import type { MeasuredOwner, MeasuredSession } from '../types/measuredTime.ts';
import { focusTimerEnd } from '../utils/focusWorkflow';
import { habitDate, habitQualification } from '../utils/habitSchedule';
import { measuredBlockTime } from '../utils/plannerTracking';
import { scheduledRoutine } from '../utils/routineSchedule';
import { formatDurationSeconds, sameTimerOwner, timerSegmentId } from '../utils/timerUtils';
import { timeBlockTitle } from '../utils/timeBlocks';
import { useModalFocus } from '../utils/useModalFocus';
import { usePlannerEntities } from '../utils/usePlannerEntities';

const empty: MeasuredSession[] = [];

export function EntityBlockTracking({ block, entities, sessions = empty, onClose }: {
  block: TimeBlock; entities?: PlanningEntities; sessions?: MeasuredSession[]; onClose: () => void;
}) {
  const { activeTimer, focusWorkflow, workspaceGeneration, startMeasuredTimer, openMeasuredFocus, openPlannerEntity,
    pauseTimer, resumeTimer, stopTimer } = useOrganiser();
  const id = useId();
  const modal = useModalFocus({ isOpen: true, onClose });
  const [now, setNow] = useState(Date.now);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const link = block.association;
  const habit = link?.kind === 'habit' ? entities?.habits.find(({ id }) => id === link.id) : undefined;
  const liveDate = habit ? habitDate(now, habit.timezone) : undefined;
  const { entities: currentHabits } = usePlannerEntities(workspaceGeneration, liveDate !== block.localDate ? liveDate : undefined);
  const todayHabit = liveDate === block.localDate ? habit : currentHabits?.habits.find(({ id }) => id === habit?.id);
  const routine = link?.kind === 'routine' ? entities?.routines.find(({ id }) => id === link.id) : undefined;
  const currentRun = entities?.activeRun;
  const run = routine && currentRun?.routineId === routine.id ? currentRun : undefined;
  const localDate = routine ? habitDate(now, routine.timezone) : undefined;
  const active = activeTimer?.owner && activeTimer.blockId === block.id ? activeTimer : null;
  const running = active?.isRunning;
  useEffect(() => {
    if (!running) return;
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [running]);
  const final = useMemo(() => measuredBlockTime(block, sessions, null, 0), [block, sessions]);
  const live = active && !sessions.some(({ id }) => id === timerSegmentId(active))
    ? measuredBlockTime(block, empty, active, focusTimerEnd(focusWorkflow, active, Date.now())) : null;
  const elapsed = final.finalized + (live?.live ?? 0);
  async function act(operation: () => Promise<void>) {
    if (busy) return;
    setBusy(true);
    setError('');
    try { await operation(); }
    catch (failure) { setError(failure instanceof Error ? failure.message : 'Could not update the block.'); }
    finally { setBusy(false); }
  }
  function controls(owner: MeasuredOwner, label: string) {
    const owned = active?.owner && sameTimerOwner(active.owner, owner) ? active : null;
    return <div className="planner-actions" role="group" aria-label={'Block timing for ' + label}>
      <button type="button" className="btn btn-secondary" disabled={busy || !!owned?.pausedByRoutine}
        onClick={() => void act(() => owned ? owned.isRunning ? pauseTimer(owned) : resumeTimer(owned) : startMeasuredTimer(owner, block))}>
        {owned ? owned.isRunning ? 'Pause block timer' : 'Resume block timer' : 'Start block timer'}
      </button>
      <button type="button" className="btn btn-secondary" disabled={busy} onClick={() => void act(() => openMeasuredFocus(owner, block))}>Open block Focus</button>
    </div>;
  }
  return <div className="modal-overlay" onClick={onClose}>
    <div className="modal-card planner-tracking" role="dialog" aria-modal="true" aria-labelledby={id} ref={modal} onClick={(event) => event.stopPropagation()}>
      <div className="planner-row"><h2 id={id}>{timeBlockTitle(block, undefined, habit?.name ?? routine?.name)} · Tracking</h2>
        <button type="button" className="btn btn-secondary" onClick={onClose}>Close tracking</button>
      </div>
      {error && <p role="alert">{error}</p>}
      {link?.kind === 'habit' && <div>
        <p>Habit · {todayHabit?.archivedAt ? 'Archived' : todayHabit?.eligible && todayHabit.measurement &&
          habitQualification(todayHabit.measurement, todayHabit.progress).qualifies ? 'Qualified today' : todayHabit?.eligible ? 'Eligible today' : 'Unavailable today'}</p>
        {habit && <button className="btn btn-secondary" type="button" onClick={() => { openPlannerEntity(link); onClose(); }}>Open habit details and logging</button>}
        {todayHabit?.eligible && todayHabit.measurement?.kind === 'duration' && controls({ kind: 'habit', habitId: link.id }, todayHabit.name)}
      </div>}
      {link?.kind === 'routine' && <div>
        <p>Routine · {routine?.archivedAt ? 'Archived' : run ? run.status === 'paused' ? 'Paused' : 'Running' :
          routine?.plannedRun?.status === 'complete' ? 'Completed on the planned date' : 'Ready'}</p>
        {routine && <div className="planner-actions">
          <button className="btn btn-secondary" type="button" onClick={() => { openPlannerEntity(link); onClose(); }}>Open routine details</button>
          {!routine.archivedAt && localDate && (routine.activation.kind === 'manual' || scheduledRoutine(routine.activation, localDate)) && !run &&
            !(routine.plannedRun?.nominalDate === localDate) &&
            <button className="btn btn-primary" type="button" disabled={busy} onClick={() => void act(async () => {
              if (currentRun && !window.confirm('End the current routine incomplete and start this routine?')) return;
              await writeRoutine(workspaceGeneration, { kind: 'start', id: routine.id, revision: routine.revision, nominalDate: localDate,
                block, replace: currentRun ? { id: currentRun.id, revision: currentRun.revision } : undefined });
            })}>Start routine from block</button>}
          {run?.status === 'paused' && <button className="btn btn-primary" type="button" disabled={busy} onClick={() => void act(async () => {
            await writeRoutine(workspaceGeneration, { kind: 'resume', id: run.id, revision: run.revision });
          })}>Resume routine</button>}
        </div>}
        {run?.status === 'running' && <ul className="goal-link-list">
          {run.template.steps.filter((step) => !run.outcomes.some(({ stepId }) => stepId === step.id)).map((step) =>
            <li key={step.id}><strong>{step.name}</strong>{controls({ kind: 'routine-step', runId: run.id, stepId: step.id }, step.name)}</li>)}
        </ul>}
      </div>}
      {!link && block.detachedAssociation && <p>Detached from {block.detachedAssociation.kind}. Previous recorded work is retained.</p>}
      {active && <button className="btn btn-secondary" type="button" disabled={busy}
        onClick={() => void act(() => stopTimer(active))}>Stop block timer</button>}
      <dl className="planner-tracking-metrics" aria-live="off">
        <div><dt>Planned</dt><dd>{formatDurationSeconds(final.planned)}</dd></div>
        <div><dt>Finalized measured time</dt><dd>{formatDurationSeconds(final.finalized)}</dd></div>
        <div><dt>Running time</dt><dd>{formatDurationSeconds(live?.live ?? 0)}</dd></div>
        <div><dt>Actual across dates</dt><dd>{formatDurationSeconds(elapsed)}</dd></div>
        <div><dt>Measured on planner date</dt><dd>{formatDurationSeconds(final.onDate + (live?.onDate ?? 0))}</dd></div>
        <div><dt>Remaining planned</dt><dd>{formatDurationSeconds(Math.max(0, final.planned - elapsed))}</dd></div>
        <div><dt>Overtime</dt><dd>{formatDurationSeconds(Math.max(0, elapsed - final.planned))}</dd></div>
      </dl>
      <p className="planner-help">Date totals use the planner’s local day. Habit credit and routine occurrences use their own timezones.</p>
      {!!sessions.length && <details><summary>Measured history</summary><ul className="goal-link-list">
        {sessions.map((session) => <li key={session.id}>{session.context ? session.context + ' / ' : ''}{session.label} · {formatDurationSeconds(session.durationSeconds)}</li>)}
      </ul></details>}
    </div>
  </div>;
}

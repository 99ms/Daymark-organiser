import { indexTrackedSessions, taskTimeMetrics } from '../utils/plannerTracking';
import React, { useEffect, useMemo, useState } from 'react';
import { ArrowLeft, CheckCircle2, Pause, Play, RotateCcw, Square } from 'lucide-react';
import { useOrganiser } from '../context/useOrganiser';
import type { FocusCommand } from '../utils/focusWorkflow';
import { FOCUS_DURATION, focusTimerEnd, remainingFocusMs } from '../utils/focusWorkflow';
import { formatDurationSeconds } from '../utils/timerUtils';
import { sameTimerOwner, timerOwner } from '../utils/timerUtils';

const notices = {
  'work-complete': 'Work phase complete. Start a break when you are ready.',
  'break-complete': 'Break complete. Ready for the next work phase.',
  interrupted: 'The selected timer changed. This Focus session ended.',
  'task-unavailable': 'The selected task is no longer available.',
  'owner-unavailable': 'The selected habit or routine step is unavailable.',
};

export const FocusView: React.FC = () => {
  const { tasks, timeBlocks, focusWorkflow, activeTimer, updateFocus, setCurrentView, toggleCompleteTask } = useOrganiser();
  const [now, setNow] = useState(Date.now);
  const [busy, setBusy] = useState(false);
  const eligible = useMemo(() => tasks.filter((task) => !task.completed && !task.archived && !task.recurrenceSkipped), [tasks]);
  const selectedId = focusWorkflow?.taskId;
  const selected = useMemo(() => eligible.find((task) => task.id === selectedId), [eligible, selectedId]);
  const history = useMemo(() => indexTrackedSessions(selected), [selected]);
  const block = timeBlocks.find(({ id }) => id === (focusWorkflow?.blockId ?? focusWorkflow?.timer?.blockId));
  const phase = focusWorkflow?.phase ?? 'work';
  const status = focusWorkflow?.status ?? 'ready';

  const trackingSelectedTask = !!selected && activeTimer?.taskId === selected.id && activeTimer.isRunning;

  useEffect(() => {
    setNow(Date.now());
    if (status !== 'running' && !trackingSelectedTask) return;
    const refresh = window.setInterval(() => setNow(Date.now()), 250);
    return () => window.clearInterval(refresh);
  }, [status, focusWorkflow?.deadline, trackingSelectedTask]);

  const remaining = focusWorkflow ? remainingFocusMs(focusWorkflow, now) : FOCUS_DURATION.work;
  const tracked = selected && taskTimeMetrics(selected, activeTimer,
    activeTimer ? focusTimerEnd(focusWorkflow, activeTimer, now) : now, history);
  const elapsed = tracked ? tracked.finalized + tracked.live : 0;
  const measured = focusWorkflow?.measured;
  const breakBlocked = phase === 'break' && !!activeTimer?.isRunning &&
    (measured ? sameTimerOwner(timerOwner(activeTimer), measured.owner) : !!selected && activeTimer.taskId === selected.id);

  const act = async (command: FocusCommand) => {
    if (busy) return;
    setBusy(true);
    try {
      await updateFocus(command);
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="focus-view" aria-label="Focus Mode">
      <button onClick={() => setCurrentView('day')} className="btn btn-secondary">
        <ArrowLeft size={16} aria-hidden="true" /> Back to Planner
      </button>
      <div className="focus-card">
        <h1>{phase === 'work' ? 'Focus Work Session' : 'Rest Break'}</h1>
        <div className="focus-countdown" role="timer" aria-live="off" aria-label="Time remaining">
          {formatDurationSeconds(Math.ceil(remaining / 1000))}
        </div>
        <p role="status">
          {focusWorkflow?.notice ? notices[focusWorkflow.notice]
            : status === 'running' ? 'Running' : status === 'paused' ? 'Paused' : 'Ready'}
        </p>
        <label className="focus-task">
          Focus owner
          <select value={measured ? 'measured-owner' : selected?.id ?? ''} disabled={busy || status !== 'ready'}
            onChange={(event) => void act({ type: 'select', taskId: event.target.value || null })}>
            <option value="">No task (standalone)</option>
            {measured && <option value="measured-owner">{[measured.context, measured.label].filter(Boolean).join(' / ')}</option>}
            {eligible.map((task) => <option key={task.id} value={task.id}>{task.title}</option>)}
          </select>
        </label>
        {block && (selected || measured) && <p>Planned block: {block.title || selected?.title || measured?.context || measured?.label}</p>}
        {selected?.description && <p>{selected.description}</p>}
        {selected && <p>Tracked task time: {formatDurationSeconds(elapsed)}</p>}
        {breakBlocked && <p>Pause or stop the selected timer before starting the break.</p>}
        <div className="focus-actions">
          <button type="button" className="btn btn-secondary" disabled={busy}
            onClick={() => void act({ type: 'preset', phase: 'work' })}>25 min work</button>
          <button type="button" className="btn btn-secondary" disabled={busy}
            onClick={() => void act({ type: 'preset', phase: 'break' })}>5 min break</button>
        </div>
        <div className="focus-actions">
          <button type="button" className="btn btn-primary" disabled={busy || (breakBlocked && status !== 'running')}
            onClick={() => void act({ type: status === 'running' ? 'pause' : 'start' })}>
            {status === 'running' ? <Pause size={16} aria-hidden="true" /> : <Play size={16} aria-hidden="true" />}
            {status === 'running' ? 'Pause' : status === 'paused' ? 'Resume' : 'Start'}
          </button>
          <button type="button" className="btn btn-secondary" disabled={busy || status === 'ready'}
            onClick={() => void act({ type: 'stop' })}><Square size={16} aria-hidden="true" /> Stop</button>
          <button type="button" className="btn btn-secondary" disabled={busy}
            onClick={() => void act({ type: 'reset' })}><RotateCcw size={16} aria-hidden="true" /> Reset countdown</button>
        </div>
        {selected && (
          <button type="button" className="btn btn-secondary" disabled={busy}
            onClick={() => void toggleCompleteTask(selected.id)}>
            <CheckCircle2 size={16} aria-hidden="true" /> Mark Task Completed
          </button>
        )}
      </div>
    </section>
  );
};

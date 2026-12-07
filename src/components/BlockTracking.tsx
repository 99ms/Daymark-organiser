import { useEffect, useId, useMemo, useState } from 'react';
import type { Task, TimeBlock } from '../types';
import { useOrganiser } from '../context/useOrganiser';
import { useModalFocus } from '../utils/useModalFocus';
import { blockTimeMetrics, indexTrackedSessions, taskTimeMetrics } from '../utils/plannerTracking';
import { focusTimerEnd } from '../utils/focusWorkflow';
import { formatDurationSeconds } from '../utils/timerUtils';
import { timeBlockTitle } from '../utils/timeBlocks';

interface Props {
  block: TimeBlock;
  task?: Task;
  priorMeasured?: number;
  onClose: () => void;
  onEditTask: (task: Task) => void;
}

export function BlockTracking({ block, task, priorMeasured, onClose, onEditTask }: Props) {
  const { activeTimer, focusWorkflow, startBlockTimer, openBlockFocus, pauseTimer, resumeTimer, stopTimer } = useOrganiser();
  const id = useId();
  const modal = useModalFocus({ isOpen: true, onClose });
  const [now, setNow] = useState(Date.now);
  const [busy, setBusy] = useState(false);
  const active = activeTimer?.blockId === block.id && activeTimer.taskId === task?.id ? activeTimer : null;
  const running = active?.isRunning ?? false;
  const refresh = running || (activeTimer?.isRunning && activeTimer.taskId === task?.id);
  useEffect(() => {
    if (!refresh) return;
    const id = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [refresh]);
  const effectiveNow = activeTimer ? focusTimerEnd(focusWorkflow, activeTimer, Date.now()) : now;
  const history = useMemo(() => indexTrackedSessions(task), [task]);
  const metrics = blockTimeMetrics(block, task, activeTimer, effectiveNow, history);
  const totals = task ? taskTimeMetrics(task, activeTimer, effectiveNow, history) : null;
  const eligible = block.type === 'task' && block.taskId === task?.id && !!task &&
    !task.completed && !task.archived && !task.recurrenceSkipped;
  const title = timeBlockTitle(block, task);
  const show = (value: number | null) => value === null ? 'Unknown' : formatDurationSeconds(value);
  async function act(operation: () => Promise<void>) {
    if (busy) return;
    setBusy(true);
    try { await operation(); }
    finally { setBusy(false); }
  }
  return <div className="modal-overlay" onClick={onClose}>
    <div className="modal-card planner-tracking" role="dialog" aria-modal="true" aria-labelledby={id} ref={modal}
      onClick={(event) => event.stopPropagation()}>
      <div className="planner-row"><h2 id={id}>{title} · Tracking</h2>
        <button type="button" className="btn btn-secondary" onClick={onClose}>Close tracking</button>
      </div>
      <p>{active ? running ? 'Running for this block' : 'Paused for this block' : 'Ready'}</p>
      <div className="planner-actions">
        {eligible && !active && <button type="button" className="btn btn-primary" disabled={busy} onClick={() => void act(() => startBlockTimer(block))}>Start block timer</button>}
        {active && <button type="button" className="btn btn-secondary" disabled={busy} onClick={() =>
          void act(() => running ? pauseTimer(active) : resumeTimer(active))}>{running ? 'Pause block timer' : 'Resume block timer'}</button>}
        {active && <button type="button" className="btn btn-secondary" disabled={busy} onClick={() => void act(() => stopTimer(active))}>Stop block timer</button>}
        {eligible && <button type="button" className="btn btn-secondary" disabled={busy} onClick={() => void act(() => openBlockFocus(block))}>Open Focus Mode</button>}
        {task && <button type="button" className="btn btn-secondary" onClick={() => { onClose(); onEditTask(task); }}>Open linked task</button>}
      </div>
      <dl className="planner-tracking-metrics" aria-live="off">
        <div><dt>Planned block</dt><dd>{show(metrics.planned)}</dd></div>
        <div><dt>Finalized block time</dt><dd>{show(metrics.finalized)}</dd></div>
        <div><dt>Live block time</dt><dd>{show(metrics.live)}</dd></div>
        <div><dt>Actual block time</dt><dd>{show(metrics.actual)}</dd></div>
        <div><dt>Remaining planned</dt><dd>{show(metrics.remaining)}</dd></div>
        <div><dt>Actual minus planned</dt><dd>{metrics.difference < 0 ? '−' : '+'}{show(Math.abs(metrics.difference))}</dd></div>
        <div><dt>Recorded overtime</dt><dd>{show(metrics.overtime)}</dd></div>
      </dl>
      {!!priorMeasured && <p className="planner-help">Recorded habit or routine time from a prior link: {show(priorMeasured)}</p>}
      {totals && <details><summary>Task totals</summary>
        <dl className="planner-tracking-metrics" aria-live="off">
          <div><dt>Estimate</dt><dd>{show(totals.estimated)}</dd></div>
          <div><dt>Finalized task time</dt><dd>{show(totals.finalized)}</dd></div>
          <div><dt>Live task time</dt><dd>{show(totals.live)}</dd></div>
          <div><dt>Estimated effort remaining</dt><dd>{show(totals.remaining)}</dd></div>
        </dl>
      </details>}
    </div>
  </div>;
}

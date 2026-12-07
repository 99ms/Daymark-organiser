import { useEffect, useState } from 'react';
import { useOrganiser } from '../context/useOrganiser';
import type { MeasuredOwner } from '../types/measuredTime.ts';
import { focusTimerEnd } from '../utils/focusWorkflow';
import { formatDurationSeconds, sameTimerOwner } from '../utils/timerUtils';

export function MeasuredTimerControls({ owner, label, available = true, recorded, target }: {
  owner: MeasuredOwner; label: string; available?: boolean; recorded?: number; target?: number;
}) {
  const { activeTimer, focusWorkflow, startMeasuredTimer, pauseTimer, resumeTimer, stopTimer, openMeasuredFocus } = useOrganiser();
  const active = activeTimer?.owner && sameTimerOwner(owner, activeTimer.owner) ? activeTimer : null;
  const running = !!active?.isRunning;
  const [, tick] = useState(0);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!running) return;
    const timer = window.setInterval(() => tick((revision) => revision + 1), 1000);
    return () => window.clearInterval(timer);
  }, [running]);
  async function act(operation: () => Promise<void>) {
    if (busy) return;
    setBusy(true);
    try { await operation(); } finally { setBusy(false); }
  }
  if (!available && !active && recorded === undefined) return null;
  const live = running && active ? Math.max(0, Math.floor((focusTimerEnd(focusWorkflow, active, Date.now()) -
    Date.parse(active.startTime)) / 1000)) : 0;
  const total = (recorded ?? 0) + (owner.kind === 'routine-step' ? live : 0);
  const progress = target === undefined ? '' : total < target ? formatDurationSeconds(target - total) + ' remaining' :
    total > target ? formatDurationSeconds(total - target) + ' over ' + (owner.kind === 'habit' ? 'target' : 'estimate') :
      owner.kind === 'habit' ? 'Target reached' : 'Estimate reached';
  return <div className="habit-row measured-controls" role="group" aria-label={'Timer for ' + label}>
    {recorded !== undefined && <span>{owner.kind === 'habit' ? 'Logged ' : 'Actual '}{formatDurationSeconds(total)}
      {target !== undefined && <> · {owner.kind === 'habit' ? 'Target' : 'Estimate'} {formatDurationSeconds(target)} · {progress}</>}</span>}
    {active && <span aria-live="off">{running ? 'Running' : 'Paused'} · {formatDurationSeconds(live + (active.trackedSeconds ?? 0))} in this timer</span>}
    {available || running ? <button className="btn btn-secondary" type="button" disabled={busy}
      aria-label={(active ? running ? 'Pause timer for ' : 'Resume timer for ' : 'Start timer for ') + label}
      onClick={() => void act(() => active ? running ? pauseTimer(active) : resumeTimer(active) : startMeasuredTimer(owner))}>
      {active ? (running ? 'Pause timer' : 'Resume timer') : 'Start timer'}
    </button> : null}
    {active && <button className="btn btn-secondary" type="button" disabled={busy}
      aria-label={'Stop timer for ' + label} onClick={() => void act(() => stopTimer(active))}>Stop timer</button>}
    {available && <button className="btn btn-secondary" type="button" disabled={busy}
      aria-label={'Open Focus for ' + label} onClick={() => void act(() => openMeasuredFocus(owner))}>Open Focus</button>}
  </div>;
}

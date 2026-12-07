import type { ActiveTimerState } from '../types';
import type { MeasuredTarget } from '../types/measuredTime.ts';
import { sameTimerOwner, timerOwner, timerSegmentId } from './timerUtils.ts';

export type FocusPhase = 'work' | 'break';

export interface FocusWorkflow {
  revision: string;
  taskId: string | null;
  measured?: MeasuredTarget;
  blockId?: string;
  blockRevision?: string;
  phase: FocusPhase;
  status: 'ready' | 'running' | 'paused';
  remainingMs: number;
  deadline: number | null;
  timer: ActiveTimerState | null;
  notice?: 'work-complete' | 'break-complete' | 'interrupted' | 'task-unavailable' | 'owner-unavailable';
}

export type FocusCommand =
  | { type: 'select'; taskId: string | null; blockId?: string; blockRevision?: string }
  | { type: 'select-measured'; owner: MeasuredTarget['owner']; blockId?: string; blockRevision?: string }
  | { type: 'preset'; phase: FocusPhase }
  | { type: 'start'; expectedTimer?: ActiveTimerState | null; confirmAttribution?: boolean }
  | { type: 'pause' | 'stop' | 'reset' };

export const FOCUS_DURATION = { work: 25 * 60_000, break: 5 * 60_000 };

export function readyFocus(taskId: string | null = null, phase: FocusPhase = 'work', notice?: FocusWorkflow['notice']): FocusWorkflow {
  return { revision: crypto.randomUUID(), taskId, phase, status: 'ready',
    remainingMs: FOCUS_DURATION[phase], deadline: null, timer: null, notice };
}

export function matchesFocusTimer(current: ActiveTimerState | null, expected: ActiveTimerState | null): boolean {
  return !!current && !!expected && sameTimerOwner(timerOwner(current), timerOwner(expected)) && current.isRunning === expected.isRunning
    && timerSegmentId(current) === timerSegmentId(expected);
}

export function remainingFocusMs(workflow: FocusWorkflow, now: number): number {
  return workflow.deadline === null ? workflow.remainingMs : Math.max(0, workflow.deadline - now);
}

/** A validated logical boundary for this exact running segment. */
export function focusTimerEnd(workflow: FocusWorkflow | null, timer: ActiveTimerState, now: number): number {
  const deadline = workflow?.deadline;
  return workflow?.phase === 'work' && matchesFocusTimer(timer, workflow.timer) &&
    typeof deadline === 'number' && Number.isFinite(deadline)
    ? Math.min(now, Math.max(Date.parse(timer.startTime), deadline)) : now;
}

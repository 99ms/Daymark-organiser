import type { StoreNames, IDBPTransaction } from 'idb';
import { assertWorkspaceGeneration, getDB, INITIAL_GENERATION, type OrganiserDB } from './db.ts';
import type { ActiveTimerState, MeasuredTimer } from '../types/index.ts';
import type { MeasuredOwner, MeasuredTarget } from '../types/measuredTime.ts';
import { habitDate, habitDayEligibility, resolveHabitVersion } from '../utils/habitSchedule.ts';
import { allocateMeasuredHabit, measuredDayParts, measuredSegment } from '../utils/measuredTime.ts';
import { focusTimerEnd, matchesFocusTimer, readyFocus, remainingFocusMs } from '../utils/focusWorkflow.ts';
import { createFinalizedSession, parseActiveTimerState } from '../utils/timerUtils.ts';

export const measuredTimerStores = ['settings', 'habits', 'habitVersions', 'habitPauses', 'habitEntries',
  'habitCredits', 'routineRuns', 'measuredSessions'] as const;

type MeasuredTx<Mode extends 'readonly' | 'readwrite'> =
  Pick<IDBPTransaction<OrganiserDB, ArrayLike<StoreNames<OrganiserDB>>, Mode>, 'objectStore'>;

async function habitTarget(tx: MeasuredTx<'readonly' | 'readwrite'>, habitId: string, now: number) {
  const habit = await tx.objectStore('habits').get(habitId);
  if (!habit) return undefined;
  const date = habitDate(now, habit.timezone);
  const [versions, pauses, entry] = await Promise.all([
    tx.objectStore('habitVersions').index('by-habit').getAll(habitId),
    tx.objectStore('habitPauses').index('by-habit').getAll(habitId),
    tx.objectStore('habitEntries').get([habitId, date]),
  ]);
  const version = resolveHabitVersion(versions, date);
  if (version?.measurement.kind !== 'duration') return undefined;
  return { name: habit.name, seconds: version.measurement.targetSeconds, archived: !!habit.archivedAt,
    eligible: !habit.archivedAt && !entry?.skipped && habitDayEligibility(habit, version, pauses, date) === 'eligible' };
}

export async function resolveMeasuredTarget(tx: MeasuredTx<'readonly' | 'readwrite'>, owner: MeasuredOwner, now: number): Promise<MeasuredTarget | undefined> {
  if (owner.kind === 'habit') {
    const habit = await habitTarget(tx, owner.habitId, now);
    return habit?.eligible ? { owner, label: habit.name, habitId: owner.habitId, targetSeconds: habit.seconds } : undefined;
  }
  const run = await tx.objectStore('routineRuns').get(owner.runId);
  const step = run?.template.steps.find(({ id }) => id === owner.stepId);
  if (!step || !run?.activeKey || run.outcomes.some(({ stepId }) => stepId === step.id)) return undefined;
  const habit = step.habitId ? await habitTarget(tx, step.habitId, now) : undefined;
  return { owner, label: step.name, context: run.template.name, targetSeconds: step.estimatedSeconds,
    habitId: habit && !habit.archived ? step.habitId : undefined };
}

export async function canRunMeasured(tx: MeasuredTx<'readonly' | 'readwrite'>, owner: MeasuredOwner, now: number) {
  if (owner.kind === 'routine-step' && (await tx.objectStore('routineRuns').get(owner.runId))?.status !== 'running') return false;
  return !!await resolveMeasuredTarget(tx, owner, now);
}

export async function validateMeasuredBlock(tx: MeasuredTx<'readonly' | 'readwrite'>, owner: MeasuredOwner, id: string, revision?: string) {
  const block = await tx.objectStore('timeBlocks').get(id);
  const link = block?.association;
  const run = owner.kind === 'routine-step' ? await tx.objectStore('routineRuns').get(owner.runId) : undefined;
  if (!block || block.deleted || (revision !== undefined && revision !== block.revision) ||
    (owner.kind === 'habit' ? link?.kind !== 'habit' || link.id !== owner.habitId :
      !run || link?.kind !== 'routine' || link.id !== run.routineId)) {
    throw new Error('This block changed or is unavailable for tracking.');
  }
}

export async function settleMeasuredTimer(tx: MeasuredTx<'readwrite'>, timer: MeasuredTimer, now: number) {
  const session = measuredSegment(timer, now);
  const sessions = tx.objectStore('measuredSessions');
  if (!session || await sessions.get(session.id)) return;
  const habit = session.habitId ? await tx.objectStore('habits').get(session.habitId) : undefined;
  if (!habit) { await sessions.add(session); return; }
  const entries = tx.objectStore('habitEntries');
  const [versions, pauses, existing] = await Promise.all([
    tx.objectStore('habitVersions').index('by-habit').getAll(habit.id),
    tx.objectStore('habitPauses').index('by-habit').getAll(habit.id),
    Promise.all(measuredDayParts(session.startTime, session.endTime, habit.timezone)
      .map(({ date }) => entries.get([habit.id, date]))),
  ]);
  const plan = allocateMeasuredHabit(session, habit, versions, pauses,
    new Map(existing.flatMap((entry) => entry ? [[entry.localDate, entry] as const] : [])));
  for (const { credit, entry } of plan.progress) {
    await tx.objectStore('habitCredits').add(credit);
    await entries.put(entry);
  }
  await sessions.add(plan.session);
}

// Settle a due Focus receipt before taking the goal period's source snapshot.
export async function settleExpiredMeasuredFocus(tx: MeasuredTx<'readwrite'>, now: number) {
  const settings = tx.objectStore('settings');
  const [record, focusRecord] = await Promise.all([settings.get('active_task_timer'), settings.get('focus_workflow')]);
  const active = record?.id === 'active_task_timer' ? record.state : null;
  const focus = focusRecord?.id === 'focus_workflow' ? focusRecord.state : null;
  if (!active?.owner || !focus?.measured || focus.phase !== 'work' || focus.status !== 'running' || focus.deadline === null ||
    focus.deadline > now || !matchesFocusTimer(active, focus.timer)) return false;
  await settleMeasuredTimer(tx, active, focus.deadline);
  await settings.delete('active_task_timer');
  await settings.put({ id: 'focus_workflow', state: { ...readyFocus(null, 'break', 'work-complete'),
    measured: focus.measured, blockId: focus.blockId, blockRevision: focus.blockRevision } });
  return true;
}

// Caller has already checked the workspace generation in this transaction.
export async function measuredLifecycle(tx: MeasuredTx<'readwrite'>, match: (target: MeasuredTarget) => boolean,
  action: 'stop' | 'pause-run' | 'resume-run', now: number) {
  const settings = tx.objectStore('settings');
  const record = await settings.get('active_task_timer');
  const active = record?.id === 'active_task_timer' ? parseActiveTimerState(JSON.stringify(record.state)) : null;
  const focusRecord = await settings.get('focus_workflow');
  const focus = focusRecord?.id === 'focus_workflow' ? focusRecord.state : null;
  if (!active?.owner || !match(active)) {
    if (action === 'stop' && focus?.measured && match(focus.measured)) {
      await settings.put({ id: 'focus_workflow', state: readyFocus(null, focus.phase, 'owner-unavailable') });
    }
    return;
  }
  const bound = focus && matchesFocusTimer(active, focus.timer);
  const expired = bound && focus.deadline !== null && focus.deadline <= now;
  if (action === 'pause-run' && !active.isRunning) return;
  if (action === 'resume-run' && !active.pausedByRoutine) return;
  await settleMeasuredTimer(tx, active, focusTimerEnd(focus, active, now));
  let next: ActiveTimerState | null = null;
  if (action !== 'stop' && !expired) {
    next = { ...active, isRunning: action === 'resume-run', pausedByRoutine: action === 'pause-run' ? true : undefined,
      trackedSeconds: (active.trackedSeconds ?? 0) + (createFinalizedSession(active, now)?.durationSeconds ?? 0),
      startTime: new Date(now).toISOString(), sessionId: crypto.randomUUID() };
  }
  if (next) await settings.put({ id: 'active_task_timer', state: next });
  else await settings.delete('active_task_timer');
  if (bound) {
    const state = next
      ? { ...focus, revision: crypto.randomUUID(), status: next.isRunning ? 'running' as const : 'paused' as const,
        timer: next, deadline: next.isRunning ? now + focus.remainingMs : null, remainingMs: remainingFocusMs(focus, now) }
      : readyFocus(null, expired ? 'break' : 'work', expired ? 'work-complete' : 'owner-unavailable');
    await settings.put({ id: 'focus_workflow', state });
  } else if (action === 'stop' && focus?.measured && match(focus.measured)) {
    await settings.put({ id: 'focus_workflow', state: readyFocus(null, focus.phase, 'owner-unavailable') });
  }
}

export async function readMeasuredSessions(kind: 'habit' | 'run', id: string, generation: string) {
  const db = await getDB();
  const tx = db.transaction(['settings', 'measuredSessions']);
  const record = await tx.objectStore('settings').get('workspace_generation');
  assertWorkspaceGeneration(record?.id === 'workspace_generation' ? record.generation : INITIAL_GENERATION, generation);
  const records = await tx.objectStore('measuredSessions').index(kind === 'habit' ? 'by-habit' : 'by-run').getAll(id);
  await tx.done;
  return records;
}

export async function readBlockSessions(generation: string, ids: readonly string[]) {
  const db = await getDB();
  const tx = db.transaction(['settings', 'measuredSessions']);
  const record = await tx.objectStore('settings').get('workspace_generation');
  assertWorkspaceGeneration(record?.id === 'workspace_generation' ? record.generation : INITIAL_GENERATION, generation);
  const index = tx.objectStore('measuredSessions').index('by-block');
  const rows = await Promise.all([...new Set(ids)].map((id) => index.getAll(id)));
  await tx.done;
  return rows.flat();
}

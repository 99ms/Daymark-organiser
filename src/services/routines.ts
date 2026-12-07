import type { IDBPDatabase, IDBPTransaction } from 'idb';
import type { HabitCredit, HabitEntry, HabitMeasurement } from '../types/habits.ts';
import type { RoutineDefinition, RoutineRun, RoutineStep, RoutineStepOutcome, RoutineTemplate } from '../types/routines.ts';
import { habitDate, habitDayEligibility, isHabitDate, replayHabitCredits } from '../utils/habitSchedule.ts';
import { routineProgress, routineSlot, scheduledRoutine, settleRoutine } from '../utils/routineSchedule.ts';
import { defaultLockAdapter } from '../utils/timerCoordinator.ts';
import { assertWorkspaceGeneration, finishTransaction, getDB, habitStores, INITIAL_GENERATION,
  notifyWorkspaceChange, requireRevision, routineStores, goalStores, reconcileGoalRecords, detachEntityLinks, restoreEntityLinks,
  type EntityLinkUndo, type OrganiserDB } from './db.ts';
import { validateHabitCredit } from './habitBackup.ts';
import { validateRoutineTemplate } from './routineBackup.ts';
import { measuredLifecycle } from './measuredTimers.ts';
import type { MeasuredTarget } from '../types/measuredTime.ts';

const stores = [...new Set([...routineStores, ...habitStores, ...goalStores, 'timeBlocks'] as const)];
type RoutineTransaction<Mode extends 'readonly' | 'readwrite' = 'readwrite'> =
  IDBPTransaction<OrganiserDB, typeof stores, Mode>;
type RoutineEdit = { id: string; revision: string };
type RoutineDeletion = { token: string; routine: RoutineDefinition; entityLinks: EntityLinkUndo };
type CreditSelection = { localDate: string; version: string; value: number };

export type RoutineOperation =
  | { kind: 'create'; template: RoutineTemplate }
  | ({ kind: 'edit'; template: RoutineTemplate } & RoutineEdit)
  | ({ kind: 'duplicate' } & RoutineEdit)
  | ({ kind: 'archive' | 'restore' } & RoutineEdit)
  | ({ kind: 'delete'; confirmed: true } & RoutineEdit)
  | { kind: 'undo-delete'; deletion: RoutineDeletion }
  | ({ kind: 'start'; replace?: RoutineEdit; nominalDate: string; block?: RoutineEdit } & RoutineEdit)
  | ({ kind: 'pause' | 'resume' | 'finish' | 'end' } & RoutineEdit)
  | ({ kind: 'step'; stepId: string; action: 'complete' | 'skip' | 'reopen'; credit?: CreditSelection } & RoutineEdit);

type RoutineResult = { routine?: RoutineDefinition; run?: RoutineRun; deletion?: RoutineDeletion };

async function checkGeneration(tx: RoutineTransaction<'readonly' | 'readwrite'>, generation: string) {
  const record = await tx.objectStore('settings').get('workspace_generation');
  assertWorkspaceGeneration(record?.id === 'workspace_generation' ? record.generation : INITIAL_GENERATION, generation);
}

function savedTemplate({ name, description, color, icon, timezone, activation, steps }: RoutineTemplate): RoutineTemplate {
  return { name: name.trim(), description, color, icon, timezone, activation,
    steps: steps.map(({ id, name, required, estimatedSeconds, habitId }) => ({ id, name: name.trim(), required, estimatedSeconds, habitId })) };
}

async function creditOffer(tx: RoutineTransaction<'readonly' | 'readwrite'>, habitId: string, timestamp: number) {
  const habit = await tx.objectStore('habits').get(habitId);
  if (!habit) return { reason: 'The linked habit was deleted.' } as const;
  if (habit.archivedAt) return { reason: 'The linked habit is archived.' } as const;
  const date = habitDate(timestamp, habit.timezone);
  const key: [string, string] = [habit.id, date];
  const [version, pauses, entry] = await Promise.all([
    tx.objectStore('habitVersions').openCursor(IDBKeyRange.bound([habit.id], key), 'prev'),
    tx.objectStore('habitPauses').index('by-habit').getAll(habit.id),
    tx.objectStore('habitEntries').get(key),
  ]);
  if (!version) return { reason: 'This date is outside the habit schedule.' } as const;
  const definition = version.value;
  const state = habitDayEligibility(habit, definition, pauses, date);
  if (state === 'paused') return { reason: 'The linked habit is paused for this date.' } as const;
  if (entry?.skipped) return { reason: 'The linked habit was skipped for this date.' } as const;
  if (state !== 'eligible') return { reason: 'The linked habit is outside its schedule today.' } as const;
  return { habit, date, definition, entry };
}

export async function readRoutineDashboard(generation: string, timestamp = Date.now(), database?: IDBPDatabase<OrganiserDB>) {
  const db = database ?? await getDB();
  const tx = db.transaction(stores);
  await checkGeneration(tx, generation);
  const runs = tx.objectStore('routineRuns');
  const [definitions, active, habits] = await Promise.all([
    tx.objectStore('routines').getAll(), runs.index('by-active').get('workspace'), tx.objectStore('habits').getAll(),
  ]);
  const rows = await Promise.all(definitions.sort((a, b) => a.name.localeCompare(b.name)).map(async (routine) => {
    const today = habitDate(timestamp, routine.timezone);
    const scheduled = scheduledRoutine(routine.activation, today);
    return { routine, today, scheduled, run: scheduled ? await runs.index('by-slot').get(routineSlot(routine.id, today)) : undefined };
  }));
  const offers = Object.fromEntries(await Promise.all([...new Set(active?.template.steps.flatMap(({ habitId }) => habitId ? [habitId] : []) ?? [])]
    .map(async (habitId) => [habitId, await creditOffer(tx, habitId, timestamp)] as const)));
  await tx.done;
  return { rows, active, habits, offers };
}

export type RoutineDashboard = Awaited<ReturnType<typeof readRoutineDashboard>>;

export async function readRoutineOverview(generation: string, timestamp = Date.now(), database?: IDBPDatabase<OrganiserDB>) {
  const db = database ?? await getDB();
  const tx = db.transaction(['settings', 'routines', 'routineRuns']);
  const generationRecord = await tx.objectStore('settings').get('workspace_generation');
  assertWorkspaceGeneration(generationRecord?.id === 'workspace_generation' ? generationRecord.generation : INITIAL_GENERATION, generation);
  const runs = tx.objectStore('routineRuns');
  const [definitions, active] = await Promise.all([
    tx.objectStore('routines').getAll(), runs.index('by-active').get('workspace'),
  ]);
  const available = definitions.filter(({ archivedAt }) => !archivedAt);
  const rows = await Promise.all(available.sort((a, b) => a.name.localeCompare(b.name)).flatMap((routine) => {
    const today = habitDate(timestamp, routine.timezone);
    return scheduledRoutine(routine.activation, today)
      ? [runs.index('by-slot').get(routineSlot(routine.id, today)).then((run) => ({ routine, today, run }))]
      : [];
  }));
  await tx.done;
  return { rows, active, zones: [...new Set(available.map(({ timezone }) => timezone))] };
}

export async function readRoutineHistory(generation: string, from: string, through: string, page: number) {
  if (!isHabitDate(from) || !isHabitDate(through) || from > through || !Number.isSafeInteger(page) || page < 0) {
    throw new Error('Invalid routine history range.');
  }
  const db = await getDB();
  const tx = db.transaction(stores);
  await checkGeneration(tx, generation);
  const history: RoutineRun[] = [];
  const size = 25;
  let cursor = await tx.objectStore('routineRuns').index('by-date').openCursor(IDBKeyRange.bound(from, through), 'prev');
  if (cursor && page) cursor = await cursor.advance(page * size);
  while (cursor && history.length < size) {
    history.push(cursor.value);
    cursor = await cursor.continue();
  }
  const more = Boolean(cursor);
  await tx.done;
  return { history, more };
}

export async function writeRoutine(generation: string, operation: RoutineOperation, database?: IDBPDatabase<OrganiserDB>,
  clock: () => number = Date.now): Promise<RoutineResult> {
  const db = database ?? await getDB();
  const result = await defaultLockAdapter.request('daymark_routine_writes', async () => {
    const tx = db.transaction(stores, 'readwrite');
    return finishTransaction(tx, async () => {
      await checkGeneration(tx, generation);
      const now = clock();
      await reconcileGoalRecords(tx, now);
      return applyRoutineOperation(tx, operation, now);
    });
  });
  notifyWorkspaceChange('habits');
  return result;
}

async function applyRoutineOperation(tx: RoutineTransaction, operation: RoutineOperation, timestamp: number): Promise<RoutineResult> {
  const routines = tx.objectStore('routines');
  const runs = tx.objectStore('routineRuns');
  const settings = tx.objectStore('settings');
  const habits = tx.objectStore('habits');
  const now = new Date(timestamp).toISOString();

  if (operation.kind === 'undo-delete') {
    const { routine, token } = operation.deletion;
    const marker = await settings.get('routine_delete_undo');
    if (!marker || marker.id !== 'routine_delete_undo' || marker.token !== token || marker.routineId !== routine.id ||
      timestamp >= marker.expiresAt || await routines.get(routine.id)) throw new Error('This routine deletion can no longer be undone.');
    const steps = await Promise.all(routine.steps.map(async (step) => step.habitId && !await habits.get(step.habitId)
      ? { ...step, habitId: undefined } : step));
    const restored = { ...routine, steps, revision: crypto.randomUUID(), updatedAt: newest(routine.updatedAt, now) };
    await routines.add(restored);
    await restoreEntityLinks(tx, { kind: 'routine', id: routine.id }, operation.deletion.entityLinks, now);
    await settings.delete('routine_delete_undo');
    return { routine: restored };
  }
  if (operation.kind === 'create' || operation.kind === 'edit' || operation.kind === 'duplicate') {
    const current = operation.kind === 'create' ? undefined : requireRevision(await routines.get(operation.id), operation.revision);
    const template = operation.kind === 'duplicate' ? savedTemplate(current!) : operation.template;
    validateRoutineTemplate(template);
    if (current && current.timezone !== template.timezone) throw new Error('A routine keeps its original timezone.');
    for (const step of template.steps) {
      if (!step.habitId) continue;
      const habit = await habits.get(step.habitId);
      const previous = current?.steps.find(({ id }) => id === step.id);
      if (!habit || (habit.archivedAt && previous?.habitId !== step.habitId)) throw new Error('Choose a current habit for this step.');
    }
    const fresh = operation.kind !== 'edit';
    const routine: RoutineDefinition = { ...savedTemplate(template), id: fresh ? crypto.randomUUID() : current!.id,
      revision: crypto.randomUUID(), createdAt: fresh ? now : current!.createdAt, updatedAt: newest(current?.updatedAt, now),
      archivedAt: fresh ? undefined : current!.archivedAt };
    if (fresh) await routines.add(routine); else await routines.put(routine);
    return { routine };
  }
  if (operation.kind === 'start' || operation.kind === 'archive' || operation.kind === 'restore' || operation.kind === 'delete') {
    const routine = requireRevision(await routines.get(operation.id), operation.revision);
    const active = await runs.index('by-active').get('workspace');
    if (operation.kind === 'start') {
      if (routine.archivedAt) throw new Error('Restore this routine before starting it.');
      if (operation.block) {
        const block = await tx.objectStore('timeBlocks').get(operation.block.id);
        if (!block || block.deleted || block.revision !== operation.block.revision ||
          block.association?.kind !== 'routine' || block.association.id !== routine.id) throw new Error('This routine block changed. Reopen it to start.');
      }
      const nominalDate = habitDate(timestamp, routine.timezone);
      if (operation.nominalDate !== nominalDate) throw new Error('The routine date changed. Refresh and start again.');
      const scheduled = routine.activation.kind !== 'manual';
      if (scheduled && !scheduledRoutine(routine.activation, nominalDate)) throw new Error('This routine is not scheduled today.');
      const scheduledKey = scheduled ? routineSlot(routine.id, nominalDate) : undefined;
      if (scheduledKey && await runs.index('by-slot').get(scheduledKey)) throw new Error('Today’s scheduled run already exists.');
      if (active && (!operation.replace || active.id !== operation.replace.id || active.revision !== operation.replace.revision)) {
        throw new Error('A routine is already in progress. Review it before switching.');
      }
      if (!active && operation.replace) throw new Error('The previous routine changed. Refresh and start again.');
      if (active) {
        await measuredLifecycle(tx, (timer) => timer.owner.kind === 'routine-step' && timer.owner.runId === active.id, 'stop', timestamp);
        await runs.put(settleRoutine(active, 'incomplete', newest(active.updatedAt, now)));
      }
      const run: RoutineRun = {
        id: crypto.randomUUID(), revision: crypto.randomUUID(), routineId: routine.id, template: savedTemplate(routine),
        status: 'running', activeKey: 'workspace', scheduledKey, nominalDate, startedAt: now, updatedAt: now, outcomes: [],
      };
      await runs.add(run);
      return { run };
    }
    if (operation.kind === 'delete' && operation.confirmed !== true) throw new Error('Confirm routine deletion.');
    if (operation.kind !== 'restore' && active?.routineId === routine.id) {
      await measuredLifecycle(tx, (timer) => timer.owner.kind === 'routine-step' && timer.owner.runId === active.id, 'stop', timestamp);
      await runs.put(settleRoutine(active, 'incomplete', newest(active.updatedAt, now)));
    }
    if (operation.kind === 'delete') {
      const token = crypto.randomUUID();
      const entityLinks = await detachEntityLinks(tx, { kind: 'routine', id: routine.id }, routine.name, now);
      await settings.put({ id: 'routine_delete_undo', token, routineId: routine.id, expiresAt: timestamp + 30_000 });
      await routines.delete(routine.id);
      return { deletion: { token, routine, entityLinks } };
    }
    const updated = { ...routine, archivedAt: operation.kind === 'archive' ? newest(routine.updatedAt, now) : undefined,
      revision: crypto.randomUUID(), updatedAt: newest(routine.updatedAt, now) };
    await routines.put(updated);
    return { routine: updated };
  }

  const run = requireRevision(await runs.get(operation.id), operation.revision);
  if (run.activeKey !== 'workspace') throw new Error('This run has ended. Refresh the routine controls.');
  const at = newest(run.updatedAt, now);
  const forRun = (timer: MeasuredTarget) =>
    timer.owner.kind === 'routine-step' && timer.owner.runId === run.id;
  if (operation.kind === 'finish' || operation.kind === 'end') {
    const { required, completed } = routineProgress(run);
    if (operation.kind === 'finish' && completed !== required) throw new Error('Complete all required steps before finishing.');
    await measuredLifecycle(tx, forRun, 'stop', timestamp);
    const terminal = settleRoutine(run, operation.kind === 'finish' ? 'complete' : 'incomplete', at);
    await runs.put(terminal);
    return { run: terminal };
  }
  if (operation.kind === 'pause' || operation.kind === 'resume') {
    await measuredLifecycle(tx, forRun, operation.kind === 'pause' ? 'pause-run' : 'resume-run', timestamp);
    const status = operation.kind === 'pause' ? 'paused' : 'running';
    const updated = { ...run, status, revision: crypto.randomUUID(), updatedAt: at } as const;
    await runs.put(updated);
    return { run: updated };
  }
  if (operation.kind !== 'step' || run.status !== 'running') throw new Error('Resume the routine before changing its steps.');
  const step = run.template.steps.find(({ id }) => id === operation.stepId);
  if (!step) throw new Error('This step is absent from the run.');
  if (operation.action !== 'reopen') await measuredLifecycle(tx, (timer) =>
    timer.owner.kind === 'routine-step' && timer.owner.runId === run.id && timer.owner.stepId === step.id, 'stop', timestamp);
  const previous = run.outcomes.find(({ stepId }) => stepId === step.id);
  if (operation.action === 'reopen') {
    if (!previous) throw new Error('This step is already open.');
    if (previous.contribution) await reverseContribution(tx, run, step, previous.contribution, timestamp, now);
  } else if (previous) {
    throw new Error('Reopen this step before changing its outcome.');
  }
  const outcomes = run.outcomes.filter(({ stepId }) => stepId !== step.id);
  if (operation.action !== 'reopen') {
    const outcome: RoutineStepOutcome = { stepId: step.id, status: operation.action === 'complete' ? 'complete' : 'skipped', at };
    if (operation.credit) {
      if (operation.action !== 'complete') throw new Error('Complete the step to record linked progress.');
      outcome.contribution = await addContribution(tx, run, step, operation.credit, timestamp, now);
    }
    outcomes.push(outcome);
  }
  const updated = { ...run, revision: crypto.randomUUID(), updatedAt: at, outcomes };
  await runs.put(updated);
  return { run: updated };
}

function newest(previous: string | undefined, next: string) { return previous && previous > next ? previous : next; }
const creditSource = (run: RoutineRun, step: RoutineStep) =>
  ({ runId: run.id, stepId: step.id, routineName: run.template.name, stepName: step.name });
const sourceKey = (run: RoutineRun, step: RoutineStep, action: 'add' | 'reverse') =>
  'routine:' + action + ':' + run.id + ':' + run.template.steps.findIndex(({ id }) => id === step.id) + ':' + run.revision;

async function addContribution(tx: RoutineTransaction, run: RoutineRun, step: RoutineStep, selection: CreditSelection,
  timestamp: number, now: string) {
  if (!step.habitId) throw new Error('This step has no linked habit.');
  const offer = await creditOffer(tx, step.habitId, timestamp);
  if ('reason' in offer) throw new Error(offer.reason);
  const { habit, definition, date, entry } = offer;
  if (selection.localDate !== date || selection.version !== definition.revision) {
    throw new Error('The linked habit date or measurement changed. Reopen the logging form.');
  }
  const measurement = definition.measurement;
  const credit: HabitCredit = { id: sourceKey(run, step, 'add'), habitId: habit.id, localDate: date,
    sequence: (entry?.creditCount ?? 0) + 1, kind: measurement.kind === 'binary' ? 'check' : 'add',
    value: selection.value, createdAt: now, routine: creditSource(run, step) };
  validateHabitCredit(credit, definition);
  const initial = entry ?? { habitId: habit.id, localDate: date, versionDate: definition.effectiveDate,
    skipped: false, creditCount: 0, value: 0, revision: crypto.randomUUID(), createdAt: now, updatedAt: now };
  await persistContribution(tx, initial, credit, measurement, habit.timezone);
  return { creditId: credit.id, habitId: habit.id, habitName: habit.name, localDate: date, measurement, value: credit.value };
}

async function reverseContribution(tx: RoutineTransaction, run: RoutineRun, step: RoutineStep,
  contribution: NonNullable<RoutineStepOutcome['contribution']>, timestamp: number, now: string) {
  const habit = await tx.objectStore('habits').get(contribution.habitId);
  if (!habit) {
    const undo = await tx.objectStore('settings').get('habit_delete_undo');
    if (undo?.id === 'habit_delete_undo' && undo.habitId === contribution.habitId && timestamp < undo.expiresAt) {
      throw new Error('The linked habit was just deleted. Undo the deletion or wait for its undo window to end.');
    }
    return;
  }
  const entry = await tx.objectStore('habitEntries').get([habit.id, contribution.localDate]);
  if (!entry) throw new Error('The linked habit entry changed. Refresh this routine.');
  const credit: HabitCredit = { id: sourceKey(run, step, 'reverse'), habitId: habit.id, localDate: entry.localDate,
    sequence: entry.creditCount + 1, kind: 'reverse', value: 0, reverses: contribution.creditId,
    createdAt: now, routine: creditSource(run, step) };
  await persistContribution(tx, entry, credit, contribution.measurement, habit.timezone);
}

async function persistContribution(tx: RoutineTransaction, entry: HabitEntry, credit: HabitCredit,
  measurement: HabitMeasurement, timezone: string) {
  const credits = tx.objectStore('habitCredits');
  const receipts = await credits.index('by-entry').getAll([entry.habitId, entry.localDate]);
  const total = replayHabitCredits([...receipts, credit], measurement, timezone);
  await credits.add(credit);
  await tx.objectStore('habitEntries').put({ ...entry, ...total, creditCount: credit.sequence,
    revision: crypto.randomUUID(), updatedAt: newest(entry.updatedAt, credit.createdAt) });
}

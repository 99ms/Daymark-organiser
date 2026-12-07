import type { RoutineData, RoutineDefinition, RoutineRun, RoutineTemplate } from '../types/routines.ts';
import type { HabitData } from '../types/habits.ts';
import { habitDate, isHabitDate, resolveHabitVersion, validHabitValue } from '../utils/habitSchedule.ts';
import { routineProgress, routineSlot, scheduledRoutine } from '../utils/routineSchedule.ts';
import { validateHabitConfiguration, validateHabitTimezone } from './habitBackup.ts';

const object = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
const id = (value: unknown): value is string => typeof value === 'string' && !!value.trim() && value.length <= 200;
const instant = (value: unknown): value is string => typeof value === 'string' && Number.isFinite(Date.parse(value)) &&
  new Date(value).toISOString() === value;

export function validateRoutineTemplate(template: unknown): asserts template is RoutineTemplate {
  if (!object(template) || !id(template.name) || [template.description, template.color, template.icon].some(
    (value) => value !== undefined && typeof value !== 'string')) throw new Error('Invalid routine details.');
  validateHabitTimezone(template.timezone);
  const activation = template.activation;
  if (!object(activation) || (activation.kind !== 'manual' && activation.kind !== 'daily' && activation.kind !== 'weekdays') ||
    (activation.kind === 'weekdays' && (!Array.isArray(activation.days) || !activation.days.length ||
      activation.days.some((day) => !Number.isInteger(day) || day < 0 || day > 6) ||
      new Set(activation.days).size !== activation.days.length))) throw new Error('Invalid routine activation schedule.');
  if (!Array.isArray(template.steps) || !template.steps.length || template.steps.length > 100) {
    throw new Error('A routine needs 1 to 100 steps.');
  }
  const seen = new Set<string>();
  for (const step of template.steps) {
    if (!object(step) || !id(step.id) || seen.has(step.id) || !id(step.name) || typeof step.required !== 'boolean' ||
      (step.habitId !== undefined && !id(step.habitId)) ||
      (step.estimatedSeconds !== undefined && (!Number.isSafeInteger(step.estimatedSeconds) ||
        Number(step.estimatedSeconds) <= 0 || Number(step.estimatedSeconds) > Number.MAX_SAFE_INTEGER / 100))) {
      throw new Error('Invalid routine step or repeated step ID.');
    }
    seen.add(step.id);
  }
}

function collection(value: unknown): Record<string, unknown>[] {
  if (value === undefined) return [];
  if (!Array.isArray(value)) throw new Error('Invalid routine collection.');
  const seen = new Set<string>();
  for (const item of value) {
    if (!object(item) || !id(item.id) || !id(item.revision) || seen.has(item.id)) throw new Error('Invalid or duplicate routine record.');
    seen.add(item.id);
  }
  return value;
}

export function validateRoutineData(source: Record<string, unknown>, habits: HabitData): RoutineData {
  const habitIds = new Set(habits.habits.map(({ id }) => id));
  const versions = new Map<string, HabitData['habitVersions']>();
  for (const version of habits.habitVersions) {
    const list = versions.get(version.habitId) ?? [];
    list.push(version);
    versions.set(version.habitId, list);
  }
  const credits = new Map(habits.habitCredits.map((credit) => [credit.id, credit]));
  const reversed = new Set(habits.habitCredits.flatMap((credit) => credit.reverses ? [credit.reverses] : []));
  const routines = collection(source.routines).map((record) => {
    validateRoutineTemplate(record);
    if (!instant(record.createdAt) || !instant(record.updatedAt) || record.updatedAt < record.createdAt ||
      (record.archivedAt !== undefined && (!instant(record.archivedAt) || record.archivedAt < record.createdAt ||
        record.archivedAt > record.updatedAt)) || record.steps.some(({ habitId }) => habitId && !habitIds.has(habitId))) {
      throw new Error('Invalid routine timestamps or missing live habit reference.');
    }
    return record as unknown as RoutineDefinition;
  });
  const definitions = new Set(routines.map(({ id }) => id));
  const slots = new Set<string>();
  let hasActive = false;
  const routineRuns = collection(source.routineRuns).map((record) => {
    validateRoutineTemplate(record.template);
    if (!id(record.routineId) || !isHabitDate(record.nominalDate) || !instant(record.startedAt) ||
      !instant(record.updatedAt) || record.updatedAt < record.startedAt || !Array.isArray(record.outcomes) ||
      habitDate(Date.parse(record.startedAt), record.template.timezone) !== record.nominalDate) throw new Error('Invalid routine run.');
    const run = record as unknown as RoutineRun;
    const active = run.status === 'running' || run.status === 'paused';
    if (active ? hasActive || run.activeKey !== 'workspace' || run.endedAt !== undefined || !definitions.has(run.routineId) :
      run.activeKey !== undefined || (run.status === 'interrupted' ? run.endedAt !== undefined :
        !['complete', 'incomplete'].includes(run.status) || !instant(run.endedAt) || run.endedAt < run.startedAt ||
        run.endedAt > run.updatedAt)) throw new Error('Invalid routine run state.');
    hasActive ||= active;
    if (run.template.activation.kind !== 'manual' && !scheduledRoutine(run.template.activation, run.nominalDate)) {
      throw new Error('Invalid scheduled routine date.');
    }
    const slot = run.template.activation.kind !== 'manual' && run.status !== 'interrupted' ? routineSlot(run.routineId, run.nominalDate) : undefined;
    if (slot !== run.scheduledKey || (slot && slots.has(slot))) throw new Error('Duplicate or invalid scheduled routine slot.');
    if (slot) slots.add(slot);
    const stepIds = new Set<string>();
    for (const outcome of run.outcomes) {
      const step = object(outcome) && run.template.steps.find(({ id }) => id === outcome.stepId);
      if (!step || stepIds.has(step.id) || !['complete', 'skipped'].includes(outcome.status) ||
        !instant(outcome.at) || outcome.at < run.startedAt || outcome.at > run.updatedAt) throw new Error('Invalid routine step outcome.');
      stepIds.add(step.id);
      const contribution = outcome.contribution;
      if (contribution === undefined) continue;
      if (!object(contribution) || outcome.status !== 'complete' || !id(contribution.creditId) || !id(contribution.habitId) ||
        step.habitId !== contribution.habitId || !id(contribution.habitName) || !isHabitDate(contribution.localDate)) {
        throw new Error('Invalid routine contribution provenance.');
      }
      validateHabitConfiguration({ startDate: contribution.localDate, schedule: { kind: 'daily' }, measurement: contribution.measurement });
      if (!validHabitValue(contribution.measurement, contribution.value) || contribution.value <= 0) throw new Error('Invalid routine contribution value.');
      if (habitIds.has(contribution.habitId)) {
        const credit = credits.get(contribution.creditId);
        const version = resolveHabitVersion(versions.get(contribution.habitId) ?? [], contribution.localDate);
        if (!credit || reversed.has(credit.id) || credit.habitId !== contribution.habitId ||
          credit.routine?.runId !== run.id || credit.routine.stepId !== step.id ||
          credit.value !== contribution.value || credit.localDate !== contribution.localDate ||
          !version || !sameMeasurement(version.measurement, contribution.measurement)) {
          throw new Error('Routine contribution does not match habit history.');
        }
      }
    }
    const progress = routineProgress(run);
    if (run.status === 'complete' && progress.completed !== progress.required) throw new Error('A finished routine has incomplete required steps.');
    return run;
  });
  const runs = new Map(routineRuns.map((run) => [run.id, run]));
  for (const credit of habits.habitCredits) {
    if (!credit.routine) continue;
    const run = runs.get(credit.routine.runId);
    const step = run?.template.steps.find(({ id }) => id === credit.routine!.stepId);
    if (!run || !step || run.template.name !== credit.routine.routineName || step.name !== credit.routine.stepName ||
      step.habitId !== credit.habitId || (credit.kind !== 'reverse' && !reversed.has(credit.id) &&
        !run.outcomes.some(({ contribution }) => contribution?.creditId === credit.id))) {
      throw new Error('A habit credit has invalid routine provenance.');
    }
  }
  return { routines, routineRuns };
}

export function sameMeasurement(a: HabitData['habitVersions'][number]['measurement'], b: typeof a) {
  if (a.kind === 'amount') return b.kind === 'amount' && a.unit === b.unit && a.precision === b.precision && a.target === b.target;
  if (a.kind === 'duration') return b.kind === 'duration' && a.targetSeconds === b.targetSeconds;
  return b.kind === 'binary';
}

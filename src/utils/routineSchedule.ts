import type { RoutineActivation, RoutineRun, RoutineTemplate } from '../types/routines.ts';
import { habitDate, shiftHabitDate } from './habitSchedule.ts';

export const routineSlot = (id: string, date: string) => JSON.stringify([id, date]);

export function scheduledRoutine(activation: RoutineActivation, date: string) {
  return activation.kind === 'daily' || (activation.kind === 'weekdays' &&
    activation.days.includes(new Date(date + 'T00:00:00Z').getUTCDay()));
}

export function nextRoutineDate(routine: RoutineTemplate, now: number, todayUsed = false) {
  if (routine.activation.kind === 'manual') return undefined;
  const today = habitDate(now, routine.timezone);
  for (let offset = todayUsed ? 1 : 0; offset <= 7; offset++) {
    const date = shiftHabitDate(today, offset);
    if (scheduledRoutine(routine.activation, date)) return date;
  }
}

export function routineProgress(run: RoutineRun) {
  const complete = new Set(run.outcomes.filter(({ status }) => status === 'complete').map(({ stepId }) => stepId));
  const required = run.template.steps.filter(({ required }) => required);
  return { required: required.length, completed: required.filter(({ id }) => complete.has(id)).length };
}

export function routineMeasuredSeconds(sessions: readonly { id: string; durationSeconds: number }[]) {
  return [...new Map(sessions.map((session) => [session.id, session.durationSeconds])).values()]
    .reduce((sum, seconds) => sum + seconds, 0);
}

export function settleRoutine(run: RoutineRun, status: 'complete' | 'incomplete' | 'interrupted', at: string): RoutineRun {
  return { ...run, status, updatedAt: at, endedAt: at, activeKey: undefined,
    scheduledKey: status === 'interrupted' ? undefined : run.scheduledKey, revision: crypto.randomUUID() };
}

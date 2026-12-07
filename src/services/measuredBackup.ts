import type { HabitData } from '../types/habits.ts';
import type { MeasuredSession } from '../types/measuredTime.ts';
import type { RoutineData } from '../types/routines.ts';
import { isHabitDate } from '../utils/habitSchedule.ts';
import { measuredCreditId, measuredDayParts } from '../utils/measuredTime.ts';
import { validMeasuredOwner } from '../utils/timerUtils.ts';

const identifier = (value: unknown): value is string => typeof value === 'string' && value.trim().length > 0 && value.length <= 200;
const instant = (value: unknown): value is string => typeof value === 'string' && Number.isFinite(Date.parse(value)) &&
  new Date(value).toISOString() === value;

export function validateMeasuredSessions(input: unknown, habits: HabitData, routines: RoutineData, taskSessionIds: Set<string>) {
  if (input !== undefined && !Array.isArray(input)) throw new Error('Invalid measured session collection.');
  const seen = new Set(taskSessionIds);
  const habitById = new Map(habits.habits.map((habit) => [habit.id, habit]));
  const runById = new Map(routines.routineRuns.map((run) => [run.id, run]));
  const creditById = new Map(habits.habitCredits.map((credit) => [credit.id, credit]));
  const seenCredits = new Set<string>();
  const sessions = ((input ?? []) as unknown[]).map((item) => {
    const session = item as MeasuredSession;
    if (!session || !identifier(session.id) || seen.has(session.id) || !validMeasuredOwner(session.owner) ||
      typeof session.label !== 'string' || !session.label.trim() ||
      (session.context !== undefined && typeof session.context !== 'string') ||
      (session.habitId !== undefined && !identifier(session.habitId)) ||
      (session.blockId !== undefined && !identifier(session.blockId)) ||
      (session.targetSeconds !== undefined && (!Number.isSafeInteger(session.targetSeconds) || session.targetSeconds <= 0)) ||
      !instant(session.startTime) || !instant(session.endTime) ||
      !Number.isSafeInteger(session.durationSeconds) || session.durationSeconds <= 0 ||
      Math.floor((Date.parse(session.endTime) - Date.parse(session.startTime)) / 1000) !== session.durationSeconds ||
      !Array.isArray(session.credits)) throw new Error('Invalid or duplicate measured session.');
    seen.add(session.id);
    const owner = session.owner;
    if (owner.kind === 'habit') {
      if (session.habitId !== owner.habitId || session.runId !== undefined) throw new Error('Invalid measured habit owner.');
    } else {
      const run = runById.get(owner.runId);
      const step = run?.template.steps.find(({ id }) => id === owner.stepId);
      if (!run || !step || session.runId !== owner.runId || (session.habitId && step.habitId !== session.habitId) ||
        session.label !== step.name || session.context !== run.template.name ||
        session.startTime < run.startedAt || (run.endedAt && session.endTime > run.endedAt)) {
        throw new Error('Invalid measured routine step reference.');
      }
    }
    const habit = session.habitId ? habitById.get(session.habitId) : undefined;
    const parts = habit ? new Map(measuredDayParts(session.startTime, session.endTime, habit.timezone)
      .map((part) => [part.date, part])) : undefined;
    let sum = 0;
    for (const part of session.credits) {
      if (!part || !session.habitId || !isHabitDate(part.date) || !Number.isSafeInteger(part.seconds) || part.seconds <= 0 ||
        part.id !== measuredCreditId(session.id, part.date) || seenCredits.has(part.id)) throw new Error('Invalid measured credit allocation.');
      const credit = creditById.get(part.id);
      if (habit && (!credit || parts?.get(part.date)?.seconds !== part.seconds ||
        credit.createdAt !== new Date(parts.get(part.date)!.end).toISOString() ||
        credit.measuredSessionId !== session.id || credit.value !== part.seconds ||
        credit.localDate !== part.date || credit.habitId !== habit.id)) throw new Error('Measured session and habit credit do not match.');
      seenCredits.add(part.id);
      sum += part.seconds;
    }
    if (sum > session.durationSeconds) throw new Error('Measured credit exceeds recorded time.');
    return session;
  });
  if (habits.habitCredits.some((credit) => credit.measuredSessionId && !seenCredits.has(credit.id))) {
    throw new Error('A measured habit credit references a missing session.');
  }
  return sessions;
}

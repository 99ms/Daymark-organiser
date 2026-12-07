import type { HabitCredit, HabitDefinition, HabitEntry, HabitPause, HabitVersion } from '../types/habits.ts';
import type { MeasuredSession } from '../types/measuredTime.ts';
import type { MeasuredTimer } from '../types/index.ts';
import { applyHabitCredit, habitDate, habitDayBounds, habitDayEligibility, resolveHabitVersion, shiftHabitDate } from './habitSchedule.ts';
import { createFinalizedSession } from './timerUtils.ts';

export function measuredIntervalSeconds(start: number, end: number, open: number, close: number) {
  const left = Math.max(open, start);
  const right = Math.min(close, end);
  return right > left ? Math.floor((right - start) / 1000) - Math.floor((left - start) / 1000) : 0;
}

export function measuredSegment(timer: MeasuredTimer, now: number): MeasuredSession | undefined {
  const session = createFinalizedSession(timer, now);
  if (!session?.endTime) return undefined;
  const { owner, label, context, habitId, targetSeconds } = timer;
  return { ...session, endTime: session.endTime, owner, label, context, habitId, targetSeconds,
    runId: owner.kind === 'routine-step' ? owner.runId : undefined, credits: [] };
}

export function measuredDayParts(startTime: string, endTime: string, zone: string) {
  const start = Date.parse(startTime);
  const end = Date.parse(endTime);
  if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) return [];
  const until = habitDate(end - 1, zone);
  const parts: { date: string; seconds: number; end: number }[] = [];
  for (let date = habitDate(start, zone); date <= until; date = shiftHabitDate(date, 1)) {
    const [open, close] = habitDayBounds(date, zone);
    const right = Math.min(close, end);
    const seconds = measuredIntervalSeconds(start, end, open, close);
    if (seconds > 0) parts.push({ date, seconds, end: right });
  }
  return parts;
}

export const measuredCreditId = (sessionId: string, date: string) => 'measured:' + sessionId + ':' + date;

export function allocateMeasuredHabit(session: MeasuredSession, habit: HabitDefinition, versions: readonly HabitVersion[],
  pauses: readonly HabitPause[], entries: ReadonlyMap<string, HabitEntry>) {
  const progress: { entry: HabitEntry; credit: HabitCredit }[] = [];
  const allocations = measuredDayParts(session.startTime, session.endTime, habit.timezone);
  for (const part of allocations) {
    const version = resolveHabitVersion(versions, part.date);
    const previous = entries.get(part.date);
    if (version?.measurement.kind !== 'duration' || previous?.skipped ||
      habitDayEligibility(habit, version, pauses, part.date) !== 'eligible') continue;
    if (habit.archivedAt && part.end > Date.parse(habit.archivedAt)) continue;
    const at = new Date(part.end).toISOString();
    const initial: HabitEntry = previous ?? { habitId: habit.id, localDate: part.date, versionDate: version.effectiveDate,
      value: 0, creditCount: 0, skipped: false, revision: crypto.randomUUID(), createdAt: at, updatedAt: at };
    const credit: HabitCredit = {
      id: measuredCreditId(session.id, part.date), habitId: habit.id, localDate: part.date, createdAt: at,
      sequence: initial.creditCount + 1, kind: 'add', value: part.seconds, measuredSessionId: session.id,
    };
    const total = applyHabitCredit(initial, credit, version.measurement, habit.timezone);
    progress.push({ credit, entry: { ...initial, ...total, creditCount: credit.sequence, revision: crypto.randomUUID(),
      updatedAt: at > initial.updatedAt ? at : initial.updatedAt } });
  }
  return { session: { ...session, credits: progress.map(({ credit }) =>
    ({ date: credit.localDate, seconds: credit.value, id: credit.id })) }, progress };
}

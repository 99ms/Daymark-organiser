import type {
  HabitConfiguration, HabitCredit, HabitData, HabitDefinition, HabitEntry, HabitMetadata, HabitPause, HabitVersion,
} from '../types/habits.ts';
import { isHabitDate, mergeHabitPauses, replayHabitCredits, resolveHabitVersion, validHabitValue } from '../utils/habitSchedule.ts';

const object = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value);
const identifier = (value: unknown): value is string => typeof value === 'string' && !!value.trim() && value.length <= 200;
const positiveInteger = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
const instant = (value: unknown): value is string => typeof value === 'string' &&
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value) &&
  Number.isFinite(Date.parse(value)) && new Date(value).toISOString() === value;

export function validateHabitMetadata(value: unknown): asserts value is HabitMetadata {
  if (!object(value) || !identifier(value.name) ||
    [value.description, value.color, value.icon].some((field) => field !== undefined && typeof field !== 'string') ||
    (value.categoryId !== undefined && !identifier(value.categoryId)) ||
    (value.reminderTime !== undefined && (typeof value.reminderTime !== 'string' ||
      !/^([01]\d|2[0-3]):[0-5]\d$/.test(value.reminderTime)))) throw new Error('Invalid habit metadata or reminder time.');
}

export function validateHabitTimezone(value: unknown): asserts value is string {
  if (!identifier(value) || /^[+-]/.test(value)) throw new Error('Invalid habit timezone.');
  try { new Intl.DateTimeFormat('en', { timeZone: value }); }
  catch { throw new Error('Invalid habit timezone.'); }
}

export function validateHabitConfiguration(value: unknown): asserts value is HabitConfiguration {
  if (!object(value) || !isHabitDate(value.startDate) ||
    (value.endDate !== undefined && (!isHabitDate(value.endDate) || value.endDate < value.startDate))) {
    throw new Error('Invalid habit date range.');
  }
  const { schedule, measurement } = value;
  if (!object(schedule) || (schedule.kind !== 'daily' && schedule.kind !== 'weekdays' && schedule.kind !== 'weekly') ||
    (schedule.kind === 'weekdays' && (!Array.isArray(schedule.days) || !schedule.days.length ||
      new Set(schedule.days).size !== schedule.days.length ||
      !schedule.days.every((day) => Number.isInteger(day) && day >= 0 && day <= 6))) ||
    (schedule.kind === 'weekly' && (!positiveInteger(schedule.quota) || schedule.quota > 7))) {
    throw new Error('Invalid habit schedule.');
  }
  if (!object(measurement) || (measurement.kind !== 'binary' && measurement.kind !== 'amount' && measurement.kind !== 'duration') ||
    (measurement.kind === 'amount' && (!positiveInteger(measurement.target) || !identifier(measurement.unit) ||
      typeof measurement.precision !== 'number' || !Number.isInteger(measurement.precision) ||
      measurement.precision < 0 || measurement.precision > 6)) ||
    (measurement.kind === 'duration' && !positiveInteger(measurement.targetSeconds))) {
    throw new Error('Invalid habit measurement.');
  }
}

export function validateHabitCredit(credit: HabitCredit, version: HabitVersion) {
  const binary = version.measurement.kind === 'binary';
  if (!identifier(credit.id) || !instant(credit.createdAt) || !positiveInteger(credit.sequence) ||
    !validHabitValue(version.measurement, credit.value) ||
    (credit.measuredSessionId !== undefined && (!identifier(credit.measuredSessionId) || credit.kind !== 'add' ||
      version.measurement.kind !== 'duration' || credit.routine !== undefined)) ||
    (credit.routine !== undefined && (!object(credit.routine) || !identifier(credit.routine.runId) ||
      !identifier(credit.routine.stepId) || !identifier(credit.routine.routineName) || !identifier(credit.routine.stepName))) ||
    (credit.kind === 'reverse' ? !identifier(credit.reverses) || !credit.routine || credit.value !== 0 :
      credit.reverses !== undefined || (credit.kind === 'set' ? Boolean(credit.routine) : !(binary ? credit.kind === 'check' && credit.value === 1
      : credit.kind === 'add' && credit.value > 0)))) throw new Error('Invalid habit credit.');
}

function recordFields(item: Record<string, unknown>) {
  if (!identifier(item.revision) || !instant(item.createdAt) || !instant(item.updatedAt) ||
    item.createdAt > item.updatedAt) throw new Error('Invalid habit record revision or timestamps.');
}

function records<T>(value: unknown, key: (record: T) => string, validate: (record: Record<string, unknown>) => void): T[] {
  if (value === undefined) return [];
  if (!Array.isArray(value)) throw new Error('Invalid habit collection.');
  const keys = new Set<string>();
  return value.map((item: unknown) => {
    if (!object(item)) throw new Error('Invalid habit record.');
    validate(item);
    const record = item as unknown as T;
    const id = key(record);
    if (keys.has(id)) throw new Error('Duplicate habit record key.');
    keys.add(id);
    return record;
  });
}

const pair = (id: string, date: string) => JSON.stringify([id, date]);

export function validateHabitData(source: Record<string, unknown>, categoryIds: Set<string>): HabitData {
  const habits = records<HabitDefinition>(source.habits, (habit) => habit.id, (item) => {
    recordFields(item);
    validateHabitMetadata(item);
    validateHabitTimezone(item.timezone);
    if (!identifier(item.id) || (item.weekStart !== 0 && item.weekStart !== 1) ||
      (item.categoryId && !categoryIds.has(item.categoryId)) ||
      (item.archivedAt !== undefined && !instant(item.archivedAt)) || !Array.isArray(item.archiveRanges)) {
      throw new Error('Invalid habit definition.');
    }
    let until: string | undefined = '';
    for (const range of item.archiveRanges) {
      if (!object(range) || !isHabitDate(range.from) || until === undefined || range.from < until ||
        (range.until !== undefined && (!isHabitDate(range.until) || range.until <= range.from))) {
        throw new Error('Invalid habit archive interval.');
      }
      until = range.until;
    }
    if ((until === undefined) !== (item.archivedAt !== undefined)) throw new Error('Invalid habit archive state.');
  });
  const definitions = new Map(habits.map((habit) => [habit.id, habit]));
  function habitReference(item: Record<string, unknown>) {
    if (!identifier(item.habitId) || !definitions.has(item.habitId)) throw new Error('Missing habit reference.');
  }
  const habitVersions = records<HabitVersion>(source.habitVersions, (v) => pair(v.habitId, v.effectiveDate), (item) => {
    recordFields(item);
    habitReference(item);
    validateHabitConfiguration(item);
    if (!isHabitDate(item.effectiveDate)) throw new Error('Invalid habit version date.');
  });
  const versionsByHabit = new Map<string, HabitVersion[]>();
  for (const version of habitVersions) {
    const versions = versionsByHabit.get(version.habitId) ?? [];
    versions.push(version);
    versionsByHabit.set(version.habitId, versions);
  }
  if (habits.some((habit) => !versionsByHabit.has(habit.id))) throw new Error('Missing habit configuration.');
  const habitPauses = records<HabitPause>(source.habitPauses, (p) => pair(p.habitId, p.startDate), (item) => {
    recordFields(item);
    habitReference(item);
    if (!isHabitDate(item.startDate) || !isHabitDate(item.endDate) || item.endDate < item.startDate) {
      throw new Error('Invalid habit pause interval.');
    }
  });
  const pausesByHabit = new Map<string, HabitPause[]>();
  for (const pause of habitPauses) {
    const pauses = pausesByHabit.get(pause.habitId) ?? [];
    pauses.push(pause);
    pausesByHabit.set(pause.habitId, pauses);
  }
  for (const pauses of pausesByHabit.values()) {
    if (mergeHabitPauses(pauses).length !== pauses.length) throw new Error('Habit pauses must be normalized.');
  }
  const entryVersions = new Map<string, HabitVersion>();
  const habitEntries = records<HabitEntry>(source.habitEntries, (e) => pair(e.habitId, e.localDate), (item) => {
    recordFields(item);
    habitReference(item);
    if (!isHabitDate(item.localDate) || typeof item.skipped !== 'boolean' || typeof item.habitId !== 'string' ||
      (item.creditCount !== 0 && !positiveInteger(item.creditCount)) ||
      (item.qualifiedAt !== undefined && !instant(item.qualifiedAt))) throw new Error('Invalid habit entry.');
    const version = resolveHabitVersion(versionsByHabit.get(item.habitId) ?? [], item.localDate);
    if (!version || version.effectiveDate !== item.versionDate || typeof item.value !== 'number' ||
      !validHabitValue(version.measurement, item.value)) throw new Error('Invalid habit entry measurement or version.');
    entryVersions.set(pair(item.habitId, item.localDate), version);
  });
  const creditsByEntry = new Map<string, HabitCredit[]>();
  const habitCredits = records<HabitCredit>(source.habitCredits, (credit) => credit.id, (item) => {
    habitReference(item);
    if (!isHabitDate(item.localDate)) throw new Error('Invalid habit credit date.');
    const key = pair(item.habitId as string, item.localDate);
    const version = entryVersions.get(key);
    if (!version) throw new Error('Missing habit credit entry.');
    const credit = item as unknown as HabitCredit;
    validateHabitCredit(credit, version);
    const credits = creditsByEntry.get(key) ?? [];
    credits.push(credit);
    creditsByEntry.set(key, credits);
  });
  for (const entry of habitEntries) {
    const key = pair(entry.habitId, entry.localDate);
    const credits = creditsByEntry.get(key) ?? [];
    if (credits.length !== entry.creditCount) throw new Error('Invalid habit credit count.');
    const total = replayHabitCredits(credits, entryVersions.get(key)!.measurement, definitions.get(entry.habitId)!.timezone);
    if (total.value !== entry.value || total.qualifiedAt !== entry.qualifiedAt) {
      throw new Error('Habit progress does not match its credits.');
    }
  }
  return { habits, habitVersions, habitPauses, habitEntries, habitCredits };
}

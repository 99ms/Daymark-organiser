import type {
  HabitConfiguration, HabitCredit, HabitData, HabitDefinition, HabitEntry, HabitMetadata, HabitVersion,
} from '../types/habits.ts';
import type { IDBPDatabase } from 'idb';
import { DEFAULT_SETTINGS } from './sampleData.ts';
import {
  assertWorkspaceGeneration, finishTransaction, getDB, habitStores, INITIAL_GENERATION,
  notifyWorkspaceChange, requireRevision, goalStores, reconcileGoalRecords, detachEntityLinks, restoreEntityLinks,
  type EntityLinkUndo, type OrganiserDB,
} from './db.ts';
import { validateHabitConfiguration, validateHabitCredit, validateHabitMetadata, validateHabitTimezone } from './habitBackup.ts';
import {
  applyHabitCredit, habitDate, habitDayEligibility, isHabitDate, mergeHabitPauses,
  nextHabitVersionDate, resolveHabitVersion, shiftHabitDate, habitWeekStart,
} from '../utils/habitSchedule.ts';
import { defaultLockAdapter } from '../utils/timerCoordinator.ts';
import { measuredLifecycle } from './measuredTimers.ts';

interface HabitDraft extends Omit<HabitConfiguration, 'startDate'> { startDate?: string }
type HabitEdit = { id: string; revision: string };
type HabitDay = { id: string; date: string };
type HabitTodayGuard = { version: string; revision?: string | null };
type HabitDeletion = { token: string; habit: HabitDefinition; history: Omit<HabitData, 'habits'>;
  routineLinks: { id: string; revision: string; stepIds: string[] }[]; entityLinks: EntityLinkUndo };

export type HabitOperation =
  | { kind: 'create'; metadata: HabitMetadata; configuration: HabitDraft; timezone?: string }
  | ({ kind: 'edit'; metadata: Partial<HabitMetadata>; configuration?: HabitConfiguration } & HabitEdit)
  | ({ kind: 'configure'; configuration: HabitConfiguration } & HabitEdit)
  | ({ kind: 'cancel-configuration'; effectiveDate: string } & HabitEdit)
  | ({ kind: 'duplicate' } & HabitEdit)
  | ({ kind: 'archive' | 'restore' } & HabitEdit)
  | ({ kind: 'delete'; confirmed: true } & HabitEdit)
  | { kind: 'undo-delete'; deletion: HabitDeletion }
  | ({ kind: 'pause'; from: string; until: string } & HabitEdit)
  | ({ kind: 'remove-pause'; from: string } & HabitEdit)
  | ({ kind: 'log'; operationId: string; value: number; todayGuard?: HabitTodayGuard } & HabitDay)
  | ({ kind: 'correct'; operationId: string; value: number; revision: string | null; todayGuard?: HabitTodayGuard } & HabitDay)
  | ({ kind: 'skip'; skipped: boolean; revision: string | null } & HabitDay);

type HabitResult = { habit?: HabitDefinition; entry?: HabitEntry; deletion?: HabitDeletion };

const HABIT_LOCK = 'daymark_habit_writes';
const stores = [...new Set([...habitStores, ...goalStores, 'categories', 'timeBlocks'] as const)];
const undoDuration = 30_000;
const prefixed = (id: string) => IDBKeyRange.bound([id], [id, []]);
const entryRange = (id: string, from: string, to: string) => IDBKeyRange.bound([id, from], [id, to]);

function revised<T extends { revision: string; updatedAt: string }>(record: T, now: string) {
  return { ...record, revision: crypto.randomUUID(), updatedAt: now < record.updatedAt ? record.updatedAt : now };
}

function newRecord(now: string) {
  return { revision: crypto.randomUUID(), createdAt: now, updatedAt: now };
}

function metadataFields(input: HabitMetadata): HabitMetadata {
  const { name, description, color, icon, categoryId, reminderTime } = input;
  return { name: name.trim(), description, color, icon, categoryId, reminderTime };
}

function versionRecord(habitId: string, effectiveDate: string, input: HabitConfiguration, now: string): HabitVersion {
  const { startDate, endDate, schedule, measurement } = input;
  return { ...newRecord(now), habitId, effectiveDate, startDate, endDate, schedule, measurement };
}

export async function readHabitDefinitions(database?: IDBPDatabase<OrganiserDB>) {
  const db = database ?? await getDB();
  const tx = db.transaction(['habits', 'settings']);
  const [habits, generation] = await Promise.all([
    tx.objectStore('habits').getAll(), tx.objectStore('settings').get('workspace_generation'),
  ]);
  await tx.done;
  return { habits, generation: generation?.id === 'workspace_generation' ? generation.generation : INITIAL_GENERATION };
}

export async function readHabitHistory(id: string, from: string, to: string, generation: string,
  database?: IDBPDatabase<OrganiserDB>) {
  if (!isHabitDate(from) || !isHabitDate(to) || to < from) throw new Error('Invalid habit history range.');
  const db = database ?? await getDB();
  const tx = db.transaction(['habits', 'habitVersions', 'habitPauses', 'habitEntries', 'settings']);
  const current = await tx.objectStore('settings').get('workspace_generation');
  assertWorkspaceGeneration(current?.id === 'workspace_generation' ? current.generation : INITIAL_GENERATION, generation);
  const [habit, versions, pauses, entries] = await Promise.all([
    tx.objectStore('habits').get(id), tx.objectStore('habitVersions').index('by-habit').getAll(id),
    tx.objectStore('habitPauses').index('by-habit').getAll(id), tx.objectStore('habitEntries').getAll(entryRange(id, from, to)),
  ]);
  await tx.done;
  return { habit, versions, pauses, entries };
}

export async function readHabitDayCredits(id: string, date: string, generation: string) {
  const db = await getDB();
  const tx = db.transaction(['habitEntries', 'habitCredits', 'settings']);
  const current = await tx.objectStore('settings').get('workspace_generation');
  assertWorkspaceGeneration(current?.id === 'workspace_generation' ? current.generation : INITIAL_GENERATION, generation);
  const [entry, credits] = await Promise.all([
    tx.objectStore('habitEntries').get([id, date]), tx.objectStore('habitCredits').index('by-entry').getAll([id, date]),
  ]);
  await tx.done;
  return { entryRevision: entry?.revision, credits: credits.sort((a, b) => a.sequence - b.sequence) };
}

export async function readHabitDashboard(generation: string, now: number, includeEntries: boolean | 'week' | 'summary',
  database?: IDBPDatabase<OrganiserDB>) {
  const db = database ?? await getDB();
  const tx = db.transaction(['habits', 'habitVersions', 'habitPauses', 'habitEntries', 'settings']);
  const current = await tx.objectStore('settings').get('workspace_generation');
  assertWorkspaceGeneration(current?.id === 'workspace_generation' ? current.generation : INITIAL_GENERATION, generation);
  const definitions = await tx.objectStore('habits').getAll();
  const habits = typeof includeEntries === 'string' ? definitions.filter(({ archivedAt }) => !archivedAt) : definitions;
  const rows = await Promise.all(habits.map(async (habit) => {
    const today = habitDate(now, habit.timezone);
    const [versions, pauses] = await Promise.all([
      tx.objectStore('habitVersions').index('by-habit').getAll(habit.id),
      tx.objectStore('habitPauses').index('by-habit').getAll(habit.id),
    ]);
    const week = habitWeekStart(today, habit.weekStart);
    const month = today.slice(0, 7) + '-01';
    const recent = shiftHabitDate(today, -7);
    const first = includeEntries === 'week' ? week : includeEntries === 'summary'
      ? shiftHabitDate([week, month, recent].sort()[0], -6)
      : versions.reduce((date, version) => version.effectiveDate < date ? version.effectiveDate : date, today);
    const entries = includeEntries && !habit.archivedAt
      ? await tx.objectStore('habitEntries').getAll(entryRange(habit.id, first, today)) : [];
    return { habit, versions, pauses, entries };
  }));
  await tx.done;
  return rows.sort((a, b) => a.habit.name.localeCompare(b.habit.name) || a.habit.id.localeCompare(b.habit.id));
}

export type HabitDashboardRow = Awaited<ReturnType<typeof readHabitDashboard>>[number];

export async function writeHabit(generation: string, operation: HabitOperation, database?: IDBPDatabase<OrganiserDB>,
  clock: () => number = Date.now): Promise<HabitResult> {
  const db = database ?? await getDB();
  const result = await defaultLockAdapter.request(HABIT_LOCK, () =>
    applyHabitOperation(db, generation, operation, clock));
  if (result.changed) notifyWorkspaceChange('habits');
  return result.value;
}

async function applyHabitOperation(db: IDBPDatabase<OrganiserDB>, generation: string, operation: HabitOperation, clock: () => number) {
  const tx = db.transaction(stores, 'readwrite');
  return finishTransaction(tx, async (): Promise<{ changed: boolean; value: HabitResult }> => {
    const settings = tx.objectStore('settings');
    const currentGeneration = await settings.get('workspace_generation');
    assertWorkspaceGeneration(currentGeneration?.id === 'workspace_generation' ? currentGeneration.generation : INITIAL_GENERATION, generation);
    const timestamp = clock();
    const reconciled = await reconcileGoalRecords(tx, timestamp);
    const now = new Date(timestamp).toISOString();
    const habits = tx.objectStore('habits');
    const versions = tx.objectStore('habitVersions');
    const pauses = tx.objectStore('habitPauses');
    const entries = tx.objectStore('habitEntries');
    const credits = tx.objectStore('habitCredits');
    const categories = tx.objectStore('categories');
    const changed = (value: HabitResult) => ({ changed: true, value });
    const unchanged = (value: HabitResult) => ({ changed: reconciled, value });
    const checkCategory = async (id?: string) => {
      if (id && !await categories.get(id)) throw new Error('The selected category was deleted.');
    };
    const create = async (metadata: HabitMetadata, configuration: HabitConfiguration, today: string,
      timezone: string, weekStart: HabitDefinition['weekStart']) => {
      const habit: HabitDefinition = {
        ...metadataFields(metadata), ...newRecord(now), id: crypto.randomUUID(), timezone, weekStart, archiveRanges: [],
      };
      await habits.add(habit);
      await versions.add(versionRecord(habit.id, configuration.startDate < today ? configuration.startDate : today, configuration, now));
      return changed({ habit });
    };

    if (operation.kind === 'create') {
      validateHabitMetadata(operation.metadata);
      const timezone = operation.timezone ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
      validateHabitTimezone(timezone);
      const today = habitDate(timestamp, timezone);
      const configuration = { ...operation.configuration, startDate: operation.configuration.startDate ?? today };
      validateHabitConfiguration(configuration);
      await checkCategory(operation.metadata.categoryId);
      const preferences = await settings.get('user_settings');
      return create(operation.metadata, configuration, today, timezone,
        preferences?.id === 'user_settings' ? preferences.startOfWeek : DEFAULT_SETTINGS.startOfWeek);
    }

    if (operation.kind === 'undo-delete') {
      const { habit, token, history } = operation.deletion;
      const marker = await settings.get('habit_delete_undo');
      if (!marker || marker.id !== 'habit_delete_undo' || marker.token !== token ||
        marker.habitId !== habit.id || timestamp >= marker.expiresAt || await habits.get(habit.id)) {
        throw new Error('This habit deletion can no longer be undone.');
      }
      const categoryId = habit.categoryId && await categories.get(habit.categoryId) ? habit.categoryId : undefined;
      const restored = revised({ ...habit, categoryId }, now);
      await habits.add(restored);
      for (const version of history.habitVersions) await versions.add(version);
      for (const pause of history.habitPauses) await pauses.add(revised(pause, now));
      for (const entry of history.habitEntries) await entries.add(revised(entry, now));
      for (const credit of history.habitCredits) await credits.add(credit);
      await restoreEntityLinks(tx, { kind: 'habit', id: habit.id }, operation.deletion.entityLinks, now);
      const routines = tx.objectStore('routines');
      for (const link of operation.deletion.routineLinks) {
        const routine = await routines.get(link.id);
        if (!routine || routine.revision !== link.revision) continue;
        await routines.put(revised({ ...routine, steps: routine.steps.map((step) =>
          link.stepIds.includes(step.id) ? { ...step, habitId: habit.id } : step) }, now));
      }
      await settings.delete('habit_delete_undo');
      return changed({ habit: restored });
    }

    const habit = await habits.get(operation.id);
    if (!habit) throw new Error('This habit was deleted.');
    const today = habitDate(timestamp, habit.timezone);

    if (operation.kind === 'log' || operation.kind === 'correct' || operation.kind === 'skip') {
      const date = operation.date;
      if (!isHabitDate(date) || date > today) throw new Error('Choose today or an earlier habit date.');
      const key: [string, string] = [habit.id, date];
      const current = await entries.get(key);
      // A reverse cursor selects the last effective configuration for this day.
      const effective = (await versions.openCursor(IDBKeyRange.bound([habit.id], key), 'prev'))?.value;
      if (!effective) throw new Error('This date predates the habit configuration.');

      const entry: HabitEntry = current ?? {
        ...newRecord(now), habitId: habit.id, localDate: date, versionDate: effective.effectiveDate,
        value: 0, skipped: false, creditCount: 0,
      };
      if (operation.kind !== 'skip') {
        const previousCredit = await credits.get(operation.operationId);
        if (previousCredit) {
          const kind = operation.kind === 'correct' ? 'set' : effective.measurement.kind === 'binary' ? 'check' : 'add';
          if (previousCredit.habitId !== habit.id || previousCredit.localDate !== date ||
            previousCredit.kind !== kind || previousCredit.value !== operation.value) throw new Error('Habit operation ID is already in use.');
          return unchanged({ entry });
        }
      }
      const guard = operation.kind === 'skip' ? undefined : operation.todayGuard;
      if (guard && (date !== today || guard.version !== effective.revision || habit.archivedAt || entry.skipped ||
        (guard.revision !== undefined && guard.revision !== (current?.revision ?? null)) ||
        habitDayEligibility(habit, effective, await pauses.index('by-habit').getAll(habit.id), date) !== 'eligible')) {
        throw new Error('This habit changed or is unavailable today. Refresh your habits and try again.');
      }
      if (operation.kind !== 'log' && (current?.revision ?? null) !== operation.revision) {
        throw new Error('Habit progress changed in another tab. Reload this entry and try again.');
      }
      if (operation.kind === 'skip') {
        if (typeof operation.skipped !== 'boolean') throw new Error('Invalid habit skip state.');
        if (entry.skipped === operation.skipped) return unchanged({ entry: current });
        const updated = revised({ ...entry, skipped: operation.skipped }, now);
        await entries.put(updated);
        if (operation.skipped && date === today) await measuredLifecycle(tx, (timer) =>
          timer.owner.kind === 'habit' && timer.owner.habitId === habit.id, 'stop', timestamp);
        return changed({ entry: updated });
      }
      if (operation.kind === 'log' && (habit.archivedAt || entry.skipped ||
        habitDayEligibility(habit, effective, await pauses.index('by-habit').getAll(habit.id), date) !== 'eligible')) {
        throw new Error('Use a historical correction to record progress on this habit date.');
      }
      const credit: HabitCredit = {
        id: operation.operationId, habitId: habit.id, localDate: date, sequence: entry.creditCount + 1,
        kind: operation.kind === 'correct' ? 'set' : effective.measurement.kind === 'binary' ? 'check' : 'add',
        value: operation.value, createdAt: now,
      };
      validateHabitCredit(credit, effective);
      const updated = revised({ ...entry, ...applyHabitCredit(entry, credit, effective.measurement, habit.timezone),
        creditCount: credit.sequence }, now);
      await credits.add(credit);
      await entries.put(updated);
      return changed({ entry: updated });
    }

    requireRevision(habit, operation.revision);
    if (operation.kind === 'edit' || operation.kind === 'configure' || operation.kind === 'cancel-configuration') {
      let updated = revised(habit, now);
      if (operation.kind === 'edit') {
        const metadata = { ...habit, ...operation.metadata };
        validateHabitMetadata(metadata);
        await checkCategory(metadata.categoryId);
        updated = { ...updated, ...metadataFields(metadata) };
      }
      if (operation.kind === 'cancel-configuration' || operation.configuration) {
        const definitions = await versions.index('by-habit').getAll(habit.id);
        const active = resolveHabitVersion(definitions, today);
        if (!active) throw new Error('The habit has no configuration for today.');
        const pending = definitions.filter((version) => version.effectiveDate > today);
        const configuration = operation.kind === 'cancel-configuration' ? undefined : operation.configuration;
        if (configuration) validateHabitConfiguration(configuration);
        if (operation.kind === 'cancel-configuration' && !pending.some(({ effectiveDate }) => effectiveDate === operation.effectiveDate)) {
          throw new Error('The change is already effective or was changed in another tab.');
        }
        const effective = configuration ? nextHabitVersionDate(today, habit.weekStart, active, configuration) : pending[0].effectiveDate;
        const changedFrom = pending.reduce((date, version) => version.effectiveDate < date ? version.effectiveDate : date, effective);
        if (await entries.count(IDBKeyRange.bound([habit.id, changedFrom], [habit.id, []]))) {
          throw new Error('The configuration edit would change dates that already have recorded history.');
        }
        for (const version of pending) await versions.delete([habit.id, version.effectiveDate]);
        if (configuration) await versions.add(versionRecord(habit.id, effective, configuration, now));
      }
      await habits.put(updated);
      return changed({ habit: updated });
    }
    if (operation.kind === 'archive' || operation.kind === 'restore') {
      const archiving = operation.kind === 'archive';
      if (archiving === Boolean(habit.archivedAt)) return unchanged({ habit });
      if (archiving) await measuredLifecycle(tx, (timer) => timer.habitId === habit.id, 'stop', timestamp);
      const archiveRanges = [...habit.archiveRanges];
      if (archiving) {
        const tomorrow = shiftHabitDate(today, 1);
        const previous = archiveRanges.at(-1)?.until;
        archiveRanges.push({ from: previous && previous > tomorrow ? previous : tomorrow });
      } else {
        const last = archiveRanges.pop()!;
        if (today > last.from) archiveRanges.push({ ...last, until: today });
      }
      const updated = revised({ ...habit, archiveRanges, archivedAt: archiving ? now : undefined }, now);
      await habits.put(updated);
      return changed({ habit: updated });
    }
    if (operation.kind === 'delete') {
      if (operation.confirmed !== true) throw new Error('Confirm permanent habit deletion.');
      await measuredLifecycle(tx, (timer) => timer.habitId === habit.id, 'stop', timestamp);
      const entityLinks = await detachEntityLinks(tx, { kind: 'habit', id: habit.id }, habit.name, now);
      const [habitVersions, habitPauses, habitEntries, habitCredits] = await Promise.all([
        versions.index('by-habit').getAll(habit.id), pauses.index('by-habit').getAll(habit.id),
        entries.index('by-habit').getAll(habit.id), credits.index('by-habit').getAll(habit.id),
      ]);
      const token = crypto.randomUUID();
      const routines = tx.objectStore('routines');
      const routineLinks: HabitDeletion['routineLinks'] = [];
      for (const routine of await routines.getAll()) {
        const stepIds = routine.steps.filter(({ habitId }) => habitId === habit.id).map(({ id }) => id);
        if (!stepIds.length) continue;
        const detached = revised({ ...routine, steps: routine.steps.map((step) =>
          step.habitId === habit.id ? { ...step, habitId: undefined } : step) }, now);
        await routines.put(detached);
        routineLinks.push({ id: detached.id, revision: detached.revision, stepIds });
      }
      await settings.put({ id: 'habit_delete_undo', token, habitId: habit.id, expiresAt: timestamp + undoDuration });
      for (const credit of habitCredits) await credits.delete(credit.id);
      await entries.delete(prefixed(habit.id));
      await pauses.delete(prefixed(habit.id));
      await versions.delete(prefixed(habit.id));
      await habits.delete(habit.id);
      return changed({ deletion: { token, habit, routineLinks, entityLinks, history: { habitVersions, habitPauses, habitEntries, habitCredits } } });
    }
    if (operation.kind === 'pause' || operation.kind === 'remove-pause') {
      if (!isHabitDate(operation.from)) throw new Error('Invalid habit pause date.');
      if (operation.kind === 'remove-pause') {
        const key: [string, string] = [habit.id, operation.from];
        if (!await pauses.get(key)) return unchanged({ habit });
        await pauses.delete(key);
      } else {
        if (!isHabitDate(operation.until) || operation.until < operation.from) throw new Error('Invalid habit pause interval.');
        const current = await pauses.index('by-habit').getAll(habit.id);
        const merged = mergeHabitPauses([...current, { startDate: operation.from, endDate: operation.until }]);
        for (const pause of current) {
          if (!merged.some((range) => range.startDate === pause.startDate)) await pauses.delete([habit.id, pause.startDate]);
        }
        for (const range of merged) {
          const previous = current.find((pause) => pause.startDate === range.startDate);
          if (previous?.endDate === range.endDate) continue;
          await pauses.put(previous ? revised({ ...previous, ...range }, now) : { ...range, habitId: habit.id, ...newRecord(now) });
        }
        if (operation.from <= today && today <= operation.until) await measuredLifecycle(tx, (timer) =>
          timer.owner.kind === 'habit' && timer.owner.habitId === habit.id, 'stop', timestamp);
      }
      const updated = revised(habit, now);
      await habits.put(updated);
      return changed({ habit: updated });
    }

    const definitions = await versions.index('by-habit').getAll(habit.id);
    const active = resolveHabitVersion(definitions, today);
    if (!active) throw new Error('The habit has no configuration for today.');
    if (operation.kind === 'duplicate') {
      const configuration = { ...active, startDate: active.startDate > today ? active.startDate : today };
      // An expired date range cannot be reused for a fresh habit.
      if (configuration.endDate && configuration.endDate < configuration.startDate) configuration.endDate = undefined;
      return create(habit, configuration, today, habit.timezone, habit.weekStart);
    }
    throw new Error('Invalid habit operation.');
  });
}

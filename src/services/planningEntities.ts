import { assertWorkspaceGeneration, getDB, INITIAL_GENERATION } from './db.ts';
import { habitDayEligibility, resolveHabitVersion } from '../utils/habitSchedule.ts';
import { routineSlot } from '../utils/routineSchedule.ts';

export async function readPlanningEntities(generation: string, date?: string) {
  const db = await getDB();
  const tx = db.transaction(['settings', 'habits', 'habitVersions', 'habitEntries', 'habitPauses', 'routines', 'routineRuns']);
  const marker = await tx.objectStore('settings').get('workspace_generation');
  assertWorkspaceGeneration(marker?.id === 'workspace_generation' ? marker.generation : INITIAL_GENERATION, generation);
  const [habits, routines, activeRun, entries] = await Promise.all([
    tx.objectStore('habits').getAll(), tx.objectStore('routines').getAll(),
    tx.objectStore('routineRuns').index('by-active').get('workspace'),
    date ? tx.objectStore('habitEntries').index('by-date').getAll(date) : [],
  ]);
  const entriesById = new Map(entries.map((entry) => [entry.habitId, entry]));
  const rows = await Promise.all(habits.map(async (habit) => {
    const entry = entriesById.get(habit.id);
    const versions = date ? await tx.objectStore('habitVersions').index('by-habit').getAll(habit.id) : [];
    const version = date ? resolveHabitVersion(versions, date) : undefined;
    const pauses = date ? await tx.objectStore('habitPauses').index('by-habit').getAll(habit.id) : [];
    const eligible = !!date && !habit.archivedAt && !entry?.skipped && habitDayEligibility(habit, version, pauses, date) === 'eligible';
    const remaining = version?.measurement.kind === 'duration' && eligible
      ? Math.ceil(Math.max(0, version.measurement.targetSeconds - (entry?.value ?? 0)) / 60) : undefined;
    return { ...habit, eligible, remaining, measurement: version?.measurement, progress: entry?.value ?? 0 };
  }));
  const planned = await Promise.all(routines.map(async (routine) => ({ ...routine,
    plannedRun: date && routine.activation.kind !== 'manual'
      ? await tx.objectStore('routineRuns').index('by-slot').get(routineSlot(routine.id, date)) : undefined,
  })));
  await tx.done;
  return { habits: rows.sort((a, b) => a.name.localeCompare(b.name)),
    routines: planned.sort((a, b) => a.name.localeCompare(b.name)), activeRun };
}

export type PlanningEntities = Awaited<ReturnType<typeof readPlanningEntities>>;

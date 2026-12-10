import { assertWorkspaceGeneration, getDB, INITIAL_GENERATION } from './db.ts';

/** Only Statistics loads these stores. Timer sessions have no date index in v8. */
export async function readStatisticsData(generation: string) {
  const db = await getDB();
  const tx = db.transaction(['settings', 'habits', 'habitVersions', 'habitPauses', 'habitEntries', 'habitCredits', 'routines', 'routineRuns', 'measuredSessions']);
  const [workspace, habits, versions, pauses, entries, credits, routines, runs, measured] = await Promise.all([
    tx.objectStore('settings').get('workspace_generation'), tx.objectStore('habits').getAll(),
    tx.objectStore('habitVersions').getAll(), tx.objectStore('habitPauses').getAll(), tx.objectStore('habitEntries').getAll(),
    tx.objectStore('habitCredits').getAll(), tx.objectStore('routines').getAll(), tx.objectStore('routineRuns').getAll(),
    tx.objectStore('measuredSessions').getAll(),
  ]);
  await tx.done;
  assertWorkspaceGeneration(workspace?.id === 'workspace_generation' ? workspace.generation : INITIAL_GENERATION, generation);
  return { habits, habitVersions: versions, habitPauses: pauses, habitEntries: entries, habitCredits: credits,
    routines, routineRuns: runs, measuredSessions: measured };
}

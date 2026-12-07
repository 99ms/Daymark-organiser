import { useEffect, useState } from 'react';
import { readPlanningEntities, type PlanningEntities } from '../services/planningEntities.ts';
import { HABIT_INVALIDATION_PREFIX, HABIT_WORKSPACE_CHANGED } from '../services/db.ts';
import { ACTIVE_TIMER_STORAGE_KEY } from './timerUtils.ts';

export function usePlannerEntities(generation: string, date?: string, enabled = true) {
  const [snapshot, setSnapshot] = useState<{ generation: string; date?: string; data: PlanningEntities }>();
  const [error, setError] = useState('');
  useEffect(() => {
    if (!enabled) return;
    let sequence = 0;
    const refresh = () => {
      const request = ++sequence;
      void readPlanningEntities(generation, date).then((data) => {
        if (request === sequence) { setSnapshot({ generation, date, data }); setError(''); }
      }, (reason: unknown) => {
        if (request === sequence) setError(reason instanceof Error ? reason.message : 'Could not read habits and routines.');
      });
    };
    const storage = (event: StorageEvent) => {
      if (event.key === ACTIVE_TIMER_STORAGE_KEY && event.newValue?.startsWith(HABIT_INVALIDATION_PREFIX)) refresh();
    };
    refresh();
    window.addEventListener(HABIT_WORKSPACE_CHANGED, refresh);
    window.addEventListener('storage', storage);
    window.addEventListener('focus', refresh);
    return () => {
      sequence++;
      window.removeEventListener(HABIT_WORKSPACE_CHANGED, refresh);
      window.removeEventListener('storage', storage);
      window.removeEventListener('focus', refresh);
    };
  }, [generation, date, enabled]);
  return { entities: enabled && snapshot?.generation === generation && snapshot.date === date ? snapshot.data : undefined,
    error: enabled ? error : '' };
}

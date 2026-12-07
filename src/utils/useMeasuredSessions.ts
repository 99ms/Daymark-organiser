import { useEffect, useState } from 'react';
import type { MeasuredSession } from '../types/measuredTime.ts';
import { ACTIVE_TIMER_STORAGE_KEY } from './timerUtils.ts';
import { HABIT_INVALIDATION_PREFIX, HABIT_WORKSPACE_CHANGED } from '../services/db.ts';
import { readMeasuredSessions } from '../services/measuredTimers.ts';

// Query finalized records at mutation and foreground boundaries.
export function useMeasuredSessions(kind: 'habit' | 'run', id: string | undefined, generation: string) {
  const [snapshot, setSnapshot] = useState<{ id: string; generation: string; rows: MeasuredSession[] }>();
  const [error, setError] = useState('');
  useEffect(() => {
    if (!id) return;
    let request = 0;
    let mounted = true;
    const refresh = () => {
      const sequence = ++request;
      void readMeasuredSessions(kind, id, generation).then((rows) => {
        if (mounted && sequence === request) { setSnapshot({ id, generation, rows }); setError(''); }
      }, (failure: unknown) => {
        if (mounted && sequence === request) setError(failure instanceof Error ? failure.message : 'Could not read measured time.');
      });
    };
    const storage = (event: StorageEvent) => {
      if (event.key === ACTIVE_TIMER_STORAGE_KEY && event.newValue?.startsWith(HABIT_INVALIDATION_PREFIX)) refresh();
    };
    window.addEventListener('storage', storage);
    window.addEventListener('focus', refresh);
    window.addEventListener(HABIT_WORKSPACE_CHANGED, refresh);
    refresh();
    return () => {
      mounted = false;
      window.removeEventListener('storage', storage);
      window.removeEventListener('focus', refresh);
      window.removeEventListener(HABIT_WORKSPACE_CHANGED, refresh);
    };
  }, [kind, id, generation]);
  return { sessions: snapshot?.id === id && snapshot?.generation === generation ? snapshot.rows : undefined, error };
}

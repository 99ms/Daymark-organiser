import { useEffect, useState } from 'react';
import type { MeasuredSession } from '../types/measuredTime.ts';
import { readBlockSessions } from '../services/measuredTimers.ts';
import { HABIT_INVALIDATION_PREFIX, HABIT_WORKSPACE_CHANGED } from '../services/db.ts';
import { ACTIVE_TIMER_STORAGE_KEY } from './timerUtils.ts';

export function usePlannerMeasured(generation: string, ids: readonly string[]) {
  const key = JSON.stringify(ids);
  const [snapshot, setSnapshot] = useState<{ key: string; generation: string; rows: MeasuredSession[] }>();
  const [error, setError] = useState('');
  useEffect(() => {
    const blocks: string[] = JSON.parse(key);
    if (!blocks.length) return;
    let revision = 0;
    const refresh = () => {
      const request = ++revision;
      void readBlockSessions(generation, blocks).then((rows) => {
        if (request === revision) { setSnapshot({ key, generation, rows }); setError(''); }
      }, (failure: unknown) => {
        if (request === revision) setError(failure instanceof Error ? failure.message : 'Could not load measured block history.');
      });
    };
    const storage = (event: StorageEvent) => {
      if (event.key === ACTIVE_TIMER_STORAGE_KEY && event.newValue?.startsWith(HABIT_INVALIDATION_PREFIX)) refresh();
    };
    refresh();
    window.addEventListener('storage', storage);
    window.addEventListener('focus', refresh);
    window.addEventListener(HABIT_WORKSPACE_CHANGED, refresh);
    return () => {
      revision++;
      window.removeEventListener('storage', storage);
      window.removeEventListener('focus', refresh);
      window.removeEventListener(HABIT_WORKSPACE_CHANGED, refresh);
    };
  }, [generation, key]);
  return { sessions: snapshot?.key === key && snapshot.generation === generation ? snapshot.rows : undefined, error };
}

import { useEffect, useRef, useState } from 'react';
import { HABIT_INVALIDATION_PREFIX, HABIT_WORKSPACE_CHANGED } from '../services/db';
import { ACTIVE_TIMER_STORAGE_KEY } from './timerUtils';
import { nextPinnedDay } from './habitSchedule';

export function useWidgetSummary<T>(generation: string, read: (generation: string, now: number) => Promise<{ data: T; zones: string[] }>) {
  const [snapshot, setSnapshot] = useState<{ generation: string; data: T; now: number }>();
  const [error, setError] = useState('');
  useEffect(() => {
    let request = 0;
    let refreshTimer: number;
    let dayTimer: number;
    const refresh = () => {
      const current = ++request;
      window.clearTimeout(dayTimer);
      const now = Date.now();
      void read(generation, now).then(({ data, zones }) => {
        if (current !== request) return;
        setSnapshot({ generation, data, now });
        setError('');
        const next = nextPinnedDay(now, zones);
        if (Number.isFinite(next)) dayTimer = window.setTimeout(refresh, Math.max(0, next - Date.now()));
      }, (failure: unknown) => {
        if (current === request) setError(failure instanceof Error ? failure.message : 'Could not load this widget.');
      });
    };
    const schedule = () => {
      window.clearTimeout(refreshTimer);
      refreshTimer = window.setTimeout(refresh, 30);
    };
    const storage = (event: StorageEvent) => {
      if (event.key === ACTIVE_TIMER_STORAGE_KEY && event.newValue?.startsWith(HABIT_INVALIDATION_PREFIX)) schedule();
    };
    const foreground = () => { if (!document.hidden) schedule(); };
    window.addEventListener('focus', schedule);
    window.addEventListener('storage', storage);
    window.addEventListener(HABIT_WORKSPACE_CHANGED, schedule);
    document.addEventListener('visibilitychange', foreground);
    refresh();
    return () => {
      request++;
      window.clearTimeout(refreshTimer);
      window.clearTimeout(dayTimer);
      window.removeEventListener('focus', schedule);
      window.removeEventListener('storage', storage);
      window.removeEventListener(HABIT_WORKSPACE_CHANGED, schedule);
      document.removeEventListener('visibilitychange', foreground);
    };
  }, [generation, read]);
  return { summary: snapshot?.generation === generation ? snapshot : undefined, error };
}

export function useWidgetWrite<Operation>(generation: string, write: (generation: string, operation: Operation) => Promise<unknown>) {
  const pending = useRef(false);
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState('');
  const [error, setError] = useState('');
  async function submit(operation: Operation, message: string) {
    if (pending.current) throw new Error('A change is already being saved.');
    pending.current = true;
    setBusy(true);
    setError('');
    setFeedback('');
    try {
      await write(generation, operation);
      setFeedback(message);
    } catch (failure) {
      window.dispatchEvent(new Event(HABIT_WORKSPACE_CHANGED));
      throw failure;
    } finally {
      setBusy(false);
      pending.current = false;
    }
  }
  const report = (failure: unknown) => setError(failure instanceof Error ? failure.message : 'Could not save this change.');
  return { busy, feedback, error, report, submit };
}

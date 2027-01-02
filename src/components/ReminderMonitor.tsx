import { useEffect, useRef, useState } from 'react';
import { useOrganiser } from '../context/useOrganiser';
import { HABIT_WORKSPACE_CHANGED } from '../services/db';
import { claimReminders, readReminderSchedule } from '../services/reminders';
import type { Task } from '../types';
import { goalZone } from '../utils/goalTracking';
import { taskReminder, type Reminder } from '../utils/reminderSchedule';
import './reminders.css';

export default function ReminderMonitor({ openTask }: { openTask: (task: Task) => void }) {
  const { tasks, workspaceGeneration, openPlannerEntity } = useOrganiser();
  const refresh = useRef<() => void>(() => {});
  const taskSource = useRef(tasks);
  const [notices, setNotices] = useState<Reminder[]>([]);

  useEffect(() => {
    let disposed = false;
    let pending = false;
    let queued = false;
    let timer: number;
    let next = Infinity;
    let zone = goalZone();

    function schedule() {
      window.clearTimeout(timer);
      if (disposed || document.hidden) return;
      const now = Date.now();
      const delay = Math.min(60_000, Math.max(0, next - now));
      timer = window.setTimeout(() => {
        if (Date.now() >= next || goalZone() !== zone) void run();
        else schedule();
      }, delay);
    }

    async function run() {
      window.clearTimeout(timer);
      if (disposed || document.hidden) return;
      if (pending) { queued = true; return; }
      pending = true;
      try {
        zone = goalZone();
        const plan = await readReminderSchedule(workspaceGeneration, taskSource.current);
        if (disposed || document.hidden) return;
        next = plan.next;
        if (plan.due.length) {
          const claimed = await claimReminders(workspaceGeneration, plan.due);
          if (!disposed && claimed.length) setNotices((current) => [...current, ...claimed]);
        }
      } catch (failure) {
        if (!disposed) {
          console.warn('Could not check Daymark reminders.', failure);
          next = Date.now() + 60_000;
        }
      } finally {
        pending = false;
        if (queued) { queued = false; void run(); }
        else schedule();
      }
    }

    const update = () => { void run(); };
    refresh.current = update;
    window.addEventListener('focus', update);
    window.addEventListener(HABIT_WORKSPACE_CHANGED, update);
    document.addEventListener('visibilitychange', update);
    return () => {
      disposed = true;
      window.clearTimeout(timer);
      refresh.current = () => {};
      window.removeEventListener('focus', update);
      window.removeEventListener(HABIT_WORKSPACE_CHANGED, update);
      document.removeEventListener('visibilitychange', update);
    };
  }, [workspaceGeneration]);

  useEffect(() => {
    taskSource.current = tasks;
    refresh.current();
  }, [tasks, workspaceGeneration]);
  const pending = notices.flatMap<{ notice: Reminder; task?: Task }>((notice) => {
    if (notice.kind === 'habit') return [{ notice, task: undefined }];
    const task = tasks.find(({ id }) => id === notice.id);
    return task && taskReminder(task)?.key === notice.key ? [{ notice, task }] : [];
  });
  const dismiss = (key: string) => setNotices((current) => current.filter((notice) => notice.key !== key));
  return <>
    <p className="reminder-announcement" role="status">{pending.length ? `${pending.length} Daymark ${pending.length === 1 ? 'reminder' : 'reminders'}` : ''}</p>
    {pending.length > 0 && <aside className="reminder-monitor" aria-label="Reminders">
      <ul>
        {pending.map(({ notice, task }) => <li key={notice.key}>
          <span>{task ? 'Task reminder' : 'Habit reminder'} · <strong>{task?.title ?? notice.title}</strong></span>
          <div className="management-actions">
            <button type="button" className="btn btn-secondary" onClick={() => {
              dismiss(notice.key);
              if (task) openTask(task);
              else openPlannerEntity({ kind: 'habit', id: notice.id });
            }}>{task ? 'Open task' : 'Open habit'}</button>
            <button type="button" className="btn btn-secondary" aria-label={`Dismiss reminder for ${notice.title}`}
              onClick={() => dismiss(notice.key)}>Dismiss</button>
          </div>
        </li>)}
      </ul>
    </aside>}
  </>;
}

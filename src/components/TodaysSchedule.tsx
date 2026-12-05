import { useEffect, useMemo, useState } from 'react';
import { format } from 'date-fns';
import { useOrganiser } from '../context/useOrganiser';
import { focusTimerEnd } from '../utils/focusWorkflow';
import { measureSchedule } from '../utils/plannerSchedule';
import { dailyTrackedTime } from '../utils/plannerTracking';
import { minuteLabel, timeBlockTitle } from '../utils/timeBlocks';
import { formatDurationSeconds, timerSegmentId } from '../utils/timerUtils';
import type { Weekday } from '../types';

export function TodaysSchedule() {
  const { timeBlocks, tasks, activeTimer, focusWorkflow, settings, setSelectedDate, setCurrentView, updateSettings } = useOrganiser();
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    let clock: number;
    function refresh() {
      window.clearTimeout(clock);
      const current = new Date();
      setNow(current);
      clock = window.setTimeout(refresh, 60_000 - current.getTime() % 60_000);
    }
    refresh();
    window.addEventListener('focus', refresh);
    document.addEventListener('visibilitychange', refresh);
    return () => {
      window.clearTimeout(clock);
      window.removeEventListener('focus', refresh);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, []);
  const date = format(now, 'yyyy-MM-dd');
  const minute = now.getHours() * 60 + now.getMinutes();
  const blocks = useMemo(() => timeBlocks.filter((block) => block.localDate === date)
    .sort((a, b) => a.startMinute - b.startMinute || a.endMinute - b.endMinute || a.id.localeCompare(b.id)), [date, timeBlocks]);
  const availability = settings.weeklyAvailability?.[String(now.getDay()) as Weekday];
  const schedule = useMemo(() => measureSchedule(blocks, availability), [blocks, availability]);
  const logged = useMemo(() => dailyTrackedTime(tasks, blocks, new Date(date + 'T00:00:00'), null, 0), [tasks, blocks, date]);
  const runningTaskId = activeTimer?.isRunning ? activeTimer.taskId : undefined;
  const runningSegment = runningTaskId && activeTimer ? timerSegmentId(activeTimer) : undefined;
  const liveSource = useMemo(() => {
    const task = tasks.find(({ id }) => id === runningTaskId);
    return task && !task.timerSessions?.some(({ id }) => id === runningSegment)
      ? [{ ...task, timerSessions: [], totalTrackedSeconds: 0 }] : [];
  }, [tasks, runningTaskId, runningSegment]);
  const live = dailyTrackedTime(liveSource, blocks, now,
    activeTimer, activeTimer ? focusTimerEnd(focusWorkflow, activeTimer, now.getTime()) : now.getTime());
  const current = blocks.filter((block) => block.startMinute <= minute && minute < block.endMinute);
  const upcoming = blocks.filter((block) => block.startMinute > minute);
  const shown = [...current, ...upcoming].slice(0, 4);

  return <section className="planner-today-widget" aria-label="Today's Schedule">
    <h3>Today's Schedule</h3>
    <p>{schedule.task + schedule.general} min planned work · {formatDurationSeconds(logged.tracked + live.tracked)} tracked today</p>
    <p>{schedule.free === null ? 'Availability unconfigured' : `${schedule.free} min unoccupied within availability`}</p>
    {(schedule.overlapping > 0 || !!schedule.outside) && <p className="planner-conflict-text">
      {schedule.overlapping > 0 ? `${schedule.overlapping} min overlapping` : ''}
      {schedule.overlapping > 0 && !!schedule.outside ? ' · ' : ''}
      {!!schedule.outside && `${schedule.outside} min outside availability`}
    </p>}
    {shown.length ? <ul>{shown.map((block) => <li key={block.id}>
      <span>{block.startMinute <= minute ? 'Now · ' : ''}{minuteLabel(block.startMinute)}–{minuteLabel(block.endMinute)}</span>
      <strong>{timeBlockTitle(block, tasks.find(({ id }) => id === block.taskId))}</strong>
    </li>)}</ul> : <p className="planner-help">No current or upcoming blocks.</p>}
    <button type="button" className="btn btn-secondary" onClick={async () => {
      setSelectedDate(format(new Date(), 'yyyy-MM-dd'));
      if (settings.dayViewMode !== 'timeline') await updateSettings({ dayViewMode: 'timeline' });
      setCurrentView('day');
    }}>Open today’s Timeline</button>
  </section>;
}

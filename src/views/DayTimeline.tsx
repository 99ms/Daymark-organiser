import { useEffect, useMemo, useRef, useState } from 'react';
import type { PointerEvent } from 'react';
import { format } from 'date-fns';
import { CalendarPlus, Clock3, GripVertical } from 'lucide-react';
import type { MinuteInterval, Task, TimeBlock, TimeBlockType, Weekday } from '../types';
import { useOrganiser } from '../context/useOrganiser';
import { TimeBlockEditor } from '../components/TimeBlockEditor';
import { BlockTracking } from '../components/BlockTracking';
import { EntityBlockTracking } from '../components/EntityBlockTracking';
import { dailyTrackedTime, indexTrackedSessions, measuredBlockTime } from '../utils/plannerTracking';
import { formatDurationSeconds, timerSegmentId } from '../utils/timerUtils';
import { PlannerPreferences } from '../components/PlannerPreferences';
import { BLOCK_TYPES, blockClockNotice, minuteLabel, timeBlockTitle } from '../utils/timeBlocks';
import { assignScheduleLanes, DEFAULT_TIMELINE_HOURS, measureSchedule, proposeSchedule, remainingTaskMinutes, scheduleChanged } from '../utils/plannerSchedule';
import type { ScheduleHandle } from '../utils/plannerSchedule';
import { focusTimerEnd } from '../utils/focusWorkflow';
import { parseLocalDate } from '../utils/taskUtils';
import { usePlannerEntities } from '../utils/usePlannerEntities';
import { usePlannerMeasured } from '../utils/usePlannerMeasured';
import { habitQualification } from '../utils/habitSchedule';
import type { MeasuredSession } from '../types/measuredTime';

const noMeasuredSessions: MeasuredSession[] = [];

const scale = 1.4;
const minutes = (value: number | null) => value === null ? 'Unknown' : `${Math.ceil(value)} min`;
const order = (a: TimeBlock, b: TimeBlock) =>
  a.startMinute - b.startMinute || a.endMinute - b.endMinute || a.id.localeCompare(b.id);

interface Gesture {
  block: TimeBlock;
  handle: ScheduleHandle;
  pointerId: number;
  startY: number;
  target: HTMLButtonElement;
}

export function DayTimeline({ onEditTask }: { onEditTask: (task: Task) => void }) {
  const { selectedDate, timeBlocks, tasks, settings, scheduleTimeBlock, activeTimer, focusWorkflow, workspaceGeneration } = useOrganiser();
  const [trackingId, setTrackingId] = useState<string | null>(null);
  const [editor, setEditor] = useState<{ type: TimeBlockType; block?: TimeBlock } | null>(null);
  const [showAllHours, setShowAllHours] = useState(false);
  const [preferences, setPreferences] = useState(false);
  const [preview, setPreview] = useState<(MinuteInterval & { id: string }) | null>(null);
  const [notice, setNotice] = useState('');
  const [now, setNow] = useState(() => new Date());
  const gesture = useRef<Gesture | null>(null);
  const date = format(now, 'yyyy-MM-dd');
  const nowMinute = now.getHours() * 60 + now.getMinutes();
  const weekday = String(parseLocalDate(selectedDate).getDay()) as Weekday;
  const availability = settings.weeklyAvailability?.[weekday];
  const configured = settings.timelineHours ?? DEFAULT_TIMELINE_HOURS;
  const start = showAllHours ? 0 : configured.startMinute;
  const end = showAllHours ? 1440 : configured.endMinute;
  const blocks = useMemo(() => timeBlocks.filter((block) => block.localDate === selectedDate).sort(order), [selectedDate, timeBlocks]);
  const { entities } = usePlannerEntities(workspaceGeneration, selectedDate);
  const measuredBlocks = useMemo(() => blocks.filter((block) => block.association || block.detachedAssociation), [blocks]);
  const { sessions = noMeasuredSessions, error: historyError } = usePlannerMeasured(workspaceGeneration, blocks.map(({ id }) => id));
  const byBlock = useMemo(() => {
    const grouped = new Map<string, MeasuredSession[]>();
    for (const session of sessions) if (session.blockId) {
      const rows = grouped.get(session.blockId) ?? [];
      rows.push(session);
      grouped.set(session.blockId, rows);
    }
    return grouped;
  }, [sessions]);
  const effectiveNow = activeTimer ? focusTimerEnd(focusWorkflow, activeTimer, now.getTime()) : now.getTime();
  const measured = useMemo(() => new Map(blocks.filter((block) => block.association || block.detachedAssociation || byBlock.has(block.id))
    .map((block) => [block.id, measuredBlockTime(block, byBlock.get(block.id) ?? noMeasuredSessions, null, 0)])),
  [blocks, byBlock]);
  const liveBlock = activeTimer?.owner && blocks.find(({ id }) => id === activeTimer.blockId);
  const measuredLive = activeTimer && liveBlock && !(byBlock.get(liveBlock.id)?.some(({ id }) => id === timerSegmentId(activeTimer)))
    ? measuredBlockTime(liveBlock, noMeasuredSessions, activeTimer, effectiveNow) : null;
  const measuredSavedToday = useMemo(() => [...measured.values()].reduce((total, row) => total + row.onDate, 0), [measured]);
  const measuredToday = measuredSavedToday + (measuredLive?.onDate ?? 0);
  const visible = useMemo(() => blocks.filter((block) => block.startMinute < end && block.endMinute > start), [blocks, start, end]);
  const outside = blocks.filter((block) => block.startMinute < start || block.endMinute > end).length;
  const { placements, dense } = useMemo(() => assignScheduleLanes(visible), [visible]);
  const needsAgenda = dense || visible.some((block) => Math.min(block.endMinute, end) - Math.max(block.startMinute, start) < 30);
  const summary = useMemo(() => measureSchedule(blocks, availability), [blocks, availability]);
  const selectedCalendarDay = useMemo(() => parseLocalDate(selectedDate), [selectedDate]);
  const logged = useMemo(() => dailyTrackedTime(tasks, blocks, selectedCalendarDay, null, 0), [tasks, blocks, selectedCalendarDay]);
  const runningTaskId = activeTimer?.isRunning ? activeTimer.taskId : undefined;
  const runningSegment = runningTaskId && activeTimer ? timerSegmentId(activeTimer) : undefined;
  const liveSource = useMemo(() => {
    const task = tasks.find(({ id }) => id === runningTaskId);
    return task && !task.timerSessions?.some(({ id }) => id === runningSegment)
      ? [{ ...task, timerSessions: [], totalTrackedSeconds: 0 }] : [];
  }, [tasks, runningTaskId, runningSegment]);
  const live = dailyTrackedTime(liveSource,
    blocks, selectedCalendarDay, activeTimer, activeTimer ? focusTimerEnd(focusWorkflow, activeTimer, now.getTime()) : now.getTime());
  const trackingBlock = blocks.find(({ id }) => id === trackingId);
  const taskMap = useMemo(() => new Map(tasks.map((task) => [task.id, task])), [tasks]);
  const planned = useMemo(() => {
    const result = new Map<string, number>();
    for (const block of timeBlocks) {
      if (!block.taskId || block.localDate < date) continue;
      const from = block.localDate === date ? Math.max(nowMinute, block.startMinute) : block.startMinute;
      result.set(block.taskId, (result.get(block.taskId) ?? 0) + Math.max(0, block.endMinute - from));
    }
    return result;
  }, [timeBlocks, date, nowMinute]);
  const linkedTaskIds = useMemo(() => [...new Set(blocks.flatMap((block) => block.taskId ? [block.taskId] : []))], [blocks]);
  const linkedHistory = useMemo(() => new Map(linkedTaskIds.map((id) => [id, indexTrackedSessions(taskMap.get(id))])),
    [linkedTaskIds, taskMap]);

  useEffect(() => {
    const clock = window.setInterval(() => setNow(new Date()), 30_000);
    return () => window.clearInterval(clock);
  }, []);

  useEffect(() => {
    const interrupted = () => {
      const current = gesture.current;
      if (!current) return;
      gesture.current = null;
      if (current.target.hasPointerCapture(current.pointerId)) current.target.releasePointerCapture(current.pointerId);
      setPreview(null);
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && gesture.current) {
        event.preventDefault();
        event.stopPropagation();
        interrupted();
      }
    };
    window.addEventListener('keydown', escape, true);
    window.addEventListener('blur', interrupted);
    return () => {
      window.removeEventListener('keydown', escape, true);
      window.removeEventListener('blur', interrupted);
      interrupted();
    };
  }, [selectedDate]);

  function startGesture(event: PointerEvent<HTMLButtonElement>, block: TimeBlock, handle: ScheduleHandle) {
    if (event.pointerType !== 'mouse' || event.button !== 0 || gesture.current) return;
    const target = event.currentTarget;
    target.setPointerCapture(event.pointerId);
    gesture.current = { block, handle, pointerId: event.pointerId, startY: event.clientY, target };
    setNotice('');
  }

  function updateGesture(event: PointerEvent<HTMLButtonElement>) {
    const current = gesture.current;
    if (!current || current.pointerId !== event.pointerId) return;
    const next = proposeSchedule(current.block, current.handle, (event.clientY - current.startY) / scale);
    setPreview(scheduleChanged(current.block, next) ? { ...next, id: current.block.id } : null);
  }

  function endGesture(event: PointerEvent<HTMLButtonElement>, commit: boolean) {
    const current = gesture.current;
    if (!current || current.pointerId !== event.pointerId) return;
    gesture.current = null;
    const proposal = proposeSchedule(current.block, current.handle, (event.clientY - current.startY) / scale);
    if (current.target.hasPointerCapture(event.pointerId)) current.target.releasePointerCapture(event.pointerId);
    setPreview(null);
    if (commit && scheduleChanged(current.block, proposal)) {
      void scheduleTimeBlock(current.block, proposal).catch((error: unknown) =>
        setNotice(error instanceof Error ? error.message : 'Could not reschedule the block.'));
    }
  }

  function card(block: TimeBlock, positioned: boolean) {
    const task = taskMap.get(block.taskId ?? block.detachedFrom ?? '');
    const owned = activeTimer?.blockId === block.id ? activeTimer : null;
    const trackable = !!task || block.type === 'task' || !!block.association || !!block.detachedAssociation || measured.has(block.id);
    const habit = block.association?.kind === 'habit' ? entities?.habits.find(({ id }) => id === block.association?.id) : undefined;
    const routine = block.association?.kind === 'routine' ? entities?.routines.find(({ id }) => id === block.association?.id) : undefined;
    const title = timeBlockTitle(block, task, habit?.name ?? routine?.name);
    const actual = measured.get(block.id);
    const kind = block.association?.kind === 'habit' ? 'Habit' : block.association?.kind === 'routine' ? 'Routine' :
      block.detachedAssociation ? 'Detached ' + block.detachedAssociation.kind : block.detachedFrom ? 'Detached from task' : BLOCK_TYPES[block.type];
    const activeRun = routine && entities?.activeRun?.routineId === routine.id ? entities.activeRun : undefined;
    const status = activeRun ? activeRun.status === 'paused' ? 'Routine paused' : 'Routine running' :
      habit?.measurement && habit.eligible && habitQualification(habit.measurement, habit.progress).qualifies ? 'Qualified' :
      routine?.plannedRun?.status === 'complete' ? 'Completed' : habit?.archivedAt || routine?.archivedAt ? 'Archived' : '';
    const execution = owned ? owned.isRunning ? 'Running' : 'Paused' : status;
    const time = `${minuteLabel(block.startMinute)}–${minuteLabel(block.endMinute)}`;
    const tracking = actual ? `${minutes(block.endMinute - block.startMinute)} planned · ${formatDurationSeconds(actual.finalized +
      (liveBlock && liveBlock.id === block.id ? measuredLive?.live ?? 0 : 0))} measured` : '';
    const clock = blockClockNotice(block);
    const conflict = summary.conflicts.get(block.id);
    const warnings = [
      conflict?.overlap ? 'Overlaps another block' : '',
      conflict?.outside ? 'Outside availability' : '',
      conflict?.reserved ? 'Overlaps reserved time' : '',
      clock?.message ?? '',
    ].filter(Boolean);
    const slot = placements.get(block.id) ?? { lane: 0, lanes: 1 };
    const open = () => setEditor({ type: block.type, block });
    const handleText: Record<ScheduleHandle, string> = { move: 'Move', start: 'Resize start of', end: 'Resize end of' };
    return <div key={block.id} className={`planner-block planner-block-${block.type}${positioned ? ' planner-positioned' : ''}${trackable ? ' planner-has-tracking' : ''}`}
      style={positioned ? { top: (Math.max(start, block.startMinute) - start) * scale,
        height: (Math.min(end, block.endMinute) - Math.max(start, block.startMinute)) * scale,
        left: `calc(3.5rem + (100% - 3.5rem) * ${slot.lane / slot.lanes})`,
        width: `calc((100% - 3.5rem) / ${slot.lanes} - 3px)` } : undefined}>
      <button type="button" className="planner-block-open" aria-label={['Edit block ' + title, time, kind, execution, tracking, ...warnings].filter(Boolean).join(', ')}
        onClick={open}>
        <strong>{title}</strong>
        <span>{time} · {kind}{execution && ' · ' + execution}</span>
        {tracking && <span>{tracking}</span>}
        {warnings.length > 0 && <span className="planner-conflict-text">{warnings.join(' · ')}</span>}
      </button>
      {trackable && <button type="button" className="btn-icon planner-track-button" aria-label={`Tracking for ${title}, ${time}`}
        title="Block tracking" onClick={() => setTrackingId(block.id)}><Clock3 size={15} aria-hidden="true" /></button>}
      {positioned && <div className="planner-gesture-handles">
        {(['start', 'move', 'end'] as const).map((kind) => <button key={kind} type="button" className={`planner-gesture planner-gesture-${kind}`}
          aria-label={`${handleText[kind]} ${title}`} title={`${handleText[kind]} ${title}. Press Enter for the editor.`}
          onClick={(event) => { if (event.detail === 0 || event.nativeEvent instanceof PointerEvent && event.nativeEvent.pointerType !== 'mouse') open(); }}
          onPointerDown={(event) => startGesture(event, block, kind)} onPointerMove={updateGesture}
          onPointerUp={(event) => endGesture(event, true)} onPointerCancel={(event) => endGesture(event, false)}
          onLostPointerCapture={(event) => endGesture(event, false)}>
          {kind === 'move' ? <GripVertical size={14} /> : <span aria-hidden="true">↕</span>}
        </button>)}
      </div>}
    </div>;
  }

  const markers = Array.from({ length: 25 }, (_, index) => index * 60).filter((minute) => minute >= start && minute <= end);

  return <section className="day-planner" aria-label="Daily timeline">
    <div className="planner-row">
      <h2>Timeline</h2>
      <div className="planner-actions">
        <button type="button" className="btn btn-secondary" onClick={() => setEditor({ type: 'activity' })}><CalendarPlus size={16} /> Add Block</button>
        <button type="button" className="btn btn-primary" onClick={() => setEditor({ type: 'task' })}><Clock3 size={16} /> Schedule Task</button>
        <button type="button" className="btn btn-secondary" aria-expanded={preferences} onClick={() => setPreferences(!preferences)}>Planner settings</button>
      </div>
    </div>
    {preferences && <PlannerPreferences selectedWeekday={weekday} />}
    <section className="planner-summary" aria-label="Workload summary">
      <h3>Workload</h3>
      <dl>
        <div><dt>Available</dt><dd>{minutes(summary.available)}</dd></div>
        <div><dt>Planned work</dt><dd>{minutes(summary.task + summary.general)}</dd></div>
        <div><dt>Reserved</dt><dd>{minutes(summary.reserved)}</dd></div>
        <div><dt>Task time tracked on this date</dt><dd>{formatDurationSeconds(logged.tracked + live.tracked)}</dd></div>
        {measured.size > 0 && <div><dt>Measured on shown blocks</dt><dd>{formatDurationSeconds(measuredToday)}</dd></div>}
        <div><dt>Remaining capacity</dt><dd>{minutes(summary.free)}</dd></div>
      </dl>
      {summary.available === null && <p className="planner-help">Availability is unconfigured for this weekday.</p>}
      {summary.available === 0 && <p className="planner-help">Non-working day.</p>}
      <p className="planner-help">{summary.overlapping ? `${summary.overlapping} min overlapping` : 'No overlapping blocks'}
        {!!summary.outside && ` · ${summary.outside} min outside availability`}
        {!!summary.overbooked && ` · ${summary.overbooked} min overbooked`}</p>
      <details><summary>Workload details</summary>
        <dl>
          <div><dt>On this day’s blocks</dt><dd>{formatDurationSeconds(logged.onDayBlocks + live.onDayBlocks)}</dd></div>
          <div><dt>On other or removed blocks</dt><dd>{formatDurationSeconds(logged.otherBlocks + live.otherBlocks)}</dd></div>
          <div><dt>Unattributed</dt><dd>{formatDurationSeconds(logged.unattributed + live.unattributed)}</dd></div>
          <div><dt>This day’s blocks across all dates</dt><dd>{formatDurationSeconds(logged.onDayBlocksAllDates + live.onDayBlocksAllDates)}</dd></div>
        </dl>
        <p className="planner-help">The first three values break down work recorded on this date. The all-dates total follows the planned blocks.</p>
        {logged.hasUndatedHistory && <p className="planner-help">Older tracked totals without session dates are included in task totals only.</p>}
        <dl>
          <div><dt>Task work</dt><dd>{minutes(summary.task)}</dd></div>
          <div><dt>General work</dt><dd>{minutes(summary.general)}</dd></div>
          {(['habit', 'routine'] as const).map((kind) => <div key={kind}><dt>{kind === 'habit' ? 'Planned habits' : 'Planned routines'}</dt>
            <dd>{minutes(measuredBlocks.filter((block) => block.association?.kind === kind)
              .reduce((sum, block) => sum + block.endMinute - block.startMinute, 0))}</dd></div>)}
          <div><dt>Calendar occupied</dt><dd>{minutes(summary.occupied)}</dd></div>
          <div><dt>Total reserved on calendar</dt><dd>{minutes(summary.calendarReserved)}</dd></div>
          <div><dt>Outside availability</dt><dd>{minutes(summary.outside)}</dd></div>
          <div><dt>Overbooked</dt><dd>{minutes(summary.overbooked)}</dd></div>
        </dl>
        {linkedTaskIds.length > 0 && <ul>{linkedTaskIds.map((id) => {
          const task = taskMap.get(id);
          const timestamp = activeTimer ? focusTimerEnd(focusWorkflow, activeTimer, now.getTime()) : now.getTime();
          return task && <li key={id}>{task.title} · {minutes(remainingTaskMinutes(task, activeTimer, timestamp, linkedHistory.get(id)))} estimated remaining · {minutes(planned.get(id) ?? 0)} planned ahead</li>;
        })}</ul>}
      </details>
    </section>
    {notice && <p role="alert">{notice}</p>}
    {historyError && <p role="alert">{historyError}</p>}
    {blocks.length === 0 && <p className="planner-help">No blocks on this day. Add a block or schedule an existing task.</p>}
    {outside > 0 && <p className="planner-help">{outside} {outside === 1 ? 'block extends' : 'blocks extend'} outside the visible hours. See the agenda or show all hours.</p>}
    <button type="button" className="btn btn-secondary planner-hours" onClick={() => setShowAllHours(!showAllHours)}>
      {showAllHours ? 'Show configured hours' : 'Show all hours'}
    </button>
    {preview && <p role="status" className="planner-preview-label">{minuteLabel(preview.startMinute)}–{minuteLabel(preview.endMinute)} · {preview.endMinute - preview.startMinute} min</p>}
    <div className={`planner-grid${needsAgenda ? ' planner-grid-crowded' : ''}`} style={{ height: (end - start) * scale + 24 }}>
      {markers.map((minute) => (
        <div className="planner-hour" key={minute} style={{ top: (minute - start) * scale }}><span>{minuteLabel(minute)}</span></div>
      ))}
      {date === selectedDate && <div className="planner-now" style={{ top: (Math.max(start, Math.min(end, nowMinute)) - start) * scale }}>
        <span>Now {minuteLabel(nowMinute)}{nowMinute < start || nowMinute >= end ? ' · outside visible hours' : ''}</span>
      </div>}
      {!needsAgenda && visible.map((block) => card(block, true))}
      {preview && preview.startMinute < end && preview.endMinute > start && <div className="planner-drop-preview" aria-hidden="true"
        style={{ top: (Math.max(start, preview.startMinute) - start) * scale,
          height: (Math.min(end, preview.endMinute) - Math.max(start, preview.startMinute)) * scale }} />}
    </div>
    {blocks.length > 0 && <div className={`planner-agenda${needsAgenda || outside ? ' planner-agenda-visible' : ''}`}>
      <h3>Agenda</h3>
      {blocks.map((block) => card(block, false))}
    </div>}
    {trackingBlock && (trackingBlock.association || trackingBlock.detachedAssociation || byBlock.has(trackingBlock.id) && !trackingBlock.taskId
      ? <EntityBlockTracking block={trackingBlock} entities={entities} sessions={byBlock.get(trackingBlock.id)}
        onClose={() => setTrackingId(null)} />
      : <BlockTracking block={trackingBlock} priorMeasured={measured.get(trackingBlock.id)?.finalized}
        task={taskMap.get(trackingBlock.taskId ?? trackingBlock.detachedFrom ?? '')}
        onEditTask={onEditTask} onClose={() => setTrackingId(null)} />)}
    {editor && <TimeBlockEditor date={selectedDate} initialType={editor.type} block={editor.block} onClose={() => setEditor(null)} />}
  </section>;
}

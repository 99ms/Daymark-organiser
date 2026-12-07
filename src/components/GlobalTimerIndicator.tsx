import { indexTrackedSessions, taskTimeMetrics } from '../utils/plannerTracking';
import { focusTimerEnd } from '../utils/focusWorkflow';
import React, { useState, useEffect, useMemo } from 'react';
import { useOrganiser } from '../context/useOrganiser';
import { formatDurationSeconds } from '../utils/timerUtils';
import { Play, Pause, Square, Timer, AlertCircle } from 'lucide-react';

export const GlobalTimerIndicator: React.FC = () => {
  const { activeTimer, focusWorkflow, tasks, pauseTimer, resumeTimer, stopTimer, setCurrentView, setSelectedDate, navigateMeasured } = useOrganiser();

  const isRunning = !!activeTimer?.isRunning;
  const isPaused = activeTimer ? !activeTimer.isRunning : false;

  // Local tick for live rerender only when timer is running
  const [, setTick] = useState(0);

  useEffect(() => {
    if (!isRunning) return;
    const interval = setInterval(() => {
      setTick((t) => (t + 1) % 1000000);
    }, 1000);
    return () => clearInterval(interval);
  }, [isRunning]);

  const taskId = activeTimer?.taskId;
  const activeTask = useMemo(() => tasks.find((task) => task.id === taskId), [tasks, taskId]);
  const history = useMemo(() => indexTrackedSessions(activeTask), [activeTask]);
  if (!activeTimer || (!activeTask && !activeTimer.owner)) return null;

  const end = focusTimerEnd(focusWorkflow, activeTimer, Date.now());
  const { finalized, live } = activeTask ? taskTimeMetrics(activeTask, activeTimer, end, history) : {
    finalized: activeTimer.owner ? activeTimer.trackedSeconds ?? 0 : 0,
    live: isRunning ? Math.max(0, Math.floor((end - Date.parse(activeTimer.startTime)) / 1000)) : 0,
  };
  const totalTrackedSeconds = finalized + live;
  const title = activeTask?.title ?? (activeTimer.owner ? [activeTimer.context, activeTimer.label].filter(Boolean).join(' / ') : '');
  const type = activeTimer.owner?.kind === 'habit' ? 'Habit' : activeTimer.owner ? 'Routine step' : 'Task';
  const estimatedSeconds = activeTimer.owner ? activeTimer.targetSeconds ?? 0 : (activeTask?.duration ?? 0) * 60;
  const hasEstimate = estimatedSeconds > 0;
  const isOvertime = hasEstimate && totalTrackedSeconds > estimatedSeconds;
  const overtimeSeconds = isOvertime ? totalTrackedSeconds - estimatedSeconds : 0;

  const handleTogglePlayPause = async (e: React.MouseEvent) => {
    e.stopPropagation();
    if (isRunning) await pauseTimer(activeTimer);
    else await resumeTimer(activeTimer);
  };

  const handleStop = async (e: React.MouseEvent) => {
    e.stopPropagation();
    await stopTimer(activeTimer);
  };

  const handleNavigateToTask = () => {
    if (activeTimer.owner) {
      navigateMeasured(activeTimer.owner);
    } else if (activeTask?.dueDate) {
      setSelectedDate(activeTask.dueDate);
      setCurrentView('day');
    } else {
      setCurrentView('inbox');
    }
  };

  return (
    <aside
      className="global-timer-bar"
      role="complementary"
      aria-label={activeTimer.owner ? 'Active Timer Bar' : 'Active Task Timer Bar'}
      style={{
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'space-between',
        padding: '0.45rem 1rem',
        backgroundColor: isOvertime
          ? 'rgba(239, 68, 68, 0.12)'
          : isPaused
          ? 'rgba(245, 158, 11, 0.12)'
          : 'var(--accent-light)',
        borderBottom: `1px solid ${
          isOvertime ? '#ef4444' : isPaused ? '#f59e0b' : 'var(--accent-primary)'
        }`,
        zIndex: 25,
        animation: 'fadeIn 0.2s ease-in',
      }}
    >
      {/* Clickable Info Section (navigates to the task) */}
      <button
        type="button"
        onClick={handleNavigateToTask}
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: '0.65rem',
          background: 'none',
          border: 'none',
          padding: 0,
          cursor: 'pointer',
          textAlign: 'left',
          minWidth: 0,
          flex: 1,
          color: 'inherit',
        }}
        title={'Open ' + type.toLowerCase() + ': ' + title}
        aria-label={'Active ' + type.toLowerCase() + ': ' + title + '. Open owner.'}
      >
        <span
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            color: 'var(--text-primary)',
            flexShrink: 0,
          }}
        >
          <Timer size={18} className={isRunning ? 'animate-pulse' : ''} />
        </span>

        <span
          style={{
            fontSize: 'var(--font-sm)',
            fontWeight: 600,
            color: 'var(--text-primary)',
            whiteSpace: 'nowrap',
            overflow: 'hidden',
            textOverflow: 'ellipsis',
            maxWidth: 'min(360px, 45vw)',
          }}
        >
          {activeTimer.owner && <small>{type} · </small>}{title}
        </span>

        {/* State Tag */}
        <span
          style={{
            fontSize: '11px',
            padding: '0.15rem 0.45rem',
            borderRadius: 'var(--radius-sm)',
            fontWeight: 700,
            textTransform: 'uppercase',
            letterSpacing: '0.04em',
            backgroundColor: isOvertime
              ? 'rgba(239, 68, 68, 0.2)'
              : isPaused
              ? 'rgba(245, 158, 11, 0.2)'
              : 'rgba(99, 102, 241, 0.2)',
            color: 'var(--text-primary)',
          }}
        >
          {isPaused ? 'Paused' : isOvertime ? 'Overtime' : 'Running'}
        </span>
      </button>

      {/* Metrics & Quick Controls */}
      <div style={{ display: 'flex', alignItems: 'center', gap: '0.85rem', flexShrink: 0 }}>
        {/* Time display */}
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: '0.35rem',
            fontFamily: 'monospace',
            fontSize: 'var(--font-base)',
            fontWeight: 700,
            color: 'var(--text-primary)',
          }}
          aria-live="off"
        >
          <span>{formatDurationSeconds(totalTrackedSeconds)}</span>
          {hasEstimate && (
            <span style={{ fontSize: 'var(--font-xs)', fontFamily: 'var(--font-family)', color: 'var(--text-secondary)' }}>
              / {activeTimer.owner ? formatDurationSeconds(estimatedSeconds) : activeTask?.duration + 'm'}
              {isOvertime && (
                <span
                  style={{
                    color: 'var(--text-primary)',
                    marginLeft: '0.25rem',
                    fontWeight: 600,
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: '0.15rem',
                  }}
                  title={`Overtime: +${formatDurationSeconds(overtimeSeconds)}`}
                >
                  <AlertCircle size={12} />+{formatDurationSeconds(overtimeSeconds)}
                </span>
              )}
            </span>
          )}
        </div>

        {/* Controls */}
        <div style={{ display: 'flex', alignItems: 'center', gap: '0.35rem' }}>
          <button
            type="button"
            onClick={handleTogglePlayPause}
            disabled={!!(activeTimer.owner && activeTimer.pausedByRoutine)}
            className="btn-icon"
            style={{
              width: 32,
              height: 32,
              color: 'var(--text-primary)',
              backgroundColor: 'var(--bg-secondary)',
              border: '1px solid var(--border-color)',
              borderRadius: 'var(--radius-sm)',
            }}
            title={activeTimer.owner && activeTimer.pausedByRoutine ? 'Resume from the routine' : isRunning ? 'Pause active timer' : 'Resume active timer'}
            aria-label={
              isRunning
                ? `Pause timer for "${title}"`
                : `Resume timer for "${title}"`
            }
          >
            {isRunning ? <Pause size={15} /> : <Play size={15} fill="currentColor" />}
          </button>

          <button
            type="button"
            onClick={handleStop}
            className="btn-icon"
            style={{
              width: 32,
              height: 32,
              color: 'var(--text-primary)',
              backgroundColor: 'var(--bg-secondary)',
              border: '1px solid var(--border-color)',
              borderRadius: 'var(--radius-sm)',
            }}
            title="Stop and save timer"
            aria-label={`Stop timer for "${title}"`}
          >
            <Square size={13} fill="currentColor" />
          </button>
        </div>
      </div>
    </aside>
  );
};

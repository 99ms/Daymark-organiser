import { useEffect, useMemo, useRef, useState } from 'react';
import { HabitDialog, HabitEditor, HabitProgressEditor } from '../components/HabitForms';
import { HabitHistory } from '../components/HabitHistory';
import { RoutinePanel } from '../components/RoutinePanel';
import { MeasuredTimerControls } from '../components/MeasuredTimerControls';
import { useOrganiser } from '../context/useOrganiser';
import { HABIT_INVALIDATION_PREFIX, HABIT_WORKSPACE_CHANGED } from '../services/db';
import { readHabitDashboard, writeHabit, type HabitDashboardRow, type HabitOperation } from '../services/habits';
import type { HabitEntry, HabitVersion } from '../types/habits';
import { combineHabitCounts, formatHabitValue, habitConsistency, habitCounts, habitRate, type HabitCounts } from '../utils/habitConsistency';
import {
  habitDate, habitDayEligibility, habitQualification, habitScheduleLabel, habitTarget, habitWeekStart, habitWeeklyQuota, resolveHabitVersion,
} from '../utils/habitSchedule';
import { ACTIVE_TIMER_STORAGE_KEY } from '../utils/timerUtils';
import './habits.css';

const views = ['Today', 'All Habits', 'History', 'Routines'] as const;
const minute = 60_000;
type HabitSubview = typeof views[number];
type Overlay =
  | { kind: 'create' }
  | { kind: 'edit' | 'pause' | 'delete'; row: HabitDashboardRow }
  | { kind: 'add' | 'correct'; row: HabitDashboardRow; date: string; version: HabitVersion; entry?: HabitEntry };

function pendingFor(row: HabitDashboardRow, today: string) {
  return row.versions.find(({ effectiveDate }) => effectiveDate > today);
}

function clockTime(now: number, zone: string) {
  return new Intl.DateTimeFormat('en-GB', { timeZone: zone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(now);
}

function rateText(counts: HabitCounts) {
  const rate = habitRate(counts);
  return rate === null ? 'No closed opportunities' : Math.round(rate * 100) + '% · ' + counts.completed + ' of ' + counts.eligible;
}

export function HabitsView() {
  const { workspaceGeneration, categories, addToast, activeTimer, measuredDestination, clearMeasuredDestination,
    plannerDestination, clearPlannerDestination } = useOrganiser();
  const [view, setView] = useState<HabitSubview>('Today');
  const [filter, setFilter] = useState('active');
  const [historyId, setHistoryId] = useState('');
  const [overlay, setOverlay] = useState<Overlay>();
  const [loaded, setLoaded] = useState<{ rows: HabitDashboardRow[]; includesEntries: boolean; now: number }>();
  const [now, setNow] = useState(Date.now);
  const [refresh, setRefresh] = useState(0);
  const [feedback, setFeedback] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const writing = useRef(false);
  const showToday = view === 'Today';
  const lastData = useRef<{ rows: HabitDashboardRow[]; includesEntries: boolean; now: number }>(undefined);
  const navigated = useRef<typeof measuredDestination>(null);

  useEffect(() => {
    if (!plannerDestination) return;
    const destination = plannerDestination;
    if (destination.kind === 'habit' && !loaded) return;
    const archived = destination.kind === 'habit' && loaded?.rows.find(({ habit }) => habit.id === destination.id)?.habit.archivedAt;
    const targetView = destination.kind === 'routine' ? 'Routines' :
      destination.section === 'history' ? 'History' : archived ? 'All Habits' : 'Today';
    if (view !== targetView) {
      setView(targetView);
      if (targetView === 'History') setHistoryId(destination.id);
      if (archived) setFilter('all');
      return;
    }
    if (archived && targetView === 'All Habits' && filter !== 'all') { setFilter('all'); return; }
    if (targetView === 'History' && historyId !== destination.id) { setHistoryId(destination.id); return; }
    const id = targetView === 'History' ? 'habit-history' :
      destination.kind === 'routine' ? destination.section === 'history' ? 'routine-execution-history' :
        destination.section === 'execution' ? 'routine-active-' + destination.id : 'routine-definition-' + destination.id :
      archived ? 'habit-definition-' + destination.id : 'habit-timer-' + destination.id;
    let attempts = 0;
    let timer = 0;
    const focus = () => {
      const target = document.getElementById(id);
      if (target) { target.focus(); clearPlannerDestination(); }
      else if (++attempts < 30) timer = window.setTimeout(focus, 50);
      else clearPlannerDestination();
    };
    focus();
    return () => window.clearTimeout(timer);
  }, [plannerDestination, clearPlannerDestination, filter, historyId, loaded, view]);

  useEffect(() => {
    if (!measuredDestination || navigated.current === measuredDestination) return;
    if (!showToday) { setView('Today'); return; }
    const owner = measuredDestination.owner;
    const id = owner.kind === 'habit' ? 'habit-timer-' + owner.habitId : 'routine-timer-' + owner.runId + '-' + owner.stepId;
    let retries = 0;
    let timer = 0;
    const locate = () => {
      const target = document.getElementById(id);
      if (target) {
        navigated.current = measuredDestination;
        target.focus({ preventScroll: true });
        target.scrollIntoView({ block: 'nearest' });
        clearMeasuredDestination();
      } else if (++retries < 40) timer = window.setTimeout(locate, 50);
    };
    locate();
    return () => window.clearTimeout(timer);
  }, [measuredDestination, showToday, clearMeasuredDestination]);

  useEffect(() => {
    const update = () => setRefresh((value) => value + 1);
    const onNotice = (event: StorageEvent) => {
      if (event.key === ACTIVE_TIMER_STORAGE_KEY && event.newValue?.startsWith(HABIT_INVALIDATION_PREFIX)) update();
    };
    const visible = () => { if (!document.hidden) update(); };
    const tick = window.setInterval(() => setNow(Date.now()), minute);
    window.addEventListener('focus', update);
    window.addEventListener('storage', onNotice);
    window.addEventListener(HABIT_WORKSPACE_CHANGED, update);
    document.addEventListener('visibilitychange', visible);
    return () => {
      window.clearInterval(tick);
      window.removeEventListener('focus', update);
      window.removeEventListener('storage', onNotice);
      window.removeEventListener(HABIT_WORKSPACE_CHANGED, update);
      document.removeEventListener('visibilitychange', visible);
    };
  }, []);

  useEffect(() => {
    let active = true;
    const fetchedAt = Date.now();
    void readHabitDashboard(workspaceGeneration, fetchedAt, showToday).then((rows) => {
      if (!active) return;
      const next = { rows, includesEntries: showToday, now: fetchedAt };
      lastData.current = next;
      setLoaded(next);
      setNow(fetchedAt);
    }).catch((failure: unknown) => {
      if (active) setError(failure instanceof Error ? failure.message : 'Could not load habits.');
    });
    return () => { active = false; };
  }, [workspaceGeneration, showToday, refresh]);

  useEffect(() => {
    const previous = lastData.current;
    if (!previous) return;
    if (previous.rows.some(({ habit }) => habitDate(previous.now, habit.timezone) !== habitDate(now, habit.timezone))) {
      setRefresh((value) => value + 1);
    }
  }, [now]);

  async function submit(operation: HabitOperation, message: string) {
    if (writing.current) throw new Error('A habit change is already saving.');
    writing.current = true;
    setBusy(true);
    setError('');
    setFeedback('');
    try {
      const result = await writeHabit(workspaceGeneration, operation);
      setFeedback(message);
      return result;
    } catch (failure) {
      // Refresh visible values while preserving the revision captured by an open dialog.
      setRefresh((value) => value + 1);
      throw failure;
    } finally {
      writing.current = false;
      setBusy(false);
    }
  }

  function report(failure: unknown) {
    setError(failure instanceof Error ? failure.message : 'Could not save the habit change.');
  }

  function act(operation: HabitOperation, message: string) {
    void submit(operation, message).catch(report);
  }

  async function skip(row: HabitDashboardRow, date: string, entry?: HabitEntry) {
    const target = { id: row.habit.id, date, kind: 'skip' } as const;
    const skipped = !entry?.skipped;
    const { entry: changed } = await submit({ ...target, skipped, revision: entry?.revision ?? null },
      skipped ? 'Day skipped. Saved progress is still available.' : 'Skip removed.');
    if (skipped && changed) addToast('Habit day skipped.', 'info', () => {
      act({ ...target, skipped: false, revision: changed.revision }, 'Skip removed.');
    });
  }

  const summary = useMemo(() => {
    if (!loaded?.includesEntries) return [];
    return loaded.rows.filter(({ habit }) => !habit.archivedAt).map((row) => {
      const { habit, versions, pauses, entries } = row;
      const today = habitDate(loaded.now, habit.timezone);
      const version = resolveHabitVersion(versions, today);
      const stats = habitConsistency(habit, versions, pauses, entries, today);
      return {
        row, today, version, entry: entries.find(({ localDate }) => localDate === today),
        eligibility: habitDayEligibility(habit, version, pauses, today),
        week: version?.schedule.kind === 'weekly' ? habitWeeklyQuota(habit, versions, pauses, entries, today) : undefined,
        streak: stats.streaks[version?.schedule.kind === 'weekly' ? 'weeks' : 'days'],
        weekly: habitCounts(stats.opportunities, habitWeekStart(today, habit.weekStart), today),
        monthly: habitCounts(stats.opportunities, today.slice(0, 7) + '-01', today),
      };
    });
  }, [loaded]);
  const rows = loaded?.rows ?? [];
  const eligible = summary.filter((item) => item.eligibility === 'eligible' && !item.entry?.skipped);
  const completed = eligible.filter(({ entry, version }) => version && habitQualification(version.measurement, entry?.value ?? 0).qualifies).length;
  const selectedHistory = rows.find(({ habit }) => habit.id === historyId) ?? rows[0];
  const close = () => setOverlay(undefined);
  function showHistory(id: string) { setHistoryId(id); setView('History'); }

  return <section className="habits-view">
    <div className="habit-row habit-header">
      <h1>Habits &amp; Routines</h1>
      {view !== 'Routines' && <button className="btn btn-primary" disabled={busy} onClick={() => setOverlay({ kind: 'create' })}>New habit</button>}
    </div>
    <nav className="habit-row habit-navigation" aria-label="Habit views">
      {views.map((name) => <button className="btn btn-secondary" key={name} aria-pressed={view === name} onClick={() => setView(name)}>{name}</button>)}
    </nav>
    <div className="habit-feedback" role="status" aria-live="polite">{feedback}</div>
    {error && <p role="alert" className="habit-error">{error} <button className="btn btn-secondary" onClick={() => {
      setError(''); setRefresh((value) => value + 1);
    }}>Refresh habits</button></p>}
    {view !== 'Routines' && !loaded && !error && <p role="status">Loading habits…</p>}
    {view !== 'Routines' && loaded && !rows.length && <p>No habits yet. Create a habit to start logging.</p>}
    {(showToday || view === 'Routines') && <RoutinePanel todayOnly={showToday}
      destination={plannerDestination?.kind === 'routine' ? plannerDestination.section : undefined} />}

    {showToday && rows.length > 0 && <section aria-label="Today’s habits">
      {!loaded?.includesEntries ? <p role="status">Loading today’s habits…</p> : <>
        <div className="habit-totals">
          <strong>{completed} of {eligible.length} eligible habits complete</strong>
          <span>This week · {rateText(combineHabitCounts(summary.map(({ weekly }) => weekly)))}</span>
          <span>This month · {rateText(combineHabitCounts(summary.map(({ monthly }) => monthly)))}</span>
        </div>
        {!summary.length && <p>There are no active habits.</p>}
        <ul className="habit-items">
          {summary.map(({ row, today, version, entry, eligibility, week, streak, weekly, monthly }) => {
            const { habit } = row;
            const value = entry?.value ?? 0;
            const measurement = version?.measurement;
            const progress = measurement && habitQualification(measurement, value);
            const canLog = Boolean(version && eligibility === 'eligible' && !entry?.skipped);
            const reminderDue = canLog && !progress?.qualifies && habit.reminderTime &&
              clockTime(now, habit.timezone) >= habit.reminderTime;
            const ownsTimer = activeTimer?.owner?.kind === 'habit' && activeTimer.owner.habitId === habit.id;
            return <li key={habit.id} className="habit-panel" id={'habit-timer-' + habit.id} tabIndex={-1}>
              <div className="habit-row">
                <HabitName row={row} />
                <button className="btn btn-secondary habit-push" onClick={() => showHistory(habit.id)}>History<span className="sr-only"> for {habit.name}</span></button>
              </div>
              {eligibility !== 'eligible' ? <p className="habit-muted">{eligibility === 'paused' ? 'Paused today' : 'Rest day or outside schedule'}</p> :
                entry?.skipped ? <p>Skipped today</p> : null}
              {version && measurement && progress && <div className="habit-progress">
                <span>{measurement.kind === 'binary' ? formatHabitValue(measurement, value) :
                  formatHabitValue(measurement, value) + ' of ' + formatHabitValue(measurement, habitTarget(measurement))}</span>
                <progress max={1} value={progress.fraction} aria-label={habit.name + ' progress'} />
              </div>}
              <p className="habit-muted">
                {week && <>This week · {week.qualifying} of {week.quota} qualifying days. </>}
                Closed {week ? 'week' : 'day'} streak · {streak.current} {week ? 'weeks' : 'days'}. Longest · {streak.longest}.
                {reminderDue && <> Reminder · {habit.reminderTime} ({habit.timezone}).</>}
              </p>
              <p className="habit-muted">Closed this week · {rateText(weekly)}. This month · {rateText(monthly)}.</p>
              {(canLog && measurement?.kind === 'duration' || ownsTimer) && <MeasuredTimerControls
                owner={{ kind: 'habit', habitId: habit.id }} label={habit.name} available={canLog && measurement?.kind === 'duration'}
                recorded={measurement?.kind === 'duration' ? value : undefined}
                target={measurement?.kind === 'duration' ? measurement.targetSeconds : undefined} />}
              {version && <div className="habit-row habit-actions">
                {canLog && measurement?.kind === 'binary' && !progress?.qualifies && <button className="btn btn-primary" disabled={busy}
                  onClick={() => act({ kind: 'log', id: habit.id, date: today, operationId: crypto.randomUUID(), value: 1 }, 'Habit recorded.')}>Mark complete</button>}
                {canLog && measurement?.kind !== 'binary' && <button className="btn btn-primary"
                  onClick={() => setOverlay({ kind: 'add', row, version, date: today, entry })} disabled={busy}>Add progress</button>}
                {canLog && <button className="btn btn-secondary" onClick={() => setOverlay({ kind: 'correct', row, version, date: today, entry })}
                  disabled={busy}>Correct total</button>}
                {(eligibility === 'eligible' || entry?.skipped) && <button className="btn btn-secondary" disabled={busy}
                  onClick={() => void skip(row, today, entry).catch(report)}>{entry?.skipped ? 'Undo skip' : 'Skip today'}</button>}
              </div>}
            </li>;
          })}
        </ul>
      </>}
    </section>}

    {view === 'All Habits' && <section aria-label="Manage habits">
      <label className="habit-filter">Show <select value={filter} onChange={(event) => setFilter(event.target.value)}>
        <option value="active">Active habits</option><option value="archived">Archived habits</option><option value="all">All habits</option>
      </select></label>
      <ul className="habit-items">
        {rows.filter(({ habit }) => filter === 'all' || Boolean(habit.archivedAt) === (filter === 'archived')).map((row) => {
          const { habit } = row;
          const day = habitDate(now, habit.timezone);
          const version = resolveHabitVersion(row.versions, day);
          const pending = pendingFor(row, day);
          const id = { id: habit.id, revision: habit.revision };
          return <li key={habit.id} className="habit-panel" id={'habit-definition-' + habit.id} tabIndex={-1}>
            <HabitName row={row} />
            {habit.description && <p>{habit.description}</p>}
            <p className="habit-muted">{version && habitScheduleLabel(version.schedule)} · {habit.timezone}{habit.archivedAt && ' · Archived'}
              {habit.categoryId && <> · {categories.find(({ id }) => id === habit.categoryId)?.name}</>}
            </p>
            {pending && <div className="habit-row">
              <span>Scheduled for {pending.effectiveDate} · {habitScheduleLabel(pending.schedule)} · {pending.measurement.kind === 'binary'
                ? 'Completion check' : 'Target ' + formatHabitValue(pending.measurement, habitTarget(pending.measurement))}
                {' · Starts ' + pending.startDate}{pending.endDate ? ' · Ends ' + pending.endDate : ' · No end date'}</span>
              <button className="btn btn-secondary" disabled={busy} onClick={() => act({
                ...id, kind: 'cancel-configuration', effectiveDate: pending.effectiveDate,
              }, 'Scheduled change cancelled.')}>Cancel scheduled change</button>
            </div>}
            {row.pauses.length > 0 && <ul className="habit-pauses">
              {row.pauses.map(({ startDate, endDate }) => <li key={startDate}>
                <span>Paused {startDate} through {endDate}</span>
                <button className="btn btn-secondary" disabled={busy}
                  onClick={() => act({ ...id, kind: 'remove-pause', from: startDate }, 'Pause removed.')}>Remove pause</button>
              </li>)}
            </ul>}
            <div className="habit-row habit-actions">
              <button className="btn btn-secondary" disabled={busy} onClick={() => setOverlay({ kind: 'edit', row })}>Edit</button>
              <button className="btn btn-secondary" disabled={busy} onClick={() => act({ ...id, kind: 'duplicate' }, 'Habit duplicated with empty history.')}>Duplicate</button>
              <button className="btn btn-secondary" disabled={busy} onClick={() => setOverlay({ kind: 'pause', row })}>Pause dates</button>
              <button className="btn btn-secondary" disabled={busy} onClick={() => act({ ...id, kind: habit.archivedAt ? 'restore' : 'archive' },
                habit.archivedAt ? 'Habit restored.' : 'Habit archived.')}>{habit.archivedAt ? 'Restore' : 'Archive'}</button>
              <button className="btn btn-secondary" disabled={busy} onClick={() => setOverlay({ kind: 'delete', row })}>Delete</button>
              <button className="btn btn-secondary" onClick={() => showHistory(habit.id)}>History</button>
            </div>
          </li>;
        })}
      </ul>
    </section>}

    {view === 'History' && selectedHistory && <>
      <label className="habit-filter">Habit <select value={selectedHistory.habit.id} onChange={(event) => setHistoryId(event.target.value)}>
        {rows.map(({ habit }) => <option key={habit.id} value={habit.id}>{habit.name}{habit.archivedAt ? ' (archived)' : ''}</option>)}
      </select></label>
      <HabitHistory key={selectedHistory.habit.id} habit={selectedHistory.habit} generation={workspaceGeneration} now={now} refresh={refresh}
        onCorrect={(date, version, entry) => setOverlay({ kind: 'correct', row: selectedHistory, date, version, entry })} />
    </>}

    {overlay?.kind === 'create' && <HabitEditor categories={categories} onClose={close} submit={submit} />}
    {overlay?.kind === 'edit' && <HabitEditor categories={categories} onClose={close} submit={submit}
      habit={overlay.row.habit} active={resolveHabitVersion(overlay.row.versions, habitDate(now, overlay.row.habit.timezone))}
      pending={pendingFor(overlay.row, habitDate(now, overlay.row.habit.timezone))} />}
    {(overlay?.kind === 'add' || overlay?.kind === 'correct') && <HabitProgressEditor
      habit={overlay.row.habit} version={overlay.version} date={overlay.date} entry={overlay.entry}
      correction={overlay.kind === 'correct'} onClose={close} submit={submit} />}
    {overlay?.kind === 'pause' && <HabitDialog title="Pause habit" submitLabel="Save pause" onClose={close}
      onSubmit={async (fields) => {
        const { id, revision } = overlay.row.habit;
        await submit({ kind: 'pause', id, revision, from: String(fields.get('from')), until: String(fields.get('until')) }, 'Pause saved.');
      }}>
      <p>Paused dates keep any progress already recorded.</p>
      <div className="management-fields">
        <label>First paused date<input type="date" required name="from" defaultValue={habitDate(now, overlay.row.habit.timezone)} /></label>
        <label>Last paused date<input type="date" required name="until" defaultValue={habitDate(now, overlay.row.habit.timezone)} /></label>
      </div>
    </HabitDialog>}
    {overlay?.kind === 'delete' && <HabitDialog title="Delete habit" submitLabel="Delete habit" onClose={close}
      onSubmit={async () => {
        const { id, revision } = overlay.row.habit;
        const { deletion } = await submit({ kind: 'delete', id, revision, confirmed: true }, 'Habit deleted.');
        if (deletion) addToast('Habit deleted.', 'info', () => {
          act({ kind: 'undo-delete', deletion }, 'Habit restored.');
        });
      }}>
      <p>Delete {overlay.row.habit.name} and its recorded history?</p>
    </HabitDialog>}
  </section>;
}

function HabitName({ row }: { row: HabitDashboardRow }) {
  const habit = row.habit;
  return <h3 className="habit-name"><span aria-hidden="true" style={{ borderColor: /^#[0-9a-f]{6}$/i.test(habit.color ?? '') ? habit.color : undefined }}>
    {habit.icon || '✓'}</span>{habit.name}</h3>;
}

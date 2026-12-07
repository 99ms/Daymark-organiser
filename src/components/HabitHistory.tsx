import { useEffect, useMemo, useState } from 'react';
import type { HabitDefinition, HabitEntry, HabitVersion } from '../types/habits';
import { readHabitDayCredits, readHabitHistory } from '../services/habits';
import { formatHabitValue, habitConsistency, habitCounts, habitRate } from '../utils/habitConsistency';
import { habitDate, habitDayBounds, habitDayEligibility, habitQualification, habitScheduleLabel, habitTarget, habitWeekStart, resolveHabitVersion, shiftHabitDate } from '../utils/habitSchedule';
import { useMeasuredSessions } from '../utils/useMeasuredSessions';
import { measuredIntervalSeconds } from '../utils/measuredTime';
import { formatDurationSeconds } from '../utils/timerUtils';

const dateLabel = new Intl.DateTimeFormat(undefined, { dateStyle: 'full', timeZone: 'UTC' });
const monthLabel = new Intl.DateTimeFormat(undefined, { month: 'long', year: 'numeric', timeZone: 'UTC' });
const displayDate = (date: string) => dateLabel.format(new Date(date + 'T00:00:00Z'));
const monthStart = (date: string) => date.slice(0, 7) + '-01';
const nextMonth = (date: string) => monthStart(shiftHabitDate(monthStart(date), 32));
const previousMonth = (date: string) => monthStart(shiftHabitDate(monthStart(date), -1));

function historyStatus(habit: HabitDefinition, version: HabitVersion | undefined, pauses: Awaited<ReturnType<typeof readHabitHistory>>['pauses'],
  date: string, entry: HabitEntry | undefined, today: string) {
  if (!version || date < version.startDate || (version.endDate && date > version.endDate)) return 'Outside schedule';
  const eligible = habitDayEligibility(habit, version, pauses, date);
  if (eligible === 'rest') return 'Rest day';
  if (eligible === 'paused') return 'Paused';
  if (eligible === 'archived') return 'Archived';
  if (entry?.skipped) return 'Skipped';
  if (entry && habitQualification(version.measurement, entry.value).qualifies) return 'Completed';
  if (entry?.value) return 'Partial progress';
  if (date > today) return 'Upcoming';
  if (date === today) return 'Open';
  return version.schedule.kind === 'weekly' ? 'Uncredited' : 'Missed';
}

export function HabitHistory({ habit, generation, now, refresh, onCorrect }: {
  habit: HabitDefinition; generation: string; now: number; refresh: number;
  onCorrect: (date: string, version: HabitVersion, entry?: HabitEntry) => void;
}) {
  const today = habitDate(now, habit.timezone);
  const { sessions, error: measuredError } = useMeasuredSessions('habit', habit.id, generation);
  const [month, setMonth] = useState(() => monthStart(today));
  const [date, setDate] = useState(today);
  const [list, setList] = useState(false);
  const [snapshot, setSnapshot] = useState<{ month: string; data: Awaited<ReturnType<typeof readHabitHistory>> }>();
  const [contributions, setContributions] = useState<{ date: string } & Awaited<ReturnType<typeof readHabitDayCredits>>>();
  const [error, setError] = useState('');
  const end = shiftHabitDate(nextMonth(month), -1);
  useEffect(() => {
    let current = true;
    const from = habitWeekStart(month, habit.weekStart);
    void readHabitHistory(habit.id, from, end, generation).then((data) => {
      if (current) { setSnapshot({ month, data }); setError(''); }
    }).catch((failure: unknown) => {
      if (current) setError(failure instanceof Error ? failure.message : 'Could not read history.');
    });
    return () => { current = false; };
  }, [habit.id, habit.weekStart, month, end, generation, refresh]);
  useEffect(() => {
    let current = true;
    void readHabitDayCredits(habit.id, date, generation).then((data) => {
      if (current) setContributions({ date, ...data });
    }).catch((failure: unknown) => {
      if (current) setError(failure instanceof Error ? failure.message : 'Could not read contributions.');
    });
    return () => { current = false; };
  }, [habit.id, date, generation, refresh]);
  const display = useMemo(() => {
    if (snapshot?.month !== month) return undefined;
    const { entries, pauses, versions } = snapshot.data;
    const byDate = new Map(entries.map((entry) => [entry.localDate, entry]));
    const days = [];
    for (let day = month; day <= end; day = shiftHabitDate(day, 1)) {
      const version = resolveHabitVersion(versions, day);
      const entry = byDate.get(day);
      days.push({ day, version, entry, status: historyStatus(habit, version, pauses, day, entry, today) });
    }
    const period = habitConsistency(habit, versions, pauses, entries, today, habitWeekStart(month, habit.weekStart), end);
    return { days, counts: habitCounts(period.opportunities, month, end) };
  }, [snapshot, month, end, habit, today]);
  const selected = display?.days.find(({ day }) => day === date);
  const measured = useMemo(() => {
    if (!sessions?.length) return [];
    const [open, close] = habitDayBounds(date, habit.timezone);
    return sessions.flatMap((session) => {
      const elapsed = measuredIntervalSeconds(Date.parse(session.startTime), Date.parse(session.endTime), open, close);
      return elapsed ? [{ session, elapsed, credited: session.credits.find((item) => item.date === date)?.seconds ?? 0 }] : [];
    });
  }, [sessions, date, habit.timezone]);
  const credits = contributions?.date === date && contributions.entryRevision === selected?.entry?.revision
    ? contributions.credits : undefined;
  const rate = display && habitRate(display.counts);
  const move = (target: string) => {
    setMonth(target);
    setDate(target === monthStart(today) ? today : target);
  };
  const columns = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  const offset = (new Date(month + 'T00:00:00Z').getUTCDay() - habit.weekStart + 7) % 7;
  const orderedColumns = columns.slice(habit.weekStart).concat(columns.slice(0, habit.weekStart));
  const calendar = !list && display;

  return <section className="habit-history" id="habit-history" tabIndex={-1} aria-label="Habit history">
    <div className="habit-row">
      <button className="btn btn-secondary" onClick={() => move(previousMonth(month))} aria-label="Previous month">‹</button>
      <h2>{monthLabel.format(new Date(month + 'T00:00:00Z'))}</h2>
      <button className="btn btn-secondary" onClick={() => move(nextMonth(month))} disabled={month >= monthStart(today)} aria-label="Next month">›</button>
      <button className="btn btn-secondary habit-history-toggle" aria-pressed={list} onClick={() => setList(!list)}>{list ? 'Show calendar' : 'Show list'}</button>
    </div>
    {error && <p role="alert">{error}</p>}
    {display ? <p>{rate == null ? 'No closed opportunities this month.' :
      Math.round(rate * 100) + '% · ' + display.counts.completed + ' of ' + display.counts.eligible + ' opportunities · ' + display.counts.partial + ' partial days'}
    </p> : !error && <p role="status">Loading history…</p>}
    {calendar && <div className="habit-calendar">
      {orderedColumns.map((day) => <span className="habit-muted" key={day}>{day}</span>)}
      {Array.from({ length: offset }, (_, index) => <span key={'blank' + index} />)}
      {calendar.days.map(({ day, status }) => <button key={day} type="button" data-status={status}
        aria-label={displayDate(day) + ', ' + status} aria-pressed={day === date} data-date={day} onClick={() => setDate(day)}
        onKeyDown={(event) => {
          const offset = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 }[event.key];
          if (!offset) return;
          event.preventDefault();
          const target = shiftHabitDate(day, offset);
          const next = event.currentTarget.parentElement?.querySelector<HTMLButtonElement>('[data-date="' + target + '"]');
          if (next) { next.focus(); setDate(target); }
        }}>
        {Number(day.slice(8))}<span>{status}</span>
      </button>)}
    </div>}
    {display && <ul className={'habit-date-list' + (list ? ' is-visible' : '')}>
      {display.days.map(({ day, status }) => <li key={day}>
        <button type="button" aria-pressed={day === date} onClick={() => setDate(day)}>{displayDate(day)} · {status}</button>
      </li>)}
    </ul>}
    {selected && <section className="habit-panel" aria-label="Selected date">
      <h3>{displayDate(selected.day)}</h3>
      <p>{selected.status}</p>
      {measuredError && <p role="alert">{measuredError}</p>}
      {measured.length > 0 && <section aria-label="Measured habit history">
        <h4>Measured time</h4>
        <ul>{measured.map(({ session, elapsed, credited }) => <li key={session.id}>
          {session.context ? session.context + ' / ' : ''}{session.label} · {formatDurationSeconds(elapsed)} elapsed ·{' '}
          {formatDurationSeconds(credited)} credited
        </li>)}</ul>
      </section>}
      {selected.version && <>
        <p>{habitScheduleLabel(selected.version.schedule)} · Configuration effective {selected.version.effectiveDate}</p>
        <p>Recorded {formatHabitValue(selected.version.measurement, selected.entry?.value ?? 0)}. Target {formatHabitValue(selected.version.measurement,
          habitTarget(selected.version.measurement))}.</p>
        <p>Schedule starts {selected.version.startDate}{selected.version.endDate ? ' and ends ' + selected.version.endDate : ''} · {habit.timezone}</p>
        <h4>Recorded contributions</h4>
        {!credits && <p className="habit-muted">Loading contributions…</p>}
        {credits && !credits.length && <p className="habit-muted">No contributions recorded.</p>}
        {Boolean(credits?.length) && <ul>
          {credits?.map((credit) => <li key={credit.id}>{credit.kind === 'reverse' ? 'Routine contribution reversed' :
            (credit.kind === 'set' ? 'Total set to ' : credit.kind === 'check' ? 'Checked ' : 'Added ') +
            formatHabitValue(selected.version!.measurement, credit.value)}
            {credit.routine && <> · {credit.routine.routineName} / {credit.routine.stepName}</>}
            {credit.measuredSessionId && <> · Measured session</>} · {new Date(credit.createdAt).toLocaleString()}</li>)}
        </ul>}
        {date <= today && <button className="btn btn-secondary" onClick={() => onCorrect(date, selected.version!, selected.entry)}>Correct total</button>}
      </>}
    </section>}
  </section>;
}

import { useEffect, useMemo, useRef, useState } from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { useOrganiser } from '../context/useOrganiser';
import { captureReview, readReview, watchReviews, undoReviewDelete, writeReview } from '../services/reviews';
import type { Review, ReviewKey, ReviewReflections } from '../types/reviews';
import { goalDate, goalMidnight, goalZone } from '../utils/goalTracking';
import { isHabitDate, shiftHabitDate } from '../utils/habitSchedule';
import { resolveReviewPeriod, reviewKey, REVIEW_TEXT_LIMIT } from '../utils/reviewRecords';
import { downloadReview } from '../utils/reviewExport';
import { priorityLines, reflectionLabels, REVIEW_CADENCES, REVIEW_LIMITATIONS, REVIEW_RATINGS, REVIEW_STATES,
  reviewCaptureTime, reviewCoverage, reviewDetailSections, reviewRange, reviewSummary } from '../utils/reviewPresentation';
import { ReviewHistory } from './ReviewHistory';
import './reviews.css';

const RATINGS = [
  ['productivity', 'Productivity'],
  ['energy', 'Energy'],
] as const;
const PERIOD_NAMES = { daily: 'day', weekly: 'week', monthly: 'month' };
const MIN_DATE = '0002-01-01';
const MAX_DATE = '9999-12-30';
const message = (error: unknown) => error instanceof Error ? error.message : 'The review could not be updated.';

function SavedMetrics({ review }: { review: Review }) {
  const { snapshot } = review;
  const { completedTasks, carryoverTasks, plannedSeconds, recordedSeconds, habits, routines } = snapshot;
  const sections = useMemo(() => reviewDetailSections(review), [review]);
  const empty = !completedTasks && !carryoverTasks && !plannedSeconds && !recordedSeconds && !habits.eligible && !routines.terminal;
  return <section className="review-card" aria-labelledby="review-metrics">
    <h2 id="review-metrics">Activity summary</h2>
    {empty && <p className="review-meta">No activity in this summary. You can still write a reflection.</p>}
    <dl className="review-metrics">
      {reviewSummary(snapshot).map(({ label, value, note }) => <div key={label}>
        <dt>{label}</dt><dd>{value}</dd>{note && <dd className="review-meta">{note}</dd>}
      </div>)}
    </dl>
    {snapshot.version === 1 && <p className="review-meta">This saved capture predates detailed breakdowns and comparisons.</p>}
    {sections.length > 0 && <div className="review-wide review-details">
      {sections.map(({ title, note, rows }) => <details key={title}>
        <summary>{title}</summary>
        {note && <p className="review-meta">{note}</p>}
        {rows.length ? <dl className="review-breakdown">{rows.map(([label, value, detail], index) =>
          <div key={index}><dt>{label}</dt><dd>{value}</dd>{detail && <dd className="review-meta">{detail}</dd>}</div>
        )}</dl> : <p className="review-meta">No retained results.</p>}
      </details>)}
    </div>}
    <details className="review-meta">
      <summary>How these figures are calculated</summary>
      <p>{REVIEW_LIMITATIONS}</p>
      <p>{reviewCoverage(snapshot)}</p>
    </details>
  </section>;
}

type OpenTask = (title: string, date?: string) => void;

export function ReviewsView({ initialKey, onOpenTask }: { initialKey?: ReviewKey; onOpenTask: OpenTask }) {
  const { workspaceGeneration, settings } = useOrganiser();
  const [selection, setSelection] = useState(() => {
    const date = initialKey?.[1] ?? goalDate(Date.now(), goalZone());
    return { date, key: initialKey ?? reviewKey('daily', resolveReviewPeriod('daily', date, { zone: goalZone(), weekStart: settings.startOfWeek })) };
  });
  const [history, setHistory] = useState(false);
  const focus = useRef<'heading' | 'date' | undefined>(initialKey ? 'heading' : undefined);
  return <div className="daily-review">
    {history ? <ReviewHistory generation={workspaceGeneration} onBack={() => { focus.current = 'heading'; setHistory(false); }}
      open={(key) => { focus.current = 'heading'; setSelection({ date: key[1], key }); setHistory(false); }} />
      : <PeriodReview key={selection.key.join('/')} date={selection.date} reviewId={selection.key} moveFocus={focus.current}
        select={(date, key) => { focus.current = 'date'; setSelection({ date, key }); }}
        openHistory={() => setHistory(true)} onOpenTask={onOpenTask} />}
  </div>;
}

function PeriodReview({ date, reviewId, select, moveFocus, openHistory, onOpenTask }: {
  date: string; reviewId: ReviewKey; select: (date: string, key: ReviewKey) => void; moveFocus?: 'date' | 'heading';
  openHistory: () => void; onOpenTask: OpenTask;
}) {
  const { workspaceGeneration, addToast, settings } = useOrganiser();
  const [saved, setSaved] = useState<Review | null>();
  const [editor, setEditor] = useState<{ revision: string; reflections: ReviewReflections }>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [feedback, setFeedback] = useState('');
  const [now, setNow] = useState(Date.now);
  const heading = useRef<HTMLHeadingElement>(null);
  const dateInput = useRef<HTMLInputElement>(null);
  const [cadence, from, until] = reviewId;
  const name = PERIOD_NAMES[cadence];
  const maxDate = cadence === 'monthly' ? '9999-11-30' : cadence === 'weekly' ? '9999-12-24' : MAX_DATE;
  const today = goalDate(now, goalZone());
  const future = from > today;
  const stale = !!editor && editor.revision !== saved?.revision;
  const reflections = editor?.reflections ?? saved?.reflections;
  const dirty = !!editor && (stale || JSON.stringify(reflections) !== JSON.stringify(saved?.reflections));
  const closed = !!saved && saved.period.end <= now;
  const needsRefresh = !!saved && saved.snapshot.capturedAt < saved.period.end;
  const editable = !!saved && saved.state !== 'finalized' && !stale;

  useEffect(() => {
    let request = 0;
    const reload = () => {
      const id = ++request;
      setNow(Date.now());
      void readReview(workspaceGeneration, [cadence, from, until]).then((review) => {
        if (request === id) setSaved(review ?? null);
      }, (failure) => {
        if (request === id) setError(message(failure));
      });
    };
    reload();
    const unsubscribe = watchReviews(reload);
    return () => {
      request++;
      unsubscribe();
    };
  }, [cadence, from, until, workspaceGeneration]);

  const boundary = saved?.period.end ?? (future ? goalMidnight(from, goalZone()) : undefined);
  useEffect(() => {
    if (boundary === undefined || boundary <= now) return;
    const timer = window.setTimeout(() => setNow(Date.now()), Math.min(boundary - now + 1, 2_147_483_647));
    return () => window.clearTimeout(timer);
  }, [boundary, now]);
  useEffect(() => {
    if (moveFocus === 'date') dateInput.current?.focus();
    if (moveFocus === 'heading') heading.current?.focus();
  }, [moveFocus]);

  function canLeave() {
    return !busy && (!dirty || window.confirm('Discard unsaved reflection edits and leave this review?'));
  }

  function navigate(next: string, nextCadence = cadence) {
    if (!isHabitDate(next) || next < MIN_DATE || next > (nextCadence === cadence ? maxDate : MAX_DATE)) return;
    try {
      const key = reviewKey(nextCadence, resolveReviewPeriod(nextCadence, next, { zone: goalZone(), weekStart: settings.startOfWeek }));
      if (key.join('/') === reviewId.join('/') || !canLeave()) return;
      select(next, key);
    } catch (failure) { setError(message(failure)); }
  }

  function updateField<K extends keyof ReviewReflections>(field: K, value: ReviewReflections[K]) {
    if (!saved || !reflections) return;
    const updated = { ...reflections, [field]: value };
    setEditor(JSON.stringify(updated) === JSON.stringify(saved.reflections) ? undefined : { revision: saved.revision, reflections: updated });
  }

  async function run(action: () => Promise<void>, label: string, focusHeading = false) {
    if (busy) return;
    setBusy(true);
    setError('');
    setFeedback('');
    try {
      await action();
      setFeedback(label);
      if (focusHeading) heading.current?.focus();
    } catch (failure) {
      setError(message(failure));
    } finally {
      setNow(Date.now());
      setBusy(false);
    }
  }

  function change(kind: 'save' | 'finalize' | 'reopen' | 'delete') {
    if (!saved || stale) return;
    if (kind === 'delete' && !window.confirm('Delete this review and its reflections?')) return;
    const action = kind === 'save' || kind === 'finalize' ? { kind, reflections: reflections! } : { kind };
    const labels = { save: 'Reflections saved.', finalize: 'Review finalized.', reopen: 'Review reopened.', delete: 'Review deleted.' };
    void run(async () => {
      const result = await writeReview(workspaceGeneration, reviewId, saved.revision, action);
      setEditor(undefined);
      setSaved(result.review ?? null);
      const deletion = result.deletion;
      if (deletion) addToast('Review deleted.', 'info', async () => {
        try { await undoReviewDelete(workspaceGeneration, deletion); }
        catch (failure) { addToast(message(failure), 'error'); }
      });
    }, labels[kind], kind !== 'save');
  }

  function refresh() {
    if (!saved || stale) return;
    void run(async () => {
      const review = await captureReview(workspaceGeneration, { kind: 'refresh', key: reviewId, revision: saved.revision });
      if (dirty && reflections) setEditor({ revision: review.revision, reflections });
      else setEditor(undefined);
      setSaved(review);
    }, 'Metrics refreshed.');
  }

  const priorities = priorityLines(reflections?.priorities ?? '');
  const [priority, setPriority] = useState('');
  const selectedPriority = priorities.includes(priority) ? priority : priorities[0];
  return <>
    <header className="review-heading">
      <h1 ref={heading} tabIndex={-1}>{REVIEW_CADENCES[cadence]} Review</h1>
      <div className="review-date">
        <label>Cadence<select value={cadence} disabled={busy} onChange={(event) => navigate(date, event.target.value as Review['cadence'])}>
          {Object.entries(REVIEW_CADENCES).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
        </select></label>
        <button type="button" className="btn btn-secondary" aria-label={`Previous ${name}`}
          disabled={busy || from <= MIN_DATE} onClick={() => navigate(shiftHabitDate(from, -1))}><ChevronLeft size={18} /></button>
        <label>Review date<input ref={dateInput} type="date" value={date} min={MIN_DATE} max={maxDate} disabled={busy}
          onChange={(event) => navigate(event.target.value)} /></label>
        <button type="button" className="btn btn-secondary" aria-label={`Next ${name}`}
          disabled={busy || until > maxDate} onClick={() => navigate(until)}><ChevronRight size={18} /></button>
        <button type="button" className="btn btn-secondary" disabled={busy} onClick={() => navigate(today)}>
          {cadence === 'daily' ? 'Today' : `Current ${name}`}
        </button>
        <button type="button" className="btn btn-secondary" disabled={busy} onClick={() => { if (canLeave()) openHistory(); }}>History</button>
      </div>
    </header>
    <p className="review-meta review-feedback">Period {reviewRange(from, until)}
      {cadence === 'weekly' && saved ? ` · Week starts ${saved.period.weekStart ? 'Monday' : 'Sunday'}` : ''}</p>
    {error && <p role="alert" className="review-message">{error}</p>}
    <p className="review-meta review-feedback" role="status">{busy ? 'Updating review…' : feedback}</p>
    {stale && <div className="review-card">
      <p>The saved review changed in another tab. Load the saved version to continue. This discards your unsaved reflection edits.</p>
      <button type="button" className="btn btn-secondary" onClick={() => { setEditor(undefined); setError(''); }}>Load saved version</button>
    </div>}
    {saved === undefined && !error && <p role="status">Loading review…</p>}
    {saved === null && !stale && <section className="review-card">
      <h2>No review for this period</h2>
      <p className="review-meta">{future ? 'You can start a review once this period begins.' : 'Start a draft to capture activity for this period and add your reflections.'}</p>
      <button type="button" className="btn btn-primary" disabled={busy || future} onClick={() => void run(async () => {
        setSaved(await captureReview(workspaceGeneration, { kind: 'create', cadence, date, zone: goalZone(), expectedKey: reviewId }));
      }, 'Review draft ready.', true)}>Start review</button>
    </section>}
    {saved && reflections && <>
      <div className="review-status">
        <strong>{REVIEW_STATES[saved.state]}</strong>
        <span className="review-meta">Metrics captured <time dateTime={new Date(saved.snapshot.capturedAt).toISOString()}>
          {reviewCaptureTime(saved)}
        </time> · {saved.period.zone}</span>
        <button type="button" className="btn btn-secondary" disabled={busy} onClick={() => downloadReview(saved)}>Export saved review</button>
      </div>
      <SavedMetrics review={saved} />
      <form className="review-card" onSubmit={(event) => { event.preventDefault(); if (editable && dirty && !busy) change('save'); }}>
        <h2>Reflections</h2>
        <div className="review-fields">
          {reflectionLabels(cadence).map(([field, label]) => <label key={field}>{label}
            <textarea maxLength={REVIEW_TEXT_LIMIT} rows={3} value={reflections[field]}
              readOnly={!editable || busy} onChange={(event) => updateField(field, event.target.value)} />
          </label>)}
        </div>
        <fieldset className="review-fields review-ratings">
          <legend>Optional self-assessments</legend>
          {RATINGS.map(([field, label]) => <label key={field}>{label}
            {editable ? <select value={reflections[field] ?? ''} disabled={busy}
              onChange={(event) => updateField(field, event.target.value ? Number(event.target.value) : null)}>
              <option value="">No response</option>
              {REVIEW_RATINGS.map((option, index) => <option key={option} value={index + 1}>{option}</option>)}
            </select> : <span>{REVIEW_RATINGS[(reflections[field] ?? 0) - 1] ?? 'No response'}</span>}
          </label>)}
        </fieldset>
        {editable && (!closed || needsRefresh) && <p className="review-meta">
          {closed ? 'Refresh metrics to capture the full period before finalizing.' : 'You can finalize after the period ends and you refresh the metrics.'}
        </p>}
        <div className="review-actions">
          {editable && <>
            <button type="submit" className="btn btn-primary" disabled={busy || !dirty}>Save reflections</button>
            <button type="button" className="btn btn-secondary" disabled={busy} onClick={refresh}>Refresh metrics</button>
            <button type="button" className="btn btn-secondary" disabled={busy || !closed || needsRefresh} onClick={() => change('finalize')}>Finalize review</button>
          </>}
          {saved.state === 'finalized' && !stale &&
            <button type="button" className="btn btn-secondary" disabled={busy} onClick={() => change('reopen')}>Reopen review</button>}
          {!stale && <button type="button" className="btn btn-secondary review-delete" disabled={busy}
            onClick={() => change('delete')}>Delete review</button>}
        </div>
      </form>
      {!!selectedPriority && <section className="review-card">
        <h2>Plan a task from a priority</h2>
        <label className="review-priority">Priority<select value={selectedPriority} disabled={stale || busy}
          onChange={(event) => setPriority(event.target.value)}>
          {[...new Set(priorities)].map((line) => <option key={line}>{line}</option>)}
        </select></label>
        <div className="review-actions">
          <button type="button" className="btn btn-primary" disabled={stale || busy} onClick={() => onOpenTask(selectedPriority)}>Create task</button>
          <button type="button" className="btn btn-secondary" disabled={stale || busy}
            onClick={() => onOpenTask(selectedPriority, until > today ? until : today)}>Schedule task</button>
        </div>
        <p className="review-meta">Open the task editor to confirm or change the details before saving.</p>
      </section>}
    </>}
  </>;
}

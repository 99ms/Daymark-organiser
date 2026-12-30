import { useEffect, useState } from 'react';
import { useOrganiser } from '../context/useOrganiser';
import type { ReviewKey } from '../types/reviews';
import { goalDate, goalMidnight, goalZone } from '../utils/goalTracking';
import { shiftHabitDate } from '../utils/habitSchedule';
import { priorityLines, REVIEW_CADENCES, REVIEW_STATES, reviewTitle } from '../utils/reviewPresentation';
import { resolveReviewPeriod, reviewKey } from '../utils/reviewRecords';
import { useSavedReviews } from '../utils/useSavedReviews';
import '../views/reviews.css';

const cadences = ['daily', 'weekly', 'monthly'] as const;

export default function OverviewReviews({ open }: { open: (key: ReviewKey) => void }) {
  const { workspaceGeneration, settings } = useOrganiser();
  const { reviews, error } = useSavedReviews(workspaceGeneration);
  const [, setClock] = useState(Date.now);
  const at = Date.now();
  const zone = goalZone();
  const today = goalDate(at, zone);
  useEffect(() => {
    const next = goalMidnight(shiftHabitDate(today, 1), zone);
    const timer = window.setTimeout(() => setClock(Date.now()), Math.max(0, next - Date.now() + 1));
    return () => window.clearTimeout(timer);
  }, [today, zone]);

  const drafts = reviews?.filter(({ state }) => state !== 'finalized') ?? [];
  const finalized = (reviews?.filter(({ state }) => state === 'finalized') ?? [])
    .sort((a, b) => (b.finalizedAt ?? 0) - (a.finalizedAt ?? 0));
  const priorityReview = finalized.find((review) => {
    if (!priorityLines(review.reflections.priorities).length) return false;
    const date = goalDate(at, review.period.zone);
    return resolveReviewPeriod(review.cadence, date, review.period).from === review.period.until;
  });
  return <section className="overview-reviews">
    <h3>Reviews</h3>
    {error && <p role="alert">{error}</p>}
    {!reviews && !error && <p role="status">Loading reviews…</p>}
    {reviews && <>
      <ul className="review-list">
        {cadences.map((cadence) => {
          const period = resolveReviewPeriod(cadence, today, { zone, weekStart: settings.startOfWeek });
          const key = reviewKey(cadence, period);
          const current = reviews.find((review) => review.cadence === cadence && review.period.from === period.from && review.period.until === period.until);
          return <li key={cadence}>
            <button type="button" className="btn btn-secondary" onClick={() => open(key)}>{REVIEW_CADENCES[cadence]} review</button>
            <span className="review-meta">{current ? REVIEW_STATES[current.state] : 'No draft'} · Period closes {period.until}</span>
          </li>;
        })}
      </ul>
      <h4>Outstanding drafts ({drafts.length})</h4>
      {drafts.length ? <ul className="review-list">{drafts.slice(0, 3).map((review) => {
        const key = reviewKey(review.cadence, review.period);
        return <li key={key.join('/')}>
          <button type="button" className="btn btn-secondary" onClick={() => open(key)}>{reviewTitle(key)}</button>
          <span className="review-meta">{REVIEW_STATES[review.state]}{review.period.end <= at ? ' · Period closed' : ''}</span>
        </li>;
      })}</ul> : <p className="review-meta">No outstanding drafts.</p>}
      <h4>Recently finalized</h4>
      {finalized.length ? <ul className="review-list">{finalized.slice(0, 3).map((review) => {
        const key = reviewKey(review.cadence, review.period);
        return <li key={key.join('/')}><button type="button" className="btn btn-secondary" onClick={() => open(key)}>{reviewTitle(key)}</button></li>;
      })}</ul> : <p className="review-meta">No finalized reviews.</p>}
      {priorityReview && <>
        <h4>Priorities for the current period</h4>
        <ul className="review-priority-lines">{priorityLines(priorityReview.reflections.priorities).slice(0, 3)
          .map((line, index) => <li key={index}>{line}</li>)}</ul>
        <button type="button" className="btn btn-secondary" onClick={() => open(reviewKey(priorityReview.cadence, priorityReview.period))}>
          Open source review
        </button>
      </>}
    </>}
  </section>;
}

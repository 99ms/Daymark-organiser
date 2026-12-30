import { useEffect, useRef, useState } from 'react';
import type { ReviewKey } from '../types/reviews';
import { REVIEW_CADENCES, REVIEW_STATES, reviewCaptureTime, reviewTitle } from '../utils/reviewPresentation';
import { reviewKey } from '../utils/reviewRecords';
import { useSavedReviews } from '../utils/useSavedReviews';

export function ReviewHistory({ generation, open, onBack }: {
  generation: string; open: (key: ReviewKey) => void; onBack: () => void;
}) {
  const { reviews, error } = useSavedReviews(generation);
  const [cadence, setCadence] = useState('');
  const [state, setState] = useState('');
  const [from, setFrom] = useState('');
  const [through, setThrough] = useState('');
  const [search, setSearch] = useState('');
  const [limit, setLimit] = useState(40);
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => { heading.current?.focus(); }, []);
  const query = search.trim().toLocaleLowerCase();
  const matches = reviews?.filter((review) =>
    (!cadence || cadence === review.cadence) && (!state || state === review.state) &&
    (!from || from < review.period.until) && (!through || through >= review.period.from) &&
    (!query || Object.values(review.reflections).some((field) => typeof field === 'string' && field.toLocaleLowerCase().includes(query))));

  return <section className="review-card">
    <header className="review-heading review-wide">
      <h1 ref={heading} tabIndex={-1}>Review history</h1>
      <button type="button" className="btn btn-secondary" onClick={onBack}>Back to review</button>
    </header>
    <div className="review-fields">
      <label>Cadence<select value={cadence} onChange={(event) => setCadence(event.target.value)}>
        <option value="">All cadences</option>
        {Object.entries(REVIEW_CADENCES).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
      </select></label>
      <label>Status<select value={state} onChange={(event) => setState(event.target.value)}>
        <option value="">All statuses</option>
        {Object.entries(REVIEW_STATES).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
      </select></label>
      <label>From date<input type="date" value={from} onChange={(event) => setFrom(event.target.value)} /></label>
      <label>Through date<input type="date" value={through} onChange={(event) => setThrough(event.target.value)} /></label>
      <label>Search reflections<input type="search" value={search} onChange={(event) => setSearch(event.target.value)} /></label>
    </div>
    {error && <p role="alert">{error}</p>}
    {from && through && from > through ? <p role="status">Choose an end date on or after the start date.</p>
      : matches && (matches.length ? <>
        <p className="review-meta" role="status">{matches.length} {matches.length === 1 ? 'review' : 'reviews'}</p>
        <ul className="review-list review-wide">
          {matches.slice(0, limit).map((review) => {
            const key = reviewKey(review.cadence, review.period);
            return <li key={key.join('/')}>
              <button type="button" className="btn btn-secondary" onClick={() => open(key)}>{reviewTitle(key)}</button>
              <span>{REVIEW_STATES[review.state]} · {review.period.zone} · Captured{' '}
                <time dateTime={new Date(review.snapshot.capturedAt).toISOString()}>{reviewCaptureTime(review)}</time>
              </span>
            </li>;
          })}
        </ul>
        {matches.length > limit && <button type="button" className="btn btn-secondary" onClick={() => setLimit(limit + 40)}>Show more reviews</button>}
      </> : <p role="status">{reviews?.length ? 'No reviews match these filters.' : 'No saved reviews yet.'}</p>)}
    {!reviews && !error && <p role="status">Loading review history…</p>}
  </section>;
}

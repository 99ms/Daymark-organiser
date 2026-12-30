import type { Review } from '../types/reviews.ts';
import { downloadText } from './downloadText.ts';
import { shiftHabitDate } from './habitSchedule.ts';
import { reflectionLabels, REVIEW_CADENCES, REVIEW_LIMITATIONS, REVIEW_RATINGS, REVIEW_STATES, reviewCoverage,
  reviewDetailSections, reviewRange, reviewSummary } from './reviewPresentation.ts';

function inline(value: string) {
  return value.replace(/\s+/g, ' ').replace(/[&<>\\`*_{}[\]()#!|~]/g, (char) => '&#' + char.charCodeAt(0) + ';');
}

function reflection(value: string) {
  if (!value.trim()) return 'No response';
  const longest = (value.match(/`+/g) ?? []).reduce((length, run) => Math.max(length, run.length), 2);
  const fence = '`'.repeat(longest + 1);
  return [fence + 'text', value, fence].join('\n');
}

export function reviewMarkdown(review: Review) {
  const { cadence, period, snapshot, reflections } = review;
  const sections = reviewDetailSections(review).flatMap(({ title, note, rows }) => [
    '', '## ' + title, '', ...(note ? [inline(note), ''] : []),
    ...(rows.length ? rows.map(([label, value, detail]) => '- ' + [label, value, detail].filter(Boolean).map(inline).join(' · '))
      : ['No retained results.']),
  ]);
  return [
    '# Daymark Organiser ' + REVIEW_CADENCES[cadence] + ' Review', '',
    '- Period: ' + reviewRange(period.from, period.until),
    '- Status: ' + REVIEW_STATES[review.state],
    '- Reporting time zone: ' + inline(period.zone),
    '- Week starts: ' + (period.weekStart === 1 ? 'Monday' : 'Sunday'),
    '- Starts: ' + new Date(period.start).toISOString(),
    '- Ends (exclusive): ' + new Date(period.end).toISOString(),
    '- Metrics captured: ' + new Date(snapshot.capturedAt).toISOString(),
    ...(review.finalizedAt === null ? [] : ['- Last finalized: ' + new Date(review.finalizedAt).toISOString()]),
    '', '## Activity summary', '',
    ...reviewSummary(snapshot).map(({ label, value, note }) => '- ' + [label, value, note].filter(Boolean).map((part) => inline(part!)).join(' · ')),
    ...sections, '', '## Reflections',
    ...reflectionLabels(cadence).flatMap(([field, label]) => ['', '### ' + label, '', reflection(reflections[field])]),
    '', '- Productivity: ' + (REVIEW_RATINGS[(reflections.productivity ?? 0) - 1] ?? 'No response'),
    '- Energy: ' + (REVIEW_RATINGS[(reflections.energy ?? 0) - 1] ?? 'No response'),
    '', '## Coverage and historical limitations', '', REVIEW_LIMITATIONS, '', reviewCoverage(snapshot), '',
    ...(snapshot.version === 1 ? ['This saved capture predates the detailed breakdowns and period comparisons.', ''] : []),
  ].join('\n');
}

export function downloadReview(review: Review) {
  const { cadence, period } = review;
  downloadText(`daymark-${cadence}-review-${period.from}-through-${shiftHabitDate(period.until, -1)}.md`,
    reviewMarkdown(review), 'text/markdown;charset=utf-8');
}

import { useMemo } from 'react';
import { useOrganiser } from '../context/useOrganiser';
import type { HabitDashboardRow } from '../services/habits';
import type { HabitWidgetOptions } from '../types';
import { overviewHabitConsistency, readOverviewHabits } from '../utils/overviewHabitSummaries';
import { useWidgetSummary } from '../utils/useOverviewWidget';
import type { OverviewHabitWidgetProps } from './HabitRoutineWidgets';

const read = (generation: string, now: number) => readOverviewHabits(generation, now, 'summary');

function Consistency({ rows, now, options }: { rows: HabitDashboardRow[]; now: number; options: HabitWidgetOptions }) {
  const { openPlannerEntity } = useOrganiser();
  const result = useMemo(() => overviewHabitConsistency(rows, now, options.categoryId), [rows, now, options.categoryId]);
  const link = rows.find(({ habit }) => !options.categoryId || habit.categoryId === options.categoryId);
  return <>
    <dl className="habit-widget-counts">
      {(['week', 'month'] as const).map((interval) => {
        const counts = result[interval];
        const rate = interval === 'week' ? result.weekRate : result.monthRate;
        return <div key={interval}><dt>This {interval}</dt><dd>{rate === null ? 'No closed opportunities' :
          <>{Math.round(rate * 100)}% · {counts.completed} of {counts.eligible} opportunities</>}</dd></div>;
      })}
    </dl>
    <p className="habit-widget-meta">Closed days and weekly quotas are weighted by their eligible opportunities.</p>
    {!options.compact && link && <>
      <p>Recent activity across the last 7 closed local dates</p>
      <ol className="habit-widget-activity">
        {result.days.map((row, index) => <li key={index}>
          <span className="habit-widget-bars" aria-hidden="true">
            {(['complete', 'partial', 'missed', 'neutral'] as const).map((status) =>
              <span key={status} data-status={status} style={{ flexGrow: row[status] }} hidden={!row[status]} />)}
          </span>
          <span className="habit-widget-meta">{index === 6 ? 'Last closed day' : (7 - index) + ' days ago'} · {row.complete} complete,
            {' '}{row.partial} partial, {row.missed} missed, {row.neutral} neutral</span>
        </li>)}
      </ol>
    </>}
    <button type="button" className="btn btn-secondary"
      onClick={() => openPlannerEntity({ kind: 'habit', id: link?.habit.id ?? '', section: 'history' })}>Open habit history</button>
  </>;
}

export default function OverviewHabitConsistency({ generation, options }: OverviewHabitWidgetProps) {
  const { summary, error } = useWidgetSummary(generation, read);
  if (error) return <p role="alert">{error}</p>;
  if (!summary) return <p role="status">Loading summary…</p>;
  return <Consistency rows={summary.data} now={summary.now} options={options} />;
}

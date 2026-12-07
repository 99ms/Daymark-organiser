import { lazy, Suspense } from 'react';
import { useOrganiser } from '../context/useOrganiser';
import type { HabitWidgetKind, HabitWidgetOptions } from '../types';
import { HABIT_WIDGET_DEFAULTS, WIDGET_TITLES } from '../utils/overviewWidgets';
import '../views/habits.css';
import './habitRoutineWidgets.css';

const contents = {
  'todays-habits': lazy(() => import('./OverviewTodayHabits')),
  'habit-consistency': lazy(() => import('./OverviewHabitConsistency')),
  'todays-routines': lazy(() => import('./OverviewTodayRoutines')),
};

export type OverviewHabitWidgetProps = { generation: string; options: HabitWidgetOptions };

function WidgetOptions({ kind, options }: { kind: HabitWidgetKind; options: HabitWidgetOptions }) {
  const { categories, updateSettings, addToast } = useOrganiser();
  const save = (value: Partial<HabitWidgetOptions>) => void updateSettings({ overviewHabitWidgets: { [kind]: value } })
    .catch(() => addToast('Could not save widget options.', 'error'));
  return <fieldset className="habit-widget-options" onDragStart={(event) => event.stopPropagation()}>
    <legend>{WIDGET_TITLES[kind]} options</legend>
    {kind !== 'todays-routines' && <label>Category <select value={options.categoryId}
      onChange={(event) => save({ categoryId: event.target.value })}>
      <option value="">All categories</option>{categories.map(({ id, name }) => <option value={id} key={id}>{name}</option>)}
    </select></label>}
    {kind !== 'habit-consistency' && <>
      <label>Maximum items <select value={options.limit} onChange={(event) => save({ limit: Number(event.target.value) })}>
        {Array.from({ length: 12 }, (_, index) => <option key={index + 1}>{index + 1}</option>)}
      </select></label>
      <label><input type="checkbox" checked={options.completed} onChange={(event) => save({ completed: event.target.checked })} />
        Show completed {kind === 'todays-habits' ? 'habits' : 'routines'}</label>
    </>}
    <label><input type="checkbox" checked={options.compact} onChange={(event) => save({ compact: event.target.checked })} /> Compact presentation</label>
    <button className="btn btn-secondary" type="button" onClick={() => save(HABIT_WIDGET_DEFAULTS)}>Restore widget defaults</button>
  </fieldset>;
}

export default function HabitRoutineWidget({ kind, customizing }: { kind: HabitWidgetKind; customizing: boolean }) {
  const { workspaceGeneration, settings, categories } = useOrganiser();
  const options = { ...HABIT_WIDGET_DEFAULTS, ...settings.overviewHabitWidgets?.[kind] };
  if (!categories.some(({ id }) => id === options.categoryId)) options.categoryId = '';
  const name = WIDGET_TITLES[kind];
  const Content = contents[kind];
  return <section className="habit-overview-widget" aria-label={name}>
    <h3>{name}</h3>
    {customizing && <WidgetOptions kind={kind} options={options} />}
    <Suspense fallback={<p role="status">Loading {name}…</p>}>
      <Content key={workspaceGeneration} generation={workspaceGeneration} options={options} />
    </Suspense>
  </section>;
}

import type { HabitWidgetKind, HabitWidgetOptions, OverviewWidgetConfig } from '../types/index.ts';

const ALL_OVERVIEW_WIDGETS: OverviewWidgetConfig[] = [
  // 11 Core Default Widgets (visible: true)
  { id: 'today-progress', visible: true, colSpan: 3, order: 1 },
  { id: 'streak-stats', visible: true, colSpan: 3, order: 2 },
  { id: 'daily-workload', visible: true, colSpan: 3, order: 3 },
  { id: 'weekly-stats', visible: true, colSpan: 3, order: 4 },
  { id: 'top-priorities', visible: true, colSpan: 6, order: 5 },
  { id: 'overdue-tasks', visible: true, colSpan: 6, order: 6 },
  { id: 'upcoming-schedule', visible: true, colSpan: 12, order: 7 },
  { id: 'active-projects', visible: true, colSpan: 3, order: 8 },
  { id: 'personal-goals', visible: true, colSpan: 3, order: 9 },
  { id: 'recent-activity', visible: true, colSpan: 3, order: 10 },
  { id: 'quick-actions', visible: true, colSpan: 3, order: 11 },

  // 9 New Optional Phase 3 Widgets (visible: false by default)
  { id: 'quick-capture', visible: false, colSpan: 6, order: 12 },
  { id: 'mini-calendar', visible: false, colSpan: 3, order: 13 },
  { id: 'focus-session', visible: false, colSpan: 3, order: 14 },
  { id: 'goal-progress-widget', visible: false, colSpan: 3, order: 15 },
  { id: 'task-breakdown', visible: false, colSpan: 3, order: 16 },
  { id: 'productivity-trend', visible: false, colSpan: 6, order: 17 },
  { id: 'recent-notes', visible: false, colSpan: 3, order: 18 },
  { id: 'time-budget', visible: false, colSpan: 3, order: 19 },
  { id: 'inbox-widget', visible: false, colSpan: 3, order: 20 },
  { id: 'days-to-widget', visible: false, colSpan: 3, order: 21 },
  { id: 'todays-schedule', visible: false, colSpan: 6, order: 22 },
  { id: 'todays-habits', visible: false, colSpan: 6, order: 23 },
  { id: 'habit-consistency', visible: false, colSpan: 3, order: 24 },
  { id: 'todays-routines', visible: false, colSpan: 6, order: 25 },
  { id: 'reviews', visible: false, colSpan: 6, order: 26 },
];

export const WIDGET_TITLES: Record<string, string> = {
  'today-progress': "Today's Progress",
  'streak-stats': 'Current Streak',
  'daily-workload': 'Daily Workload',
  'weekly-stats': 'This Week',
  'top-priorities': 'Top Priorities',
  'overdue-tasks': 'Overdue Tasks',
  'upcoming-schedule': 'Upcoming Schedule',
  'active-projects': 'Active Projects',
  'personal-goals': 'Personal Goals',
  'recent-activity': 'Recent Activity',
  'quick-actions': 'Quick Actions',
  'quick-capture': 'Quick Capture',
  'mini-calendar': 'Mini Calendar',
  'focus-session': 'Focus Session',
  'goal-progress-widget': 'Goal Progress',
  'task-breakdown': 'Task Breakdown',
  'productivity-trend': 'Productivity Trend',
  'recent-notes': 'Recent Notes',
  'time-budget': 'Time Budget',
  'inbox-widget': 'Quick Tasks',
  'days-to-widget': 'Days To',
  'todays-schedule': "Today's Schedule",
  'todays-habits': "Today's Habits",
  'habit-consistency': "Habit Consistency",
  'todays-routines': "Today's Routines",
  reviews: 'Reviews',
};

export type OverviewLayoutChange =
  | { kind: 'reset' }
  | { kind: 'visibility'; id: string; visible: boolean }
  | { kind: 'resize'; id: string; colSpan: 3 | 6 | 12 }
  | { kind: 'move'; id: string; target: string };

export function mergeOverviewLayout(saved?: OverviewWidgetConfig[]) {
  const byId = new Map(saved?.map((widget) => [widget.id, widget]));
  const lastOrder = saved?.reduce((last, { order }) => Math.max(last, order), 22) ?? 22;
  return ALL_OVERVIEW_WIDGETS.map((widget) => byId.get(widget.id) ??
    (widget.order > 22 ? { ...widget, order: lastOrder + widget.order - 22 } : widget))
    .sort((a, b) => a.order - b.order);
}

export function changeLayout(saved: OverviewWidgetConfig[] | undefined, change: OverviewLayoutChange) {
  if (change.kind === 'reset') return ALL_OVERVIEW_WIDGETS;
  const layout = mergeOverviewLayout(saved);
  if (change.kind === 'move') {
    const from = layout.findIndex(({ id }) => id === change.id);
    const to = layout.findIndex(({ id }) => id === change.target);
    if (from === -1 || to === -1 || from === to || !layout[from].visible || !layout[to].visible) return layout;
    const [moved] = layout.splice(from, 1);
    layout.splice(to, 0, moved);
    return layout.map((widget, index) => ({ ...widget, order: index + 1 }));
  }
  return layout.map((widget) => widget.id !== change.id ? widget : change.kind === 'resize'
    ? { ...widget, colSpan: change.colSpan } : { ...widget, visible: change.visible });
}

export const HABIT_WIDGET_DEFAULTS: HabitWidgetOptions = { limit: 4, completed: true, compact: false, categoryId: '' };
const widgetKinds: HabitWidgetKind[] = ['todays-habits', 'habit-consistency', 'todays-routines'];

export function validateHabitWidgetOptions(value: unknown): asserts value is Partial<Record<HabitWidgetKind, Partial<HabitWidgetOptions>>> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid habit and routine widget preferences.');
  for (const [id, raw] of Object.entries(value)) {
    if (!widgetKinds.some((widget) => widget === id) || !raw || typeof raw !== 'object' || Array.isArray(raw)) {
      throw new Error('Invalid habit and routine widget preferences.');
    }
    const { limit, completed, compact, categoryId } = raw;
    if ((limit !== undefined && (!Number.isInteger(limit) || limit < 1 || limit > 12)) ||
        (completed !== undefined && typeof completed !== 'boolean') || (compact !== undefined && typeof compact !== 'boolean') ||
        (categoryId !== undefined && typeof categoryId !== 'string')) throw new Error('Invalid habit and routine widget options.');
  }
}

export type ViewMode =
  | 'overview'
  | 'today'
  | 'upcoming'
  | 'day'
  | 'week'
  | 'month'
  | 'inbox'
  | 'projects'
  | 'goals'
  | 'habits'
  | 'notes'
  | 'stats'
  | 'reviews'
  | 'templates'
  | 'focus'
  | 'archive'
  | 'settings';

export type RecurrenceFrequency = 'daily' | 'weekdays' | 'weekly' | 'monthly' | 'custom';

export type MissedOccurrencePolicy = 'skip' | 'keep';

export interface RecurrenceRule {
  missed?: MissedOccurrencePolicy;
  frequency: RecurrenceFrequency;
  interval?: number; // e.g., every 2 weeks
  daysOfWeek?: number[]; // 0=Sun, 1=Mon...
  dayOfMonth?: number;
  endDate?: string;
  exceptions?: string[]; // ISO date strings YYYY-MM-DD to skip
}

export type ReminderType = 'none' | 'at_due' | '5m' | '15m' | '30m' | '1h' | '1d';

export interface Subtask {
  id: string;
  title: string;
  completed: boolean;
}

export interface TimerSession {
  blockId?: string;
  id: string;
  startTime: string; // ISO 8601 string
  endTime?: string; // ISO 8601 string
  durationSeconds: number; // accumulated elapsed seconds for this closed session
}

import type { MeasuredTarget } from './measuredTime.ts';

interface TimerSegment {
  startTime: string; // ISO 8601 string of current running segment
  isRunning: boolean;
  sessionId?: string; // Stable session identifier for idempotency across retries
}

export type MeasuredTimer = TimerSegment & MeasuredTarget & {
  taskId?: never;
  pausedByRoutine?: true;
  trackedSeconds?: number;
};
export type TaskTimer = TimerSegment & { taskId: string; blockId?: string; owner?: never };
export type ActiveTimerState = TaskTimer | MeasuredTimer;

export interface Task {
  id: string;
  title: string;
  description?: string;
  dueDate: string; // YYYY-MM-DD
  dueTime?: string; // HH:mm format
  duration?: number; // Estimated duration in minutes
  actualTime?: number; // Total tracked time in minutes
  totalTrackedSeconds?: number; // Total tracked time in seconds
  timerResetId?: string;
  timerSessions?: TimerSession[]; // List of completed tracking intervals
  priorityId: string;
  categoryId: string;
  tags: string[];
  completed: boolean;
  completedAt?: string;
  recurrence?: RecurrenceRule;
  recurrenceSourceId?: string;
  recurrenceSeriesId?: string;
  occurrenceSlotId?: string;
  occurrenceOverrides?: (keyof Task)[];
  recurrenceCursor?: string;
  recurrenceSkipped?: boolean;
  reminder?: ReminderType;
  subtasks: Subtask[];
  notes?: string;
  projectId?: string;
  projectDetachToken?: string;
  isTopPriority?: boolean;
  isOnboarding?: boolean;
  archived?: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface Priority {
  id: string;
  name: string;
  color: string;
  level: number; // 1 (lowest) to 4 (highest)
  icon?: string;
}

export interface Category {
  id: string;
  name: string;
  color: string;
  icon?: string;
}

export type ProjectStatus = 'not-started' | 'in-progress' | 'on-hold' | 'completed';
export type GoalStatus = 'active' | 'on-hold' | 'completed';

export interface MilestoneFields {
  title: string;
  description?: string;
  deadline?: string;
}

export interface Milestone extends MilestoneFields {
  id: string;
  order: number;
  completed: boolean;
  completedAt?: string;
  createdAt: string;
  updatedAt: string;
}

export interface Project {
  milestones?: Milestone[];
  startDate?: string;
  status?: ProjectStatus;
  archivedAt?: string;
  revision?: string;
  id: string;
  name: string;
  description?: string;
  color: string;
  deadline?: string;
  notes?: string;
  createdAt: string;
}

export type GoalMethod = 'manual' | 'task-count' | 'completion-percent' | 'tracked-time' | 'milestone-count'
  | 'habit-completions' | 'habit-duration' | 'habit-consistency' | 'routine-completions';

export interface GoalConfiguration {
  type: 'daily' | 'weekly' | 'monthly' | 'long-term';
  tracking?: { method: GoalMethod };
  targetCount: number;
  unit: string;
  startDate?: string;
  deadline?: string;
  weekStart?: UserSettings['startOfWeek'];
}

export interface GoalAssociations {
  habitIds?: string[];
  routineIds?: string[];
  taskIds: string[];
  projectIds: string[];
  series: { id: string; from: string }[];
  excludedTaskIds: string[];
}

export interface GoalPeriod {
  id: string;
  start: number | null;
  end: number | null;
  localStart: string | null;
  localEnd: string | null;
  zone: string;
  weekStart: UserSettings['startOfWeek'];
  closed?: boolean;
  floor?: number;
}

export interface GoalSummary {
  period: GoalPeriod;
  configuration: GoalConfiguration;
  value: number;
  achieved: boolean;
  eligible?: number;
  completed?: number;
  unavailable?: true;
  sources?: { kind: 'habit' | 'routine'; id: string; label: string }[];
  reason: 'period-end' | 'configuration-change';
}

export interface Goal extends GoalConfiguration {
  milestones?: Milestone[];
  description?: string;
  status?: GoalStatus;
  archivedAt?: string;
  revision?: string;
  id: string;
  title: string;
  currentCount: number;
  periodStart: string;
  completed?: boolean;
  associations?: GoalAssociations;
  period?: GoalPeriod;
  pending?: { effectiveAt: number; configuration: GoalConfiguration };
  history?: GoalSummary[];
  linkUndo?: { taskId: string; token: string; direct: boolean; excluded: boolean; expiresAt: number }[];
}

export interface Note {
  projectDetachToken?: string;
  id: string;
  title: string;
  content: string;
  categoryId?: string;
  projectId?: string;
  taskId?: string;
  updatedAt: string;
  createdAt: string;
}

export interface TaskTemplate {
  id: string;
  name: string;
  description?: string;
  tasks: Partial<Task>[];
}

export interface OverviewWidgetConfig {
  id: string;
  visible: boolean;
  colSpan: number; // 3, 6, 12 grid span width
  order: number;
}

export interface ThemeTokens {
  bgPrimary: string;
  bgSecondary: string;
  bgTertiary: string;
  bgCard: string;
  bgHover: string;
  textPrimary: string;
  textSecondary: string;
  textMuted: string;
  borderColor: string;
  borderFocus: string;
  accentPrimary: string;
  accentHover: string;
  accentLight: string;
  successColor?: string;
  warningColor?: string;
  errorColor?: string;
}

export interface CustomTheme {
  id: string;
  name: string;
  isBuiltIn?: boolean;
  tokens: ThemeTokens;
}

export interface DaysToEvent {
  title: string;
  targetDate: string; // YYYY-MM-DD
}

export type HabitWidgetKind = 'todays-habits' | 'habit-consistency' | 'todays-routines';
export interface HabitWidgetOptions {
  limit: number;
  completed: boolean;
  compact: boolean;
  categoryId: string;
}

export interface UserSettings {
  dayViewMode?: 'list' | 'timeline';
  weeklyAvailability?: WeeklyAvailability;
  timelineHours?: MinuteInterval;
  overviewPriorities?: Partial<Record<string, number[]>>;
  theme: 'light' | 'dark' | 'amoled' | 'system' | string; // supports custom theme IDs
  accentColor: string;
  startOfWeek: 0 | 1; // 0 = Sunday, 1 = Monday
  dateFormat: string;
  timeFormat: '12h' | '24h';
  defaultDuration: number;
  defaultPriorityId: string;
  notificationsEnabled: boolean;
  singleKeyShortcuts?: boolean;
  overviewLayout?: OverviewWidgetConfig[];
  overviewHabitWidgets?: Partial<Record<HabitWidgetKind, Partial<HabitWidgetOptions>>>;
  customThemes?: CustomTheme[];
  activeCustomThemeId?: string | null;
  showHeatmapInStats?: boolean;
  daysToEvent?: DaysToEvent | null;
}

export interface TaskFilterOptions {
  searchQuery?: string;
  priorityId?: string;
  categoryId?: string;
  projectId?: string;
  tag?: string;
  completed?: boolean;
  overdueOnly?: boolean;
  dateRange?: {
    start: string;
    end: string;
  };
}

export interface ToastMessage {
  id: string;
  message: string;
  type?: 'info' | 'success' | 'warning' | 'error';
  undoAction?: () => void;
}
export interface SeriesRevision {
  from: string;
  anchor?: string;
  rule: RecurrenceRule;
  defaults: Pick<Task, 'title' | 'priorityId' | 'categoryId' | 'projectId' | 'description' | 'duration' | 'dueTime' | 'tags' | 'subtasks' | 'notes' | 'reminder' | 'isTopPriority'>;
}

export interface RecurringSeries {
  id: string;
  version: string;
  revisions: SeriesRevision[];
  cursor?: string;
  endsAfter?: string;
  skipped: { from: string; through: string; revision: string; rule?: RecurrenceRule; anchor?: string }[];
}

export interface OccurrenceSlot {
  id: string;
  seriesId: string;
  date: string;
  taskId?: string;
  deleted?: string;
  missed?: RecurrenceRule['missed'];
}
export type TimeBlockType = 'task' | 'activity' | 'break' | 'personal';
export type EntityBlockAssociation = { kind: 'habit' | 'routine'; id: string };
export type EntityDestination = EntityBlockAssociation & { section?: 'history' | 'execution' };
export type BlockAssociation = { kind: 'task'; id: string } | EntityBlockAssociation;

export interface TimeBlockDraft {
  type: TimeBlockType;
  taskId?: string;
  association?: BlockAssociation;
  localDate: string;
  startMinute: number;
  endMinute: number;
  title?: string;
  notes?: string;
}

export interface TimeBlock extends TimeBlockDraft {
  id: string;
  revision: string;
  createdAt: string;
  updatedAt: string;
  detachedFrom?: string;
  detachedAssociation?: EntityBlockAssociation;
  detachment?: string;
  detachedTitleOverride?: string;
  deleted?: string;
}

export interface MinuteInterval {
  startMinute: number;
  endMinute: number;
}

export type Weekday = '0' | '1' | '2' | '3' | '4' | '5' | '6';
export type WeeklyAvailability = Partial<Record<Weekday, MinuteInterval[] | null>>;

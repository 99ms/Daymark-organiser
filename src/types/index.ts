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
  | 'notes'
  | 'stats'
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
  id: string;
  startTime: string; // ISO 8601 string
  endTime?: string; // ISO 8601 string
  durationSeconds: number; // accumulated elapsed seconds for this closed session
}

export interface ActiveTimerState {
  taskId: string;
  startTime: string; // ISO 8601 string of current running segment
  isRunning: boolean;
  sessionId?: string; // Stable session identifier for idempotency across retries
}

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

export interface Project {
  id: string;
  name: string;
  description?: string;
  color: string;
  deadline?: string;
  notes?: string;
  createdAt: string;
}

export interface Goal {
  id: string;
  title: string;
  type: 'daily' | 'weekly' | 'monthly';
  targetCount: number;
  currentCount: number;
  unit: string;
  periodStart: string;
  completed?: boolean;
}

export interface Note {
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

export interface UserSettings {
  overviewPriorities?: Partial<Record<string, number[]>>;
  theme: 'light' | 'dark' | 'amoled' | 'system' | string; // supports custom theme IDs
  accentColor: string;
  startOfWeek: 0 | 1; // 0 = Sunday, 1 = Monday
  dateFormat: string;
  timeFormat: '12h' | '24h';
  defaultDuration: number;
  defaultPriorityId: string;
  notificationsEnabled: boolean;
  overviewLayout?: OverviewWidgetConfig[];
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

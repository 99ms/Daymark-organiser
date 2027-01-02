import type { MilestoneChange } from '../utils/milestones';
import type { OccurrenceSlot, RecurringSeries } from '../types';
import type { goalProgress } from '../utils/goalTracking';
import type { EntityDestination, MinuteInterval, TimeBlock, TimeBlockDraft } from '../types/index.ts';
import type { OverviewLayoutChange } from '../utils/overviewWidgets';
import type { EntityGoalData } from '../utils/entityGoals';
import { createContext, useContext } from 'react';
import type { FocusCommand, FocusWorkflow } from '../utils/focusWorkflow';
import type { SafetySnapshot } from '../services/db';
import type { MeasuredOwner } from '../types/measuredTime';
import type {
  Task,
  Priority,
  Category,
  Project,
  Goal,
  Note,
  TaskTemplate,
  UserSettings,
  ViewMode,
  ToastMessage,
  ActiveTimerState,
} from '../types';

interface OrganiserContextType {
  currentView: ViewMode;
  setCurrentView: (view: ViewMode) => void;
  selectedDate: string;
  timeBlocks: TimeBlock[];
  workspaceGeneration: string;
  saveTimeBlock: (draft: TimeBlockDraft, existing?: TimeBlock, duplicate?: boolean) => Promise<void>;
  scheduleTimeBlock: (block: TimeBlock, proposal: MinuteInterval) => Promise<void>;
  deleteTimeBlock: (block: TimeBlock) => Promise<void>;
  setSelectedDate: (date: string) => void;
  searchQuery: string;
  setSearchQuery: (query: string) => void;
  selectedCategoryId: string | null;
  setSelectedCategoryId: (id: string | null) => void;
  selectedProjectId: string | null;
  setSelectedProjectId: (id: string | null) => void;
  selectedTag: string | null;
  setSelectedTag: (tag: string | null) => void;
  focusWorkflow: FocusWorkflow | null;
  updateFocus: (command: FocusCommand) => Promise<void>;

  tasks: Task[];
  priorities: Priority[];
  categories: Category[];
  projects: Project[];
  goals: Goal[];
  recurringSeries: RecurringSeries[];
  occurrenceSlots: OccurrenceSlot[];
  goalProgressById: ReadonlyMap<string, ReturnType<typeof goalProgress>>;
  entityGoalData: EntityGoalData | undefined;
  notes: Note[];
  templates: TaskTemplate[];
  settings: UserSettings;
  loading: boolean;
  databaseNotice: string;
  seriesVersions: Record<string, string>;
  toasts: ToastMessage[];

  addTask: (taskData: Partial<Task>) => Promise<Task>;
  quickAddTask: (input: string, defaultDueDate?: string) => Promise<Task>;
  updateTask: (task: Task, original: Task, scope?: 'one' | 'future' | 'end', expectedVersion?: string) => Promise<void>;
  deleteTask: (id: string) => Promise<void>;
  toggleCompleteTask: (id: string) => Promise<void>;
  rescheduleTask: (id: string, newDate: string) => Promise<void>;
  toggleTopPriority: (id: string) => Promise<void>;
  addSubtask: (taskId: string, title: string) => Promise<void>;
  toggleSubtask: (taskId: string, subtaskId: string) => Promise<void>;
  deleteSubtask: (taskId: string, subtaskId: string) => Promise<void>;
  applyTemplate: (template: TaskTemplate, dueDate: string) => Promise<void>;
  archiveTask: (id: string) => Promise<void>;
  unarchiveTask: (id: string) => Promise<void>;

  activeTimer: ActiveTimerState | null;
  measuredDestination: { owner: MeasuredOwner } | null;
  clearMeasuredDestination: () => void;
  navigateMeasured: (owner: MeasuredOwner) => void;
  startMeasuredTimer: (owner: MeasuredOwner, block?: TimeBlock) => Promise<void>;
  openMeasuredFocus: (owner: MeasuredOwner, block?: TimeBlock) => Promise<void>;
  plannerDestination: EntityDestination | null;
  openPlannerEntity: (link: EntityDestination) => void;
  clearPlannerDestination: () => void;
  startBlockTimer: (block: TimeBlock) => Promise<void>;
  openBlockFocus: (block: TimeBlock) => Promise<void>;
  startTimer: (taskId: string) => Promise<void>;
  pauseTimer: (expected: ActiveTimerState) => Promise<void>;
  resumeTimer: (expected: ActiveTimerState) => Promise<void>;
  stopTimer: (expected: ActiveTimerState) => Promise<void>;
  resetTimer: (taskId: string) => Promise<void>;

  updatePriority: (priority: Priority) => Promise<void>;
  addPriority: (priority: Priority) => Promise<void>;
  deletePriority: (id: string) => Promise<void>;
  updateCategory: (category: Category) => Promise<boolean>;
  addCategory: (category: Category) => Promise<boolean>;
  deleteCategory: (id: string) => Promise<void>;

  addProject: (project: Partial<Project>) => Promise<Project>;
  updateProject: (project: Project) => Promise<void>;
  archiveProject: (project: Project, archived: boolean) => Promise<void>;
  deleteProject: (project: Project) => Promise<void>;
  changeOwnerMilestone: (kind: 'project' | 'goal', owner: Project | Goal, change: MilestoneChange) => Promise<void>;
  addGoal: (goal: Partial<Goal>) => Promise<Goal>;
  updateGoal: (goal: Goal, cancelPending?: boolean) => Promise<void>;
  adjustGoal: (goal: Goal, delta: number) => Promise<void>;
  archiveGoal: (goal: Goal, archived: boolean) => Promise<void>;
  deleteGoal: (goal: Goal) => Promise<void>;
  addNote: (note: Partial<Note>) => Promise<Note>;
  updateNote: (id: string, patch: Partial<Pick<Note, 'title' | 'content'>>) => Promise<void>;
  deleteNote: (id: string) => Promise<void>;
  saveTemplate: (change: import('../services/taskTemplates').TemplateChange) => Promise<void>;
  updateSettings: (newSettings: Partial<UserSettings>) => Promise<void>;
  changeOverviewLayout: (change: OverviewLayoutChange) => void;

  addToast: (message: string, type?: ToastMessage['type'], undoAction?: () => void) => void;
  removeToast: (id: string) => void;
  exportDataJSON: () => Promise<string>;
  replacingWorkspace: boolean;
  importDataJSON: (jsonStr: string) => Promise<boolean>;
  resetAllData: () => Promise<void>;
  dismissOnboarding: () => Promise<void>;
  resetOnboarding: () => Promise<void>;
  createSnapshot: (trigger?: SafetySnapshot['trigger']) => Promise<SafetySnapshot | null>;
  fetchSnapshots: () => Promise<SafetySnapshot[]>;
  restoreSnapshot: (id: string) => Promise<boolean>;
}

export const OrganiserContext = createContext<OrganiserContextType | undefined>(undefined);

export const useOrganiser = () => {
  const context = useContext(OrganiserContext);
  if (!context) {
    throw new Error('useOrganiser must be used within an OrganiserProvider');
  }
  return context;
};

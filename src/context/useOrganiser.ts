import { createContext, useContext } from 'react';
import type { FocusCommand, FocusWorkflow } from '../utils/focusWorkflow';
import type { SafetySnapshot } from '../services/db';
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
  applyTemplate: (templateId: string, targetDate?: string) => Promise<void>;
  archiveTask: (id: string) => Promise<void>;
  unarchiveTask: (id: string) => Promise<void>;

  activeTimer: ActiveTimerState | null;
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
  deleteProject: (id: string) => Promise<void>;
  addGoal: (goal: Partial<Goal>) => Promise<Goal>;
  updateGoal: (goal: Goal) => Promise<void>;
  deleteGoal: (id: string) => Promise<void>;
  addNote: (note: Partial<Note>) => Promise<Note>;
  updateNote: (note: Note) => Promise<void>;
  deleteNote: (id: string) => Promise<void>;
  addTemplate: (template: TaskTemplate) => Promise<void>;
  updateSettings: (newSettings: Partial<UserSettings>) => Promise<void>;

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

import type { AnalyticsCalendar, AnalyticsInterval, AnalyticsPeriod } from '../utils/analyticsCalendar.ts';

export type ReviewKey = [AnalyticsInterval, string, string];
export type ReviewState = 'draft' | 'finalized' | 'reopened';

export interface ReviewPeriod extends AnalyticsPeriod, AnalyticsCalendar {}

export interface ReviewReflections {
  wins: string;
  challenges: string;
  improvements: string;
  priorities: string;
  productivity: number | null;
  energy: number | null;
}

export type ReviewSnapshot = ReviewMetrics & { capturedAt: number } & (
  { version: 1 } | { version: 2; details: ReviewDetails }
);

export interface ReviewMetrics {
  completedTasks: number;
  carryoverTasks: number;
  plannedSeconds: number;
  recordedSeconds: number;
  habits: { completed: number; eligible: number; consistency: number | null };
  routines: { complete: number; incomplete: number; interrupted: number; terminal: number; completionRate: number | null };
  coverage: {
    taskCompletionsWithoutDate: number;
    terminalRoutinesWithoutDate: number;
    undatedTaskSeconds: number;
    undatedMeasuredSeconds: number;
  };
}

export interface ReviewDetails {
  previous: { from: string; until: string; metrics: ReviewMetrics };
  workload: { from: string; until: string; plannedSeconds: number; recordedSeconds: number; completedTasks: number }[];
  capacity: { occupiedSeconds: number; overlapSeconds: number; configuredDays: number; availableSeconds: number | null };
  scheduled: { total: number; completed: number; undated: number };
  estimates: { matched: number; estimatedSeconds: number; recordedSeconds: number; meanErrorSeconds: number | null;
    underestimated: number; overestimated: number };
  activities: { kind: 'task' | 'habit' | 'routine-step'; seconds: number }[];
  projects: { name: string; seconds: number; completedTasks: number; completedMilestones: number;
    taskTotal: number | null; openTasks: number | null }[];
  goals: { title: string; value: number | null; target: number; unit: string; completed: number | null;
    eligible: number | null; window: string; frozen: boolean }[];
  milestonesCompleted: number;
  unfinished: { title: string; dueDate: string | null; topPriority: boolean }[];
  unfinishedCount: number;
}

export interface Review {
  cadence: AnalyticsInterval;
  period: ReviewPeriod;
  state: ReviewState;
  revision: string;
  createdAt: number;
  updatedAt: number;
  finalizedAt: number | null;
  reflections: ReviewReflections;
  snapshot: ReviewSnapshot;
}

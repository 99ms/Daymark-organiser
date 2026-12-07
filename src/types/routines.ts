import type { HabitMeasurement } from './habits.ts';

export type RoutineActivation = { kind: 'manual' | 'daily' } | { kind: 'weekdays'; days: number[] };

export interface RoutineStep {
  id: string;
  name: string;
  required: boolean;
  estimatedSeconds?: number;
  habitId?: string;
}

export interface RoutineTemplate {
  name: string;
  description?: string;
  color?: string;
  icon?: string;
  timezone: string;
  activation: RoutineActivation;
  steps: RoutineStep[];
}

export interface RoutineDefinition extends RoutineTemplate {
  id: string;
  revision: string;
  createdAt: string;
  updatedAt: string;
  archivedAt?: string;
}

export interface RoutineContribution {
  creditId: string;
  habitId: string;
  habitName: string;
  localDate: string;
  measurement: HabitMeasurement;
  value: number;
}

export interface RoutineStepOutcome {
  stepId: string;
  status: 'complete' | 'skipped';
  at: string;
  contribution?: RoutineContribution;
}

export type RoutineRunStatus = 'running' | 'paused' | 'complete' | 'incomplete' | 'interrupted';

export interface RoutineRun {
  id: string;
  revision: string;
  routineId: string;
  template: RoutineTemplate;
  nominalDate: string;
  scheduledKey?: string;
  activeKey?: 'workspace';
  status: RoutineRunStatus;
  startedAt: string;
  updatedAt: string;
  endedAt?: string;
  outcomes: RoutineStepOutcome[];
}

export interface RoutineData {
  routines: RoutineDefinition[];
  routineRuns: RoutineRun[];
}

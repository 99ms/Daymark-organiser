interface HabitRecord {
  revision: string;
  createdAt: string;
  updatedAt: string;
}

export interface HabitMetadata {
  name: string;
  description?: string;
  color?: string;
  icon?: string;
  categoryId?: string;
  reminderTime?: string;
}

export interface HabitDefinition extends HabitRecord, HabitMetadata {
  id: string;
  timezone: string;
  weekStart: 0 | 1;
  archivedAt?: string;
  archiveRanges: { from: string; until?: string }[];
}

export type HabitSchedule =
  | { kind: 'daily' }
  | { kind: 'weekdays'; days: number[] }
  | { kind: 'weekly'; quota: number };

export type HabitMeasurement =
  | { kind: 'binary' }
  // Amounts and targets are scaled integers. 125 at precision 2 represents 1.25.
  | { kind: 'amount'; target: number; unit: string; precision: number }
  | { kind: 'duration'; targetSeconds: number };

export interface HabitConfiguration {
  startDate: string;
  endDate?: string;
  schedule: HabitSchedule;
  measurement: HabitMeasurement;
}

export interface HabitVersion extends HabitRecord, HabitConfiguration {
  habitId: string;
  effectiveDate: string;
}

export interface HabitPause extends HabitRecord {
  habitId: string;
  startDate: string;
  endDate: string;
}

export interface HabitEntry extends HabitRecord {
  habitId: string;
  localDate: string;
  versionDate: string;
  value: number;
  creditCount: number;
  skipped: boolean;
  qualifiedAt?: string;
}

export interface HabitCredit {
  id: string;
  habitId: string;
  localDate: string;
  sequence: number;
  kind: 'add' | 'check' | 'set' | 'reverse';
  value: number;
  createdAt: string;
  reverses?: string;
  routine?: { runId: string; stepId: string; routineName: string; stepName: string };
  measuredSessionId?: string;
}

export interface HabitData {
  habits: HabitDefinition[];
  habitVersions: HabitVersion[];
  habitPauses: HabitPause[];
  habitEntries: HabitEntry[];
  habitCredits: HabitCredit[];
}

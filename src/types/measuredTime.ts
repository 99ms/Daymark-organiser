export type MeasuredOwner =
  | { kind: 'habit'; habitId: string }
  | { kind: 'routine-step'; runId: string; stepId: string };

export type TimerOwner = { kind: 'task'; taskId: string } | MeasuredOwner;

export interface MeasuredTarget {
  owner: MeasuredOwner;
  label: string;
  context?: string;
  targetSeconds?: number;
  habitId?: string;
  blockId?: string;
}

export interface MeasuredSession extends MeasuredTarget {
  id: string;
  startTime: string;
  endTime: string;
  durationSeconds: number;
  runId?: string;
  credits: { date: string; seconds: number; id: string }[];
}

import type { RoutineTemplate } from '../types/routines.ts';

export const ROUTINE_PRESETS = [
  { id: 'morning', name: 'Morning planning', description: 'Review commitments and choose the first task.',
    icon: '☀', steps: [['Check today’s commitments', 5], ['Choose today’s priorities', 5], ['Pick a first task', 2]] },
  { id: 'focus', name: 'Focus preparation', description: 'Set up a work session with a clear goal.',
    icon: '◆', steps: [['Choose one outcome', 3], ['Gather the materials you need', 5], ['Close unrelated tabs and apps', 2]] },
  { id: 'shutdown', name: 'End-of-day shutdown', description: 'Close open loops and prepare for the next day.',
    icon: '☾', steps: [['Capture unfinished work', 5], ['Review tomorrow’s calendar', 5], ['Choose a first task for tomorrow', 2]] },
  { id: 'weekly', name: 'Weekly planning', description: 'Set priorities and reserve time for them.',
    icon: '✎', steps: [['Review upcoming commitments', 10], ['Choose priorities for the week', 10], ['Set aside time for priority work', 10]] },
] as const;

export function routineFromPreset(preset: typeof ROUTINE_PRESETS[number], timezone: string): RoutineTemplate {
  return {
    name: preset.name, description: preset.description, icon: preset.icon, timezone, activation: { kind: 'manual' },
    steps: preset.steps.map(([name, minutes]) => ({ id: crypto.randomUUID(), name, required: true, estimatedSeconds: minutes * 60 })),
  };
}

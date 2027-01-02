import { useLayoutEffect, useRef, useState } from 'react';
import type { HabitDefinition } from '../types/habits.ts';
import type { RoutineActivation, RoutineDefinition, RoutineStep, RoutineTemplate } from '../types/routines.ts';
import { parseHabitDuration } from '../utils/habitConsistency';
import { HabitDialog } from './HabitForms';

const days = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const newStep = (): RoutineStep => ({ id: crypto.randomUUID(), name: '', required: true });
const symbols = ['✓', '☀', '☾', '★', '✎', '♫', '⚑', '◆'];

export function RoutineEditor({ routine, preset, habits, onClose, save }: {
  routine?: RoutineDefinition; preset?: RoutineTemplate; habits: HabitDefinition[];
  onClose: () => void; save: (template: RoutineTemplate) => Promise<void>;
}) {
  const initial = routine ?? preset;
  const [steps, setSteps] = useState(() => initial?.steps ?? [newStep()]);
  const [activation, setActivation] = useState<RoutineActivation['kind']>(initial?.activation.kind ?? 'manual');
  const [selectedDays, setDays] = useState(() => initial?.activation.kind === 'weekdays' ? initial.activation.days : []);
  const [icon, setIcon] = useState(initial?.icon ?? symbols[0]);
  const stepList = useRef<HTMLOListElement>(null);
  const moved = useRef<{ id: string; direction: number } | null>(null);
  const custom = !symbols.includes(icon) && icon !== '';
  const patch = (index: number, update: Partial<RoutineStep>) => setSteps((rows) =>
    rows.map((step, i) => i === index ? { ...step, ...update } : step));
  function move(index: number, increment: number) {
    moved.current = { id: steps[index].id, direction: increment };
    setSteps((rows) => {
      const next = [...rows];
      const other = index + increment;
      [next[index], next[other]] = [next[other], next[index]];
      return next;
    });
  }
  useLayoutEffect(() => {
    const pending = moved.current;
    if (!pending) return;
    moved.current = null;
    const row = stepList.current?.querySelector('li[data-step-id="' + CSS.escape(pending.id) + '"]');
    (row?.querySelector<HTMLButtonElement>('button[data-direction="' + pending.direction + '"]:not(:disabled)') ??
      row?.querySelector<HTMLInputElement>('input'))?.focus();
  }, [steps]);

  return <HabitDialog title={routine ? 'Edit routine' : 'New routine'} submitLabel="Save routine" onClose={onClose}
    onSubmit={async (fields) => {
      const value = (name: string) => String(fields.get(name) ?? '').trim();
      const ordered = steps.map((step) => {
        const estimate = parseHabitDuration(value(step.id + '-minutes'), '', value(step.id + '-seconds'));
        return { ...step, name: step.name.trim(), estimatedSeconds: estimate || undefined };
      });
      await save({
        name: value('routine-name'), description: value('routine-description') || undefined,
        color: value('routine-color'), icon: custom ? value('routine-symbol') : icon,
        timezone: initial?.timezone ?? Intl.DateTimeFormat().resolvedOptions().timeZone,
        activation: activation === 'weekdays' ? { kind: 'weekdays', days: [...selectedDays].sort() } : { kind: activation },
        steps: ordered,
      });
    }}>
    <label>Name<input name="routine-name" required maxLength={200} defaultValue={initial?.name} /></label>
    <label>Description<textarea name="routine-description" rows={2} defaultValue={initial?.description} /></label>
    <div className="management-fields">
      <label>Color<input name="routine-color" type="color" defaultValue={/^#[0-9a-f]{6}$/i.test(initial?.color ?? '') ? initial!.color : '#6366f1'} /></label>
      <label>Icon<select value={custom ? 'custom' : icon} onChange={(e) => setIcon(e.target.value)}>
        {symbols.map((symbol, index) => <option key={symbol} value={symbol}>{['Check', 'Sun', 'Moon', 'Star', 'Pen', 'Music', 'Flag', 'Diamond'][index]} {symbol}</option>)}
        <option value="custom">Custom symbol</option>
      </select></label>
    </div>
    {custom && <label>Custom symbol<input name="routine-symbol" maxLength={12} required defaultValue={icon === 'custom' ? '' : icon} /></label>}
    <label>Activation<select value={activation} onChange={(e) => setActivation(e.target.value as RoutineActivation['kind'])}>
      <option value="manual">Manual</option><option value="daily">Every day</option><option value="weekdays">Selected weekdays</option>
    </select></label>
    {activation === 'weekdays' && <fieldset className="habit-weekdays"><legend>Days of the week</legend>
      {days.map((day, i) => <label key={day}><input type="checkbox" checked={selectedDays.includes(i)}
        onChange={(e) => setDays(e.target.checked ? [...selectedDays, i] : selectedDays.filter((value) => value !== i))} />{day}</label>)}
    </fieldset>}
    <ol className="routine-editor-steps" ref={stepList}>
      {steps.map((step, index) => <li key={step.id} className="habit-panel" data-step-id={step.id}>
        <fieldset>
          <legend>Step {index + 1}</legend>
          <label>Step name<input value={step.name} required maxLength={200} onChange={(e) => patch(index, { name: e.target.value })} /></label>
          <label className="habit-check"><input type="checkbox" checked={step.required}
            onChange={(e) => patch(index, { required: e.target.checked })} />Required</label>
          <div className="management-fields">
            <label>Estimated minutes<input type="number" name={step.id + '-minutes'} min="0" step="1"
              defaultValue={step.estimatedSeconds ? Math.floor(step.estimatedSeconds / 60) : ''} /></label>
            {Boolean((step.estimatedSeconds ?? 0) % 60) && <label>Estimated seconds<input type="number"
              name={step.id + '-seconds'} min="0" step="1" defaultValue={(step.estimatedSeconds ?? 0) % 60} /></label>}
            <label>Linked habit<select value={step.habitId ?? ''} onChange={(e) => patch(index, { habitId: e.target.value || undefined })}>
              <option value="">No habit</option>
              {habits.filter((habit) => !habit.archivedAt || habit.id === step.habitId).map(({ id, name, archivedAt }) =>
                <option key={id} value={id}>{name}{archivedAt && ' (archived)'}</option>)}
            </select></label>
          </div>
          <div className="habit-row">
            <button className="btn btn-secondary" type="button" disabled={index === 0} onClick={() => move(index, -1)}
              data-direction={-1} aria-label={'Move step ' + (index + 1) + ' up'}>Move up</button>
            <button className="btn btn-secondary" type="button" disabled={index === steps.length - 1} onClick={() => move(index, 1)}
              data-direction={1} aria-label={'Move step ' + (index + 1) + ' down'}>Move down</button>
            <button className="btn btn-secondary" type="button" disabled={steps.length === 1}
              onClick={() => setSteps(steps.filter(({ id }) => id !== step.id))} aria-label={'Remove step ' + (index + 1)}>Remove step</button>
          </div>
        </fieldset>
      </li>)}
    </ol>
    <button type="button" className="btn btn-secondary" disabled={steps.length >= 100} onClick={() => setSteps([...steps, newStep()])}>Add step</button>
  </HabitDialog>;
}

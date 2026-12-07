import { useId, useRef, useState, type FormEvent, type ReactNode } from 'react';
import type { Category } from '../types';
import type { HabitConfiguration, HabitDefinition, HabitEntry, HabitMeasurement, HabitSchedule, HabitVersion } from '../types/habits';
import type { HabitOperation } from '../services/habits';
import { useModalFocus } from '../utils/useModalFocus';
import { formatHabitValue, parseHabitAmount, parseHabitDuration } from '../utils/habitConsistency';
import { habitDate, nextHabitVersionDate } from '../utils/habitSchedule';

type SubmitHabit = (operation: HabitOperation, message: string) => Promise<unknown>;
const text = (fields: FormData, name: string) => String(fields.get(name) ?? '').trim();
const days = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const habitIcons = ['✓', '★', '☀', '☾', '♥', '✎', '♫', '⚑', '◆'];

export function HabitDialog({ title, submitLabel, onClose, onSubmit, children }: {
  title: string; submitLabel: string; onClose: () => void;
  onSubmit: (fields: FormData) => Promise<void>; children: ReactNode;
}) {
  const id = useId();
  const [error, setError] = useState('');
  const [pending, setPending] = useState(false);
  const submitting = useRef(false);
  const modal = useModalFocus({ isOpen: true, onClose: () => { if (!submitting.current) onClose(); } });

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submitting.current) return;
    submitting.current = true;
    setPending(true);
    setError('');
    try {
      await onSubmit(new FormData(event.currentTarget));
      onClose();
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'Could not save. Try again.');
    } finally {
      submitting.current = false;
      setPending(false);
    }
  }

  return <div className="modal-overlay">
    <div className="modal-card management-modal habit-modal" ref={modal} tabIndex={-1}
      role="dialog" aria-modal="true" aria-labelledby={id}>
      <h2 id={id}>{title}</h2>
      <form className="management-form" onSubmit={submit} aria-busy={pending}>
        <fieldset disabled={pending} className="habit-form-content">{children}</fieldset>
        {error && <p role="alert">{error}</p>}
        <div className="management-actions">
          <button type="button" className="btn btn-secondary" disabled={pending} onClick={onClose}>Cancel</button>
          <button type="submit" className="btn btn-primary" disabled={pending}>{pending ? 'Saving…' : submitLabel}</button>
        </div>
      </form>
    </div>
  </div>;
}

function DurationFields({ value = 0, allowSeconds = false }: { value?: number; allowSeconds?: boolean }) {
  return <div className="management-fields">
    <label>Hours<input type="number" name="hours" min="0" step="1" defaultValue={Math.floor(value / 3600) || ''} /></label>
    <label>Minutes<input type="number" name="minutes" min="0" step="1" defaultValue={Math.floor(value / 60) % 60 || ''} /></label>
    {allowSeconds && <label>Seconds<input type="number" name="seconds" min="0" step="1" defaultValue={value % 60 || ''} /></label>}
  </div>;
}

function comparable(configuration: HabitConfiguration) {
  const { startDate, endDate, measurement, schedule } = configuration;
  return JSON.stringify([startDate, endDate ?? '', measurement.kind,
    measurement.kind === 'amount' ? [measurement.target, measurement.unit, measurement.precision] :
      measurement.kind === 'duration' ? measurement.targetSeconds : 1,
    schedule.kind, schedule.kind === 'weekdays' ? [...schedule.days].sort() : schedule.kind === 'weekly' ? schedule.quota : 0]);
}

export function HabitEditor({ habit, active, pending, categories, onClose, submit }: {
  habit?: HabitDefinition; active?: HabitVersion; pending?: HabitVersion; categories: Category[];
  onClose: () => void; submit: SubmitHabit;
}) {
  const initial = pending ?? active;
  const [schedule, setSchedule] = useState<HabitSchedule['kind']>(initial?.schedule.kind ?? 'daily');
  const [measurement, setMeasurement] = useState<HabitMeasurement['kind']>(initial?.measurement.kind ?? 'binary');
  const [icon, setIcon] = useState(habit?.icon && !habitIcons.includes(habit.icon) ? 'custom' : habit?.icon || habitIcons[0]);
  const today = habit ? habitDate(Date.now(), habit.timezone) : '';
  const effective = habit && active ? nextHabitVersionDate(today, habit.weekStart, active, schedule) : '';
  const originalMeasurement = initial?.measurement;

  return <HabitDialog title={habit ? 'Edit habit' : 'New habit'} submitLabel="Save habit" onClose={onClose} onSubmit={async (fields) => {
    const metadata = {
      name: text(fields, 'name'), description: text(fields, 'description') || undefined,
      color: text(fields, 'color'), icon: icon === 'custom' ? text(fields, 'customIcon') : icon,
      categoryId: text(fields, 'category') || undefined,
      reminderTime: text(fields, 'reminder') || undefined,
    };
    const rule: HabitSchedule = schedule === 'weekdays'
      ? { kind: 'weekdays', days: fields.getAll('weekday').map(Number) } :
      schedule === 'weekly' ? { kind: 'weekly', quota: Number(fields.get('quota')) } : { kind: 'daily' };
    if (rule.kind === 'weekdays' && !rule.days.length) throw new Error('Choose at least one weekday.');
    const precision = Number(fields.get('precision') ?? 0);
    const target: HabitMeasurement = measurement === 'amount' ? {
      kind: 'amount', precision, unit: text(fields, 'unit'), target: parseHabitAmount(text(fields, 'target'), precision),
    } : measurement === 'duration' ? {
      kind: 'duration', targetSeconds: parseHabitDuration(text(fields, 'minutes'), text(fields, 'hours'), text(fields, 'seconds')),
    } : { kind: 'binary' };
    const configuration = { startDate: text(fields, 'start') || active?.effectiveDate, endDate: text(fields, 'end') || undefined,
      schedule: rule, measurement: target };
    if (habit && initial) {
      const next = { ...configuration, startDate: configuration.startDate ?? today };
      await submit({ kind: 'edit', id: habit.id, revision: habit.revision, metadata,
        configuration: comparable(next) === comparable(initial) ? undefined : next }, 'Habit updated.');
    } else await submit({ kind: 'create', metadata, configuration }, 'Habit created.');
  }}>
    <label>Name<input name="name" maxLength={200} required defaultValue={habit?.name} /></label>
    <label>Description<textarea name="description" rows={2} defaultValue={habit?.description} /></label>
    <div className="management-fields">
      <label>Color<input type="color" name="color" defaultValue={/^#[0-9a-f]{6}$/i.test(habit?.color ?? '') ? habit?.color : '#6366f1'} /></label>
      <label>Icon<select name="icon" value={icon} onChange={(event) => setIcon(event.target.value)}>
        {habitIcons.map((icon, index) => <option value={icon} key={icon}>{['Check', 'Star', 'Sun', 'Moon', 'Heart', 'Pen', 'Music', 'Flag', 'Diamond'][index]} {icon}</option>)}
        <option value="custom">Custom symbol</option>
      </select></label>
      <label>Category<select name="category" defaultValue={habit?.categoryId ?? ''}>
        <option value="">No category</option>{categories.map(({ id, name }) => <option key={id} value={id}>{name}</option>)}
      </select></label>
    </div>
    {icon === 'custom' && <label>Custom symbol<input name="customIcon" required maxLength={12}
      defaultValue={habit?.icon && !habitIcons.includes(habit.icon) ? habit.icon : ''} /></label>}
    <div className="management-fields">
      <label>Start date<input type="date" name="start" defaultValue={initial?.startDate} /></label>
      <label>End date<input type="date" name="end" defaultValue={initial?.endDate} /></label>
    </div>
    <label>Schedule<select value={schedule} onChange={(event) => setSchedule(event.target.value as HabitSchedule['kind'])}>
      <option value="daily">Every day</option><option value="weekdays">Selected weekdays</option>
      <option value="weekly">Flexible weekly</option>
    </select></label>
    {schedule === 'weekdays' && <fieldset className="habit-weekdays"><legend>Days of the week</legend>
      {days.map((day, index) => <label key={day}><input name="weekday" type="checkbox" value={index}
        defaultChecked={initial?.schedule.kind === 'weekdays' && initial.schedule.days.includes(index)} />{day}</label>)}
    </fieldset>}
    {schedule === 'weekly' && <label>Days per week<input name="quota" type="number" min="1" max="7" required
      defaultValue={initial?.schedule.kind === 'weekly' ? initial.schedule.quota : 3} /></label>}
    <label>Measurement<select value={measurement} onChange={(event) => setMeasurement(event.target.value as HabitMeasurement['kind'])}>
      <option value="binary">Completion check</option><option value="amount">Numerical amount</option><option value="duration">Duration</option>
    </select></label>
    {measurement === 'amount' && <div className="management-fields">
      <label>Daily target<input name="target" inputMode="decimal" required defaultValue={originalMeasurement?.kind === 'amount'
        ? formatHabitValue(originalMeasurement, originalMeasurement.target).split(' ')[0] : ''} /></label>
      <label>Unit<input name="unit" maxLength={200} required defaultValue={originalMeasurement?.kind === 'amount' ? originalMeasurement.unit : ''} /></label>
      <label>Decimal places<input type="number" min="0" max="6" name="precision" required
        defaultValue={originalMeasurement?.kind === 'amount' ? originalMeasurement.precision : 0} /></label>
    </div>}
    {measurement === 'duration' && <fieldset><legend>Daily duration target</legend>
      <DurationFields allowSeconds={originalMeasurement?.kind === 'duration' && originalMeasurement.targetSeconds % 60 > 0}
        value={originalMeasurement?.kind === 'duration' ? originalMeasurement.targetSeconds : 0} />
    </fieldset>}
    <label>In-app reminder<input type="time" name="reminder" defaultValue={habit?.reminderTime} /></label>
    <p className="habit-muted">Reminders appear in Today after the selected time in the habit’s timezone.</p>
    {habit && <p className="habit-muted">
      {pending && <>A change is scheduled for {pending.effectiveDate}. </>}
      Schedule or measurement edits become effective on {effective} in {habit.timezone}. History keeps its saved configuration.
    </p>}
  </HabitDialog>;
}

export function HabitProgressEditor({ habit, version, date, entry, correction, todayOnly, onClose, submit }: {
  habit: HabitDefinition; version: HabitVersion; date: string; entry?: HabitEntry;
  correction: boolean; todayOnly?: boolean; onClose: () => void; submit: SubmitHabit;
}) {
  const measurement = version.measurement;
  const initial = correction ? entry?.value ?? 0 : 0;
  return <HabitDialog title={correction ? 'Correct recorded total' : 'Add progress'} submitLabel={correction ? 'Save correction' : 'Add progress'}
    onClose={onClose} onSubmit={async (fields) => {
      const value = measurement.kind === 'binary' ? Number(fields.has('complete')) :
        measurement.kind === 'amount' ? parseHabitAmount(text(fields, 'quantity'), measurement.precision) :
          parseHabitDuration(text(fields, 'minutes'), text(fields, 'hours'), text(fields, 'seconds'));
      const target = { id: habit.id, date, operationId: crypto.randomUUID(), value,
        ...(todayOnly ? { todayGuard: { version: version.revision } } : {}) };
      if (correction) await submit({ ...target, kind: 'correct', revision: entry?.revision ?? null }, 'Recorded total corrected.');
      else await submit({ ...target, kind: 'log' }, 'Progress recorded.');
    }}>
    <p>{habit.name} · {date}</p>
    {correction && <p className="habit-muted">This sets the total for the date. Previous contributions stay in the activity record.</p>}
    {measurement.kind === 'binary' && <label className="habit-check"><input type="checkbox" name="complete" defaultChecked={initial === 1} />Complete</label>}
    {measurement.kind === 'amount' && <label>{correction ? 'Total' : 'Amount'} ({measurement.unit})
      <input name="quantity" inputMode="decimal" required
        defaultValue={correction ? formatHabitValue(measurement, initial).split(' ')[0] : ''} />
    </label>}
    {measurement.kind === 'duration' && <DurationFields value={initial} allowSeconds={correction} />}
  </HabitDialog>;
}

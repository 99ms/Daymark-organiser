import { useState } from 'react';
import type { MinuteInterval, Weekday } from '../types';
import { useOrganiser } from '../context/useOrganiser';
import { DEFAULT_TIMELINE_HOURS, validateAvailability, validateInterval } from '../utils/plannerSchedule';
import { minuteLabel, parseBlockTime } from '../utils/timeBlocks';

const weekdays = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

type RangeFields = { start: string; end: string };
const display = (range: MinuteInterval): RangeFields => ({ start: minuteLabel(range.startMinute), end: minuteLabel(range.endMinute) });
const parse = (range: RangeFields): MinuteInterval => ({ startMinute: parseBlockTime(range.start), endMinute: parseBlockTime(range.end) });

export function PlannerPreferences({ selectedWeekday }: { selectedWeekday: Weekday }) {
  const { settings, updateSettings } = useOrganiser();
  const [day, setDay] = useState(selectedWeekday);
  const [windows, setWindows] = useState<RangeFields[] | null>(() => settings.weeklyAvailability?.[day]?.map(display) ?? null);
  const [hours, setHours] = useState(() => display(settings.timelineHours ?? DEFAULT_TIMELINE_HOURS));
  const [destinations, setDestinations] = useState<Weekday[]>([]);
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const state = windows === null ? 'unknown' : windows.length === 0 ? 'off' : 'hours';

  async function persist(action: () => Promise<void>) {
    setError('');
    setSaving(true);
    try { await action(); }
    catch (failure) { setError(failure instanceof Error ? failure.message : 'Could not save planner preferences.'); }
    finally { setSaving(false); }
  }

  function setWindow(index: number, field: keyof RangeFields, value: string) {
    setWindows((current) => current?.map((entry, entryIndex) => entryIndex === index ? { ...entry, [field]: value } : entry) ?? null);
  }

  return <div className="planner-preferences">
    <form onSubmit={(event) => {
      event.preventDefault();
      void persist(async () => {
        const value = windows?.map(parse) ?? null;
        const patch = Object.fromEntries([day, ...destinations].map((key) => [key, value]));
        validateAvailability(patch);
        await updateSettings({ weeklyAvailability: patch });
        setDestinations([]);
      });
    }}>
      <h3>Weekly availability</h3>
      <p className="planner-help">Availability guides planning. Blocks can be scheduled at any time.</p>
      <label>Weekday<select aria-label="Weekday" value={day} onChange={(event) => {
        const next = event.target.value as Weekday;
        setDay(next);
        setWindows(settings.weeklyAvailability?.[next]?.map(display) ?? null);
        setDestinations([]);
      }}>{weekdays.map((name, index) => <option key={name} value={index}>{name}</option>)}</select></label>
      <label>Availability<select aria-label="Availability" value={state} onChange={(event) => {
        const value = event.target.value;
        setWindows(value === 'unknown' ? null : value === 'off' ? [] : [display({ startMinute: 540, endMinute: 1020 })]);
      }}>
        <option value="unknown">Unconfigured</option><option value="off">Non-working day</option><option value="hours">Working hours</option>
      </select></label>
      {windows?.map((range, index) => <div className="planner-range" key={index}>
        <label>Window {index + 1} start<input required value={range.start} onChange={(event) => setWindow(index, 'start', event.target.value)} /></label>
        <label>Window {index + 1} end<input required value={range.end} onChange={(event) => setWindow(index, 'end', event.target.value)} /></label>
        <button type="button" className="btn btn-secondary" aria-label={`Remove window ${index + 1}`}
          onClick={() => setWindows(windows.filter((_, item) => item !== index))}>Remove</button>
      </div>)}
      {state === 'hours' && <button type="button" className="btn btn-secondary" onClick={() => setWindows([...(windows ?? []), { start: '', end: '' }])}>Add availability window</button>}
      <fieldset>
        <legend>Copy to other days</legend>
        <div className="planner-actions">{weekdays.map((name, index) => {
          const key = String(index) as Weekday;
          return key === day ? null : <label key={key}><input type="checkbox" checked={destinations.includes(key)}
            onChange={(event) => setDestinations(event.target.checked ? [...destinations, key] : destinations.filter((item) => item !== key))} /> {name}</label>;
        })}</div>
      </fieldset>
      <button type="submit" className="btn btn-primary" disabled={saving}>Save availability</button>
    </form>
    <form onSubmit={(event) => {
      event.preventDefault();
      void persist(async () => {
        const range = parse(hours);
        validateInterval(range);
        await updateSettings({ timelineHours: range });
      });
    }}>
      <h3>Visible timeline hours</h3>
      <div className="planner-range">
        <label>Visible start<input required value={hours.start} onChange={(event) => setHours({ ...hours, start: event.target.value })} /></label>
        <label>Visible end<input required value={hours.end} onChange={(event) => setHours({ ...hours, end: event.target.value })} /></label>
      </div>
      <p className="planner-help">Use HH:MM. The latest end is 24:00.</p>
      <button type="submit" className="btn btn-primary" disabled={saving}>Save visible hours</button>
    </form>
    {error && <p role="alert">{error}</p>}
  </div>;
}

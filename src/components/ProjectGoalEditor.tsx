import { EMPTY_ASSOCIATIONS, GOAL_METHODS } from '../utils/goalTracking';
import { EntityGoalAssociationsEditor, GoalAssociationsEditor } from './GoalAssociationsEditor';
import { isEntityGoal, isHabitGoal } from '../utils/entityGoals';
import { useId, useRef, useState } from 'react';
import type { FormEvent, ReactNode } from 'react';
import type { Goal, GoalConfiguration, GoalMethod, Milestone, MilestoneFields, Project } from '../types';
import { GOAL_PERIODS, PROJECT_STATUSES } from '../utils/projectGoals';
import { useModalFocus } from '../utils/useModalFocus';

interface EditorProps {
  onClose: () => void;
}

function ManagementEditor({ title, children, onClose, onSave }: EditorProps & {
  title: string;
  children: ReactNode;
  onSave: (fields: FormData) => Promise<void | false>;
}) {
  const titleId = useId();
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const inFlight = useRef(false);
  const modal = useModalFocus({ isOpen: true, onClose: () => { if (!inFlight.current) onClose(); } });

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (inFlight.current) return;
    inFlight.current = true;
    setSaving(true);
    setError('');
    try {
      if (await onSave(new FormData(event.currentTarget)) !== false) onClose();
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'Could not save changes.');
    } finally {
      inFlight.current = false;
      setSaving(false);
    }
  }

  return (
    <div className="modal-overlay">
      <div className="modal-card management-modal" ref={modal} role="dialog" aria-modal="true" aria-labelledby={titleId}>
        <h2 id={titleId}>{title}</h2>
        <form onSubmit={submit} className="management-form">
          {children}
          {error && <p role="alert">{error}</p>}
          <div className="management-actions">
            <button type="button" className="btn btn-secondary" onClick={onClose} disabled={saving}>Cancel</button>
            <button type="submit" className="btn btn-primary" disabled={saving}>Save</button>
          </div>
        </form>
      </div>
    </div>
  );
}

function DetailsFields({ record, dates = record }: { record?: Project | Goal; dates?: GoalConfiguration | Project }) {
  return <>
    <label>Description<textarea name="description" defaultValue={record?.description} rows={3} /></label>
    <div className="management-fields">
      <label>Start date<input type="date" name="startDate" defaultValue={dates?.startDate} /></label>
      <label>Deadline<input type="date" name="deadline" defaultValue={dates?.deadline} /></label>
    </div>
  </>;
}

function details(fields: FormData) {
  return {
    description: String(fields.get('description')).trim(),
    startDate: String(fields.get('startDate')) || undefined,
    deadline: String(fields.get('deadline')) || undefined,
  };
}

export function ProjectEditor({ project, onClose, onSave }: EditorProps & {
  project?: Project;
  onSave: (fields: Pick<Project, 'name' | 'color' | 'description' | 'startDate' | 'deadline' | 'status'>) => Promise<void>;
}) {
  return (
    <ManagementEditor title={project ? 'Edit project' : 'New project'} onClose={onClose} onSave={(fields) => onSave({
      ...details(fields),
      name: String(fields.get('name')).trim(),
      color: String(fields.get('color')),
      status: fields.get('status') as Project['status'],
    })}>
      <label>Project name<input name="name" required defaultValue={project?.name} /></label>
      <DetailsFields record={project} />
      <div className="management-fields">
        <label>Status<select name="status" defaultValue={project?.status ?? 'not-started'}>
          {Object.entries(PROJECT_STATUSES).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
        </select></label>
        <label>Color<input name="color" type="color" defaultValue={project?.color ?? '#6366f1'} /></label>
      </div>
    </ManagementEditor>
  );
}

export function GoalEditor({ goal, onClose, onSave }: EditorProps & {
  goal?: Goal;
  onSave: (fields: Pick<Goal, 'title' | 'currentCount' | 'description' | 'status' | 'associations'> & GoalConfiguration) => Promise<void>;
}) {
  const activeMethod = goal?.tracking?.method ?? 'manual';
  const configured = goal?.pending?.configuration ?? goal;
  const [method, setMethod] = useState<GoalMethod>(configured?.tracking?.method ?? 'manual');
  const [cadence, setCadence] = useState<Goal['type']>(configured?.type ?? 'weekly');
  const [links, setLinks] = useState(goal?.associations ?? EMPTY_ASSOCIATIONS);
  const [status, setStatus] = useState(goal?.status ?? 'active');
  const taskMethods = ['task-count', 'completion-percent', 'tracked-time'];
  const showTaskLinks = taskMethods.includes(method);
  const showLinks = showTaskLinks || isEntityGoal(method);
  const countTarget = ['task-count', 'milestone-count', 'habit-completions', 'routine-completions'].includes(method);
  const percentage = method === 'completion-percent' || method === 'habit-consistency';
  const startsNewMeasurement = goal?.type === 'long-term' && (method !== activeMethod || cadence !== goal.type);
  const showCurrent = !startsNewMeasurement && activeMethod === 'manual' && (goal || method === 'manual');
  return (
    <ManagementEditor title={goal ? 'Edit goal' : 'New goal'} onClose={onClose} onSave={async (fields) => {
      if (startsNewMeasurement && !window.confirm('This change saves the current result in history and starts a new tracking period. Continue?')) return false;
      const weekStart = fields.get('weekStart');
      await onSave({
        ...details(fields),
        title: String(fields.get('title')).trim(),
        type: cadence,
        unit: percentage ? '%' : method === 'task-count' ? 'tasks' : method === 'milestone-count' ? 'milestones' :
          method === 'habit-completions' ? 'days' : method === 'routine-completions' ? 'runs' : String(fields.get('unit')).trim(),
        targetCount: Number(fields.get('target')),
        currentCount: showCurrent ? Number(fields.get('progress')) : goal?.currentCount ?? 0,
        status: status === 'completed' && cadence !== 'long-term' ? 'active' : status,
        tracking: { method },
        weekStart: weekStart === '0' ? 0 : weekStart === '1' ? 1 : undefined,
        associations: showLinks ? links : goal?.associations,
      });
    }}>
      <label>Goal title<input name="title" required defaultValue={goal?.title} /></label>
      <DetailsFields record={goal} dates={configured} />
      <div className="management-fields">
        <label>Goal period<select name="type" value={cadence} onChange={(event) => {
          const next = event.target.value as Goal['type'];
          setCadence(next);
          if (next !== 'long-term' && method === 'completion-percent') setMethod('task-count');
          if (next !== 'long-term' && status === 'completed') setStatus('active');
        }}>
          {Object.entries(GOAL_PERIODS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
        </select></label>
        <label>Tracking method<select value={method} onChange={(event) => setMethod(event.target.value as GoalMethod)}>
          {Object.entries(GOAL_METHODS).map(([value, label]) => <option key={value} value={value}
            disabled={value === 'completion-percent' && cadence !== 'long-term'}>{label}</option>)}
        </select></label>
        <label>Status<select name="status" value={status} onChange={(event) => setStatus(event.target.value as Goal['status'] ?? 'active')}>
          <option value="active">Active</option><option value="on-hold">On hold</option>
          {(goal?.type ?? cadence) === 'long-term' && cadence === 'long-term' && <option value="completed">Completed</option>}
        </select></label>
        {cadence === 'weekly' && <label>Week starts on<select name="weekStart" defaultValue={configured?.weekStart ?? ''}>
          <option value="">Workspace preference</option><option value="0">Sunday</option><option value="1">Monday</option>
        </select></label>}
      </div>
      {goal && goal.type !== 'long-term' && <p className="management-meta">Changes to dates, cadence, method, target and unit apply at the next active period boundary. Links apply immediately.</p>}
      <div className="management-fields">
        <label>Target<input name="target" type="number" step={countTarget ? 1 : 'any'} min={countTarget ? 1 : 0} max={percentage ? 100 : undefined}
          required defaultValue={configured?.targetCount ?? 5} /></label>
        {method === 'manual' && <label>Unit<input name="unit" defaultValue={configured?.unit ?? 'tasks'} /></label>}
        {(method === 'tracked-time' || method === 'habit-duration') && <label>Time unit<select name="unit" defaultValue={configured?.unit === 'hours' ? 'hours' : 'minutes'}>
          <option value="minutes">Minutes</option><option value="hours">Hours</option>
        </select></label>}
        {showCurrent && <label>Current manual progress<input name="progress" type="number" step="any" min="0" required defaultValue={goal?.currentCount ?? 0} /></label>}
      </div>
      {showTaskLinks && <GoalAssociationsEditor links={links} onChange={setLinks} />}
      {isEntityGoal(method) && <EntityGoalAssociationsEditor kind={isHabitGoal(method) ? 'habit' : 'routine'} links={links} onChange={setLinks} />}
      {method === 'habit-completions' && <p className="management-meta">Each qualifying habit date counts once. A dated period requires a recorded completion time.</p>}
      {method === 'habit-duration' && <p className="management-meta">Counts saved timer intervals, including time attributed from linked routine steps. Manual logs, planned durations and Focus breaks are excluded.</p>}
      {method === 'habit-consistency' && <p className="management-meta">Combines completed and eligible opportunities before dividing. Fixed schedules count when each day closes. Flexible quotas count when their week closes. Periods without closed opportunities are unavailable.</p>}
      {method === 'routine-completions' && <p className="management-meta">Each explicitly finished run with all required steps completed counts once.</p>}
    </ManagementEditor>
  );
}

export function MilestoneEditor({ milestone, onClose, onSave }: EditorProps & {
  milestone?: Milestone;
  onSave: (fields: MilestoneFields) => Promise<void>;
}) {
  return <ManagementEditor title={milestone ? 'Edit milestone' : 'New milestone'} onClose={onClose} onSave={(fields) => onSave({
    title: String(fields.get('title')).trim(),
    description: String(fields.get('description')).trim() || undefined,
    deadline: String(fields.get('deadline')) || undefined,
  })}>
    <label>Milestone title<input name="title" defaultValue={milestone?.title} required /></label>
    <label>Description<textarea name="description" defaultValue={milestone?.description} rows={3} /></label>
    <label>Milestone deadline<input name="deadline" type="date" defaultValue={milestone?.deadline} /></label>
  </ManagementEditor>;
}

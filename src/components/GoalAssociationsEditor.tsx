import { useId, useState } from 'react';
import { useOrganiser } from '../context/useOrganiser';
import type { GoalAssociations } from '../types';
import { usePlannerEntities } from '../utils/usePlannerEntities';

export function EntityGoalAssociationsEditor({ kind, links, onChange }: {
  kind: 'habit' | 'routine'; links: GoalAssociations; onChange: (next: GoalAssociations) => void;
}) {
  const { workspaceGeneration } = useOrganiser();
  const { entities, error } = usePlannerEntities(workspaceGeneration);
  const key = kind === 'habit' ? 'habitIds' : 'routineIds';
  const options = kind === 'habit' ? entities?.habits : entities?.routines;
  const checked = links[key] ?? [];
  return <fieldset className="goal-associations">
    <legend>{kind === 'habit' ? 'Linked habits' : 'Linked routines'}</legend>
    {error && <p role="alert">{error}</p>}
    {!options && !error && <p role="status">Loading associations…</p>}
    {options?.length === 0 && <p>No {kind === 'habit' ? 'habits' : 'routines'} in this workspace.</p>}
    <div className="goal-link-list">
      {options?.map(({ id, name, archivedAt }) => <label key={id} className="management-check">
        <input type="checkbox" checked={checked.includes(id)} onChange={(event) => onChange({
          ...links, [key]: event.target.checked ? [...checked, id] : checked.filter((entry) => entry !== id),
        })} />
        {name}{archivedAt ? ' (archived)' : ''}
      </label>)}
    </div>
  </fieldset>;
}

export function GoalAssociationsEditor({ links, onChange }: {
  links: GoalAssociations;
  onChange: (next: GoalAssociations) => void;
}) {
  const searchId = useId();
  const { tasks, projects, recurringSeries, occurrenceSlots } = useOrganiser();
  const [query, setQuery] = useState('');
  const [seriesId, setSeriesId] = useState('');
  const [slotDate, setSlotDate] = useState('');
  const names = new Map(tasks.map((task) => [task.id, task.title]));
  const seriesNames = new Map(recurringSeries.map((entry) => [entry.id, entry.revisions.at(-1)?.defaults.title ?? entry.id]));
  const found = tasks.filter((task) => !task.recurrenceSkipped && task.title.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()));
  const dates = occurrenceSlots.filter((slot) => slot.seriesId === seriesId).map((slot) => slot.date).sort();
  const changeId = (key: 'taskIds' | 'projectIds' | 'excludedTaskIds', id: string) => {
    const list = links[key];
    onChange({ ...links, [key]: list.includes(id) ? list.filter((entry) => entry !== id) : [...list, id] });
  };

  return <details className="goal-associations">
    <summary>Task, project and series associations</summary>
    <p>Changes recalculate the open period. Each task contributes once. Exclusions take precedence over all links.</p>
    <fieldset>
      <legend>Individual tasks and exclusions</legend>
      <div className="goal-link-list">
        {links.taskIds.map((id) => <div className="management-heading" key={id}>
          <span>{names.get(id) ?? id}</span>
          <button type="button" className="btn btn-secondary" aria-label={`Unlink ${names.get(id) ?? id}`} onClick={() => changeId('taskIds', id)}>Unlink</button>
        </div>)}
        {links.excludedTaskIds.map((id) => <div className="management-heading" key={id}>
          <span>Excluded: {names.get(id) ?? id}</span>
          <button type="button" className="btn btn-secondary" aria-label={`Remove exclusion for ${names.get(id) ?? id}`}
            onClick={() => changeId('excludedTaskIds', id)}>Remove exclusion</button>
        </div>)}
      </div>
      <label htmlFor={searchId}>Search tasks</label>
      <input id={searchId} type="search" value={query} onChange={(event) => setQuery(event.target.value)} />
      <div className="goal-link-list">
        {found.slice(0, 20).map((task) => (
          <div className="management-heading" key={task.id}>
            <span>{task.title}{task.dueDate ? ` · ${task.dueDate}` : ''}{task.archived ? ' · Archived' : ''}</span>
            <div className="management-actions">
              <button type="button" className="btn btn-secondary" aria-label={`Link ${task.title}`}
                disabled={links.taskIds.includes(task.id)} onClick={() => changeId('taskIds', task.id)}>
                {links.taskIds.includes(task.id) ? 'Linked' : 'Link'}
              </button>
              <button type="button" className="btn btn-secondary" aria-label={`Exclude ${task.title}`}
                disabled={links.excludedTaskIds.includes(task.id)} onClick={() => changeId('excludedTaskIds', task.id)}>
                {links.excludedTaskIds.includes(task.id) ? 'Excluded' : 'Exclude'}
              </button>
            </div>
          </div>
        ))}
      </div>
      {found.length === 0 && <p>No matching tasks.</p>}
      {found.length > 20 && <p>Showing the first 20 matches. Search to narrow the list.</p>}
    </fieldset>
    <fieldset>
      <legend>Projects</legend>
      {projects.length === 0 && <p>No projects available.</p>}
      <div className="goal-link-list">
        {projects.map((project) => (
          <label className="management-check" key={project.id}>
            <input type="checkbox" checked={links.projectIds.includes(project.id)} onChange={() => changeId('projectIds', project.id)} />
            {project.name}{project.archivedAt ? ' (archived)' : ''}
          </label>
        ))}
      </div>
    </fieldset>
    <fieldset>
      <legend>Recurring series</legend>
      {links.series.map((link) => <div className="management-heading" key={link.id}>
        <span>{seriesNames.get(link.id) ?? link.id} from {link.from}</span>
        <button type="button" className="btn btn-secondary" onClick={() => onChange({ ...links, series: links.series.filter(({ id }) => id !== link.id) })}
          aria-label={`Unlink series ${seriesNames.get(link.id) ?? link.id}`}>Unlink series</button>
      </div>)}
      {recurringSeries.length === 0 ? <p>No recurring series available.</p> : <>
        <label>Recurring series<select value={seriesId} onChange={(event) => { setSeriesId(event.target.value); setSlotDate(''); }}>
          <option value="">Select a series</option>
          {recurringSeries.map((entry) => <option key={entry.id} value={entry.id}>{seriesNames.get(entry.id)}</option>)}
        </select></label>
        {seriesId && <label>From nominal occurrence<select value={slotDate} onChange={(event) => setSlotDate(event.target.value)}>
          <option value="">Select an occurrence date</option>
          {dates.map((date) => <option key={date} value={date}>{date}</option>)}
        </select></label>}
        <button type="button" className="btn btn-secondary" disabled={!seriesId || !slotDate} onClick={() => {
          onChange({ ...links, series: [...links.series.filter(({ id }) => id !== seriesId), { id: seriesId, from: slotDate }] });
          setSeriesId('');
          setSlotDate('');
        }}>Set series link</button>
      </>}
    </fieldset>
  </details>;
}

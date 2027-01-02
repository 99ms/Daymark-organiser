import { useState, type ComponentProps } from 'react';
import { useOrganiser } from '../context/useOrganiser';
import { FormDialog } from '../components/FormDialog';
import type { ReminderType, TaskTemplate } from '../types';
import { templateTask, type TemplateTask } from '../utils/taskTemplates';
import { REMINDER_OPTIONS } from '../utils/reminderSchedule';
import './templates.css';

type TemplateAction =
  | { kind: 'edit'; template?: TaskTemplate }
  | { kind: 'apply' | 'delete'; template: TaskTemplate };

const rowFor = (draft: TemplateTask) => ({ key: crypto.randomUUID(), draft });

function TemplateEditor({ template, onClose }: { template?: TaskTemplate; onClose: () => void }) {
  const { tasks, priorities, categories, projects, saveTemplate } = useOrganiser();
  const [rows, setRows] = useState(() => template?.tasks.map((task) => rowFor(templateTask(task))) ?? []);
  const [source, setSource] = useState('');
  const sourceTasks = tasks.filter((task) => !task.archived && !task.recurrenceSkipped);
  const input = (fields: FormData, key: string) => String(fields.get(key) ?? '').trim();

  const submit: ComponentProps<typeof FormDialog>['onSubmit'] = async (fields) => {
    const tasks = rows.map(({ key, draft }): TemplateTask => {
      const value = (name: string) => input(fields, key + '-' + name);
      return { ...draft, title: value('title'), description: value('description') || undefined,
        duration: value('duration') ? Number(value('duration')) : undefined, dueTime: value('time') || undefined,
        priorityId: value('priority'), categoryId: value('category'), projectId: value('project') || undefined,
        reminder: value('reminder') as ReminderType };
    });
    const data = { name: input(fields, 'template-name'), description: input(fields, 'template-description'), tasks };
    await saveTemplate(template ? { kind: 'edit', previous: template, fields: data } : { kind: 'create', fields: data });
  };

  function copyTask() {
    const task = sourceTasks.find(({ id }) => id === source);
    if (!task) return;
    const copied = rowFor(templateTask(task));
    setRows((current) => [...current, copied]);
    setSource('');
  }

  return <FormDialog title={template ? 'Edit template' : 'New template'} submitLabel="Save template"
    onClose={onClose} onSubmit={submit} className="template-dialog" fieldsClassName="template-fields">
    <label>Name<input name="template-name" required maxLength={200} defaultValue={template?.name} /></label>
    <label>Description<textarea name="template-description" rows={2} defaultValue={template?.description} /></label>
    {sourceTasks.length > 0 && <div className="management-actions template-source">
      <label>Copy an existing task<select value={source} onChange={(event) => setSource(event.target.value)}>
        <option value="">Choose a task</option>
        {sourceTasks.map(({ id, title, dueDate }) => <option key={id} value={id}>{title}{dueDate ? ` · ${dueDate}` : ''}</option>)}
      </select></label>
      <button type="button" className="btn btn-secondary" disabled={!source}
        onClick={copyTask}>Copy task</button>
    </div>}
    <ol className="template-task-list">
      {rows.map(({ key, draft }, index) => <li key={key}>
        <fieldset className="template-fields">
          <legend>Task {index + 1}</legend>
          <label>Title<input name={key + '-title'} defaultValue={draft.title} required maxLength={200} /></label>
          <label>Description<textarea name={key + '-description'} rows={2} defaultValue={draft.description} /></label>
          <div className="management-fields">
            <label>Estimate (min)<input name={key + '-duration'} type="number" min="0" step="any" defaultValue={draft.duration} /></label>
            <label>Due time<input name={key + '-time'} type="time" defaultValue={draft.dueTime} /></label>
            <label>Reminder<select name={key + '-reminder'} defaultValue={draft.reminder ?? 'none'}>
              {REMINDER_OPTIONS.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
            </select></label>
            <label>Priority<select name={key + '-priority'} defaultValue={draft.priorityId ?? ''}>
              <option value="">Workspace default</option>
              {priorities.map(({ id, name }) => <option key={id} value={id}>{name}</option>)}
            </select></label>
            <label>Category<select name={key + '-category'} defaultValue={draft.categoryId ?? ''}>
              <option value="">No category</option>
              {categories.map(({ id, name }) => <option key={id} value={id}>{name}</option>)}
            </select></label>
            <label>Project<select name={key + '-project'} defaultValue={draft.projectId ?? ''}>
              <option value="">No project</option>
              {projects.filter(({ id, archivedAt }) => !archivedAt || id === draft.projectId)
                .map(({ id, name, archivedAt }) => <option key={id} value={id}>{name}{archivedAt ? ' (archived)' : ''}</option>)}
            </select></label>
          </div>
          {!!(draft.subtasks?.length || draft.tags?.length || draft.notes || draft.isTopPriority) && <p className="template-meta">
            {[draft.subtasks?.length ? `${draft.subtasks.length} subtasks` : '',
              draft.tags?.length ? `${draft.tags.length} tags` : '', draft.notes ? 'Notes' : '', draft.isTopPriority ? 'Top priority' : '']
              .filter(Boolean).join(' · ')} will be copied.
          </p>}
          {rows.length > 1 && <button type="button" className="btn btn-secondary" aria-label={`Remove task ${index + 1}`}
            onClick={() => setRows((items) => items.filter((item) => item.key !== key))}>Remove task</button>}
        </fieldset>
      </li>)}
    </ol>
    <button type="button" className="btn btn-secondary"
      onClick={() => setRows((items) => [...items, rowFor({ title: '' })])}>Add task</button>
  </FormDialog>;
}

function ApplyTemplateDialog({ template, onClose }: { template: TaskTemplate; onClose: () => void }) {
  const { selectedDate, applyTemplate } = useOrganiser();
  const [scheduled, setScheduled] = useState(false);
  return <FormDialog title={`Use ${template.name}`} submitLabel={template.tasks.length === 1 ? 'Create task' : 'Create tasks'}
    onClose={onClose} onSubmit={async (fields) => applyTemplate(template, scheduled ? String(fields.get('template-date') ?? '') : '')}
    className="template-dialog" fieldsClassName="template-fields">
    <label>Schedule<select value={scheduled ? 'date' : 'none'} onChange={(event) => setScheduled(event.target.value === 'date')}>
      <option value="none">No due date</option><option value="date">Choose a date</option>
    </select></label>
    {scheduled ? <label>Due date<input type="date" name="template-date" defaultValue={selectedDate} required /></label> :
      <p className="template-meta">Tasks go to Quick Tasks. Due times and reminders need a due date.</p>}
    <ul className="template-preview">
      {template.tasks.map((task, index) => <li key={index}>{task.title || 'Untitled task'}
        {scheduled && task.dueTime ? ` · ${task.dueTime}` : ''}</li>)}
    </ul>
  </FormDialog>;
}

export default function TemplatesView() {
  const { templates, saveTemplate } = useOrganiser();
  const [action, setAction] = useState<TemplateAction>();
  const close = () => setAction(undefined);
  return <section className="template-library">
    <header className="management-actions template-header">
      <h1>Task Templates</h1>
      <button type="button" className="btn btn-primary" onClick={() => setAction({ kind: 'edit' })}>New template</button>
    </header>
    {!templates.length && <p>No task templates yet. Create one to reuse a task or a checklist.</p>}
    {templates.map((template) => <article className="management-card" key={template.id}>
      <h2>{template.name}</h2>
      {template.description && <p>{template.description}</p>}
      <details>
        <summary>{template.tasks.length} {template.tasks.length === 1 ? 'task' : 'tasks'}</summary>
        <ul className="template-preview">{template.tasks.map(({ title }, index) => <li key={index}>{title || 'Untitled task'}</li>)}</ul>
      </details>
      <div className="management-actions">
        <button type="button" className="btn btn-primary" disabled={!template.tasks.length}
          onClick={() => setAction({ kind: 'apply', template })}>Use template</button>
        <button type="button" className="btn btn-secondary" onClick={() => setAction({ kind: 'edit', template })}>Edit</button>
        <button type="button" className="btn btn-secondary" onClick={() => setAction({ kind: 'delete', template })}>Delete</button>
      </div>
    </article>)}
    {action?.kind === 'edit' && <TemplateEditor template={action.template} onClose={close} />}
    {action?.kind === 'apply' && <ApplyTemplateDialog template={action.template} onClose={close} />}
    {action?.kind === 'delete' && <FormDialog title={`Delete ${action.template.name}?`} submitLabel="Delete template"
      className="template-dialog" fieldsClassName="template-fields" onClose={close}
      onSubmit={async () => saveTemplate({ kind: 'delete', previous: action.template })}>
      <p>Tasks already created from this template stay in your workspace.</p>
    </FormDialog>}
  </section>;
}

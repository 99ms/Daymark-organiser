import { useMemo, useState } from 'react';
import { FolderKanban, Plus } from 'lucide-react';
import { useOrganiser } from '../context/useOrganiser';
import type { Project, Task } from '../types';
import { TaskItem } from '../components/TaskItem';
import { ProjectEditor } from '../components/ProjectGoalEditor';
import { PROJECT_STATUSES } from '../utils/projectGoals';
import { projectProgress } from '../utils/projectProgress';
import { upcomingMilestones } from '../utils/milestones';
import { MilestonePanel } from '../components/MilestonePanel';
import { formatDurationSeconds } from '../utils/timerUtils';
import { format } from 'date-fns';

const duration = (seconds: number) => formatDurationSeconds(Math.round(seconds));

export function ProjectsView({ onEditTask }: { onEditTask: (task: Task) => void }) {
  const { projects, tasks, timeBlocks, workspaceGeneration, addProject, updateProject, archiveProject, deleteProject } = useOrganiser();
  const [selectedProjectId, setSelectedProjectId] = useState('');
  const [showArchived, setShowArchived] = useState(false);
  const [editor, setEditor] = useState<{ generation: string; project?: Project }>();
  const [error, setError] = useState('');
  const visible = projects.filter((project) => showArchived || !project.archivedAt);
  const project = visible.find(({ id }) => id === selectedProjectId) ?? visible[0];
  const progress = useMemo(() => project ? projectProgress(project, tasks, timeBlocks) : undefined, [project, tasks, timeBlocks]);
  const upcoming = project ? upcomingMilestones(project.milestones, format(new Date(), 'yyyy-MM-dd')) : [];

  async function run(operation: () => Promise<void>) {
    setError('');
    try { await operation(); }
    catch (failure) { setError(failure instanceof Error ? failure.message : 'Could not update the project.'); }
  }

  return (
    <div className="management-grid">
      <section className="management-card">
        <div className="management-heading">
          <h2>Projects</h2>
          <button className="btn btn-primary" onClick={() => setEditor({ generation: workspaceGeneration })}>
            <Plus size={16} /> New project
          </button>
        </div>
        <label className="management-check"><input type="checkbox" checked={showArchived} onChange={(event) => setShowArchived(event.target.checked)} /> Show archived projects</label>
        {visible.map((entry) => (
          <button className="btn btn-secondary management-project" key={entry.id} aria-pressed={entry.id === project?.id}
            onClick={() => setSelectedProjectId(entry.id)}>
            <FolderKanban size={16} style={{ color: entry.color }} />
            <span>{entry.name}{entry.archivedAt ? ' (archived)' : ''}</span>
          </button>
        ))}
      </section>
      <div className="management-stack project-details">
        {error && <p role="alert">{error}</p>}
        {project && progress ? <>
          <section className="management-card">
            <h2>{project.name}</h2>
            <p className="management-meta">{PROJECT_STATUSES[project.status ?? 'not-started']}{project.archivedAt ? ' · Archived' : ''}</p>
            {project.description && <p>{project.description}</p>}
            {project.notes && <p>{project.notes}</p>}
            {project.startDate && <p>Starts <time dateTime={project.startDate}>{project.startDate}</time></p>}
            {project.deadline && <p>Due <time dateTime={project.deadline}>{project.deadline}</time></p>}
            <p className="management-meta">Current project membership</p>
            <label className="management-progress">Task progress {progress.completed}/{progress.total} ({progress.percent}%)
              <progress max="100" value={progress.percent} style={{ accentColor: project.color }} />
            </label>
            <p>{progress.remaining} tasks remaining</p>
            {progress.tasks.length > 0 && <details className="milestone-panel">
              <summary>Effort and tracked time</summary>
              <dl className="project-metrics">
                <div><dt>Estimated effort</dt><dd>{progress.total === progress.unknownEstimates && progress.total > 0 ? 'None entered' : duration(progress.estimatedSeconds)}{progress.unknownEstimates > 0 && ` · ${progress.unknownEstimates} without estimates`}</dd></div>
                <div><dt>Remaining estimated effort</dt><dd>{progress.remaining === progress.unknownRemainingEstimates && progress.remaining > 0 ? 'None entered' : duration(progress.remainingEstimatedSeconds)}{progress.unknownRemainingEstimates > 0 && ` · ${progress.unknownRemainingEstimates} remaining without estimates`}</dd></div>
                <div><dt>Planned working time</dt><dd>{duration(progress.plannedSeconds)}</dd></div>
                <div><dt>Actual recorded time</dt><dd>{duration(progress.actualSeconds)}</dd></div>
                <div><dt>Undated tracked time</dt><dd>{duration(progress.undatedSeconds)}</dd></div>
              </dl>
            </details>}
            {upcoming.length > 0 && <div>
              <h3>Upcoming milestone deadlines</h3>
              <ul className="milestone-deadlines">{upcoming.slice(0, 3).map(({ id, title, deadline }) =>
                <li key={id}>{title} · <time dateTime={deadline}>{deadline}</time></li>)}</ul>
            </div>}
            <div className="management-actions">
              <button className="btn btn-secondary" onClick={() => setEditor({ generation: workspaceGeneration, project })}>Edit project</button>
              <button className="btn btn-secondary" onClick={() => {
                if (project.archivedAt || window.confirm(`Archive “${project.name}”? Linked tasks and history will be kept.`)) {
                  void run(() => archiveProject(project, !project.archivedAt));
                }
              }}>{project.archivedAt ? 'Restore project' : 'Archive project'}</button>
              <button className="btn btn-secondary" onClick={() => {
                if (window.confirm(`Delete “${project.name}”? Tasks and notes will be kept and unlinked from this project.`)) {
                  void run(() => deleteProject(project));
                }
              }}>Delete project</button>
            </div>
            <MilestonePanel key={workspaceGeneration + project.id} kind="project" owner={project} />
          </section>
          <section className="management-stack project-task-list">
            <h3>Project Tasks ({progress.completed}/{progress.total})</h3>
            {progress.tasks.length === 0 && <p className="management-meta">No tasks linked to this project yet.</p>}
            {progress.tasks.map((task) => <TaskItem key={task.id} task={task} onEdit={onEditTask} showDate />)}
          </section>
        </> : <p className="management-meta">Select or create a project.</p>}
      </div>
      {editor?.generation === workspaceGeneration && (
        <ProjectEditor project={editor.project} onClose={() => setEditor(undefined)} onSave={async (fields) => {
          if (editor.project) await updateProject({ ...editor.project, ...fields });
          else setSelectedProjectId((await addProject(fields)).id);
        }} />
      )}
    </div>
  );
}

import { useId, useMemo, useState } from 'react';
import { useOrganiser } from '../context/useOrganiser';
import type { Goal, Milestone, Project } from '../types';
import { milestoneProgress, orderedMilestones, type MilestoneChange } from '../utils/milestones';
import { MilestoneEditor } from './ProjectGoalEditor';

export function MilestonePanel({ kind, owner }: { kind: 'project' | 'goal'; owner: Project | Goal }) {
  const { changeOwnerMilestone } = useOrganiser();
  const listId = useId();
  const [editor, setEditor] = useState<{ owner: Project | Goal; milestone?: Milestone }>();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const milestones = useMemo(() => orderedMilestones(owner.milestones), [owner.milestones]);
  const counts = milestoneProgress(milestones);

  async function change(mutation: MilestoneChange) {
    setError('');
    setBusy(true);
    try {
      await changeOwnerMilestone(kind, owner, mutation);
      if (mutation.kind === 'delete') requestAnimationFrame(() => document.getElementById(listId)?.focus());
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'Could not change the milestone.');
    } finally {
      setBusy(false);
      if (mutation.kind === 'move' || mutation.kind === 'complete') {
        requestAnimationFrame(() => document.getElementById(listId + mutation.id)?.focus());
      }
    }
  }

  return (
    <details className="milestone-panel" onToggle={(event) => setExpanded(event.currentTarget.open)}>
      <summary>Milestones{counts.total > 0 && ` (${counts.completed}/${counts.total})`}</summary>
      {expanded && <div className="management-stack milestone-body">
        {owner.archivedAt ?
          <p className="management-meta">Restore this {kind} to manage its milestones.</p> :
          <button id={listId} type="button" className="btn btn-secondary" onClick={() => setEditor({ owner })} disabled={busy}>Add milestone</button>}
        {error && <p role="alert">{error}</p>}
        {counts.total > 0 ? <>
          <label className="management-progress">Milestone completion ({counts.percent}%)
            <progress max="100" value={counts.percent} />
          </label>
          <ol className="milestone-list">
            {milestones.map((milestone, index) => (
              <li className="milestone-row" key={milestone.id}>
                <label className="management-check">
                  <input id={listId + milestone.id} type="checkbox" checked={milestone.completed} disabled={busy || !!owner.archivedAt}
                    onChange={(event) => void change({ kind: 'complete', id: milestone.id, completed: event.target.checked })} />
                  <span>{milestone.title}</span>
                </label>
                {milestone.description && <p>{milestone.description}</p>}
                {milestone.deadline && <p className="management-meta">Due <time dateTime={milestone.deadline}>{milestone.deadline}</time></p>}
                {milestone.completedAt && <p className="management-meta">Completed <time dateTime={milestone.completedAt}>
                  {new Date(milestone.completedAt).toLocaleDateString()}
                </time></p>}
                {!owner.archivedAt && <div className="management-actions">
                  <button type="button" className="btn btn-secondary" aria-label={`Edit milestone ${milestone.title}`}
                    onClick={() => setEditor({ owner, milestone })} disabled={busy}>Edit</button>
                  <button type="button" className="btn btn-secondary" aria-label={`Move ${milestone.title} up`} disabled={busy || index === 0}
                    onClick={() => void change({ kind: 'move', id: milestone.id, direction: -1 })}>Move up</button>
                  <button type="button" className="btn btn-secondary" aria-label={`Move ${milestone.title} down`}
                    disabled={busy || index === milestones.length - 1}
                    onClick={() => void change({ kind: 'move', id: milestone.id, direction: 1 })}>Move down</button>
                  <button type="button" className="btn btn-secondary" aria-label={`Delete milestone ${milestone.title}`} disabled={busy}
                    onClick={() => {
                      if (window.confirm(`Delete milestone “${milestone.title}”?`)) void change({ kind: 'delete', id: milestone.id });
                    }}>Delete</button>
                </div>}
              </li>
            ))}
          </ol>
        </> : <p className="management-meta">No milestones yet.</p>}
      </div>}
      {editor && <MilestoneEditor milestone={editor.milestone} onClose={() => setEditor(undefined)} onSave={async (fields) => {
        await changeOwnerMilestone(kind, editor.owner, editor.milestone ?
          { kind: 'edit', id: editor.milestone.id, fields } : { kind: 'create', fields });
      }} />}
    </details>
  );
}

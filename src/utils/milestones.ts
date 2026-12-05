import type { Milestone, MilestoneFields } from '../types/index.ts';
import { isCalendarDate } from './taskUtils.ts';

export type MilestoneChange =
  | { kind: 'create'; fields: MilestoneFields }
  | { kind: 'edit'; id: string; fields: MilestoneFields }
  | { kind: 'complete'; id: string; completed: boolean }
  | { kind: 'move'; id: string; direction: -1 | 1 }
  | { kind: 'delete'; id: string }
  | { kind: 'undo'; deleted: Milestone };

function validTimestamp(value: unknown): value is string {
  return typeof value === 'string' &&
    /^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/.test(value) &&
    isCalendarDate(value.slice(0, 10)) && Number.isFinite(Date.parse(value));
}

export function validateMilestones(milestones?: Milestone[]) {
  if (milestones === undefined) return;
  if (!Array.isArray(milestones)) throw new Error('Milestones must be a list.');
  const seen = new Set<string>();
  const orders = new Set<number>();
  for (const milestone of milestones) {
    if (!milestone || typeof milestone.id !== 'string' || !milestone.id.trim() || seen.has(milestone.id)) {
      throw new Error('Invalid or duplicate milestone identity.');
    }
    if (!Number.isSafeInteger(milestone.order) || milestone.order < 0 ||
      milestone.order >= milestones.length || orders.has(milestone.order)) throw new Error('Invalid milestone order.');
    seen.add(milestone.id);
    orders.add(milestone.order);
    if (typeof milestone.title !== 'string' || !milestone.title.trim()) throw new Error('Enter a milestone title.');
    if (milestone.description !== undefined && typeof milestone.description !== 'string') throw new Error('Invalid milestone description.');
    if (milestone.deadline !== undefined &&
      (typeof milestone.deadline !== 'string' || !isCalendarDate(milestone.deadline))) throw new Error('Invalid milestone deadline.');
    if (!validTimestamp(milestone.createdAt) || !validTimestamp(milestone.updatedAt) ||
      Date.parse(milestone.updatedAt) < Date.parse(milestone.createdAt) || typeof milestone.completed !== 'boolean' ||
      (milestone.completed ? !validTimestamp(milestone.completedAt) ||
        Date.parse(milestone.completedAt) < Date.parse(milestone.createdAt) ||
        Date.parse(milestone.completedAt) > Date.parse(milestone.updatedAt) : milestone.completedAt !== undefined)) {
      throw new Error('Invalid milestone timestamps or completion state.');
    }
  }
}

export const orderedMilestones = (milestones: readonly Milestone[] = []) => [...milestones].sort((a, b) => a.order - b.order);
export const milestoneTime = (milestone: Milestone) =>
  milestone.completed && milestone.completedAt ? Date.parse(milestone.completedAt) : NaN;

export function milestoneProgress(milestones: readonly Milestone[] = []) {
  const completed = milestones.filter((milestone) => milestone.completed).length;
  return { completed, total: milestones.length, percent: milestones.length ? Math.round(completed / milestones.length * 100) : 0 };
}

export function upcomingMilestones(milestones: readonly Milestone[] = [], today: string) {
  return milestones.filter((milestone) => !milestone.completed && milestone.deadline && milestone.deadline >= today)
    .sort((a, b) => a.deadline!.localeCompare(b.deadline!) || a.order - b.order);
}

export function changeMilestones(current: Milestone[] | undefined, change: MilestoneChange, now: number) {
  const rows = orderedMilestones(current);
  let deleted: Milestone | undefined;
  const timestamp = new Date(now).toISOString();
  const touch = (row: Milestone) => new Date(Math.max(now, Date.parse(row.updatedAt))).toISOString();
  if (change.kind === 'create') {
    rows.push({ ...change.fields, title: change.fields.title.trim(), id: crypto.randomUUID(),
      order: rows.length, completed: false, createdAt: timestamp, updatedAt: timestamp });
  } else if (change.kind === 'undo') {
    if (rows.some((row) => row.id === change.deleted.id)) throw new Error('This milestone deletion can no longer be undone.');
    rows.splice(change.deleted.order, 0, { ...change.deleted, updatedAt: touch(change.deleted) });
  } else {
    const index = rows.findIndex((row) => row.id === change.id);
    const row = rows[index];
    if (!row) throw new Error('This milestone no longer exists.');
    if (change.kind === 'delete') {
      [deleted] = rows.splice(index, 1);
    } else if (change.kind === 'move') {
      const next = index + change.direction;
      if (next < 0 || next >= rows.length) return { changed: false as const };
      [rows[index], rows[next]] = [rows[next], row];
    } else if (change.kind === 'edit') {
      rows[index] = { ...row, ...change.fields, title: change.fields.title.trim(), updatedAt: touch(row) };
    } else {
      if (row.completed === change.completed) return { changed: false as const };
      if (change.completed && now < Date.parse(row.createdAt)) throw new Error('The clock is earlier than this milestone’s creation time.');
      const { completedAt: _previous, ...fields } = row;
      rows[index] = { ...fields, completed: change.completed, updatedAt: touch(row),
        ...(change.completed ? { completedAt: timestamp } : {}) };
    }
  }
  const milestones = rows.map((row, order) => row.order === order ? row : { ...row, order, updatedAt: touch(row) });
  validateMilestones(milestones);
  return { changed: true as const, milestones, deleted };
}

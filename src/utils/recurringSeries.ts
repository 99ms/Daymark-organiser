import type { OccurrenceSlot, RecurringSeries, SeriesRevision, Task } from '../types/index.ts';
import type { TaskMutationPlan } from './timerCoordinator.ts';
import { getNextRecurrenceDate, isCalendarDate, removeUntouchedOccurrence } from './taskUtils.ts';
import { addMonths, differenceInCalendarDays, differenceInCalendarMonths, format } from 'date-fns';
import { parseLocalDate } from './taskUtils.ts';

export const slotId = (seriesId: string, date: string) => JSON.stringify([seriesId, date]);

export function definition(task: Task, from: string): SeriesRevision {
  if (!task.recurrence) throw new Error('Choose a recurring schedule.');
  const { title, priorityId, categoryId, projectId, description, duration, dueTime, tags, subtasks, notes, reminder, isTopPriority } = task;
  return { from, rule: task.recurrence, defaults: { title, priorityId, categoryId, projectId, description, duration, dueTime, tags, subtasks, notes, reminder, isTopPriority } };
}

export function createSeries(task: Task): { series: RecurringSeries; slot: OccurrenceSlot } {
  const id = crypto.randomUUID();
  const series: RecurringSeries = { id, version: crypto.randomUUID(), revisions: [definition(task, task.dueDate)], cursor: task.dueDate, skipped: [] };
  return { series, slot: { id: slotId(id, task.dueDate), seriesId: id, date: task.dueDate, taskId: task.id, missed: task.recurrence?.missed } };
}

export function migrateSeries(tasks: Task[]) {
  const groups = new Map<string, Task[]>();
  for (const task of tasks) {
    if (!task.recurrenceSeriesId || !isCalendarDate(task.dueDate)) continue;
    const group = groups.get(task.recurrenceSeriesId) ?? [];
    group.push(task);
    groups.set(task.recurrenceSeriesId, group);
  }
  const series: RecurringSeries[] = [];
  const slots: OccurrenceSlot[] = [];
  const links = new Map<string, Task>();
  for (const [id, group] of groups) {
    group.sort((a, b) => a.dueDate.localeCompare(b.dueDate) || a.id.localeCompare(b.id));
    const source = group.findLast((task) => task.recurrence?.missed);
    if (!source) continue;
    for (const member of [...group]) {
      for (const child of linkedSuccessors(member, tasks)) {
        if (!links.has(child.id)) {
          const linked = { ...child, recurrenceSeriesId: id };
          links.set(child.id, linked);
          group.push(linked);
        }
      }
    }
    group.sort((a, b) => a.dueDate.localeCompare(b.dueDate) || a.id.localeCompare(b.id));
    const latest = group.at(-1)!;
    const from = group[0].dueDate;
    const cursor = latest.recurrenceCursor && latest.recurrenceCursor > latest.dueDate ? latest.recurrenceCursor : latest.dueDate;
    series.push({ id, version: crypto.randomUUID(), revisions: [definition(source, from)], cursor, skipped: [],
      endsAfter: latest.recurrence ? undefined : latest.dueDate });
    for (const date of new Set(group.map((task) => task.dueDate))) {
      slots.push({ id: slotId(id, date), seriesId: id, date, taskId: group.find((task) => task.dueDate === date)?.id, missed: group.find((task) => task.dueDate === date)?.recurrence?.missed ?? source.recurrence?.missed });
    }
  }
  return { series, slots, links: [...links.values()] };
}

export function revisionForEdit(template: Task, from: string, prior: SeriesRevision, changedDate?: string): SeriesRevision {
  const revision = definition(template, from);
  const sameCadence = revision.rule.frequency === prior.rule.frequency &&
    (revision.rule.interval ?? 1) === (prior.rule.interval ?? 1);
  return { ...revision, anchor: changedDate || (sameCadence ? prior.anchor ?? prior.from : from) };
}

export function nextSeriesDate(cursor: string, revision: SeriesRevision): string | null {
  if (revision.anchor && cursor < revision.anchor) return revision.anchor;
  if (revision.rule.frequency !== 'monthly') return getNextRecurrenceDate(cursor, revision.rule);
  const anchor = parseLocalDate(revision.anchor ?? revision.from);
  const interval = revision.rule.interval || 1;
  let offset = (Math.floor(differenceInCalendarMonths(parseLocalDate(cursor), anchor) / interval) + 1) * interval;
  while (true) {
    const candidate = addMonths(anchor, offset);
    if (!Number.isFinite(candidate.getTime())) return null;
    const date = format(candidate, 'yyyy-MM-dd');
    if ((revision.rule.endDate && date > revision.rule.endDate) || !isCalendarDate(date)) return null;
    if (date > cursor && !revision.rule.exceptions?.includes(date)) return date;
    offset += interval;
  }
}

function wasSkipped(date: string, range: RecurringSeries['skipped'][number]): boolean {
  if (date < range.from || date > range.through) return false;
  const rule = range.rule;
  if (!rule || date === range.from || date === range.through) return true;
  if (rule.exceptions?.includes(date)) return false;
  const localDate = parseLocalDate(date);
  const from = parseLocalDate(range.from);
  const interval = rule.interval ?? 1;
  if (rule.frequency === 'monthly') {
    const anchor = parseLocalDate(range.anchor ?? range.revision);
    const months = differenceInCalendarMonths(localDate, anchor);
    return months % interval === 0 && format(addMonths(anchor, months), 'yyyy-MM-dd') === date;
  }
  if (rule.frequency === 'weekdays') return localDate.getDay() >= 1 && localDate.getDay() <= 5;
  if (rule.frequency === 'custom' && rule.daysOfWeek?.length) return rule.daysOfWeek.includes(localDate.getDay());
  return differenceInCalendarDays(localDate, from) % (rule.frequency === 'weekly' ? 7 * interval : interval) === 0;
}

export function planSeries(tasks: Task[], series: RecurringSeries[], slots: OccurrenceSlot[], today: string, now: string, focusedTask?: string | null, scheduled: ReadonlySet<string> = new Set()) {
  const plan: TaskMutationPlan = { changes: [], additions: [], series: [], slots: [] };
  const existing = new Map(slots.map((slot) => [slot.id, slot]));
  const byId = new Map(tasks.map((task) => [task.id, task]));
  const displayed = new Set(tasks.filter((task) => task.recurrenceSeriesId).map((task) => slotId(task.recurrenceSeriesId!, task.dueDate)));
  let budget = 128;
  let more = false;
  for (const entry of [...series].sort((a, b) => a.id.localeCompare(b.id))) {
    let cursor = entry.cursor;
    const skipped = [...entry.skipped];
    for (const revision of entry.revisions) {
      if (!revision.rule.missed || (cursor && cursor >= today)) continue;
      const nextRevision = entry.revisions[entry.revisions.indexOf(revision) + 1]?.from;
      let date = !cursor || cursor < revision.from ? (revision.anchor && revision.anchor > revision.from ? revision.anchor : revision.from) : nextSeriesDate(cursor, revision);
      while (date && (!nextRevision || date < nextRevision) && (!entry.endsAfter || date <= entry.endsAfter)) {
        if (!budget) { more = true; break; }
        budget--;
        const candidateDate = date;
        const id = slotId(entry.id, date);
        if (!existing.get(id)?.taskId && !existing.get(id)?.deleted && !displayed.has(id) &&
          !skipped.some((range) => wasSkipped(candidateDate, range))) {
          if (date < today && revision.rule.missed === 'skip') {
            const last = skipped.at(-1);
            if (last?.revision === revision.from && last.through === cursor &&
              JSON.stringify(last.rule) === JSON.stringify(revision.rule) && last.anchor === revision.anchor) skipped[skipped.length - 1] = { ...last, through: date };
            else skipped.push({ from: date, through: date, revision: revision.from, rule: revision.rule, anchor: revision.anchor });
          } else {
            const taskId = crypto.randomUUID();
            plan.slots!.push({ id, seriesId: entry.id, date, taskId, missed: revision.rule.missed });
            plan.additions!.push({ ...revision.defaults, id: taskId, dueDate: date, recurrence: revision.rule,
              recurrenceSeriesId: entry.id, occurrenceSlotId: id, completed: false, archived: false,
              subtasks: (revision.defaults.subtasks ?? []).map((subtask) => ({ ...subtask, id: crypto.randomUUID(), completed: false })),
              createdAt: now, updatedAt: now });
          }
        }
        cursor = date;
        if (date >= today) break;
        date = nextSeriesDate(date, revision);
      }
      if (!budget) break;
    }
    if (cursor !== entry.cursor) plan.series!.push({ ...entry, cursor, skipped });
  }
  for (const slot of slots) {
    if (slot.date >= today || !slot.taskId || slot.taskId === focusedTask || scheduled.has(slot.taskId)) continue;
    const entry = series.find(({ id }) => id === slot.seriesId);
    const revision = entry?.revisions.findLast(({ from }) => from <= slot.date);
    const task = byId.get(slot.taskId);
    if (task && (slot.missed ?? revision?.rule.missed) === 'skip' && removeUntouchedOccurrence(task, null) === null && !task.occurrenceOverrides?.length) {
      if (!budget) { more = true; break; }
      budget--;
      plan.changes.push({ id: task.id, patch: (current, active) =>
        removeUntouchedOccurrence(current, active) === null && !current.occurrenceOverrides?.length
          ? { archived: true, recurrenceSkipped: true } : undefined });
    }
  }
  return { plan, more };
}

export function planSeriesCompletion(task: Task, completed: boolean, now: string, entry: RecurringSeries, slots: OccurrenceSlot[], tasks: Task[], activeTask?: string, focusedTask?: string | null, scheduled: ReadonlySet<string> = new Set()): TaskMutationPlan {
  const plan: TaskMutationPlan = { changes: [{ id: task.id, patch: () => ({
    completed, completedAt: completed ? now : undefined, updatedAt: now,
  }) }] };
  const current = slots.find(({ taskId }) => taskId === task.id);
  const revision = current && entry.revisions.findLast(({ from }) => from <= current.date);
  if (!current || !revision || revision.rule.missed) return plan;
  if (!completed) {
    for (const successor of tasks.filter((row) => row.recurrenceSourceId === task.id)) {
      if (scheduled.has(successor.id) || successor.id === activeTask || successor.id === focusedTask || successor.occurrenceOverrides?.length ||
        removeUntouchedOccurrence(successor, null) !== null) continue;
      const slot = slots.find(({ taskId }) => taskId === successor.id);
      if (!slot) continue;
      plan.changes.push({ id: successor.id, patch: () => null });
      (plan.slots ??= []).push({ ...slot, taskId: undefined });
    }
    return plan;
  }
  if (slots.some((slot) => slot.seriesId === entry.id && slot.date > current.date && (slot.taskId || slot.deleted))) return plan;
  const date = nextSeriesDate(current.date, revision);
  if (!date || (entry.endsAfter && date > entry.endsAfter)) return plan;
  const id = slotId(entry.id, date);
  const taskId = crypto.randomUUID();
  plan.additions = [{
    ...revision.defaults, id: taskId, dueDate: date, recurrence: revision.rule,
    recurrenceSeriesId: entry.id, occurrenceSlotId: id, recurrenceSourceId: task.id,
    completed: false, archived: false, createdAt: now, updatedAt: now,
    subtasks: (revision.defaults.subtasks ?? []).map((subtask) => ({ ...subtask, id: crypto.randomUUID(), completed: false })),
  }];
  plan.slots = [{ id, seriesId: entry.id, date, taskId }];
  return plan;
}

export function linkedSuccessors(root: Task, tasks: Task[]) {
  const result: Task[] = [];
  const visited = new Set([root.id]);
  let current = root;
  while (true) {
    const children = tasks.filter((task) => task.recurrenceSourceId === current.id && !task.recurrenceSeriesId);
    if (children.length !== 1 || visited.has(children[0].id) || !isCalendarDate(children[0].dueDate) ||
      children[0].dueDate <= current.dueDate) break;
    current = children[0];
    visited.add(current.id);
    result.push(current);
  }
  return result;
}

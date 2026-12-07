import type { BlockAssociation, EntityBlockAssociation, Task, TimeBlock, TimeBlockDraft, TimeBlockType } from '../types/index.ts';
import { isCalendarDate, parseLocalDate } from './taskUtils.ts';

export const BLOCK_TYPES: Record<TimeBlockType, string> = {
  task: 'Task work',
  activity: 'General activity',
  break: 'Break',
  personal: 'Personal activity',
};

export function minuteLabel(minute: number) {
  return `${String(Math.floor(minute / 60)).padStart(2, '0')}:${String(minute % 60).padStart(2, '0')}`;
}

export function parseBlockTime(value: string) {
  if (value === '24:00') return 1440;
  if (!/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(value)) return NaN;
  const [hours, minutes] = value.split(':').map(Number);
  return hours * 60 + minutes;
}

function endpoint(date: string, minute: number) {
  if (minute === 1440) return 'valid';
  const day = parseLocalDate(date);
  const hours = Math.floor(minute / 60);
  const minutes = minute % 60;
  const local = new Date(day.getFullYear(), day.getMonth(), day.getDate(), hours, minutes);
  if (local.getDate() !== day.getDate() || local.getHours() !== hours || local.getMinutes() !== minutes) return 'missing';
  const offsetChange = new Date(local.getTime() + 24 * 60 * 60 * 1000).getTimezoneOffset() - local.getTimezoneOffset();
  if (offsetChange > 0) {
    const later = new Date(local.getTime() + offsetChange * 60_000);
    if (later.getDate() === day.getDate() && later.getHours() === hours && later.getMinutes() === minutes) return 'repeated';
  }
  return 'valid';
}

export function blockClockNotice(block: TimeBlockDraft) {
  if (!isCalendarDate(block.localDate) || !Number.isInteger(block.startMinute) || !Number.isInteger(block.endMinute)) return null;
  const endpoints = [endpoint(block.localDate, block.startMinute), endpoint(block.localDate, block.endMinute)];
  if (endpoints.includes('missing')) return { invalid: true, message: 'An endpoint does not exist on this date in the current timezone.' };
  if (endpoints.includes('repeated')) return { invalid: false, message: 'This time occurs twice in the current timezone. Planned duration uses wall-clock minutes.' };
  return null;
}

export function validBlockAssociation(value: unknown): value is BlockAssociation {
  if (!value || typeof value !== 'object') return false;
  const link = value as BlockAssociation;
  return ['task', 'habit', 'routine'].includes(link.kind) && typeof link.id === 'string' && !!link.id.trim();
}

export function blockAssociation(block: Pick<TimeBlockDraft, 'association' | 'taskId'>): BlockAssociation | undefined {
  return block.association ?? (block.taskId ? { kind: 'task', id: block.taskId } : undefined);
}

export function sameBlockAssociation(a?: BlockAssociation, b?: BlockAssociation) {
  return a?.kind === b?.kind && a?.id === b?.id;
}

export function normalizeBlockLink<T extends TimeBlockDraft>(block: T): T {
  if (block.association?.kind !== 'task') return block;
  if (block.taskId !== undefined) throw new Error('A block can have only one association.');
  return { ...block, taskId: block.association.id, association: undefined };
}

export function validateTimeBlock(block: TimeBlockDraft, hasTask: (id: string) => boolean, checkClock = true,
  hasEntity: (association: EntityBlockAssociation) => boolean = () => false) {
  if (typeof block.type !== 'string' || !Object.hasOwn(BLOCK_TYPES, block.type)) throw new Error('Choose a valid block type.');
  if (typeof block.localDate !== 'string' || !isCalendarDate(block.localDate)) throw new Error('Enter a valid planning date.');
  if (!Number.isInteger(block.startMinute) || !Number.isInteger(block.endMinute) ||
      block.startMinute < 0 || block.endMinute > 1440 || block.startMinute >= block.endMinute) {
    throw new Error('Choose an end time after the start time on the same day. The latest end is 24:00.');
  }
  if ((block.title !== undefined && typeof block.title !== 'string') || (block.notes !== undefined && typeof block.notes !== 'string')) {
    throw new Error('Block title and notes must be text.');
  }
  if (block.association !== undefined && (!validBlockAssociation(block.association) || block.taskId !== undefined)) {
    throw new Error('A block can have only one valid association.');
  }
  const linked = blockAssociation(block);
  if (block.type === 'task') {
    if (linked?.kind !== 'task' || !hasTask(linked.id)) throw new Error('Choose an available task.');
  } else if (linked) {
    if (linked.kind === 'task' || (block.type !== 'activity' && block.type !== 'personal') || !hasEntity(linked)) {
      throw new Error('Choose an available habit or routine for an Activity or Personal block.');
    }
  } else if (block.taskId !== undefined || !block.title?.trim()) {
    throw new Error('Standalone blocks need a title.');
  }
  const clock = checkClock && blockClockNotice(block);
  if (clock && clock.invalid) throw new Error(clock.message);
}

export function timeBlockTitle(block: TimeBlock, task?: Pick<Task, 'title'>, entityName?: string) {
  return block.title || task?.title || entityName || (block.type === 'task' ? 'Task work' : BLOCK_TYPES[block.type]);
}

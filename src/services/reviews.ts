import type { IDBPDatabase } from 'idb';
import type { Review, ReviewKey, ReviewReflections } from '../types/reviews.ts';
import { resolveReviewPeriod, reviewKey, EMPTY_REFLECTIONS, REVIEW_UNDO_MS, validateReviewReflections } from '../utils/reviewRecords.ts';
import { assertWorkspaceGeneration, finishTransaction, getDB, INITIAL_GENERATION, type OrganiserDB } from './db.ts';
import { DEFAULT_SETTINGS } from './sampleData.ts';

const REVIEW_STORES = ['settings', 'reviews'] as const;
const CAPTURE_STORES = [...REVIEW_STORES, 'tasks', 'timeBlocks', 'habits', 'habitVersions',
  'habitPauses', 'habitEntries', 'routineRuns', 'measuredSessions', 'projects', 'goals', 'slots'] as const;
export const REVIEWS_CHANGED = 'daymark-reviews-changed';

export function watchReviews(reload: () => void) {
  const storage = (event: StorageEvent) => { if (event.key === REVIEWS_CHANGED) reload(); };
  const visible = () => { if (document.visibilityState === 'visible') reload(); };
  window.addEventListener(REVIEWS_CHANGED, reload);
  window.addEventListener('storage', storage);
  window.addEventListener('focus', reload);
  document.addEventListener('visibilitychange', visible);
  return () => {
    window.removeEventListener(REVIEWS_CHANGED, reload);
    window.removeEventListener('storage', storage);
    window.removeEventListener('focus', reload);
    document.removeEventListener('visibilitychange', visible);
  };
}

function notifyReviewsChanged() {
  try { globalThis.localStorage?.setItem(REVIEWS_CHANGED, crypto.randomUUID()); }
  catch { /* Foreground refresh can recover a missed signal. */ }
  if (typeof window !== 'undefined') window.dispatchEvent(new Event(REVIEWS_CHANGED));
}

function verifyGeneration(record: OrganiserDB['settings']['value'] | undefined, expected: string) {
  assertWorkspaceGeneration(record?.id === 'workspace_generation' ? record.generation : INITIAL_GENERATION, expected);
}

export async function readReview(generation: string, key: ReviewKey, database?: IDBPDatabase<OrganiserDB>) {
  const db = database ?? await getDB();
  const tx = db.transaction(REVIEW_STORES);
  const [workspace, review] = await Promise.all([
    tx.objectStore('settings').get('workspace_generation'), tx.objectStore('reviews').get(key),
  ]);
  await tx.done;
  verifyGeneration(workspace, generation);
  return review;
}

export async function listReviews(generation: string, database?: IDBPDatabase<OrganiserDB>) {
  const db = database ?? await getDB();
  const tx = db.transaction(REVIEW_STORES);
  const [workspace, reviews] = await Promise.all([
    tx.objectStore('settings').get('workspace_generation'), tx.objectStore('reviews').getAll(),
  ]);
  await tx.done;
  verifyGeneration(workspace, generation);
  return reviews;
}

type CaptureRequest = { kind: 'create'; cadence: Review['cadence']; date: string; zone: string; expectedKey?: ReviewKey }
  | { kind: 'refresh'; key: ReviewKey; revision: string };

function requireCurrent(review: Review | undefined, revision: string): Review {
  if (!review || review.revision !== revision) throw new Error('This review changed in another tab. Load the saved review to continue.');
  return review;
}

function requireEditable(review: Review) {
  if (review.state === 'finalized') throw new Error('Reopen this review before making changes.');
}

async function captureInputs(db: IDBPDatabase<OrganiserDB>, generation: string, request: CaptureRequest) {
  const tx = db.transaction(CAPTURE_STORES);
  return finishTransaction(tx, async () => {
    const settings = tx.objectStore('settings');
    verifyGeneration(await settings.get('workspace_generation'), generation);
    const stored = await settings.get('user_settings');
    const weekStart = stored?.id === 'user_settings' ? stored.startOfWeek ?? DEFAULT_SETTINGS.startOfWeek : DEFAULT_SETTINGS.startOfWeek;
    const candidate = request.kind === 'create' ? resolveReviewPeriod(request.cadence, request.date,
      { zone: request.zone, weekStart }) : undefined;
    const key = request.kind === 'create' ? reviewKey(request.cadence, candidate!) : request.key;
    if (request.kind === 'create' && request.expectedKey && JSON.stringify(request.expectedKey) !== JSON.stringify(key)) {
      throw new Error('The workspace week start changed. Select a period using the current week start.');
    }
    const current = await tx.objectStore('reviews').get(key);
    if (request.kind === 'create' && current) return { existing: current } as const;
    if (request.kind === 'refresh') requireEditable(requireCurrent(current, request.revision));
    const period = candidate ?? current!.period;
    const capturedAt = Date.now();
    if (period.start >= period.end) throw new Error('This date does not exist in the review time zone.');
    if (capturedAt < period.start) throw new Error('This review period has not started.');
    if (current && capturedAt < current.snapshot.capturedAt) throw new Error('The current clock is earlier than the saved capture time.');
    const [tasks, timeBlocks, habits, habitVersions, habitPauses, habitEntries, routineRuns, measuredSessions, projects, goals, slots] = await Promise.all([
      tx.objectStore('tasks').getAll(), tx.objectStore('timeBlocks').getAll(), tx.objectStore('habits').getAll(),
      tx.objectStore('habitVersions').getAll(), tx.objectStore('habitPauses').getAll(), tx.objectStore('habitEntries').getAll(),
      tx.objectStore('routineRuns').getAll(), tx.objectStore('measuredSessions').getAll(),
      tx.objectStore('projects').getAll(), tx.objectStore('goals').getAll(), tx.objectStore('slots').getAll(),
    ]);
    return { key, period, capturedAt, sources: { tasks, timeBlocks, habits, habitVersions, habitPauses, habitEntries,
      routineRuns, measuredSessions, projects, goals, slots, habitCredits: [],
      weeklyAvailability: stored?.id === 'user_settings' ? stored.weeklyAvailability : undefined } } as const;
  });
}

export async function captureReview(generation: string, request: CaptureRequest, database?: IDBPDatabase<OrganiserDB>): Promise<Review> {
  const db = database ?? await getDB();
  const input = await captureInputs(db, generation, request);
  if (input.existing) return input.existing;
  const { key, period, capturedAt, sources } = input;
  const { buildReviewSnapshot } = await import('../utils/reviewSnapshot.ts');
  const snapshot = buildReviewSnapshot(key[0], period, capturedAt, sources);
  const tx = db.transaction(REVIEW_STORES, 'readwrite');
  const result = await finishTransaction(tx, async () => {
    const settings = tx.objectStore('settings');
    const store = tx.objectStore('reviews');
    verifyGeneration(await settings.get('workspace_generation'), generation);
    const current = await store.get(key);
    if (request.kind === 'refresh') {
      const review = requireCurrent(current, request.revision);
      requireEditable(review);
      const updated = revise(review, { snapshot }, capturedAt);
      await store.put(updated);
      return { review: updated, changed: true };
    }
    if (current) return { review: current, changed: false };
    const review: Review = { cadence: key[0], period, snapshot, state: 'draft',
      revision: crypto.randomUUID(), createdAt: capturedAt, updatedAt: capturedAt, finalizedAt: null, reflections: { ...EMPTY_REFLECTIONS } };
    await store.add(review);
    const undo = await settings.get('review_delete_undo');
    if (undo?.id === 'review_delete_undo' && JSON.stringify(undo.key) === JSON.stringify(key)) {
      await settings.delete('review_delete_undo');
    }
    return { review, changed: true };
  });
  if (result.changed) notifyReviewsChanged();
  return result.review;
}

type ReviewChange = { kind: 'save' | 'finalize'; reflections: ReviewReflections }
  | { kind: 'reopen' } | { kind: 'delete' };

interface ReviewDeletion {
  token: string;
  review: Review;
}

function revise(review: Review, patch: Partial<Review>, now: number): Review {
  return { ...review, ...patch, revision: crypto.randomUUID(), updatedAt: Math.max(review.updatedAt, now) };
}

export async function writeReview(generation: string, key: ReviewKey, revision: string, change: ReviewChange,
  database?: IDBPDatabase<OrganiserDB>): Promise<{ review?: Review; deletion?: ReviewDeletion }> {
  const db = database ?? await getDB();
  const tx = db.transaction(REVIEW_STORES, 'readwrite');
  const result = await finishTransaction(tx, async () => {
    const settings = tx.objectStore('settings');
    const store = tx.objectStore('reviews');
    verifyGeneration(await settings.get('workspace_generation'), generation);
    const review = requireCurrent(await store.get(key), revision);
    const now = Date.now();
    if (change.kind === 'delete') {
      const token = crypto.randomUUID();
      await store.delete(key);
      await settings.put({ id: 'review_delete_undo', token, key, expiresAt: now + REVIEW_UNDO_MS });
      return { deletion: { token, review } };
    }
    let updated: Review;
    if (change.kind === 'reopen') {
      if (review.state !== 'finalized') throw new Error('Only a finalized review can be reopened.');
      updated = revise(review, { state: 'reopened' }, now);
    } else {
      requireEditable(review);
      const reflections = validateReviewReflections(change.reflections);
      if (change.kind === 'finalize') {
        if (now < review.period.end) throw new Error('This review period is still open.');
        if (review.snapshot.capturedAt < review.period.end) throw new Error('Refresh metrics before finalizing this review.');
        if (now < review.snapshot.capturedAt) throw new Error('The current clock is earlier than the saved capture time.');
        updated = revise(review, { reflections, state: 'finalized', finalizedAt: now }, now);
      } else {
        updated = revise(review, { reflections }, now);
      }
    }
    await store.put(updated);
    return { review: updated };
  });
  notifyReviewsChanged();
  return result;
}

export async function undoReviewDelete(generation: string, deletion: ReviewDeletion, database?: IDBPDatabase<OrganiserDB>) {
  const db = database ?? await getDB();
  const tx = db.transaction(REVIEW_STORES, 'readwrite');
  const restored = await finishTransaction(tx, async () => {
    const settings = tx.objectStore('settings');
    const store = tx.objectStore('reviews');
    verifyGeneration(await settings.get('workspace_generation'), generation);
    const pending = await settings.get('review_delete_undo');
    const now = Date.now();
    const key = reviewKey(deletion.review.cadence, deletion.review.period);
    if (pending?.id !== 'review_delete_undo' || pending.token !== deletion.token || pending.expiresAt <= now ||
      JSON.stringify(pending.key) !== JSON.stringify(key)) {
      throw new Error('This review deletion can no longer be undone.');
    }
    if (await store.get(key)) throw new Error('A review already exists for this period.');
    const review = revise(deletion.review, {}, now);
    await store.add(review);
    await settings.delete('review_delete_undo');
    return review;
  });
  notifyReviewsChanged();
  return restored;
}

import { useEffect, useState } from 'react';
import { listReviews, watchReviews } from '../services/reviews';
import type { Review } from '../types/reviews';

export function useSavedReviews(generation: string): { reviews?: Review[]; error?: string } {
  const [result, setResult] = useState<{ generation: string; reviews?: Review[]; error?: string }>();
  useEffect(() => {
    let request = 0;
    const reload = () => {
      const id = ++request;
      void listReviews(generation).then((reviews) => {
        if (request !== id) return;
        reviews.sort((a, b) => b.period.from.localeCompare(a.period.from) || b.updatedAt - a.updatedAt);
        setResult({ generation, reviews });
      }, (failure: unknown) => {
        if (request === id) setResult({ generation, error: failure instanceof Error ? failure.message : 'Could not load reviews.' });
      });
    };
    const unsubscribe = watchReviews(reload);
    reload();
    return () => { request++; unsubscribe(); };
  }, [generation]);
  return result?.generation === generation ? result : {};
}

import { useSyncExternalStore } from 'react';

let until = 0;
const listeners = new Set<() => void>();
const emit = () => {
  for (const l of listeners) l();
};

export const CUE_MS = 4000;

export function cueAnalysisStatus(now = Date.now(), ms = CUE_MS): void {
  until = now + ms;
  emit();
  setTimeout(emit, ms);
}

export function isAnalysisStatusCued(now = Date.now()): boolean {
  return now < until;
}

export function useAnalysisStatusCue(): boolean {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => {
        listeners.delete(l);
      };
    },
    () => isAnalysisStatusCued(),
    () => false,
  );
}

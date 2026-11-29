// "A part's stored 3D model changed": said by whatever wrote it, heard by the runner that prepares models for viewing
// (modules/model-previews), which then looks at once instead of at its next poll. A hint inside this process and nothing more: the
// runner finds its work in the database (migration 1171), so a change made by another instance, by a restore or while no runner is
// up is found all the same. That is also why the writers need not know the runner (no module depends on another for this).
type Listener = () => void;

const listeners = new Set<Listener>();

export function modelPreviewsChanged(): void {
  for (const listener of [...listeners]) {
    try {
      listener();
    } catch {
      // a listener's failure is never the writer's
    }
  }
}

/** Returns the function that stops listening. */
export function onModelPreviewsChanged(listener: Listener): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

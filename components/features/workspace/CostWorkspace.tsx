'use client';

import { useState, useSyncExternalStore, type ReactNode } from 'react';
import { Panel, PanelGroup, PanelResizeHandle } from 'react-resizable-panels';

/** Wide enough for the chat and the preview side by side (Tailwind's `lg`). */
const SIDE_BY_SIDE = '(min-width: 1024px)';
const wideNow = (): boolean => window.matchMedia(SIDE_BY_SIDE).matches;
const onWidth = (notify: () => void): (() => void) => {
  const query = window.matchMedia(SIDE_BY_SIDE);
  query.addEventListener('change', notify);
  return () => { query.removeEventListener('change', notify); };
};

/**
 * A chat with what it made beside it, as in an app builder (Lovable, Bolt): the conversation on the left and the preview on the
 * right, split by a bar that is dragged to give either side more room (or moved with the arrow keys once focused). The split is
 * remembered in the browser for next time. On a screen too narrow for both, one is shown at a time and a switch at the top chooses
 * which. The page owns the two; this only lays them out (what is typed is kept by the page, so crossing the width only lays them out
 * again). `previewAt` rises when the chat showed something in the preview: a screen showing one at a time then turns to the preview.
 */
export function CostWorkspace({ chat, preview, previewAt = 0 }: { chat: ReactNode; preview: ReactNode; previewAt?: number }) {
  const wide = useSyncExternalStore(onWidth, wideNow, () => false);
  const [shown, setShown] = useState<'chat' | 'preview'>('chat');
  const [seenAt, setSeenAt] = useState(previewAt);
  if (previewAt !== seenAt) {
    setSeenAt(previewAt);
    if (previewAt > seenAt) setShown('preview');
  }

  if (wide) {
    return (
      <PanelGroup direction="horizontal" autoSaveId="cost-workspace-split" className="h-full">
        <Panel id="cost-workspace-chat" order={1} defaultSize={38} minSize={26} maxSize={60} className="min-w-0">{chat}</Panel>
        <PanelResizeHandle
          aria-label="Resize the chat and the preview"
          className="group relative flex w-3 shrink-0 cursor-col-resize items-center justify-center outline-none focus-visible:ring-2 focus-visible:ring-ring">
          <span aria-hidden className="h-full w-px bg-border transition-colors group-hover:bg-primary/60 group-focus-visible:bg-primary group-data-[resize-handle-state=drag]:bg-primary" />
          <span aria-hidden className="absolute h-10 w-1.5 rounded-full bg-border transition-colors group-hover:bg-primary/60 group-data-[resize-handle-state=drag]:bg-primary" />
        </PanelResizeHandle>
        <Panel id="cost-workspace-preview" order={2} defaultSize={62} minSize={35} className="min-w-0 py-3 pr-3">{preview}</Panel>
      </PanelGroup>
    );
  }

  const tab = (key: 'chat' | 'preview', label: string) => (
    <button type="button" role="tab" aria-selected={shown === key} onClick={() => { setShown(key); }}
      className={`flex-1 rounded-full px-3 py-1.5 text-sm font-medium transition-colors ${shown === key ? 'bg-card text-foreground shadow-sm' : 'text-muted-foreground hover:text-foreground'}`}>
      {label}
    </button>
  );
  return (
    <div className="flex h-full flex-col">
      <div role="tablist" aria-label="Chat or preview" className="mx-4 mt-3 flex shrink-0 gap-1 rounded-full bg-muted p-1">
        {tab('chat', 'Chat')}
        {tab('preview', 'Preview')}
      </div>
      <div className={`min-h-0 min-w-0 flex-1 ${shown === 'chat' ? '' : 'hidden'}`}>{chat}</div>
      <div className={`min-h-0 min-w-0 flex-1 p-3 ${shown === 'preview' ? '' : 'hidden'}`}>{preview}</div>
    </div>
  );
}

'use client';

import { useState, type ReactNode } from 'react';

/**
 * A chat with what it made beside it: the conversation on the left and the preview on the right, as in an app builder. On a screen
 * too narrow for both, one is shown at a time and a switch at the top chooses which. The page owns the two; this only lays them out.
 * `previewAt` rises when the chat showed something in the preview: a screen showing one at a time then turns to the preview.
 */
export function CostWorkspace({ chat, preview, previewAt = 0 }: { chat: ReactNode; preview: ReactNode; previewAt?: number }) {
  const [shown, setShown] = useState<'chat' | 'preview'>('chat');
  const [seenAt, setSeenAt] = useState(previewAt);
  if (previewAt !== seenAt) {
    setSeenAt(previewAt);
    if (previewAt > seenAt) setShown('preview');
  }
  const tab = (key: 'chat' | 'preview', label: string) => (
    <button type="button" role="tab" aria-selected={shown === key} onClick={() => { setShown(key); }}
      className={`flex-1 rounded-full px-3 py-1.5 text-sm font-medium transition-colors ${shown === key ? 'bg-card text-foreground shadow-sm' : 'text-muted-foreground hover:text-foreground'}`}>
      {label}
    </button>
  );
  return (
    <div className="flex h-full flex-col lg:flex-row">
      <div role="tablist" aria-label="Chat or preview" className="mx-4 mt-3 flex shrink-0 gap-1 rounded-full bg-muted p-1 lg:hidden">
        {tab('chat', 'Chat')}
        {tab('preview', 'Preview')}
      </div>
      <div className={`min-h-0 min-w-0 flex-1 lg:block lg:w-[27rem] lg:flex-none xl:w-[30rem] ${shown === 'chat' ? '' : 'hidden'}`}>{chat}</div>
      <div className={`min-h-0 min-w-0 flex-1 p-3 lg:block lg:pl-0 ${shown === 'preview' ? '' : 'hidden'}`}>{preview}</div>
    </div>
  );
}

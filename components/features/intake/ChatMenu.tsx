'use client';

import { useRouter } from 'next/navigation';
import { useState, type ReactNode } from 'react';

import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import {
  ArrowUpRight,
  ExternalLink,
  Pencil,
  Pin,
  PinOff,
  Settings,
  Trash2,
} from '@/components/ui/icons';
import { Input } from '@/components/ui/input';
import { intakeChats, type ChatSummary } from '@/lib/intake/draft';

const ITEM = 'flex cursor-pointer items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-sm';
const ICON = 'h-4 w-4 shrink-0 text-muted-foreground';

export function ChatMenu({
  chat,
  busy,
  onRename,
  children,
}: {
  chat: ChatSummary;
  busy: boolean;
  onRename: () => void;
  children: ReactNode;
}) {
  const router = useRouter();
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>{children}</DropdownMenuTrigger>
      <DropdownMenuContent align="start" sideOffset={6} className="w-52 rounded-xl p-1">
        <DropdownMenuItem
          className={ITEM}
          onSelect={() => {
            window.open(`/new?chat=${encodeURIComponent(chat.id)}`, '_blank', 'noopener');
          }}
        >
          <ExternalLink className={ICON} /> Open in new tab
        </DropdownMenuItem>
        <DropdownMenuItem
          className={ITEM}
          onSelect={() => {
            void intakeChats.pin(chat.id, !chat.pinned);
          }}
        >
          {chat.pinned ? (
            <>
              <PinOff className={ICON} /> Unpin
            </>
          ) : (
            <>
              <Pin className={ICON} /> Pin
            </>
          )}
        </DropdownMenuItem>
        <DropdownMenuItem className={ITEM} onSelect={onRename}>
          <Pencil className={ICON} /> Rename
        </DropdownMenuItem>
        {chat.made && (
          <DropdownMenuItem
            className={ITEM}
            onSelect={() => {
              router.push(chat.made ?? '/projects');
            }}
          >
            <ArrowUpRight className={ICON} /> Open what it made
          </DropdownMenuItem>
        )}
        <DropdownMenuSeparator />
        <DropdownMenuItem
          className={ITEM}
          onSelect={() => {
            router.push('/settings');
          }}
        >
          <Settings className={ICON} /> Settings
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuItem
          disabled={busy}
          className={`${ITEM} text-destructive focus:bg-destructive/10 focus:text-destructive`}
          onSelect={() => {
            void intakeChats.remove(chat.id);
          }}
        >
          <Trash2 className="h-4 w-4 shrink-0" /> Delete
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

export function ChatTitleEdit({
  chat,
  onDone,
  className = '',
}: {
  chat: ChatSummary;
  onDone: () => void;
  className?: string;
}) {
  const [title, setTitle] = useState(chat.title);
  const keep = () => {
    void intakeChats.rename(chat.id, title);
    onDone();
  };
  return (
    <Input
      autoFocus
      value={title}
      maxLength={80}
      aria-label={`New title for the chat ${chat.title}`}
      className={`h-8 ${className}`}
      onChange={(event) => {
        setTitle(event.target.value);
      }}
      onFocus={(event) => {
        event.target.select();
      }}
      onBlur={keep}
      onKeyDown={(event) => {
        if (event.key === 'Enter') keep();
        else if (event.key === 'Escape') onDone();
      }}
    />
  );
}

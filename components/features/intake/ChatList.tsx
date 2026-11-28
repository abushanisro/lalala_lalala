'use client';

import { useRouter } from 'next/navigation';
import { useState, useSyncExternalStore } from 'react';

import { MoreHorizontal, Pin } from '@/components/ui/icons';
import { SidebarGroup, SidebarGroupContent, SidebarGroupLabel, SidebarMenu, SidebarMenuAction, SidebarMenuButton, SidebarMenuItem } from '@/components/ui/sidebar';
import { intakeChats, intakeDraft } from '@/lib/intake/draft';
import { useKeptChats } from '@/lib/intake/use-kept-chats';

import { ChatMenu, ChatTitleEdit } from './ChatMenu';

/** How many chats the list shows before "Show more". */
const SHOWN = 5;

/**
 * The person's kept chats in the sidebar, pinned ones first and then the newest: the first five, and the rest behind "Show more".
 * A chat opens on the New page as it was left; its three dots hold what else can be done with it (ChatMenu). While the open chat is
 * busy the others wait, as a build under way writes to the chat that is open. Nothing is shown until there is a chat, nor in the
 * narrow sidebar (a title does not fit an icon).
 */
export function ChatList() {
  useKeptChats();
  const router = useRouter();
  const chats = useSyncExternalStore(intakeChats.subscribe, intakeChats.get, () => intakeChats.none);
  // Read so the list follows the open chat: which one it is, and whether it is busy.
  const { working } = useSyncExternalStore(intakeDraft.subscribe, intakeDraft.get, () => intakeDraft.empty);
  const [all, setAll] = useState(false);
  const [renaming, setRenaming] = useState<string | null>(null);
  if (chats.length === 0) return null;
  const openId = intakeChats.openId();

  return (
    <SidebarGroup className="group-data-[collapsible=icon]:hidden">
      <SidebarGroupLabel>Chats</SidebarGroupLabel>
      <SidebarGroupContent>
        <SidebarMenu>
          {(all ? chats : chats.slice(0, SHOWN)).map(chat => {
            const open = chat.id === openId;
            const waits = working && !open;
            return (
              <SidebarMenuItem key={chat.id}>
                {renaming === chat.id ? <ChatTitleEdit chat={chat} onDone={() => { setRenaming(null); }} /> : (
                  <>
                    <SidebarMenuButton isActive={open} disabled={waits} title={waits ? 'Stop the chat that is running first' : chat.title}
                      onClick={() => { void intakeChats.open(chat.id).then(opened => { if (opened) router.push('/new'); }); }}>
                      {chat.pinned && <Pin aria-label="Pinned" className="text-sidebar-foreground/50" />}
                      <span className="truncate">{chat.title}</span>
                    </SidebarMenuButton>
                    <ChatMenu chat={chat} busy={working} onRename={() => { setRenaming(chat.id); }}>
                      <SidebarMenuAction showOnHover aria-label={`More for the chat ${chat.title}`} title="More"><MoreHorizontal /></SidebarMenuAction>
                    </ChatMenu>
                  </>
                )}
              </SidebarMenuItem>
            );
          })}
          {chats.length > SHOWN && (
            <SidebarMenuItem>
              <SidebarMenuButton className="text-sidebar-foreground/60" aria-expanded={all} onClick={() => { setAll(shown => !shown); }}>
                <span>{all ? 'Show less' : `Show more (${chats.length - SHOWN})`}</span>
              </SidebarMenuButton>
            </SidebarMenuItem>
          )}
        </SidebarMenu>
      </SidebarGroupContent>
    </SidebarGroup>
  );
}

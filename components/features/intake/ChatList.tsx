'use client';

import { useRouter } from 'next/navigation';
import { useState, useSyncExternalStore } from 'react';

import { X } from '@/components/ui/icons';
import { SidebarGroup, SidebarGroupContent, SidebarGroupLabel, SidebarMenu, SidebarMenuAction, SidebarMenuButton, SidebarMenuItem } from '@/components/ui/sidebar';
import { intakeChats, intakeDraft } from '@/lib/intake/draft';
import { useKeptChats } from '@/lib/intake/use-kept-chats';

/** How many chats the list shows before "Show more". */
const SHOWN = 5;

/**
 * The person's kept chats in the sidebar, the newest first: the first five, and the rest behind "Show more". A chat opens on the
 * New page as it was left. While the open chat is busy the others wait, as a build under way writes to the chat that is open.
 * Nothing is shown until there is a chat, nor in the narrow sidebar (a title does not fit an icon).
 */
export function ChatList() {
  useKeptChats();
  const router = useRouter();
  const chats = useSyncExternalStore(intakeChats.subscribe, intakeChats.get, () => intakeChats.none);
  // Read so the list follows the open chat: which one it is, and whether it is busy.
  const { working } = useSyncExternalStore(intakeDraft.subscribe, intakeDraft.get, () => intakeDraft.empty);
  const [all, setAll] = useState(false);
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
                <SidebarMenuButton isActive={open} disabled={waits} title={waits ? 'Stop the chat that is running first' : chat.title}
                  onClick={() => { void intakeChats.open(chat.id).then(opened => { if (opened) router.push('/new'); }); }}>
                  <span className="truncate">{chat.title}</span>
                </SidebarMenuButton>
                <SidebarMenuAction showOnHover disabled={working} aria-label={`Delete chat: ${chat.title}`} title="Delete this chat" onClick={() => { void intakeChats.remove(chat.id); }}>
                  <X />
                </SidebarMenuAction>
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

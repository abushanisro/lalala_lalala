import { useEffect, useState } from "react";

import { useProfile } from "@/lib/api/hooks/useProfile";
import { intakeChatsApi } from "@/lib/api/intake-chats";

import { intakeDraft } from "./draft";
import { browserDraftStorage } from "./draft-storage";
import { keptWithAccount, sessionNotKept } from "./server-chats";

/**
 * Has the browser and the person's account keep the signed-in person's chats (server-chats.ts), and brings back the one the tab had open: once the person is known, whichever
 * of the New page and the chat list is on screen first. Asked again it does nothing. True once what was kept has been read.
 */
export function useKeptChats(): boolean {
  const owner = useProfile().data?.userId;
  const [read, setRead] = useState(false);
  useEffect(() => {
    const kept = owner ? keptWithAccount(browserDraftStorage(owner), intakeChatsApi, sessionNotKept(`intake-chats-not-kept:${owner}`)) : null;
    if (!kept) return;
    let gone = false;
    void intakeDraft.keepIn(kept).then(() => { if (!gone) setRead(true); });
    return () => { gone = true; };
  }, [owner]);
  return read;
}

import { useEffect, useState } from "react";

import { useProfile } from "@/lib/api/hooks/useProfile";

import { intakeDraft } from "./draft";
import { browserDraftStorage } from "./draft-storage";

/**
 * Has the browser keep the signed-in person's chats, and brings back the one the tab had open: once the person is known, whichever
 * of the New page and the chat list is on screen first. Asked again it does nothing. True once what was kept has been read.
 */
export function useKeptChats(): boolean {
  const owner = useProfile().data?.userId;
  const [read, setRead] = useState(false);
  useEffect(() => {
    const kept = owner ? browserDraftStorage(owner) : null;
    if (!kept) return;
    let gone = false;
    void intakeDraft.keepIn(kept).then(() => { if (!gone) setRead(true); });
    return () => { gone = true; };
  }, [owner]);
  return read;
}

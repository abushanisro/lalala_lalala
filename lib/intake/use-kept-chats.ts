import { useEffect } from "react";

import { useProfile } from "@/lib/api/hooks/useProfile";

import { intakeDraft } from "./draft";
import { browserDraftStorage } from "./draft-storage";

/**
 * Has the browser keep the signed-in person's chats, and brings back the one the tab had open: once the person is known, whichever
 * of the New page and the chat list is on screen first. Asked again it does nothing.
 */
export function useKeptChats(): void {
  const owner = useProfile().data?.userId;
  useEffect(() => {
    const kept = owner ? browserDraftStorage(owner) : null;
    if (kept) void intakeDraft.keepIn(kept);
  }, [owner]);
}

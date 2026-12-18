import { useEffect, useState } from 'react';

import { useProfile } from '@/lib/api/hooks/useProfile';
import { intakeChatsApi } from '@/lib/api/intake-chats';

import { intakeDraft } from './draft';
import { browserDraftStorage } from './draft-storage';
import { keptWithAccount, sessionNotKept } from './server-chats';

export function useKeptChats(): boolean {
  const owner = useProfile().data?.userId;
  const [read, setRead] = useState(false);
  useEffect(() => {
    const kept = owner
      ? keptWithAccount(
          browserDraftStorage(owner),
          intakeChatsApi,
          sessionNotKept(`intake-chats-not-kept:${owner}`),
        )
      : null;
    if (!kept) return;
    let gone = false;
    void intakeDraft.keepIn(kept).then(() => {
      if (!gone) setRead(true);
    });
    return () => {
      gone = true;
    };
  }, [owner]);
  return read;
}

-- ============================================================================
-- Migration 1174: intake_chats, the New page's chats kept with the person's account
-- ============================================================================
-- Until now a chat on the New page was kept only by the browser it was written in (IndexedDB, under the person's id), and signing
-- out removed it from there. A person who signed out, or came back in another browser or on another machine, found the list empty,
-- although the projects the chats made were all still there.
--
-- A chat is now kept here as well: one row a chat, written by its own person through their own client (row-level security, never the
-- service role), read back by that person only, in the organization it was written in. The browser still keeps its copy, with the
-- files that were sent; this row holds the conversation as text (the files by name only), which is what the list and a chat opened
-- elsewhere need. No cost is kept here: what a chat made is read from its project and parts.
-- Idempotent.
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.intake_chats (
  id              uuid PRIMARY KEY,
  user_id         uuid NOT NULL,
  organization_id uuid NOT NULL,
  title           text NOT NULL CHECK (char_length(title) BETWEEN 1 AND 200),
  named           boolean NOT NULL DEFAULT false,
  pinned          boolean NOT NULL DEFAULT false,
  -- the page of what the chat made (a part's Manufacturing Intelligence page, else its BOM), once it made something
  made            text CHECK (made IS NULL OR char_length(made) BETWEEN 1 AND 1000),
  -- the conversation: what was typed and not yet sent, the entries, the build in hand; files by name, type and size only
  chat            jsonb NOT NULL CHECK (jsonb_typeof(chat) = 'object'),
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS intake_chats_person_idx ON public.intake_chats (user_id, organization_id, updated_at DESC);

COMMENT ON TABLE public.intake_chats IS 'The New page''s chats, one row a chat, kept with the person who wrote it. Conversation text only; files by name; no cost.';

ALTER TABLE public.intake_chats ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS own_select_intake_chats ON public.intake_chats;
CREATE POLICY own_select_intake_chats ON public.intake_chats FOR SELECT TO authenticated
  USING (user_id = (SELECT auth.uid()) AND organization_id IN (SELECT current_user_org_ids()));

DROP POLICY IF EXISTS own_insert_intake_chats ON public.intake_chats;
CREATE POLICY own_insert_intake_chats ON public.intake_chats FOR INSERT TO authenticated
  WITH CHECK (user_id = (SELECT auth.uid()) AND organization_id IN (SELECT current_user_org_ids()));

DROP POLICY IF EXISTS own_update_intake_chats ON public.intake_chats;
CREATE POLICY own_update_intake_chats ON public.intake_chats FOR UPDATE TO authenticated
  USING (user_id = (SELECT auth.uid()) AND organization_id IN (SELECT current_user_org_ids()))
  WITH CHECK (user_id = (SELECT auth.uid()) AND organization_id IN (SELECT current_user_org_ids()));

DROP POLICY IF EXISTS own_delete_intake_chats ON public.intake_chats;
CREATE POLICY own_delete_intake_chats ON public.intake_chats FOR DELETE TO authenticated
  USING (user_id = (SELECT auth.uid()) AND organization_id IN (SELECT current_user_org_ids()));

REVOKE ALL ON public.intake_chats FROM PUBLIC, anon;
GRANT SELECT, INSERT, DELETE ON public.intake_chats TO authenticated;
GRANT UPDATE (title, named, pinned, made, chat, updated_at) ON public.intake_chats TO authenticated;
GRANT ALL ON public.intake_chats TO service_role;

NOTIFY pgrst, 'reload schema';

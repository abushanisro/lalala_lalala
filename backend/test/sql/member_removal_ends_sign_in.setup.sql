-- what 1261 needs: the people's emails, the allow-list (018), and the membership columns 942 reads
ALTER TABLE auth.users ADD COLUMN IF NOT EXISTS email text;
CREATE TABLE public.authorized_users (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), email varchar(255) NOT NULL UNIQUE, role varchar(50) DEFAULT 'user', is_active boolean DEFAULT true
);
ALTER TABLE public.organizations ADD COLUMN IF NOT EXISTS owner_id uuid;
ALTER TABLE public.organization_members
  ADD COLUMN IF NOT EXISTS id uuid DEFAULT gen_random_uuid(), ADD COLUMN IF NOT EXISTS invited_email text, ADD COLUMN IF NOT EXISTS invited_by uuid;

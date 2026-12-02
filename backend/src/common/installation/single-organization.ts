/**
 * An installation for one customer serves one organization, named by SINGLE_ORGANIZATION_ID. There, nobody can create a second
 * organization or delete that one, and only its active members can sign in. Unset (the default, and the hosted service), any number
 * of organizations may exist and nothing here applies.
 */
export function singleOrganizationId(env: NodeJS.ProcessEnv = process.env): string | null {
  const id = env.SINGLE_ORGANIZATION_ID?.trim() ?? '';
  return id === '' ? null : id;
}

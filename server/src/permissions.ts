/** What a role can allow. The first group is about using the assistant, the second about running the organization. */
export const USE = ['tasks', 'browser', 'code', 'images', 'voice', 'connections', 'models'] as const;
export const MANAGE = ['members', 'roles', 'organization', 'usage', 'log', 'sso', 'local'] as const;
export const PERMISSIONS = [...USE, ...MANAGE];
export type Permission = (typeof PERMISSIONS)[number];
export const isPermission = (value: unknown): value is Permission => PERMISSIONS.includes(value as Permission);

/** Roles that every organization has. They cannot be changed, so there is always a way to manage it. */
export const BUILT_IN: Record<string, { name: string; permissions: readonly Permission[] }> = {
  owner: { name: 'Owner', permissions: PERMISSIONS },
  // Who controls the sign-in of an organization can sign in as anyone in it, so that is only for owners.
  admin: { name: 'Admin', permissions: PERMISSIONS.filter((p) => p !== 'sso' && p !== 'local') },
  member: { name: 'Member', permissions: USE },
  guest: { name: 'Guest', permissions: [] },
};
/** What the log keeps about getting in, next to what was changed. */
export const SIGN_INS = ['signed_in', 'wrong_password', 'locked_out', 'unknown_address', 'account_off', 'sso_refused'] as const;

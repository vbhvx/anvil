export const ROLES = ['viewer', 'reviewer', 'builder', 'admin', 'owner'] as const
export type Role = (typeof ROLES)[number]

export type Permission = 'view' | 'edit_spec' | 'start_build' | 'approve_plan' | 'approve' | 'export' | 'keys' | 'members' | 'policies' | 'billing' | 'delete_workspace'

/**
 * Not a strict ladder: builders write and start, reviewers approve, and a builder cannot approve change sets or exports
 * unless they also hold the reviewer role (admins and owners hold both).
 */
const GRANTS: Record<Permission, readonly Role[]> = {
  view: ['viewer', 'reviewer', 'builder', 'admin', 'owner'],
  edit_spec: ['builder', 'admin', 'owner'],
  start_build: ['builder', 'admin', 'owner'],
  approve_plan: ['builder', 'admin', 'owner'],
  approve: ['reviewer', 'admin', 'owner'],
  export: ['builder', 'reviewer', 'admin', 'owner'],
  keys: ['admin', 'owner'],
  members: ['admin', 'owner'],
  policies: ['admin', 'owner'],
  billing: ['owner'],
  delete_workspace: ['owner'],
}

/** Order used only to decide who may invite or change whom. */
export const roleRank = (r: Role) => ROLES.indexOf(r)
export const can = (role: Role, p: Permission) => GRANTS[p].includes(role)
export const isRole = (v: unknown): v is Role => typeof v === 'string' && (ROLES as readonly string[]).includes(v)

export const ROLE_BLURB: Record<Role, string> = {
  viewer: 'Reads projects, builds, code and previews.',
  reviewer: 'Viewer, plus approves change sets and exports.',
  builder: 'Viewer, plus edits specs, approves plans and starts builds.',
  admin: 'Builder and reviewer, plus members, API keys and workspace policies.',
  owner: 'Admin, plus billing and deleting the workspace.',
}

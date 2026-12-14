/** The cargo page's tabs, in order (`?tab=`): `everyone` has no people of its own. */
export type RoleTab = "permissions" | "channels" | "agents" | "people";

export const isRoleTab = (v: unknown): v is RoleTab =>
  v === "permissions" || v === "channels" || v === "agents" || v === "people";

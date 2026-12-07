/**
 * The permission that opens the admin dashboard and its dataset tools. It is
 * granted and revoked in the Auth0 dashboard. Editing loo data needs no
 * permission: anyone signed in writes directly unless they are blocked in
 * Auth0 (see `canWriteDirectly`).
 */
export const ADMIN_PERMISSION = "access:admin";

import { writeContributorAccess } from "./support/contributorAccess";

/**
 * Leaves the local server's `contributor_access` at its default, `account`, whatever the specs
 * set it to (support/contributorAccess.ts), so a dev server reused afterwards behaves as usual.
 */
export default async function globalTeardown(): Promise<void> {
  await writeContributorAccess(null);
}

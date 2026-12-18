/**
 * The words of the "Want to contribute toilet data?" page (SignInToContribute.astro), which a
 * signed-out visitor sees in place of the add, edit and report forms while contributing needs
 * an account (`signInRequired` in src/server/writeAccess.ts). Based on the old site's sign-in
 * page (`src/pages/login.page.tsx` in public-convenience-ltd/toiletmap).
 *
 * The definition and the examples are the About page's own words
 * (src/content/pages/about.md, "Publicly Accessible Toilets"); copy.test.ts fails when the
 * two differ, so change both together.
 */
import { feedbackHref } from "../../api/feedback";

/** The page's `<h1>`. */
export const SIGN_IN_HEADING = "Want to contribute toilet data?";

/** The browser tab's title (before the site name). */
export const SIGN_IN_TITLE = "Sign in to contribute";

/** What a publicly-accessible toilet is, in the About page's words. */
export const PUBLIC_TOILET_DEFINITION =
  "A publicly-accessible toilet is any toilet that the public can access without needing to be a customer.";

/** Why an account is asked for, in one sentence. */
export const WHY_AN_ACCOUNT =
  "An account is free, and asking for one means your changes can usually go on the map straight away while we keep out spam and vandalism.";

/** The sign-in button. */
export const SIGN_IN_BUTTON = "Sign in or create an account";

/** The examples, as the About page lists them. */
export const PUBLIC_TOILET_EXAMPLES = [
  "public toilets",
  "toilets in train stations, bus stations, service/petrol stations, tube stations, ferry terminals, airports and other transport networks",
  "shopping centre toilets",
  "toilets in public buildings, such as town halls, libraries, hospitals, museums and leisure centres",
  "toilets in other businesses where the business agrees that the public can use their toilets without having to buy anything. These are often part of Community Toilet Schemes (run by councils) and can include shops, cafes, supermarkets, restaurants, hotels and pubs.",
] as const;

/** Which toilets are left off, as the About page's last bullet says it. */
export const CUSTOMERS_ONLY_NOTE =
  "We try not to show toilets where you need to ask permission to use it, such as those that are for customers-only. The exception is platform-side toilets at stations. These are only accessible to ticket-holders but we feel it is still useful information, particularly when many trains don’t have toilets onboard.";

/** What the visitor was about to do. */
export type ContributionKind = "add" | "edit" | "report";

/** The toilet an edit or a report is about. */
export interface ContributionToilet {
  id: string;
  /** Its display name (looDisplayName). */
  name: string;
}

/** The line before the button: what signing in is for. */
export function signInLead(kind: ContributionKind, toilet?: ContributionToilet | null): string {
  switch (kind) {
    case "add":
      return "To add a toilet to the map, sign in or create an account.";
    case "edit":
      return `To edit ${toilet?.name ?? "this toilet"}, sign in or create an account.`;
    case "report":
      return `To report a problem with ${toilet?.name ?? "this toilet"}, sign in or create an account.`;
  }
}

/** Where "Feedback" goes: about this toilet when there is one. */
export const promptFeedbackHref = (toilet?: ContributionToilet | null): string =>
  feedbackHref(toilet?.id ?? null);

/** The toilet's own page, where "Yes" confirms its details without an account. */
export const toiletPageHref = (toilet: ContributionToilet): string =>
  `/loos/${encodeURIComponent(toilet.id)}`;

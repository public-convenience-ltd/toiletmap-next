import type { LooSearchSort } from "@toiletmap/api-contract/limits";

export const PAGE_SIZE_OPTIONS = [10, 25, 50, 100] as const;

/** The columns the toilet list sorts by (`sortBy`). */
export const SORT_COLUMNS = ["name", "updated_at", "verified_at", "created_at"] as const;

/** The search API's `sort` for each column and direction. */
export const API_SORTS = {
  name: { asc: "name-asc", desc: "name-desc" },
  updated_at: { asc: "updated-asc", desc: "updated-desc" },
  verified_at: { asc: "verified-asc", desc: "verified-desc" },
  created_at: { asc: "created-asc", desc: "created-desc" },
} as const satisfies Record<(typeof SORT_COLUMNS)[number], Record<"asc" | "desc", LooSearchSort>>;

export const TABLE_FILTERS = [
  {
    key: "status",
    label: "Status",
    options: [
      { value: "all", label: "Any status" },
      { value: "active", label: "Active only" },
      { value: "inactive", label: "Inactive only" },
    ],
  },
  {
    key: "access",
    label: "Accessibility",
    options: [
      { value: "all", label: "All toilets" },
      { value: "accessible", label: "Accessible" },
      { value: "not_accessible", label: "Not accessible" },
    ],
  },
  {
    key: "payment",
    label: "Payment",
    options: [
      { value: "all", label: "Free & paid" },
      { value: "free", label: "Free to use" },
      { value: "paid", label: "Requires payment" },
    ],
  },
  {
    key: "verification",
    label: "Verification",
    options: [
      { value: "all", label: "Any verification state" },
      { value: "verified", label: "Verified" },
      { value: "unverified", label: "Awaiting verification" },
    ],
  },
] as const;

export type FilterKey = (typeof TABLE_FILTERS)[number]["key"];

export const FILTER_TO_API_PARAM: Record<
  FilterKey,
  { param: string; mapping: Record<string, "true" | "false"> }
> = {
  status: { param: "active", mapping: { active: "true", inactive: "false" } },
  access: { param: "accessible", mapping: { accessible: "true", not_accessible: "false" } },
  payment: { param: "noPayment", mapping: { free: "true", paid: "false" } },
  verification: { param: "verified", mapping: { verified: "true", unverified: "false" } },
};

export const CURRENT_PATH = "/admin/loos";

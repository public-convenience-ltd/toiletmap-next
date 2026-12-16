import { OpeningTimesSchema } from "@toiletmap/api-contract";
import type { Prisma } from "../../generated/prisma/client";
import type { LooMutationAttributes } from "./types";

/**
 * Write fields that are not copied into a column as they are: `openingTimes` is checked and
 * stored as JSON below, and `location` becomes a PostGIS expression (persistence.ts).
 */
type NonColumnField = "openingTimes" | "location";

/** A write field that is stored in one `toilets` column as it is. */
export type ColumnField = Exclude<keyof LooMutationAttributes, NonColumnField>;

/**
 * The column each write field is stored in. Typed as a `Record` over every field, so a field
 * added to the write schema and left out here does not compile (instead of never being written).
 * `diff.ts` takes its field list from these keys.
 */
export const MUTATION_COLUMNS = {
  name: "name",
  areaId: "area_id",
  accessible: "accessible",
  active: "active",
  allGender: "all_gender",
  attended: "attended",
  automatic: "automatic",
  babyChange: "baby_change",
  children: "children",
  men: "men",
  women: "women",
  urinalOnly: "urinal_only",
  radar: "radar",
  notes: "notes",
  noPayment: "no_payment",
  paymentDetails: "payment_details",
  removalReason: "removal_reason",
  removalCategory: "removal_category",
  duplicateOf: "duplicate_of",
} as const satisfies Record<ColumnField, keyof Prisma.toiletsUncheckedCreateInput & string>;

type MutationPrismaKey = (typeof MUTATION_COLUMNS)[ColumnField];
type PrismaMutationData = Prisma.toiletsUncheckedCreateInput & Prisma.toiletsUncheckedUpdateInput;

// Overloaded signatures for type-safe returns
export function mapMutationToPrismaData(
  mutation: LooMutationAttributes,
  options: { forCreate: true },
): Prisma.toiletsUncheckedCreateInput;
export function mapMutationToPrismaData(
  mutation: LooMutationAttributes,
  options: { forCreate: false },
): Prisma.toiletsUncheckedUpdateInput;
export function mapMutationToPrismaData(
  mutation: LooMutationAttributes,
  { forCreate }: { forCreate: boolean },
): Prisma.toiletsUncheckedCreateInput | Prisma.toiletsUncheckedUpdateInput {
  const data: Partial<Record<MutationPrismaKey, PrismaMutationData[MutationPrismaKey]>> &
    Partial<Pick<PrismaMutationData, "opening_times">> = {};

  for (const [attr, prismaKey] of Object.entries(MUTATION_COLUMNS) as [
    ColumnField,
    MutationPrismaKey,
  ][]) {
    const value = mutation[attr];
    if (value !== undefined) {
      // normalise explicit nulls
      data[prismaKey] = value ?? null;
    }
  }

  // A new loo is on the map unless the create says otherwise.
  if (forCreate && data.active === undefined) data.active = true;

  if (mutation.openingTimes !== undefined) {
    // Preserve explicit null semantics on JSON, validate with schema
    const validated = OpeningTimesSchema.parse(mutation.openingTimes ?? null);
    data.opening_times = validated as Prisma.InputJsonValue;
  }

  // Type assertion: The built data object matches the expected Prisma input type
  // based on the forCreate parameter (enforced by overloaded signatures)
  return data as Prisma.toiletsUncheckedCreateInput | Prisma.toiletsUncheckedUpdateInput;
}

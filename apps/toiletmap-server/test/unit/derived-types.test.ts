/**
 * Types derived from a schema that other code depends on (the server's services, and the
 * site, which takes the contract's types instead of its own copies), pinned here so that a
 * schema change that alters them fails `typecheck:test` and is made on purpose. The checks
 * are type-level: `expectTypeOf` does nothing at run time.
 */
import type {
  CompressedLoo,
  Coordinates,
  GeocodeResult,
  OpeningTimes,
} from "@toiletmap/api-contract";
import type { RemovalCategory } from "@toiletmap/api-contract/limits";
import { describe, expectTypeOf, it } from "vitest";
import type { LooMutationAttributes } from "../../src/services/loo/types";

/** One object type with the same properties, so an intersection compares as a plain object. */
type Flat<T> = { [K in keyof T]: T[K] };

describe("LooMutationAttributes", () => {
  it("is every field a create or edit may set, each optional", () => {
    expectTypeOf<Flat<LooMutationAttributes>>().toEqualTypeOf<{
      name?: string | null;
      areaId?: string | null;
      accessible?: boolean | null;
      active?: boolean | null;
      allGender?: boolean | null;
      attended?: boolean | null;
      automatic?: boolean | null;
      babyChange?: boolean | null;
      children?: boolean | null;
      men?: boolean | null;
      women?: boolean | null;
      urinalOnly?: boolean | null;
      radar?: boolean | null;
      notes?: string | null;
      noPayment?: boolean | null;
      paymentDetails?: string | null;
      removalReason?: string | null;
      removalCategory?: RemovalCategory | null;
      duplicateOf?: string | null;
      openingTimes?: OpeningTimes;
      location?: Coordinates | null;
    }>();
  });
});

describe("the contract types the site reads without checking", () => {
  it("CompressedLoo is the map tuple", () => {
    expectTypeOf<CompressedLoo>().toEqualTypeOf<[string, string, number]>();
  });

  it("GeocodeResult is one place search result", () => {
    expectTypeOf<GeocodeResult>().toEqualTypeOf<{
      label: string;
      lat: number;
      lng: number;
      bbox?: [number, number, number, number];
      kind: "postcode" | "place";
    }>();
  });
});

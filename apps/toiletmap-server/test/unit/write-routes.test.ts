/**
 * Every route that is not a GET on `/api/loos` and `/admin`, listed by hand. A new one fails
 * here until someone has checked that its writes go through `decideWrite` and the write
 * guards (docs/write-safety.md), and added it below.
 */
import { describe, expect, it } from "vitest";
import { admin } from "../../src/admin";
import { loosRouter } from "../../src/routes/loos";

/** `METHOD path` for each route that is not a GET, once each, sorted. `ALL /*` is middleware. */
const nonGetRoutes = (router: { routes: { method: string; path: string }[] }) =>
  [
    ...new Set(
      router.routes
        .filter((route) => route.method !== "GET")
        .map((route) => `${route.method} ${route.path}`),
    ),
  ].sort();

const REVIEW =
  "A route that is not a GET was added or removed. Check that its writes go through " +
  "decideWrite and the write guards (docs/write-safety.md), then update this list.";

describe("routes that can write", () => {
  it("on /api/loos are the reviewed ones", () => {
    expect(nonGetRoutes(loosRouter), REVIEW).toEqual([
      "ALL /*", // writeModeGate
      "POST /", // create, through the write pipeline (decideWrite)
      "POST /:id/report", // through the write pipeline
      "POST /:id/restore", // through the write pipeline
      "POST /:id/verify", // through the write pipeline
      "PUT /:id", // update, through the write pipeline
    ]);
  });

  it("on /admin are the reviewed ones", () => {
    expect(nonGetRoutes(admin), REVIEW).toEqual([
      "ALL /*", // middleware, and the not-found page
      "POST /dataset/regenerate", // reads the map only
      "POST /feedback/:id/delete", // deletes feedback, not toilet data
      "POST /pending/:id/approve", // applies a queued change, behind writeModeGate
      "POST /pending/:id/reject", // behind writeModeGate
    ]);
  });
});

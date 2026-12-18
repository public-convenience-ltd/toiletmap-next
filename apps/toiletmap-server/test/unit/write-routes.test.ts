/**
 * Every route of the app that is not a GET, listed by hand. A new one fails here until
 * someone has checked that any toilet data it writes goes through `decideWrite` and the
 * write guards (docs/write-safety.md), and whether a caller who is not signed in may use it
 * while contributing needs an account (`refuseWithoutAccount`), and added it below.
 */
import { expect, it } from "vitest";
import { createApp } from "../../src/app";
import type { Env } from "../../src/types";

it("the routes that are not a GET are the reviewed ones", () => {
  const app = createApp({ ENVIRONMENT: "production" } as unknown as Env);
  const routes = new Set(
    app.routes
      .filter((route) => route.method !== "GET")
      .map((route) => `${route.method} ${route.path}`),
  );

  expect(
    [...routes].sort(),
    "A route that is not a GET was added or removed. Check that any toilet data it writes " +
      "goes through decideWrite and the write guards (docs/write-safety.md), then update this list.",
  ).toEqual([
    // `ALL` with a `*` is middleware, or a router's not-found page.
    "ALL /*",
    "ALL /admin/*",
    "ALL /api/*",
    "ALL /api/graphql", // legacy GraphQL: read-only, its schema has no mutations
    "ALL /api/graphql/*",
    "ALL /api/loos/*", // writeModeGate, readContributorAccess
    "POST /admin/dataset/regenerate", // reads the map only
    "POST /admin/feedback/:id/delete", // deletes feedback, not toilet data
    "POST /admin/pending/:id/approve", // applies a queued change, behind writeModeGate
    "POST /admin/pending/:id/reject", // behind writeModeGate
    "POST /admin/pending/approve-fields", // applies chosen fields of queued edits, behind writeModeGate
    "POST /api/feedback", // stores feedback, not toilet data; open to anonymous callers
    "POST /api/graphql", // legacy GraphQL: read-only
    "POST /api/loos", // create: refuseWithoutAccount, then the write pipeline (decideWrite)
    "POST /api/loos/:id/report", // refuseWithoutAccount, then the write pipeline
    "POST /api/loos/:id/restore", // refuseWithoutAccount, then the write pipeline
    "POST /api/loos/:id/verify", // the write pipeline; needs no account
    "PUT /api/loos/:id", // update: refuseWithoutAccount, then the write pipeline
  ]);
});

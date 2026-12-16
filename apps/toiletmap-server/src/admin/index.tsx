import { Hono } from "hono";
import { contextStorage } from "hono/context-storage";
import { requireAdminAuth } from "../auth/middleware";
import { validate } from "../common/validator";
import { rateLimiters } from "../middleware/cloudflare-rate-limit";
import { requireAdminRole } from "../middleware/require-admin-role";
import { writeModeGate } from "../middleware/write-mode";
import type { AppVariables, Env } from "../types";
import { PERSONAL_CACHE_CONTROL } from "../utils/http-cache";
import { errorForLog, logger } from "../utils/logger";
import { callback, login, logout } from "./auth";
import { datasetRegenerate } from "./pages/dataset";
import { renderAdminDenied } from "./pages/errors/access-denied";
import { renderAdminNotFound } from "./pages/errors/not-found";
import { renderAdminServerError } from "./pages/errors/server-error";
import { feedbackDelete, feedbackList } from "./pages/feedback";
import { insightsOverview } from "./pages/insights";
import { looDetail, loosList } from "./pages/loos";
import {
  approveFieldsForm,
  pendingApprove,
  pendingApproveFields,
  pendingList,
  pendingReadOnly,
  pendingReject,
} from "./pages/pending";
import { signedOut } from "./pages/signed-out";

const admin = new Hono<{ Bindings: Env; Variables: AppVariables }>();

// An error nothing else handled: logged as the app's own handler logs it, then a page, not JSON.
admin.onError((err, c) => {
  logger.error("Unhandled error", {
    method: c.req.method,
    path: c.req.path,
    error: errorForLog(err),
    signedIn: Boolean(c.get("user")),
  });
  return renderAdminServerError(c);
});

// Every admin response is personal (the signed-in admin, pending changes,
// feedback), so no browser or shared cache keeps one. Static files under
// /admin are served by Workers Assets before the worker runs, so this never
// touches them.
admin.use("*", async (c, next) => {
  await next();
  c.header("Cache-Control", PERSONAL_CACHE_CONTROL);
});

// Lets the shared Layout read per-request values (the pending badge) without
// threading them through every page.
admin.use("*", contextStorage());

// Public routes (no auth required, with rate limiting to prevent brute force)
admin.get("/login", rateLimiters.auth, login);
admin.get("/callback", rateLimiters.auth, callback);
admin.get("/logout", requireAdminAuth, logout);
// Where logout lands: no session needed, and it signs no one out.
admin.get("/signed-out", signedOut);

// Apply authentication middleware to all other routes
admin.use("*", requireAdminAuth);
admin.use(
  "*",
  requireAdminRole({
    unauthorizedResponse: renderAdminDenied,
  }),
);

// Nav badge: a cheap indexed count, only for page views.
admin.use("*", async (c, next) => {
  if (c.req.method === "GET") {
    try {
      c.set("pendingCount", await c.get("pendingChangeService").countPending());
    } catch {
      // The badge is cosmetic; never fail a page over it.
    }
  }
  await next();
});

// Protected routes
admin.get("/", insightsOverview);
admin.get("/loos", loosList);
admin.get("/loos/:id", looDetail);
admin.get("/pending", pendingList);
// The write kill switch's read-only mode freezes the moderation queue too.
// Other admin POSTs stay available in read-only mode: feedback deletion is an
// erasure tool, and the dataset export only reads the map (see
// docs/runbooks/kill-switch.md).
const pendingWriteGate = writeModeGate(pendingReadOnly);
admin.post("/pending/:id/approve", pendingWriteGate, pendingApprove);
admin.post("/pending/approve-fields", pendingWriteGate, validate("form", approveFieldsForm), (c) =>
  pendingApproveFields(c, c.req.valid("form")),
);
admin.post("/pending/:id/reject", pendingWriteGate, pendingReject);
admin.post("/dataset/regenerate", datasetRegenerate);
admin.get("/feedback", feedbackList);
admin.post("/feedback/:id/delete", feedbackDelete);

// Last: any other admin path, after the checks above (signed out, it still redirects to
// sign in; signed in without access:admin, it is the access page).
admin.all("*", renderAdminNotFound);

export { admin };

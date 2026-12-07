/**
 * A signed-in user with no nickname or name is credited under their Auth0 sub
 * (extractContributor falls back to it). The sub is private: the toilet's
 * history shows admins a label in its place, as /admin/pending does.
 */
import { randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import { __adminRoleTestUtils } from "../../src/auth/auth0-lookups";
import { LooService } from "../../src/services/loo";
import { UNNAMED_CONTRIBUTOR_LABEL } from "../../src/services/loo/mappers";
import { getTestContext } from "./setup";
import { cleanupManager } from "./utils/cleanup";
import { sessionHeaders } from "./utils/session";
import { callApi } from "./utils/test-client";

describe("history credited to an Auth0 sub", () => {
  it("shows admins a label, not the sub, in the API and on /admin/loos/:id", async () => {
    const { prisma, issueToken } = getTestContext();
    const service = new LooService(prisma);
    const hex = randomBytes(4).toString("hex");
    const unnamed = `auth0|unnamed-history-${hex}`;
    const named = `Named contributor ${hex}`;
    const id = randomBytes(12).toString("hex");

    await service.create(
      id,
      { name: `Unnamed history ${hex}`, location: { lat: 51.4, lng: -0.3 } },
      { contributor: unnamed, sub: unnamed },
    );
    cleanupManager.trackLoo(id);
    // A verify credits no one: its snapshot's latest contributor is still the
    // sub, recorded under the verifier's sub.
    const namedSub = `auth0|named-${hex}`;
    await service.verify(id, namedSub);
    await service.updateExisting(id, { notes: "Edited" }, { contributor: named, sub: namedSub });

    const api = await callApi(`/api/loos/${id}/reports?hydrate=true`, {
      headers: {
        Authorization: `Bearer ${issueToken({ permissions: ["access:admin"] })}`,
      },
    });
    expect(api.status).toBe(200);
    const text = await api.text();
    expect(text).not.toContain(unnamed);
    const { data } = JSON.parse(text) as { data: Array<{ contributor: string | null }> };
    expect(data.map((report) => report.contributor)).toEqual([
      UNNAMED_CONTRIBUTOR_LABEL,
      UNNAMED_CONTRIBUTOR_LABEL,
      named,
    ]);

    __adminRoleTestUtils.clearPermissionCache();
    const page = await callApi(`/admin/loos/${id}`, {
      headers: sessionHeaders({ sub: "auth0|test-admin", permissions: ["access:admin"] }),
    });
    expect(page.status).toBe(200);
    const html = await page.text();
    expect(html).not.toContain(unnamed);
    expect(html).toContain(UNNAMED_CONTRIBUTOR_LABEL);
    expect(html).toContain(named);
  });
});

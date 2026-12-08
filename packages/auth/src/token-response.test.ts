import { describe, expect, it } from "vitest";
import { auth0TokenResponseSchema } from "./token-response";

describe("auth0TokenResponseSchema", () => {
  it("keeps the two tokens and drops every other field", () => {
    expect(
      auth0TokenResponseSchema.parse({
        access_token: "access.token.x",
        id_token: "id.token.x",
        expires_in: 86400,
        scope: "openid profile",
        token_type: "Bearer",
      }),
    ).toEqual({ access_token: "access.token.x", id_token: "id.token.x" });
  });

  it.each([
    ["no id_token", { access_token: "a.b.c" }, ["id_token"]],
    ["no access_token", { id_token: "a.b.c" }, ["access_token"]],
    ["an empty id_token", { access_token: "a.b.c", id_token: "" }, ["id_token"]],
    ["a token that is not a string", { access_token: 42, id_token: "a.b.c" }, ["access_token"]],
    ["an error body", { error: "invalid_grant" }, ["access_token", "id_token"]],
    ["null", null, [""]],
    ["a list", [], [""]],
  ])("rejects %s, naming only the fields at fault", (_label, body, paths) => {
    const result = auth0TokenResponseSchema.safeParse(body);
    expect(result.success).toBe(false);
    expect(result.error?.issues.map((issue) => issue.path.join("."))).toEqual(paths);
  });
});

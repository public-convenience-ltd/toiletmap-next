import { describe, expect, it } from "vitest";
import { tokenClaimsAdmin } from "../../src/auth/access";
import { extractContributor } from "../../src/auth/contributor";
import type { RequestUser } from "../../src/types";

const user = (claims: Partial<RequestUser> & Record<string, unknown> = {}): RequestUser => ({
  sub: "auth0|user",
  ...claims,
});

describe("tokenClaimsAdmin", () => {
  it("is true only when the permissions claim lists access:admin", () => {
    expect(tokenClaimsAdmin(user({ permissions: ["access:admin"] }))).toBe(true);
    expect(tokenClaimsAdmin(user({ permissions: ["read:loos"] }))).toBe(false);
    expect(tokenClaimsAdmin(user())).toBe(false);
    expect(tokenClaimsAdmin(null)).toBe(false);
    expect(tokenClaimsAdmin(undefined)).toBe(false);
  });

  it("ignores a permissions claim that is not an array", () => {
    expect(tokenClaimsAdmin(user({ permissions: "access:admin" as unknown as string[] }))).toBe(
      false,
    );
  });
});

describe("extractContributor", () => {
  it("prefers the profile claim's nickname, then nickname, name and sub", () => {
    const profileKey = "https://toiletmap.org.uk/profile";
    expect(
      extractContributor(
        user({ [profileKey]: { nickname: " profile-nick " }, nickname: "nick", name: "Name" }),
        profileKey,
      ),
    ).toBe("profile-nick");
    expect(extractContributor(user({ nickname: " nick ", name: "Name" }), profileKey)).toBe("nick");
    expect(extractContributor(user({ nickname: " ", name: "Name" }))).toBe("Name");
    expect(extractContributor(user())).toBe("auth0|user");
  });

  it("returns null without a user or any usable claim", () => {
    expect(extractContributor(null)).toBeNull();
    expect(extractContributor({ sub: " " })).toBeNull();
  });
});

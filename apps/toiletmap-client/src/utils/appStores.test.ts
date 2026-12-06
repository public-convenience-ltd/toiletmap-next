// @vitest-environment node
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  APP_ID,
  APP_PRIVACY_PATH,
  APP_STORE_ID,
  APP_STORE_URL,
  APPLE_ITUNES_APP_META,
  GOOGLE_PLAY_URL,
} from "./appStores";

/** The Flutter app, next to this one in the monorepo. */
const flutter = resolve(import.meta.dirname, "../../../toiletmap-app");
const read = (path: string) => readFileSync(resolve(flutter, path), "utf8");

describe("app store links", () => {
  it("use the Android application id from the Flutter project", () => {
    const gradle = read("android/app/build.gradle.kts");
    expect(gradle).toMatch(new RegExp(`applicationId\\s*=\\s*"${APP_ID.replace(/\./g, "\\.")}"`));
    expect(GOOGLE_PLAY_URL).toBe(
      "https://play.google.com/store/apps/details?id=uk.org.toiletmap.app",
    );
  });

  it("match the iOS bundle id in the Flutter project", () => {
    const ids = new Set(
      [
        ...read("ios/Runner.xcodeproj/project.pbxproj").matchAll(
          /PRODUCT_BUNDLE_IDENTIFIER = ([^;]+);/g,
        ),
      ]
        .map((match) => match[1])
        .filter((id) => !id.endsWith(".RunnerTests")),
    );
    expect([...ids]).toEqual([APP_ID]);
  });

  it("point at the UK App Store listing by Apple's numeric id", () => {
    expect(APP_STORE_ID).toMatch(/^\d{9,10}$/);
    expect(APP_STORE_URL).toBe(`https://apps.apple.com/gb/app/toiletmapapp/id${APP_STORE_ID}`);
    expect(APPLE_ITUNES_APP_META).toBe(`app-id=${APP_STORE_ID}`);
  });

  it("keep the privacy policy at the URL registered in the Play Console", () => {
    expect(APP_PRIVACY_PATH).toBe("/app/privacy");
  });
});

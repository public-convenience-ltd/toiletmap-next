/**
 * The Toilet Map mobile app (apps/toiletmap-app, Flutter) in the app stores, for the /app
 * page (src/pages/app.astro).
 *
 * Both stores know the app by the id in the Flutter project: `applicationId` in
 * android/app/build.gradle.kts and `PRODUCT_BUNDLE_IDENTIFIER` in the iOS Xcode project
 * (src/utils/appStores.test.ts checks they still match). The App Store's numeric id is
 * Apple's, not ours: look it up with
 * `https://itunes.apple.com/lookup?bundleId=uk.org.toiletmap.app&country=gb`.
 */

/** The app's id in both stores (the Android application id and the iOS bundle id). */
export const APP_ID = "uk.org.toiletmap.app";

/** Apple's id for the app; also used by the Smart App Banner (`apple-itunes-app`). */
export const APP_STORE_ID = "6758782546";

/** The UK App Store listing (iPhone and iPad). The "toiletmapapp" slug is Apple's. */
export const APP_STORE_URL = `https://apps.apple.com/gb/app/toiletmapapp/id${APP_STORE_ID}`;

/** The Google Play listing (Android). */
export const GOOGLE_PLAY_URL = `https://play.google.com/store/apps/details?id=${APP_ID}`;

/** This page. */
export const APP_PATH = "/app";

/**
 * The app's privacy policy (src/content/pages/app/privacy.md). Registered in the Play
 * Console, so it must stay at exactly this URL.
 */
export const APP_PRIVACY_PATH = "/app/privacy";

/** `<meta name="apple-itunes-app">`: Safari on iOS shows a banner to open or get the app. */
export const APPLE_ITUNES_APP_META = `app-id=${APP_STORE_ID}`;

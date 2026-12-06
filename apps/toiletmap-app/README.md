# Toilet Map Mobile App

This project uses data from https://www.toiletmap.org.uk/ to allow users to find nearby toilets. A search screen provides a way of searching for toilets in other areas.

## Using the project

- Install Flutter 3.44.9 (stable). CI pins this version in `.github/workflows/ci.yml`; change both together.
- Run `make setup-app` from the repo root (CI does the same). It runs `flutter pub get --enforce-lockfile`, which installs the versions in the committed `pubspec.lock` and fails instead of changing it. Run `flutter pub upgrade` only on purpose and commit the new lock file.
- Run the app on an emulator or mobile device.

## Checks

- `flutter analyze` must report no issues. It fails on infos too.
- `flutter test` must not touch the network. Wrap calls in `http.runWithClient` with a `MockClient` (see `test/fetch_toilets_test.dart`).

## Release signing (Android)

Release builds read the upload keystore from `android/key.properties`, which is never committed:

```properties
storeFile=/path/to/upload-keystore.jks
storePassword=...
keyAlias=upload
keyPassword=...
```

Without that file, `flutter build apk` signs the release build with the debug key and prints a warning. The warning also shows on `flutter run` debug builds, where it does not matter. CI relies on this. A debug-signed build cannot be uploaded to Play.

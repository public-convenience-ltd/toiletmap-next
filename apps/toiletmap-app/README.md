# Toilet Map Mobile App

This project uses data from https://www.toiletmap.org.uk/ to allow users to find nearby toilets. A search screen provides a way of searching for toilets in other areas.

## Using the project

- Install Flutter 3.44.9 (stable). CI pins this version in `.github/workflows/ci.yml`; change both together.
- Run `flutter pub get`. `pubspec.lock` is committed, so everyone gets the same package versions. Run `flutter pub upgrade` only on purpose and commit the new lock file.
- Run the app on an emulator or mobile device.

## Checks

- `flutter analyze` must report no issues. It fails on infos too.
- `flutter test` must not touch the network. Wrap calls in `http.runWithClient` with a `MockClient` (see `test/fetch_toilets_test.dart`).

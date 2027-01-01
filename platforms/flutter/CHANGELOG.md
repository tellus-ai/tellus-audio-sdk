# Changelog

## 0.4.4

- Uses engine 0.5.4 for iOS and Android.

## 0.4.3

- Uses engine 0.5.3 for iOS and Android.

## 0.4.2

- Uses engine 0.5.2 for iOS and Android.

## 0.4.1

- Pins native engine 0.5.1 for iOS and Android.

## 0.4.0

- Uses engine 0.5.1.

## 0.3.17

- Uses engine 0.4.17. The Flutter plugin API is unchanged.

## 0.3.16

- Uses engine 0.4.16. The Flutter plugin API is unchanged.

## 0.3.15

- First Flutter plugin release. Apps add the plugin as a git dependency on this repository (`ref: v0.3.15`, `path: platforms/flutter`). Building the SDK and Node.js are not needed.
- Dart engine installer: `dart run tellus_audio_sdk:install [--platform ios|android] [--from <dir>] [--env-file <path>]`, and `dart run tellus_audio_sdk:check`. The engine goes into the plugin's `ios/vendor/ios` and `android/vendor/android`.
- The iOS C++ sources are committed under `ios/Classes/native`. `scripts/assemble-platforms.js` generates them from `platforms/mobile`.
- iOS (CocoaPods) and Android (Gradle) builds fail early when the engine is not installed.

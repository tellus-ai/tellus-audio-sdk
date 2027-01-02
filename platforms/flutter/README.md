# Tellus Audio SDK for Flutter

`tellus_audio_sdk` is the Flutter plugin for iOS and Android apps. The Tellus native engine captures the microphone, removes noise and encodes the audio. The app receives encoded 20 ms chunks and sends them to the Tellus `/v1/audio` WebSocket. The Dart API is in `lib`, and the code that connects the engine is in `native`, `ios` and `android`. Some of the C++ sources are shared with the React Native package (`platforms/mobile`).

The plugin is not published on pub.dev (`publish_to: none`). Apps use it as a git dependency on this repository.

For a complete app, see the [Flutter realtime translation example](https://github.com/tellus-ai/Tellus-realtime-translate-example/tree/main/flutter).

## Requirements

- Flutter 3.24 or later, Dart 3.5 or later, and Git.
- iOS: deployment target 15.1 or later, Xcode and CocoaPods. `flutter create` starts new apps at 15.0, so raise `IPHONEOS_DEPLOYMENT_TARGET` of the Runner target, and `platform :ios` in `ios/Podfile` if it is set. The simulator runs arm64 only, so use an Apple Silicon Mac.
- Android: `minSdk` 24 or later. The engine has the ABIs `arm64-v8a` and `x86_64` only. The plugin builds its native code with NDK 27.1.12297006.
- An audio engine token. See [Get an engine token](#2-get-an-engine-token).

Node.js is not needed, and you do not build the SDK.

## Install

### 1. Add the plugin

Add the plugin to the app's `pubspec.yaml`. Set `ref` to a release tag.

```yaml
dependencies:
  tellus_audio_sdk:
    git:
      url: https://github.com/tellus-ai/tellus-audio-sdk
      ref: v0.4.4
      path: platforms/flutter
```

Then fetch it:

```sh
flutter pub get
```

### 2. Get an engine token

The installer downloads the engine with an audio engine token:

1. Sign in to the [Tellus API Console](https://public.api.tellus.ai.kr/console/company/login).
2. Open "Getting started", then the "Run example apps" tab.
3. In step 02, "Configure URLs and API_KEY", click "Issue audio engine token".

The token is a JWT that is valid for 30 days and is issued for the whole company. It is only used to install the engine. Keep it out of source control and out of the app.

### 3. Install the engine

Run the installer in the app's folder:

```sh
export TELLUS_AUDIO_ENGINE_TOKEN=<token>
dart run tellus_audio_sdk:install
```

The installer reads these environment variables:

| Variable | Meaning |
| --- | --- |
| `TELLUS_AUDIO_ENGINE_TOKEN` | The audio engine token. Required, except with `--from`. |
| `TELLUS_AUDIO_DOWNLOAD_BASE_URL` | The HTTPS download service. Default: `https://public.speech.tellus.ai.kr`. |
| `TELLUS_AUDIO_ENGINE_PLATFORM` | `ios` or `android`, the same as `--platform`. `--platform` wins when both are set. |

Options:

| Option | Meaning |
| --- | --- |
| `--platform ios` or `--platform android` | Install one platform only. Without it, both are installed. |
| `--from <dir>` | Install from a local folder instead of downloading. The folder holds the archive and the `.sha256` file of each platform, with the file names in `release-assets.json`. The installer checks the sha256 as for a download. It needs no token and does not read `--env-file`. |
| `--env-file <path>` | Read the variables above from a dotenv file, for example `--env-file .env`. Only `TELLUS_AUDIO_*` entries are read, and a variable that is already set in the environment wins over the file. |

To check the installed engine:

```sh
dart run tellus_audio_sdk:check
```

The installer puts the engine version that this plugin version pins into the plugin itself: the iOS engine into `ios/vendor/ios` and the Android engine into `android/vendor/android`. These folders are in the plugin's git checkout in the pub cache, because CocoaPods and Gradle read only the plugin's `ios` and `android` folders. Nothing is written to your app.

Run `dart run tellus_audio_sdk:install` again when the pub cache has a new checkout of the plugin:

- after `flutter pub cache repair`, or after the pub cache was cleared,
- after you change `ref`,
- on a new machine or CI runner.

In CI, run `flutter pub get` and then `dart run tellus_audio_sdk:install`, with the token from a secret.

### 4. Build

Build and run the app as usual, for example with `flutter run` or `flutter build ios`. When the engine is not installed, CocoaPods (iOS) and Gradle (Android) fail early with this message:

```text
Tellus audio engine is not installed. Run `dart run tellus_audio_sdk:install` in your app.
```

## Usage

Capture uses encrypted `.temc` models. `attachEngineAuthorization` gets the server's run approval and the model keys over the `/v1/audio` WebSocket, and applies them before capture starts. `socket` is the app's WebSocket wrapped as an `EngineAuthorizationSocket`. The app owns the socket and sends the audio.

```dart
import 'dart:typed_data';

import 'package:tellus_audio_sdk/tellus_audio_sdk.dart';

Future<void> startCapture(
  EngineAuthorizationSocket socket,
  String conversationId,
  Future<String> Function() getAccessToken,
  void Function(Uint8List payload) sendAudio,
) async {
  // The defaults are 16 kHz Opus, close_talk denoise and VAD on.
  final engine = await AudioEngine.init(const AudioCaptureConfig());
  final capture = engine.createCapture();
  final authorization = attachEngineAuthorization(
    socket,
    capture,
    conversationId: conversationId,
    getAccessToken: getAccessToken,
    onError: (error) => print('Authorization lost: ${error.code}'),
  );
  await authorization.ready; // Start after the first approval and the model keys are applied.
  await capture.start((error, chunk) {
    if (error != null) {
      print('Capture ended: ${error.code} ${error.engineMessage ?? ''}');
      return;
    }
    if (chunk != null) sendAudio(chunk.data);
  });
}
```

`start()` asks for the microphone permission when needed. To finish, call `await capture.stop()`, then `authorization.dispose()`, then `await capture.dispose()`.

### The socket wrapper

`attachEngineAuthorization` uses the `/v1/audio` socket through `EngineAuthorizationSocket`:

- `isOpen`: whether a text frame can be sent now.
- `messages`: the text frames from the server. The plugin listens to it once, so give it a stream that the app's own listener does not consume, for example a broadcast stream.
- `done`: completes when the socket has closed, for any reason.
- `send(text)`: sends a text frame.

A sketch with `dart:io`:

```dart
import 'dart:io';

import 'package:tellus_audio_sdk/tellus_audio_sdk.dart';

class AudioSocket implements EngineAuthorizationSocket {
  AudioSocket(this._socket, Stream<dynamic> frames) : messages = frames.where((frame) => frame is String).cast<String>();

  final WebSocket _socket;

  @override
  final Stream<String> messages;

  @override
  bool get isOpen => _socket.readyState == WebSocket.open;

  @override
  Future<void> get done => _socket.done;

  @override
  void send(String text) => _socket.add(text);
}

// final webSocket = await WebSocket.connect(audioUrl, headers: {'Authorization': 'Bearer $accessToken'});
// final frames = webSocket.asBroadcastStream();
// frames.listen(handleServerMessage); // The app's own listener.
// final socket = AudioSocket(webSocket, frames);
```

### Identify the connection

`identifyClient` tells the server which app, device and user a `/v1/audio` connection belongs to. It sends one message at once, so call it when the socket has opened, once for each connection. It needs no permit and works without `attachEngineAuthorization`. The server does not answer.

```dart
identifyClient(
  socket,
  appName: 'My App',
  appVersion: '1.0.0',
  deviceId: deviceId, // An ID your app made for this device.
  endUser: ClientEndUser(subject: userId, displayName: userName),
  capture: capture, // The capture whose sound goes to this connection.
);
```

- Every value is optional. The plugin fills the OS and the CPU architecture.
- `deviceId` is sent only when the app passes one. The plugin neither creates nor stores a device ID. It does not read or send hardware values such as the serial number, so `deviceId` is the only value that tells devices apart.
- With `capture`, the message also has the engine version and the features that are on at that moment (`capture.engineFeatures`: `denoise`, `vad`, `aec`). Leave it out when the app does not use the engine.

### Chunks

Each chunk is 20 ms of mono audio. `AudioChunk.data` is one Opus packet by default (Opus at 16 kHz). Set `AudioCaptureConfig.codec` to `pcm_s16le` or `pcm_f32le` for PCM, and `sampleRate` to another rate: Opus accepts 8000, 12000, 16000, 24000 and 48000. `bitrateBps` sets the Opus bitrate; it is not allowed with PCM.

A chunk also has `sample` (the position of its first sample on the engine's sample clock), `sampleCount`, `validSampleCount` (smaller than `sampleCount` only in the last, padded chunk), `timestamp` (capture time of the first sample, in ms), `rms`, and `sequence` (counted from 0 after each `start()`).

### Denoise and VAD

- `denoiseMode` is `close_talk` (the default) or `general`. `close_talk` silences sound that is not close to the microphone and adds about 330 ms of delay.
- `denoiseEnabled` sets whether denoise starts on. `capture.setDenoiseEnabled()` turns it on and off while capture runs.
- When the denoise model cannot be loaded, capture continues without denoise, and `getStatus()` reports `denoiseLoadFailed: true`.
- With `vadEnabled` (the default), the engine runs Silero VAD, and `AudioChunk.gateEvent` is `speech_gate_opened` or `speech_gate_closed` in the chunk where the gate changed.

### Pause, resume and stop

- `pause()` stops chunk delivery, and `resume()` continues it.
- `stop()` stops capture. The last chunks are delivered before the future completes. `start()` can start the same capture again while its authorization is valid.
- `getStatus().state` is `stopped`, `running` or `paused`.
- `dispose()` releases the native capture. The object cannot be used afterwards.

### Authorization

- `getAccessToken` is called for the first approval and again for every renewal.
- A failure before the first approval rejects `authorization.ready`. When an approved capture later loses its authorization, `onError` is called.
- `authorization.dispose()` stops renewal and drops the native permit, which stops capture. The socket stays open.
- After the app opens a new `/v1/audio` socket, attach the authorization again and call `start()`.

### Microphone interruptions

The callback receives an error and the capture stops when the OS takes the microphone away. On iOS:

| Code | Cause |
| --- | --- |
| `audio_interrupted` | An audio session interruption began, for example a phone call. |
| `audio_route_changed` | An input or output device was connected or removed. |
| `audio_configuration_changed` | iOS changed the audio hardware configuration, for example the sample rate, and the OS audio engine stopped. |
| `audio_services_reset` | The iOS media services were reset. |
| `audio_backgrounded` | The app went to the background without `audio` in `UIBackgroundModes`. |

The approval stays valid, so the app can restart the microphone on the same capture: call `start()` when `getStatus().state` is `stopped`, and `resume()` otherwise. The example app does this once after `audio_configuration_changed`, and ends the session when the configuration changes again within a minute or the restart fails. It ends the session at once on any other capture error.

On Android, capture stops with `audio_focus_lost`, `capture_route_changed`, `audio_device_unavailable`, `audio_device_route_mismatch` or `microphone_service_stopped`.

### Errors

Every failure is a `TellusAudioException` with a comparable `code` and, when the engine gave one, an `engineMessage`. `getStatus().lastErrorMessage` holds the engine's explanation of its last failed call.

| Code | When |
| --- | --- |
| `invalid_processing_config`, `opus_sample_rate_unsupported`, `invalid_denoise_mode` | `AudioEngine.init()` rejected the config. |
| `capture_create_failed` | Native code could not create the capture. |
| `capture_disposed`, `capture_cancelled` | A call on a disposed capture, or a call that a newer lifecycle call cancelled. |
| `microphone_permission_required` | The user denied the microphone permission. |
| `microphone_requires_foreground` (iOS), `capture_start_requires_foreground_activity` (Android) | `start()` was called while the app was not in the foreground. |
| `engine_authorization_invalid_options` | `conversationId` is empty or `requestTimeout` is not positive. |
| `engine_authentication_required` | The socket is not open, or `getAccessToken` returned an empty token. |
| `engine_authorization_timeout` | The server did not answer within `requestTimeout` (10 s by default). |
| `engine_access_denied` | The server denied the capture. The server may send a more specific code. |
| `engine_authorization_expired` | The permit expired. |
| `engine_authorization_connection_closed`, `engine_authorization_connection_failed` | The socket closed or failed. |
| `engine_authorization_server_error` | The server sent `system.error`. |
| `engine_authorization_disposed` | `authorization.dispose()` was called. |
| `engine_authorization_response_invalid`, `engine_authorization_response_mismatch`, `engine_model_key_request_invalid`, `engine_model_key_response_invalid` | The server's answer did not match the request. |
| `model_key_invalid`, `model_key_binding_invalid`, `duplicate_encrypted_model`, `encrypted_model_binding_invalid` | The model keys or the installed models do not match. |

## App permissions

- iOS: add `NSMicrophoneUsageDescription` to `Info.plist`. To keep capturing in the background, add `audio` to `UIBackgroundModes`.
- Android: the plugin's manifest declares `RECORD_AUDIO`, `MODIFY_AUDIO_SETTINGS`, `FOREGROUND_SERVICE`, `FOREGROUND_SERVICE_MICROPHONE` and a microphone foreground service, and Gradle merges them into the app. Capture runs in that foreground service, so start it while an activity is in the foreground. `start()` asks for `RECORD_AUDIO` at runtime.

## ONNX Runtime

ONNX Runtime is part of the installed engine (`onnxruntime.xcframework` on iOS, `jniLibs/<ABI>/libonnxruntime.so` on Android). Do not add ONNX Runtime to the app. With the `onnxruntime-c` pod, the `onnxruntime-android` AAR, or another plugin that ships ONNX Runtime, the app has two copies of ONNX Runtime and they conflict.

## Not in this version

These features of the React Native package (`@tellus-ai/audio-sdk-mobile`) are not in the Flutter plugin yet:

- Digital gain and automatic gain (`micGainDb`, `setMicGainDb()`, `autoGainControl`)
- close_talk tuning setters (`setCloseTalkThresholdDb()`, `setDenoiseAttenuationLimitDb()` and others)
- Input hold (`holdInput()`, `releaseInput()`)
- Playback and the AEC reference input (`playback()`, `playbackEncoded()`)
- Device selection (`listAudioDevices()`, `micDeviceId`, `playbackDeviceId`, `iosOutputRoute`)
- Recording notification (`setRecordingNotification()`)
- Speech detection (`SpeechDetector`)

## Troubleshooting

- **The installer fails with 401.** The token has expired, or it was issued for another environment than `TELLUS_AUDIO_DOWNLOAD_BASE_URL`. Issue a new token in the console.
- **The installer fails with 404.** The engine version or platform is not published on the download service. Check `ref` and `--platform`.
- **The installer fails with 503.** The download service is unavailable. Try again later.
- **The build fails with "Tellus audio engine is not installed".** The plugin's checkout in the pub cache has no engine, for example after `flutter pub cache repair`, a new `ref` or on a new machine. Run `dart run tellus_audio_sdk:install` in the app's folder and build again.
- **Flutter warns that the plugin does not support Swift Package Manager.** The plugin uses CocoaPods for now, and Flutter builds it with CocoaPods. You can ignore the warning.

## License

MIT. See [LICENSE](LICENSE).

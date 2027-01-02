/// Tellus Audio SDK for Flutter (iOS and Android).
///
/// The native engine owns the microphone, denoise and encoding. The app receives encoded transport
/// payloads from [AudioCapture.start] and sends them to the Tellus `/v1/audio` WebSocket, after
/// [attachEngineAuthorization] has approved the capture on that socket. [identifyClient] tells the
/// server which app, device and user the connection belongs to.
library;

export 'src/audio_engine.dart' show AudioEngine;
export 'src/authorization.dart' show attachEngineAuthorization;
export 'src/capture.dart';
export 'src/client_identity.dart';
export 'src/types.dart';

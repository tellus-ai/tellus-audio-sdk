import 'dart:convert';
import 'dart:ffi';
import 'dart:io';

import 'capture.dart';
import 'engine_version.dart';

/// The user the app is acting for.
class ClientEndUser {
  const ClientEndUser({this.subject, this.displayName});

  final String? subject;
  final String? displayName;
}

/// Tells the server which app, device and user this `/v1/audio` connection belongs to.
///
/// It sends one message at once, so call it when [socket] has opened, once for each connection. It needs no
/// permit, works without [attachEngineAuthorization], and gets no answer. Every value is optional.
///
/// [deviceId] is the app's own ID for this device: the plugin neither creates nor stores one. [capture] is the
/// capture whose sound goes to this connection. Leave it out when the app does not use the engine.
void identifyClient(
  EngineAuthorizationSocket socket, {
  String? appName,
  String? appVersion,
  String? deviceId,
  ClientEndUser? endUser,
  AudioCapture? capture,
}) {
  // For example `ios_arm64` or `android_x64`.
  final arch = const {'arm64': 'aarch64', 'x64': 'x86_64'}[Abi.current().toString().split('_').last];
  socket.send(jsonEncode({
    'type': 'client.identify',
    'version': 1,
    'device': {
      if (deviceId != null) 'device_id': deviceId,
      'os': Platform.operatingSystem,
      if (arch != null) 'arch': arch,
      if (appName != null) 'app_name': appName,
      if (appVersion != null) 'app_version': appVersion,
    },
    if (endUser != null)
      'end_user': {
        if (endUser.subject != null) 'subject': endUser.subject,
        if (endUser.displayName != null) 'display_name': endUser.displayName,
      },
    if (capture != null) 'engine': {'version': engineVersion, 'features': capture.engineFeatures},
  }));
}

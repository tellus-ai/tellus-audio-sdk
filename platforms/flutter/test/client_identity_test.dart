import 'dart:convert';
import 'dart:ffi';
import 'dart:io';

import 'package:flutter_test/flutter_test.dart';
import 'package:tellus_audio_sdk/src/native.dart';
import 'package:tellus_audio_sdk/tellus_audio_sdk.dart';

class _Socket implements EngineAuthorizationSocket {
  final sent = <Object?>[];

  @override
  bool get isOpen => true;

  @override
  Stream<String> get messages => const Stream.empty();

  @override
  Future<void> get done => Future.value();

  @override
  void send(String text) => sent.add(jsonDecode(text));
}

class _Native implements NativeCapture {
  final methods = <String>[];

  @override
  Future<String?> invoke(String method, {String? argument, double number = 0, Object? bytes}) async {
    methods.add(method);
    return null;
  }

  @override
  bool canDeliver(int epoch, int generation) => true;

  @override
  void acknowledgeChunk() {}

  @override
  void invalidateAuthorization() {}

  @override
  void destroy() {}
}

void main() {
  // The tests run on the development machine, so its own OS and architecture are expected.
  final system = {
    'os': Platform.operatingSystem,
    'arch': {Abi.macosArm64, Abi.linuxArm64, Abi.windowsArm64}.contains(Abi.current()) ? 'aarch64' : 'x86_64',
  };

  test('the full message is sent once, without authorization', () async {
    final native = _Native();
    createNativeCapture = (onChunk, onError) => native;
    final capture = (await AudioEngine.init()).createCapture();
    final socket = _Socket();
    identifyClient(
      socket,
      appName: 'Notes',
      appVersion: '1.0.0',
      deviceId: 'device-1',
      endUser: const ClientEndUser(subject: 'user-1', displayName: 'Kim'),
      capture: capture,
    );
    final release = jsonDecode(File('release-assets.json').readAsStringSync()) as Map<String, dynamic>;
    expect(socket.sent, [
      {
        'type': 'client.identify',
        'version': 1,
        'device': {'device_id': 'device-1', ...system, 'app_name': 'Notes', 'app_version': '1.0.0'},
        'end_user': {'subject': 'user-1', 'display_name': 'Kim'},
        'engine': {
          'version': release['nativeEngineVersion'],
          'features': ['denoise', 'vad', 'aec'],
        },
      }
    ]);
    expect(native.methods, ['configure']);
  });

  test('an app without the engine sends no engine block', () {
    final socket = _Socket();
    identifyClient(socket);
    expect(socket.sent, [
      {'type': 'client.identify', 'version': 1, 'device': system}
    ]);
  });
}

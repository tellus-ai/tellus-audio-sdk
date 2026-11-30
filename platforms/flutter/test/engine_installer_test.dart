import 'dart:convert';
import 'dart:io';

import 'package:crypto/crypto.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:tellus_audio_sdk/src/engine_installer.dart';

const _installationToken = 'customer-installation-token';
const _serviceBase = 'https://speech.example.test';

// The committed manifest, the one a git dependency reads. `flutter test` runs in the plugin folder.
final _manifest = ReleaseManifest.load(Directory.current.path);

Matcher _failsWith(Object message) =>
    throwsA(isA<InstallerException>().having((error) => error.message, 'message', message));

/// A plugin folder with the committed pubspec.yaml and manifest, and kits made of the manifest's required files.
class _Plugin {
  _Plugin(this.root, this.kits);

  final String root;

  /// The archive and .sha256 files, named as in release-assets.json.
  final String kits;

  final logs = <String>[];

  static Future<_Plugin> create({String? missingFile, bool corrupt = false}) async {
    final root = Directory.systemTemp.createTempSync('tellus-flutter-installer-');
    addTearDown(() => root.deleteSync(recursive: true));
    final plugin = '${root.path}/plugin';
    final kits = '${root.path}/kits';
    Directory(plugin).createSync();
    Directory(kits).createSync();
    for (final file in ['pubspec.yaml', 'release-assets.json']) {
      File(file).copySync('$plugin/$file');
    }
    for (final target in engineTargets) {
      final asset = _manifest.asset(target);
      final content = '${root.path}/content-$target';
      for (final file in asset.requiredFiles.where((file) => file != missingFile)) {
        File('$content/$file')
          ..createSync(recursive: true)
          ..writeAsStringSync('$target engine file');
      }
      final archive = '$kits/${asset.file}';
      final result = await Process.run('tar', ['-czf', archive, '-C', content, '.']);
      expect(result.exitCode, 0, reason: '${result.stderr}');
      final digest = corrupt ? '0' * 64 : sha256.convert(File(archive).readAsBytesSync()).toString();
      File('$kits/${asset.sha256File}').writeAsStringSync('$digest  ${asset.file}\n');
    }
    return _Plugin(plugin, kits);
  }

  String kit(String target) => '$root/${vendorPath(target)}';

  Future<void> installFrom(String target) =>
      installEngine(pluginRoot: root, target: target, fromDirectory: kits, log: logs.add);
}

class _Request {
  _Request(HttpRequest request)
      : method = request.method,
        host = request.headers.host ?? '',
        path = request.uri.path,
        headers = {
          for (final name in ['authorization', 'accept', 'user-agent', 'accept-encoding'])
            if (request.headers.value(name) != null) name: request.headers.value(name)!,
        };

  final String method;
  final String host;
  final String path;
  final Map<String, String> headers;
}

/// The token service and the CDN on one local HttpServer. The client connects every host to it.
class _Service {
  _Service._(this._server, this._kits);

  static Future<_Service> start(String kits) async {
    final service = _Service._(await HttpServer.bind(InternetAddress.loopbackIPv4, 0), kits);
    addTearDown(() => service._server.close(force: true));
    service._server.listen(service._handle);
    return service;
  }

  final HttpServer _server;
  final String _kits;
  final requests = <_Request>[];
  int tokenStatus = 200;
  int cdnDenials = 0;
  String? redirect;
  String? grantUrl;

  HttpClient client() {
    final client = HttpClient()
      ..connectionFactory =
          (url, proxyHost, proxyPort) => Socket.startConnect(InternetAddress.loopbackIPv4, _server.port);
    addTearDown(() => client.close(force: true));
    return client;
  }

  Future<void> _handle(HttpRequest request) async {
    requests.add(_Request(request));
    final response = request.response;
    final segments = request.uri.pathSegments;
    if (request.headers.host == 'speech.example.test') {
      response.statusCode = tokenStatus;
      if (tokenStatus == 200) {
        final file = segments[segments.length - 2];
        response.write(jsonEncode({
          'url': grantUrl ?? 'https://download.tellus.ai.kr/prod/audio/engine/v${_manifest.nativeEngineVersion}/$file',
          'token': 'download.${base64Url.encode(utf8.encode(file)).replaceAll('=', '')}.signature',
          'expires_at': DateTime.now().millisecondsSinceEpoch ~/ 1000 + 3600,
          'token_type': 'Bearer',
        }));
      }
    } else if (request.headers.host == 'download.tellus.ai.kr') {
      if (cdnDenials > 0) {
        cdnDenials -= 1;
        response.statusCode = 401;
      } else if (redirect != null) {
        response.statusCode = 307;
        response.headers.set(HttpHeaders.locationHeader, redirect!);
      } else {
        response.add(File('$_kits/${segments.last}').readAsBytesSync());
      }
    } else {
      response.statusCode = 403;
    }
    await response.close();
  }
}

Future<void> _download(_Plugin plugin, _Service service,
        {String target = 'android', String? token = _installationToken, String base = _serviceBase}) =>
    installEngine(
      pluginRoot: plugin.root,
      target: target,
      token: token,
      downloadBaseUrl: base,
      httpClient: service.client(),
      log: plugin.logs.add,
    );

void main() {
  group('manifest', () {
    test('the committed manifest pins the iOS and Android kits of this plugin version', () {
      final pubspec = File('pubspec.yaml').readAsStringSync();
      expect(pubspec, contains('version: ${_manifest.sdkVersion}\n'));
      expect(_manifest.nativeEngineTag, 'v${_manifest.nativeEngineVersion}');
      for (final target in engineTargets) {
        final asset = _manifest.asset(target);
        expect(asset.file, 'tellus-audio-engine-${_manifest.nativeEngineTag}-$target.tar.gz');
        expect(asset.sha256File, '${asset.file}.sha256');
        expect(asset.requiredFiles, contains('include/tellus_audio_engine.h'));
      }
      expect(() => _manifest.asset('web'),
          _failsWith('Release asset manifest does not include the current platform: web'));
    });

    Future<String> edit(void Function(Map<String, dynamic> manifest) change, {String? version}) async {
      final plugin = await _Plugin.create();
      final file = File('${plugin.root}/release-assets.json');
      final manifest = jsonDecode(file.readAsStringSync()) as Map<String, dynamic>;
      change(manifest);
      file.writeAsStringSync(jsonEncode(manifest));
      if (version != null) {
        final pubspec = File('${plugin.root}/pubspec.yaml');
        pubspec.writeAsStringSync(
            pubspec.readAsStringSync().replaceFirst(RegExp(r'^version:.*$', multiLine: true), 'version: $version'));
      }
      return plugin.root;
    }

    test('rejects a manifest for another plugin version', () async {
      final root = await edit((_) {}, version: '0.0.1');
      expect(() => ReleaseManifest.load(root),
          _failsWith('manifest sdkVersion mismatch: package=0.0.1, manifest=${_manifest.sdkVersion}'));
    });

    test('rejects an engine tag that differs from the engine version', () async {
      final root = await edit((manifest) => manifest['nativeEngineTag'] = 'v0.0.1');
      expect(() => ReleaseManifest.load(root), _failsWith(contains('manifest nativeEngineTag mismatch')));
    });

    test('rejects a kit of another engine version', () async {
      final root =
          await edit((manifest) => manifest['assets']['ios']['file'] = 'tellus-audio-engine-v0.0.1-ios.tar.gz');
      expect(
          () => ReleaseManifest.load(root).asset('ios'),
          _failsWith(
              'file must include native engine tag ${_manifest.nativeEngineTag}: tellus-audio-engine-v0.0.1-ios.tar.gz'));
    });

    test('rejects a required file outside the kit folder', () async {
      final root =
          await edit((manifest) => (manifest['assets']['android']['requiredFiles'] as List).add('../escape.so'));
      expect(() => ReleaseManifest.load(root).asset('android'),
          _failsWith('Release asset required file paths must stay inside the asset directory'));
    });
  });

  group('--from', () {
    test('installs each kit inside its own platform folder, verified and recorded', () async {
      final plugin = await _Plugin.create();
      for (final target in engineTargets) {
        await plugin.installFrom(target);
        final asset = _manifest.asset(target);
        expect(missingRequiredFiles(plugin.kit(target), asset), isEmpty);
        final state = jsonDecode(File('${plugin.kit(target)}/.install-state.json').readAsStringSync());
        expect(state, {
          'key': target,
          'platform': target,
          'sdkVersion': _manifest.sdkVersion,
          'nativeEngineVersion': _manifest.nativeEngineVersion,
          'nativeEngineTag': _manifest.nativeEngineTag,
          'url': File('${plugin.kits}/${asset.file}').absolute.uri.toString(),
          'sha256': sha256.convert(File('${plugin.kits}/${asset.file}').readAsBytesSync()).toString(),
        });
        // Only the kit is left in the vendor folder, and nothing outside the platform folders CocoaPods and Gradle read.
        expect(Directory('${plugin.root}/$target/vendor').listSync().map((entry) => entry.path), [plugin.kit(target)]);
      }
      expect(Directory('${plugin.root}/vendor').existsSync(), isFalse);
      checkEngine(plugin.root, engineTargets);
      expect(plugin.logs, contains('binary asset installed: ios/vendor/ios'));

      await plugin.installFrom('ios');
      expect(plugin.logs.last, 'binary asset already installed: ios/vendor/ios');
      final removed = File('${plugin.kit('ios')}/${_manifest.asset('ios').requiredFiles.last}')..deleteSync();
      expect(() => checkEngine(plugin.root, ['ios']),
          _failsWith(contains('Binary asset is missing required files: ios: ')));
      await plugin.installFrom('ios');
      expect(removed.existsSync(), isTrue);
    });

    test('keeps the installed kit when the archive does not match its checksum', () async {
      final plugin = await _Plugin.create(corrupt: true);
      final previous = File('${plugin.kit('ios')}/previous.txt')
        ..createSync(recursive: true)
        ..writeAsStringSync('previous engine');
      await expectLater(
          plugin.installFrom('ios'), _failsWith(startsWith('sha256 mismatch: expected ${'0' * 64}, got ')));
      expect(previous.readAsStringSync(), 'previous engine');
      expect(Directory('${plugin.root}/ios/vendor').listSync().map((entry) => entry.path), [plugin.kit('ios')]);
    });

    test('keeps the installed kit when the archive lacks a required file', () async {
      final plugin = await _Plugin.create(missingFile: 'speech-detection/silero_vad_v6.2.onnx');
      final previous = File('${plugin.kit('android')}/previous.txt')
        ..createSync(recursive: true)
        ..writeAsStringSync('previous engine');
      await expectLater(plugin.installFrom('android'),
          _failsWith('Release asset is missing required files: speech-detection/silero_vad_v6.2.onnx'));
      expect(previous.readAsStringSync(), 'previous engine');
    });

    test('names the missing file of the --from folder', () async {
      final plugin = await _Plugin.create();
      File('${plugin.kits}/${_manifest.asset('ios').sha256File}').deleteSync();
      await expectLater(plugin.installFrom('ios'),
          _failsWith(startsWith('checksum for ios was not found in the --from directory: ')));
    });
  });

  group('download service', () {
    test('exchanges the installation token for one CDN token per file and never forwards it', () async {
      final plugin = await _Plugin.create();
      final service = await _Service.start(plugin.kits);
      await _download(plugin, service);

      final asset = _manifest.asset('android');
      final release = '/v1/audio-artifacts/engine/${_manifest.nativeEngineVersion}';
      expect(service.requests.map((request) => '${request.method} ${request.host}${request.path}'), [
        'POST speech.example.test$release/${asset.sha256File}/token',
        'GET download.tellus.ai.kr/prod/audio/engine/${_manifest.nativeEngineTag}/${asset.sha256File}',
        'POST speech.example.test$release/${asset.file}/token',
        'GET download.tellus.ai.kr/prod/audio/engine/${_manifest.nativeEngineTag}/${asset.file}',
      ]);
      for (final request in service.requests) {
        expect(request.headers['user-agent'], 'tellus-audio-sdk-installer');
        // No content coding: the checksum covers the bytes as served.
        expect(request.headers['accept-encoding'], isNull);
        if (request.method == 'POST') {
          expect(request.headers['authorization'], 'Bearer $_installationToken');
          expect(request.headers['accept'], 'application/json');
        } else {
          expect(request.headers['authorization'], startsWith('Bearer download.'));
          expect(request.headers['accept'], 'application/octet-stream');
        }
      }
      expect(missingRequiredFiles(plugin.kit('android'), asset), isEmpty);
      final state = File('${plugin.kit('android')}/.install-state.json').readAsStringSync();
      expect(jsonDecode(state)['url'], '$_serviceBase$release/${asset.file}/token');
      for (final text in [state, ...plugin.logs]) {
        expect(text, isNot(contains(_installationToken)));
        expect(text, isNot(contains('download.')));
      }
    });

    test('gets one fresh CDN token after a CDN authentication failure', () async {
      final plugin = await _Plugin.create();
      final service = await _Service.start(plugin.kits)
        ..cdnDenials = 1;
      await _download(plugin, service);
      expect(service.requests.where((request) => request.method == 'POST'), hasLength(3));
      expect(service.requests, hasLength(6));
    });

    for (final (status, hint) in [
      (401, 'hint: the download service did not accept TELLUS_AUDIO_ENGINE_TOKEN.'),
      (404, 'hint: engine ${_manifest.nativeEngineVersion} is not published on this download service.'),
      (503, 'hint: the download service is unavailable right now. Try again later.'),
    ]) {
      test('explains an HTTP $status of the token service without retrying', () async {
        final plugin = await _Plugin.create();
        final service = await _Service.start(plugin.kits)
          ..tokenStatus = status;
        final asset = _manifest.asset('android');
        await expectLater(
          _download(plugin, service),
          _failsWith(allOf(
            startsWith('failed to download checksum for android: artifact download failed with HTTP $status\n'
                'source: $_serviceBase/v1/audio-artifacts/engine/${_manifest.nativeEngineVersion}/${asset.sha256File}/token\n'),
            contains('\n$hint'),
            endsWith('\nPlease verify release-assets.json and TELLUS_AUDIO_ENGINE_TOKEN, '
                'then contact Tellus support if the problem continues.'),
            isNot(contains(_installationToken)),
          )),
        );
        expect(service.requests, hasLength(1));
      });
    }

    test('does not follow a CDN redirect', () async {
      final plugin = await _Plugin.create();
      final service = await _Service.start(plugin.kits)
        ..redirect = 'https://download.tellus.ai.kr/other';
      await expectLater(_download(plugin, service), _failsWith(contains('artifact download failed with HTTP 307')));
      expect(service.requests, hasLength(2));
    });

    for (final url in [
      'https://attacker.example.test/file',
      'https://download.tellus.ai.kr/prod/audio/engine/v9.9.9/other.tar.gz'
    ]) {
      test('rejects the token download URL $url', () async {
        final plugin = await _Plugin.create();
        final service = await _Service.start(plugin.kits)
          ..grantUrl = url;
        await expectLater(_download(plugin, service), _failsWith(contains('invalid artifact download grant')));
        expect(service.requests, hasLength(1));
      });
    }

    test('needs the installation token and an HTTPS service URL before any request', () async {
      final plugin = await _Plugin.create();
      final service = await _Service.start(plugin.kits);
      await expectLater(
          _download(plugin, service, token: null), _failsWith(startsWith('TELLUS_AUDIO_ENGINE_TOKEN is required')));
      for (final base in [
        'http://speech.example.test',
        'https://user:password@speech.example.test',
        'https://speech.example.test?secret=value'
      ]) {
        await expectLater(_download(plugin, service, base: base),
            _failsWith('TELLUS_AUDIO_DOWNLOAD_BASE_URL must use HTTPS without credentials, a query, or a fragment'));
      }
      expect(service.requests, isEmpty);
    });
  });

  group('command line', () {
    test('reads the credentials from the environment first, then from the env file', () {
      final directory = Directory.systemTemp.createTempSync('tellus-flutter-env-');
      addTearDown(() => directory.deleteSync(recursive: true));
      final envFile = File('${directory.path}/.env')
        ..writeAsStringSync('# comment\n'
            'export TELLUS_AUDIO_ENGINE_TOKEN="file-token"\n'
            'TELLUS_AUDIO_DOWNLOAD_BASE_URL=https://speech.example.test # staging\n'
            'API_KEY=unrelated\n');
      final fromFile = DownloadSettings.read({}, envFile: envFile.path);
      expect(fromFile.token, 'file-token');
      expect(fromFile.downloadBaseUrl, 'https://speech.example.test');
      final fromEnvironment =
          DownloadSettings.read({'TELLUS_AUDIO_ENGINE_TOKEN': 'environment-token'}, envFile: envFile.path);
      expect(fromEnvironment.token, 'environment-token');
      expect(fromEnvironment.downloadBaseUrl, 'https://speech.example.test');
      final defaults = DownloadSettings.read({'TELLUS_AUDIO_DOWNLOAD_BASE_URL': ' '});
      expect(defaults.token, isNull);
      expect(defaults.downloadBaseUrl, 'https://public.speech.tellus.ai.kr');
      expect(() => DownloadSettings.read({}, envFile: '${directory.path}/missing.env'),
          _failsWith('env file was not found: ${directory.path}/missing.env'));
    });

    test('parses each flag once and accepts only the iOS and Android targets', () {
      const usage = 'usage';
      expect(parseOptions(['--platform', 'ios', '--from', 'kits'], {'--platform', '--from'}, usage),
          {'--platform': 'ios', '--from': 'kits'});
      expect(() => parseOptions(['--platform'], {'--platform'}, usage), _failsWith(usage));
      expect(() => parseOptions(['--out', 'x'], {'--platform'}, usage), _failsWith(usage));
      expect(() => parseOptions(['--from', 'a', '--from', 'b'], {'--from'}, usage),
          _failsWith('--from must be specified once'));
      expect(selectTargets(null), ['ios', 'android']);
      expect(selectTargets('android'), ['android']);
      expect(() => selectTargets('web'), _failsWith('Mobile installation requires the ios or android target'));
    });
  });
}

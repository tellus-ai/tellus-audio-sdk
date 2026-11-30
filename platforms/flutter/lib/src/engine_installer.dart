// Installs the Tellus audio engine kits into this plugin without Node: `dart run tellus_audio_sdk:install`.
//
// It mirrors the SDK's TypeScript installer (src/installer/install-binary.ts, artifact-download.ts and check-binary.ts):
// the same manifest checks, token service requests, checksum verification, archive checks, layout and messages.
// Only the default download service differs: without TELLUS_AUDIO_DOWNLOAD_BASE_URL the TypeScript installer reads
// GitHub releases, and this one uses the public Tellus service.
import 'dart:async';
import 'dart:convert';
import 'dart:io';
import 'dart:isolate';

import 'package:crypto/crypto.dart';

/// The download service used when TELLUS_AUDIO_DOWNLOAD_BASE_URL is not set.
const defaultDownloadBaseUrl = 'https://public.speech.tellus.ai.kr';

/// The engine kits of this plugin, installed in this order when no target is selected.
const engineTargets = ['ios', 'android'];

const _userAgent = 'tellus-audio-sdk-installer';
const _timeout = Duration(seconds: 30);
const _grantLimit = 16384;
const _missingTokenMessage = 'TELLUS_AUDIO_ENGINE_TOKEN is required for authenticated release downloads. '
    'Export TELLUS_AUDIO_ENGINE_TOKEN in your terminal or pass --env-file <path> before installing. '
    'For more details, contact Tellus support.';

/// A failure with a message for the user. It never contains a token.
class InstallerException implements Exception {
  InstallerException(this.message);

  final String message;

  @override
  String toString() => message;
}

class _HttpStatusException extends InstallerException {
  _HttpStatusException(this.statusCode) : super('artifact download failed with HTTP $statusCode');

  final int statusCode;
}

Never _fail(String message) => throw InstallerException(message);

void _log(String message) => stdout.writeln('[tellus-audio-sdk] $message');

/// One engine kit of release-assets.json.
class ReleaseAsset {
  ReleaseAsset._(this.key, this.file, this.sha256File, this.requiredFiles);

  final String key;

  /// The archive name, the same on the download service and on the engine's GitHub release.
  final String file;

  /// The name of the file that holds the archive's sha256.
  final String sha256File;

  /// The files the kit must contain, relative to its folder.
  final List<String> requiredFiles;
}

/// The plugin's release-assets.json: the engine version and kits that this SDK version pins.
class ReleaseManifest {
  ReleaseManifest._(this.sdkVersion, this.nativeEngineVersion, this.nativeEngineTag, this._assets);

  /// Reads release-assets.json of the plugin and checks it against the plugin version in pubspec.yaml.
  factory ReleaseManifest.load(String pluginRoot) {
    final Object? json;
    try {
      json = jsonDecode(File('$pluginRoot/release-assets.json').readAsStringSync());
    } on IOException catch (error) {
      _fail('release-assets.json could not be read: $error');
    } on FormatException {
      _fail('release-assets.json is not valid JSON');
    }
    if (json is! Map<String, Object?>) _fail('release-assets.json is not valid JSON');
    final fields = json;
    final pubspec = File('$pluginRoot/pubspec.yaml').readAsStringSync();
    final packageVersion = RegExp(r'^version:[ \t]*(\S+)', multiLine: true).firstMatch(pubspec)?.group(1);
    String text(String field) => fields[field] is String ? fields[field] as String : '';
    final manifest =
        ReleaseManifest._(text('sdkVersion'), text('nativeEngineVersion'), text('nativeEngineTag'), fields['assets']);
    if (manifest.sdkVersion != packageVersion) {
      _fail('manifest sdkVersion mismatch: package=$packageVersion, manifest=${_orMissing(manifest.sdkVersion)}');
    }
    if (!RegExp(r'^[0-9]+\.[0-9]+\.[0-9]+$').hasMatch(manifest.nativeEngineVersion)) {
      _fail('manifest nativeEngineVersion is invalid: ${_orMissing(manifest.nativeEngineVersion)}');
    }
    if (manifest.nativeEngineTag != 'v${manifest.nativeEngineVersion}') {
      _fail('manifest nativeEngineTag mismatch: expected v${manifest.nativeEngineVersion}, '
          'got ${_orMissing(manifest.nativeEngineTag)}');
    }
    return manifest;
  }

  final String sdkVersion;
  final String nativeEngineVersion;
  final String nativeEngineTag;
  final Object? _assets;

  /// The kit for [key], with its version and paths checked.
  ReleaseAsset asset(String key) {
    final assets = _assets;
    final asset = assets is Map<String, Object?> ? assets[key] : null;
    if (asset is! Map<String, Object?>) _fail('Release asset manifest does not include the current platform: $key');
    for (final field in const ['file', 'sha256File']) {
      final value = asset[field];
      if (value is String && value.isNotEmpty && !value.contains(nativeEngineTag)) {
        _fail('$field must include native engine tag $nativeEngineTag: $value');
      }
    }
    final requiredFiles = asset['requiredFiles'];
    if (asset['platform'] != key || requiredFiles is! List || requiredFiles.isEmpty) {
      _fail('Release asset manifest must pin its platform and required files: $key');
    }
    final file = asset['file'];
    final sha256File = asset['sha256File'];
    if (file is! String || file.isEmpty || sha256File is! String || sha256File.isEmpty) {
      _fail('Release asset manifest must include file and sha256File for the current platform');
    }
    for (final path in requiredFiles) {
      if (path is! String ||
          path.isEmpty ||
          _isAbsolute(path) ||
          path.contains(r'\') ||
          path.split('/').contains('..')) {
        _fail('Release asset required file paths must stay inside the asset directory');
      }
    }
    return ReleaseAsset._(key, file, sha256File, List.unmodifiable(requiredFiles.cast<String>()));
  }
}

String _orMissing(String value) => value.isEmpty ? '(missing)' : value;

bool _isAbsolute(String path) => path.startsWith('/') || path.startsWith(r'\') || RegExp(r'^[A-Za-z]:').hasMatch(path);

/// The folder of a kit inside the plugin. CocoaPods and Gradle only read the plugin's ios/ and android/ folders.
String vendorPath(String target) => '$target/vendor/$target';

/// The required files of [asset] that are not regular files under [root].
List<String> missingRequiredFiles(String root, ReleaseAsset asset) =>
    asset.requiredFiles.where((file) => FileSystemEntity.typeSync('$root/$file') != FileSystemEntityType.file).toList();

/// The download credentials. The process environment wins over the dotenv file.
class DownloadSettings {
  DownloadSettings({this.token, this.downloadBaseUrl = defaultDownloadBaseUrl});

  /// Reads TELLUS_AUDIO_ENGINE_TOKEN and TELLUS_AUDIO_DOWNLOAD_BASE_URL from [environment], then from [envFile].
  factory DownloadSettings.read(Map<String, String> environment, {String? envFile}) {
    final file = envFile == null ? const <String, String>{} : readEnvFile(envFile);
    String? value(String key) {
      for (final source in [environment, file]) {
        final value = source[key]?.trim();
        if (value != null && value.isNotEmpty) return value;
      }
      return null;
    }

    return DownloadSettings(
      token: value('TELLUS_AUDIO_ENGINE_TOKEN'),
      downloadBaseUrl: value('TELLUS_AUDIO_DOWNLOAD_BASE_URL') ?? defaultDownloadBaseUrl,
    );
  }

  final String? token;
  final String downloadBaseUrl;
}

/// The TELLUS_AUDIO_* entries of a dotenv file, parsed like the TypeScript installer reads a project .env file.
Map<String, String> readEnvFile(String path) {
  final file = File(path);
  if (!file.existsSync()) _fail('env file was not found: $path');
  final values = <String, String>{};
  final entry = RegExp(r'^(?:export\s+)?(TELLUS_AUDIO_[A-Z_]+)\s*=\s*(.*)$');
  for (final line in const LineSplitter().convert(file.readAsStringSync())) {
    final match = entry.firstMatch(line.trim());
    if (match != null) values.putIfAbsent(match.group(1)!, () => _dotEnvValue(match.group(2)!));
  }
  return values;
}

String _dotEnvValue(String value) {
  final trimmed = value.trim();
  if (trimmed.length >= 2) {
    final quote = trimmed[0];
    if ((quote == '"' || quote == "'") && trimmed[trimmed.length - 1] == quote) {
      return trimmed.substring(1, trimmed.length - 1);
    }
  }
  return trimmed.replaceFirst(RegExp(r'\s+#.*$'), '');
}

/// Parses `--flag value` pairs. Each flag may appear once.
Map<String, String> parseOptions(List<String> arguments, Set<String> flags, String usage) {
  final options = <String, String>{};
  for (var index = 0; index < arguments.length; index += 2) {
    final flag = arguments[index];
    if (!flags.contains(flag) || index + 1 >= arguments.length) _fail(usage);
    if (options.containsKey(flag)) _fail('$flag must be specified once');
    options[flag] = arguments[index + 1];
  }
  return options;
}

/// The targets to install: [platform], or both when it is null.
List<String> selectTargets(String? platform) {
  if (platform == null) return engineTargets;
  if (!engineTargets.contains(platform)) _fail('Mobile installation requires the ios or android target');
  return [platform];
}

/// The root of this plugin in the app's package configuration, for a git dependency a folder in the pub cache.
Future<String> findPluginRoot() async {
  final library = await Isolate.resolvePackageUri(Uri.parse('package:tellus_audio_sdk/tellus_audio_sdk.dart'));
  if (library == null || library.scheme != 'file') {
    _fail('tellus_audio_sdk is not in the package configuration. Run `flutter pub get` in your app first.');
  }
  return File.fromUri(library).parent.parent.path;
}

/// Installs the [target] kit into `<target>/vendor/<target>` of [pluginRoot].
///
/// It downloads from the Tellus download service with [token], or copies the files named in release-assets.json from
/// [fromDirectory]. Both paths verify the archive against its sha256 file before the installed kit is replaced.
Future<void> installEngine({
  required String pluginRoot,
  required String target,
  String? fromDirectory,
  String? token,
  String downloadBaseUrl = defaultDownloadBaseUrl,
  HttpClient? httpClient,
  void Function(String message) log = _log,
}) async {
  selectTargets(target);
  final manifest = ReleaseManifest.load(pluginRoot);
  final asset = manifest.asset(target);
  final client = fromDirectory == null ? (httpClient ?? HttpClient()) : null;
  try {
    final source = fromDirectory != null
        ? _DirectorySource(fromDirectory, target)
        : _ServiceSource(client!, manifest, target, token, downloadBaseUrl);
    final targetDir = Directory('$pluginRoot/${vendorPath(target)}');
    final vendorDir = targetDir.parent..createSync(recursive: true);
    final tempDir = vendorDir.createTempSync('.tmp-');
    final archivePath = '${tempDir.path}/asset.tar.gz';
    final shaPath = '${tempDir.path}/asset.tar.gz.sha256';
    try {
      log('${source.action} checksum for $target');
      await source.fetch('checksum', asset.sha256File, shaPath);
      final expectedSha = _readExpectedSha256(shaPath, asset.sha256File);
      if (_alreadyInstalled(targetDir, expectedSha) && missingRequiredFiles(targetDir.path, asset).isEmpty) {
        log('binary asset already installed: ${vendorPath(target)}');
        return;
      }

      log('${source.action} binary asset for $target');
      await source.fetch('binary asset', asset.file, archivePath);
      final actualSha = (await sha256.bind(File(archivePath).openRead()).first).toString();
      if (actualSha != expectedSha) _fail('sha256 mismatch: expected $expectedSha, got $actualSha');

      final extractDir = Directory('${tempDir.path}/extract');
      await _extractTarGz(tempDir.path, extractDir);
      final missing = missingRequiredFiles(extractDir.path, asset);
      if (missing.isNotEmpty) _fail('Release asset is missing required files: ${missing.join(', ')}');
      if (targetDir.existsSync()) targetDir.deleteSync(recursive: true);
      extractDir.renameSync(targetDir.path);
      File('${targetDir.path}/.install-state.json').writeAsStringSync(const JsonEncoder.withIndent('  ').convert({
        'key': target,
        'platform': target,
        'sdkVersion': manifest.sdkVersion,
        'nativeEngineVersion': manifest.nativeEngineVersion,
        'nativeEngineTag': manifest.nativeEngineTag,
        'url': source.location(asset.file),
        'sha256': expectedSha,
      }));
      log('binary asset installed: ${vendorPath(target)}');
    } finally {
      if (tempDir.existsSync()) tempDir.deleteSync(recursive: true);
    }
  } finally {
    if (httpClient == null) client?.close(force: true);
  }
}

/// Fails unless every required file of each target is installed. The equivalent of check-binary.ts.
void checkEngine(String pluginRoot, List<String> targets) {
  final manifest = ReleaseManifest.load(pluginRoot);
  for (final target in targets) {
    final missing = missingRequiredFiles('$pluginRoot/${vendorPath(target)}', manifest.asset(target));
    if (missing.isNotEmpty) _fail('Binary asset is missing required files: $target: ${missing.join(', ')}');
  }
}

String _readExpectedSha256(String path, String name) {
  final match = RegExp(r'[a-fA-F0-9]{64}').firstMatch(File(path).readAsStringSync().trim());
  if (match == null) _fail('Invalid sha256 file format: $name');
  return match.group(0)!.toLowerCase();
}

bool _alreadyInstalled(Directory targetDir, String expectedSha) {
  try {
    final state = jsonDecode(File('${targetDir.path}/.install-state.json').readAsStringSync());
    return state is Map && state['sha256'] == expectedSha;
  } on Object {
    return false;
  }
}

// The system tar, as in the TypeScript installer: it keeps the kit's file modes and needs no archive package.
// macOS, Linux and Windows 10 or later ship it.
Future<void> _extractTarGz(String workDir, Directory extractDir) async {
  final entries = const LineSplitter().convert(await _tar(['-tzf', 'asset.tar.gz'], workDir));
  for (final entry in entries.where((entry) => entry.isNotEmpty)) {
    if (_isAbsolute(entry) || entry.split(RegExp(r'[/\\]')).contains('..')) {
      _fail('Unsafe tar entry is included: $entry');
    }
  }
  extractDir.createSync(recursive: true);
  await _tar(['-xzf', '../asset.tar.gz'], extractDir.path);
}

Future<String> _tar(List<String> arguments, String workingDirectory) async {
  final ProcessResult result;
  try {
    result = await Process.run('tar', arguments, workingDirectory: workingDirectory);
  } on ProcessException catch (error) {
    _fail('The system tar command is required to extract the engine archive: ${error.message}');
  }
  if (result.exitCode != 0) _fail('tar ${arguments.first} failed: ${'${result.stderr}'.trim()}');
  return '${result.stdout}';
}

abstract class _Source {
  String get action;

  /// Where the archive [file] comes from, recorded in .install-state.json.
  String location(String file);

  Future<void> fetch(String label, String file, String destination);
}

/// The files of a release that were downloaded before, for offline installs and CI.
class _DirectorySource implements _Source {
  _DirectorySource(this.directory, this.target);

  final String directory;
  final String target;

  @override
  String get action => 'copying';

  @override
  String location(String file) => File('$directory/$file').absolute.uri.toString();

  @override
  Future<void> fetch(String label, String file, String destination) async {
    final source = File('$directory/$file');
    if (!source.existsSync()) _fail('$label for $target was not found in the --from directory: ${source.path}');
    source.copySync(destination);
  }
}

/// The Tellus download service: it exchanges the installation token for a short-lived token of one CDN file.
class _ServiceSource implements _Source {
  _ServiceSource(this.client, this.manifest, this.target, String? token, String downloadBaseUrl)
      : token = token == null || token.isEmpty ? _fail(_missingTokenMessage) : token,
        releaseBase = _releaseBase(downloadBaseUrl, manifest.nativeEngineVersion) {
    // Like Node's https module: the bytes arrive as served, so the checksum covers what the service sent.
    client
      ..autoUncompress = false
      ..connectionTimeout = _timeout;
  }

  final HttpClient client;
  final ReleaseManifest manifest;
  final String target;
  final String token;
  final String releaseBase;

  static String _releaseBase(String downloadBaseUrl, String engineVersion) {
    final base = Uri.tryParse(downloadBaseUrl);
    if (base == null || !base.hasScheme) _fail('TELLUS_AUDIO_DOWNLOAD_BASE_URL must be an HTTPS service URL');
    if (base.scheme != 'https' || base.host.isEmpty || base.userInfo.isNotEmpty || base.hasQuery || base.hasFragment) {
      _fail('TELLUS_AUDIO_DOWNLOAD_BASE_URL must use HTTPS without credentials, a query, or a fragment');
    }
    return '${base.toString().replaceFirst(RegExp(r'/$'), '')}/v1/audio-artifacts/engine/$engineVersion';
  }

  Uri _serviceUrl(String file) => Uri.parse('$releaseBase/${Uri.encodeComponent(file)}/token');

  @override
  String get action => 'downloading';

  @override
  String location(String file) => _serviceUrl(file).toString();

  @override
  Future<void> fetch(String label, String file, String destination) async {
    final url = _serviceUrl(file);
    try {
      final grant = await _requestGrant(url, file);
      try {
        await _downloadGrantedFile(grant, destination);
      } on _HttpStatusException catch (error) {
        if (error.statusCode != 401) rethrow;
        // A token that expires before the CDN request gets one fresh issuance, never an unbounded retry.
        await _downloadGrantedFile(await _requestGrant(url, file), destination);
      }
    } on Exception catch (error) {
      final hint = error is _HttpStatusException ? _statusHint(error.statusCode) : null;
      _fail([
        'failed to download $label for $target: ${error is InstallerException ? error.message : error}',
        'source: ${url.origin}${url.path}',
        'sdkVersion: ${manifest.sdkVersion}',
        'nativeEngineVersion: ${manifest.nativeEngineVersion}',
        'nativeEngineTag: ${manifest.nativeEngineTag}',
        if (hint != null) hint,
        'Please verify release-assets.json and TELLUS_AUDIO_ENGINE_TOKEN, then contact Tellus support if the problem continues.',
      ].join('\n'));
    }
  }

  String? _statusHint(int statusCode) {
    if (statusCode == 401 || statusCode == 403) {
      return 'hint: the download service did not accept TELLUS_AUDIO_ENGINE_TOKEN. Use a current installation token '
          'issued for the environment of TELLUS_AUDIO_DOWNLOAD_BASE_URL ($defaultDownloadBaseUrl when unset).';
    }
    if (statusCode == 404) {
      return 'hint: engine ${manifest.nativeEngineVersion} is not published on this download service. '
          'Check the SDK ref in pubspec.yaml and TELLUS_AUDIO_DOWNLOAD_BASE_URL.';
    }
    if (statusCode >= 500) return 'hint: the download service is unavailable right now. Try again later.';
    return null;
  }

  Future<({Uri url, String token})> _requestGrant(Uri serviceUrl, String file) async {
    final response =
        await _send('POST', serviceUrl, 'Bearer $token', 'application/json', 'artifact token request timed out');
    if (response.statusCode != 200) throw _HttpStatusException(response.statusCode);
    final body = <int>[];
    try {
      await for (final chunk in response.timeout(_timeout)) {
        body.addAll(chunk);
        if (body.length > _grantLimit) _fail('artifact download grant is too large');
      }
    } on TimeoutException {
      _fail('artifact token request timed out');
    }
    try {
      return _validateGrant(jsonDecode(utf8.decode(body)), file);
    } on FormatException {
      _fail('invalid artifact download grant');
    }
  }

  ({Uri url, String token}) _validateGrant(Object? grant, String file) {
    const invalid = 'invalid artifact download grant';
    if (grant is! Map) _fail(invalid);
    final url = grant['url'];
    final token = grant['token'];
    final expiresAt = grant['expires_at'];
    if (url is! String ||
        token is! String ||
        token.length > 8192 ||
        !RegExp(r'^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$').hasMatch(token) ||
        grant['token_type'] != 'Bearer' ||
        expiresAt is! int ||
        expiresAt <= DateTime.now().millisecondsSinceEpoch ~/ 1000) {
      _fail(invalid);
    }
    final uri = Uri.tryParse(url);
    final version = manifest.nativeEngineVersion;
    if (uri == null ||
        uri.scheme != 'https' ||
        uri.host != 'download.tellus.ai.kr' ||
        uri.hasPort ||
        uri.userInfo.isNotEmpty ||
        uri.hasQuery ||
        uri.hasFragment ||
        !const ['dev', 'stg', 'prod'].any((environment) => uri.path == '/$environment/audio/engine/v$version/$file')) {
      _fail(invalid);
    }
    return (url: uri, token: token);
  }

  Future<void> _downloadGrantedFile(({Uri url, String token}) grant, String destination) async {
    final response = await _send(
        'GET', grant.url, 'Bearer ${grant.token}', 'application/octet-stream', 'artifact download timed out');
    // Never follow a redirect carrying a download token, including same-origin redirects.
    if (response.statusCode != 200) throw _HttpStatusException(response.statusCode);
    final sink = File(destination).openWrite();
    try {
      await sink.addStream(response.timeout(_timeout));
    } on TimeoutException {
      _fail('artifact download timed out');
    } finally {
      await sink.close();
    }
  }

  Future<HttpClientResponse> _send(
      String method, Uri url, String authorization, String accept, String timeoutMessage) async {
    try {
      final request = await client.openUrl(method, url).timeout(_timeout);
      request
        ..followRedirects = false
        ..persistentConnection = false;
      request.headers
        ..removeAll(HttpHeaders.acceptEncodingHeader)
        ..set(HttpHeaders.authorizationHeader, authorization)
        ..set(HttpHeaders.acceptHeader, accept)
        ..set(HttpHeaders.userAgentHeader, _userAgent);
      if (method == 'POST') request.contentLength = 0;
      return await request.close().timeout(_timeout);
    } on TimeoutException {
      _fail(timeoutMessage);
    }
  }
}

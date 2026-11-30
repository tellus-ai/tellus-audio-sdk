// Installs the Tellus audio engine kits into this plugin. Run it in the app that depends on tellus_audio_sdk:
//   dart run tellus_audio_sdk:install [--platform ios|android] [--from <directory>] [--env-file <path>]
import 'dart:io';

import 'package:tellus_audio_sdk/src/engine_installer.dart';

const _usage =
    'Usage: dart run tellus_audio_sdk:install [--platform ios|android] [--from <directory>] [--env-file <path>]';

Future<void> main(List<String> arguments) async {
  if (arguments.length == 1 && (arguments.first == '--help' || arguments.first == '-h')) {
    stdout.writeln(_usage);
    return;
  }
  try {
    final options = parseOptions(arguments, const {'--platform', '--from', '--env-file'}, _usage);
    final targets = selectTargets(options['--platform'] ?? Platform.environment['TELLUS_AUDIO_ENGINE_PLATFORM']);
    final pluginRoot = await findPluginRoot();
    final from = options['--from'];
    // --from makes no network request, so it needs no credentials and does not read --env-file.
    final settings =
        from == null ? DownloadSettings.read(Platform.environment, envFile: options['--env-file']) : DownloadSettings();
    for (final target in targets) {
      await installEngine(
        pluginRoot: pluginRoot,
        target: target,
        fromDirectory: from,
        token: settings.token,
        downloadBaseUrl: settings.downloadBaseUrl,
      );
    }
  } on Exception catch (error) {
    stderr.writeln('[tellus-audio-sdk] $error');
    exitCode = 1;
  }
}
